import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  AgentResult,
  type AgentEvent,
  type Message,
  type Tool,
  type TurnEvent,
  type Usage,
} from "../src/schemas.js";

vi.mock("../src/llm.js", () => ({ chat: vi.fn() }));

const { chat } = await import("../src/llm.js");
const { runAgent } = await import("../src/loop.js");
const { tagEvents, tagOrchestratorEvents, traceAgentCall } =
  await import("../src/events.js");

const searchNotes: Tool<{ query: string }> = {
  name: "search_notes",
  description: "Search notes",
  parameters: {},
  input: z.object({ query: z.string() }),
  run: async () => "a note",
};

const usage = (promptTokens: number, completionTokens: number): Usage => ({
  model: "served-model",
  promptTokens,
  completionTokens,
  totalTokens: promptTokens + completionTokens,
});

const clockOf = (...ticks: number[]) => {
  let i = 0;
  return () => ticks[i++];
};

// A chat() that reports usage through the callback, as the real providers do.
const reply =
  (u: Usage, message: Message) =>
  async (
    _m: Message[],
    _t?: Tool[],
    o?: { onUsage?: (u: Usage) => void },
  ): Promise<Message> => {
    o?.onUsage?.(u);
    return message;
  };

const toolCallTurn: Message = {
  role: "assistant",
  content: "",
  toolCalls: [
    { id: "call_1", name: "search_notes", args: { query: "rate limits" } },
  ],
};

// A stand-in for runNotesAgent: a real runAgent loop, wrapped into an AgentResult.
const notesAgent =
  (clock?: () => number) =>
  async (onEvent: (event: AgentEvent) => void): Promise<AgentResult> => {
    const text = await runAgent(
      [{ role: "user", content: "rate limits?" }],
      [searchNotes],
      { onEvent, clock },
    );
    return AgentResult.parse({
      summary: text,
      details: text,
      actionsTaken: ["search_notes"],
    });
  };

describe("traceAgentCall", () => {
  beforeEach(() => {
    vi.mocked(chat).mockReset();
  });

  it("delivers a sub-agent's events at the top, tagged with its agent, carrying usage and latency", async () => {
    vi.mocked(chat)
      .mockImplementationOnce(reply(usage(100, 20), toolCallTurn))
      .mockImplementationOnce(
        reply(usage(220, 40), {
          role: "assistant",
          content: "1,000 per minute.",
        }),
      );
    const turn: TurnEvent[] = [];

    const result = await traceAgentCall(
      "notes",
      "find rate limits",
      (e) => turn.push(e),
      notesAgent(clockOf(0, 300, 300, 800)),
    );

    expect(result.summary).toBe("1,000 per minute.");

    const start = turn[0];
    expect(start).toMatchObject({
      type: "agent_start",
      agent: "notes",
      task: "find rate limits",
    });
    const spanId = (start as Extract<TurnEvent, { type: "agent_start" }>)
      .spanId;

    const toolCall = turn.find(
      (e) => e.type === "agent_event" && e.event.type === "tool_call",
    );
    expect(toolCall).toEqual({
      type: "agent_event",
      agent: "notes",
      spanId,
      event: {
        type: "tool_call",
        id: "call_1",
        name: "search_notes",
        args: { query: "rate limits" },
      },
    });

    const modelResults = turn.flatMap((e) =>
      e.type === "agent_event" && e.event.type === "model_result"
        ? [{ agent: e.agent, spanId: e.spanId, ...e.event }]
        : [],
    );
    expect(modelResults).toEqual([
      {
        agent: "notes",
        spanId,
        type: "model_result",
        model: "served-model",
        latencyMs: 300,
        usage: usage(100, 20),
      },
      {
        agent: "notes",
        spanId,
        type: "model_result",
        model: "served-model",
        latencyMs: 500,
        usage: usage(220, 40),
      },
    ]);
  });

  it("wraps the agent events between agent_start and agent_end, in order", async () => {
    vi.mocked(chat)
      .mockImplementationOnce(reply(usage(100, 20), toolCallTurn))
      .mockImplementationOnce(
        reply(usage(220, 40), { role: "assistant", content: "done" }),
      );
    const turn: TurnEvent[] = [];

    await traceAgentCall("notes", "task", (e) => turn.push(e), notesAgent());

    expect(
      turn.map((e) => (e.type === "agent_event" ? e.event.type : e.type)),
    ).toEqual([
      "agent_start",
      "model_call",
      "model_result",
      "tool_call",
      "tool_result",
      "model_call",
      "model_result",
      "done",
      "agent_end",
    ]);
  });

  it("ends the span with its latency and the agent's result", async () => {
    vi.mocked(chat).mockImplementationOnce(
      reply(usage(10, 5), { role: "assistant", content: "hi" }),
    );
    const turn: TurnEvent[] = [];

    await traceAgentCall(
      "calendar",
      "task",
      (e) => turn.push(e),
      notesAgent(),
      clockOf(1000, 3500),
    );

    const end = turn.at(-1) as Extract<TurnEvent, { type: "agent_end" }>;
    expect(end).toMatchObject({
      type: "agent_end",
      agent: "calendar",
      latencyMs: 2500,
    });
    expect(end.result?.summary).toBe("hi");
    expect(end).not.toHaveProperty("error");
  });

  it("ends the span with the error and rethrows it, so the caller still decides what a failed agent means", async () => {
    const turn: TurnEvent[] = [];
    const failing = async (): Promise<AgentResult> => {
      throw new Error("gmail is down");
    };

    await expect(
      traceAgentCall(
        "email",
        "task",
        (e) => turn.push(e),
        failing,
        clockOf(0, 40),
      ),
    ).rejects.toThrow("gmail is down");

    expect(turn.map((e) => e.type)).toEqual(["agent_start", "agent_end"]);
    const end = turn[1] as Extract<TurnEvent, { type: "agent_end" }>;
    expect(end).toMatchObject({ error: "gmail is down", latencyMs: 40 });
    expect(end).not.toHaveProperty("result");
  });

  it("gives each agent call its own span id, shared by its start, events and end", async () => {
    vi.mocked(chat).mockImplementation(async () => ({
      role: "assistant",
      content: "ok",
    }));
    const turn: TurnEvent[] = [];

    await traceAgentCall("notes", "first", (e) => turn.push(e), notesAgent());
    await traceAgentCall("email", "second", (e) => turn.push(e), notesAgent());

    const spanIds = (agent: string) =>
      new Set(
        turn.flatMap((e) =>
          "agent" in e && e.agent === agent && e.spanId ? [e.spanId] : [],
        ),
      );
    expect(spanIds("notes").size).toBe(1);
    expect(spanIds("email").size).toBe(1);
    expect([...spanIds("notes")][0]).not.toBe([...spanIds("email")][0]);
  });

  it("never lets provider-private content into an event", async () => {
    vi.mocked(chat)
      .mockImplementationOnce(async (_m, _t, o) => {
        o?.onUsage?.(usage(10, 5));
        return {
          ...toolCallTurn,
          toolCalls: [
            {
              ...toolCallTurn.toolCalls![0],
              extraContent: { google: { thought_signature: "sig-G" } },
            },
          ],
          providerContent: [{ type: "thinking", signature: "sig-T" }],
        };
      })
      .mockImplementationOnce(
        reply(usage(20, 5), { role: "assistant", content: "done" }),
      );
    const turn: TurnEvent[] = [];

    await traceAgentCall("notes", "task", (e) => turn.push(e), notesAgent());

    expect(JSON.stringify(turn)).not.toMatch(
      /sig-G|sig-T|providerContent|extraContent/,
    );
  });
});

describe("tagging", () => {
  const event: AgentEvent = { type: "model_call", model: "m", messageCount: 1 };

  it("tags the orchestrator's own events with its name and no span id at all", () => {
    const turn: TurnEvent[] = [];

    tagOrchestratorEvents((e) => turn.push(e))(event);

    expect(turn).toEqual([
      { type: "agent_event", agent: "orchestrator", event },
    ]);
    expect(turn[0]).not.toHaveProperty("spanId");
  });

  it("tags with the given agent and span id", () => {
    const turn: TurnEvent[] = [];

    tagEvents("email", "span-1", (e) => turn.push(e))(event);

    expect(turn).toEqual([
      { type: "agent_event", agent: "email", spanId: "span-1", event },
    ]);
  });
});
