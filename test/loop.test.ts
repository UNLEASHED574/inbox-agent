import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AgentEvent, Message, Tool, Usage } from "../src/schemas.js";

vi.mock("../src/llm.js", () => ({ chat: vi.fn() }));

const { chat } = await import("../src/llm.js");
const { runAgent } = await import("../src/loop.js");
const { MalformedToolCallError } = await import("../src/llm-errors.js");

function fakeTool(
  overrides: Partial<Tool<{ tz?: string }>> = {},
): Tool<{ tz?: string }> {
  return {
    name: "getTime",
    description: "Get the current time",
    parameters: {},
    input: z.object({ tz: z.string().optional() }),
    run: vi.fn(async () => "noon"),
    ...overrides,
  };
}

function userMessages(content: string): Message[] {
  return [{ role: "user", content }];
}

describe("runAgent", () => {
  it("returns content directly when the model makes no tool call", async () => {
    vi.mocked(chat).mockResolvedValueOnce({ role: "assistant", content: "hi" });

    const result = await runAgent(userMessages("hey"), []);

    expect(result).toBe("hi");
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it("dispatches a tool call and returns the follow-up answer", async () => {
    const tool = fakeTool();
    vi.mocked(chat)
      .mockResolvedValueOnce({
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call_1", name: "getTime", args: {} }],
      })
      .mockResolvedValueOnce({ role: "assistant", content: "It is noon." });

    const result = await runAgent(userMessages("time?"), [tool]);

    expect(result).toBe("It is noon.");
    expect(tool.run).toHaveBeenCalledTimes(1);
    expect(tool.run).toHaveBeenCalledWith({ tz: undefined });
    expect(chat).toHaveBeenCalledTimes(2);
  });

  it("hands a tool call's extraContent back to the model untouched, without putting it in events", async () => {
    const extraContent = { google: { thought_signature: "sig-A" } };
    const events: AgentEvent[] = [];
    vi.mocked(chat)
      .mockResolvedValueOnce({
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call_1", name: "getTime", args: {}, extraContent }],
      })
      .mockResolvedValueOnce({ role: "assistant", content: "It is noon." });

    await runAgent(userMessages("time?"), [fakeTool()], {
      onEvent: (e) => events.push(e),
    });

    const secondCall = vi.mocked(chat).mock.calls.at(-1)![0];
    const assistant = secondCall.find((m) => m.role === "assistant");
    expect(assistant?.toolCalls?.[0].extraContent).toEqual(extraContent);
    expect(JSON.stringify(events)).not.toContain("sig-A");
  });

  it("hands an assistant message's providerContent back to the model untouched, without putting it in events", async () => {
    const providerContent = [
      { type: "thinking", thinking: "", signature: "sig-B" },
    ];
    const events: AgentEvent[] = [];
    vi.mocked(chat)
      .mockResolvedValueOnce({
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call_1", name: "getTime", args: {} }],
        providerContent,
      })
      .mockResolvedValueOnce({ role: "assistant", content: "It is noon." });

    await runAgent(userMessages("time?"), [fakeTool()], {
      onEvent: (e) => events.push(e),
    });

    const secondCall = vi.mocked(chat).mock.calls.at(-1)![0];
    const assistant = secondCall.find((m) => m.role === "assistant");
    expect(assistant?.providerContent).toEqual(providerContent);
    expect(JSON.stringify(events)).not.toContain("sig-B");
  });

  it("runs two tool calls from one turn, in order, before the next chat call", async () => {
    const calls: string[] = [];
    const toolA = fakeTool({
      name: "toolA",
      run: vi.fn(async () => {
        calls.push("toolA");
        return "a-result";
      }),
    });
    const toolB = fakeTool({
      name: "toolB",
      run: vi.fn(async () => {
        calls.push("toolB");
        return "b-result";
      }),
    });

    let secondCallMessages: Message[] = [];
    vi.mocked(chat)
      .mockResolvedValueOnce({
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "call_1", name: "toolA", args: {} },
          { id: "call_2", name: "toolB", args: {} },
        ],
      })
      .mockImplementationOnce(async (msgs) => {
        secondCallMessages = [...msgs];
        return { role: "assistant", content: "done" };
      });

    await runAgent(userMessages("go"), [toolA, toolB]);

    expect(calls).toEqual(["toolA", "toolB"]);

    const toolMessages = secondCallMessages.filter((m) => m.role === "tool");
    expect(toolMessages).toEqual([
      { role: "tool", content: "a-result", toolCallId: "call_1" },
      { role: "tool", content: "b-result", toolCallId: "call_2" },
    ]);
  });

  it("reports an unknown tool without crashing, and continues the loop", async () => {
    const events: AgentEvent[] = [];
    let secondCallMessages: Message[] = [];
    vi.mocked(chat)
      .mockResolvedValueOnce({
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call_1", name: "doesNotExist", args: {} }],
      })
      .mockImplementationOnce(async (msgs) => {
        secondCallMessages = [...msgs];
        return { role: "assistant", content: "ok" };
      });

    const result = await runAgent(userMessages("go"), [], {
      onEvent: (e) => events.push(e),
    });

    expect(result).toBe("ok");
    expect(events).toContainEqual({
      type: "error",
      stage: "validation",
      message: 'Error: unknown tool "doesNotExist"',
    });
    expect(secondCallMessages.at(-1)).toEqual({
      role: "tool",
      content: 'Error: unknown tool "doesNotExist"',
      toolCallId: "call_1",
    });
  });

  it("reports a validation failure from Tool.input.parse without calling run()", async () => {
    const tool = fakeTool({ input: z.object({ tz: z.string() }) });
    const events: AgentEvent[] = [];
    vi.mocked(chat)
      .mockResolvedValueOnce({
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call_1", name: "getTime", args: {} }],
      })
      .mockResolvedValueOnce({ role: "assistant", content: "ok" });

    const result = await runAgent(userMessages("time?"), [tool], {
      onEvent: (e) => events.push(e),
    });

    expect(result).toBe("ok");
    expect(tool.run).not.toHaveBeenCalled();
    expect(
      events.some((e) => e.type === "error" && e.stage === "validation"),
    ).toBe(true);
  });

  it("reports a Tool.run() failure and continues the loop", async () => {
    const tool = fakeTool({
      run: vi.fn(async () => {
        throw new Error("mcp unreachable");
      }),
    });
    const events: AgentEvent[] = [];
    let secondCallMessages: Message[] = [];
    vi.mocked(chat)
      .mockResolvedValueOnce({
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call_1", name: "getTime", args: {} }],
      })
      .mockImplementationOnce(async (msgs) => {
        secondCallMessages = [...msgs];
        return { role: "assistant", content: "ok" };
      });

    const result = await runAgent(userMessages("time?"), [tool], {
      onEvent: (e) => events.push(e),
    });

    expect(result).toBe("ok");
    expect(
      events.some((e) => e.type === "error" && e.stage === "execution"),
    ).toBe(true);
    expect(secondCallMessages.at(-1)?.content).toContain("mcp unreachable");
  });

  it("retries once after a JSON-repair-eligible chat() failure, then succeeds", async () => {
    let secondCallMessages: Message[] = [];
    vi.mocked(chat)
      .mockRejectedValueOnce(
        new Error(
          'llm: tool call "getTime" returned unparsable arguments: {bad',
        ),
      )
      .mockImplementationOnce(async (msgs) => {
        secondCallMessages = [...msgs];
        return { role: "assistant", content: "ok" };
      });

    const result = await runAgent(userMessages("time?"), [fakeTool()]);

    expect(result).toBe("ok");
    expect(chat).toHaveBeenCalledTimes(2);
    expect(secondCallMessages.at(-1)).toEqual({
      role: "user",
      content: expect.stringContaining("malformed JSON"),
    });
  });

  it("gives up gracefully if the JSON-repair retry fails too", async () => {
    const events: AgentEvent[] = [];
    vi.mocked(chat).mockRejectedValue(
      new Error('llm: tool call "getTime" returned unparsable arguments: {bad'),
    );

    const result = await runAgent(userMessages("time?"), [fakeTool()], {
      onEvent: (e) => events.push(e),
    });

    expect(result).toBe("I ran into an error I couldn't recover from.");
    expect(
      events.some((e) => e.type === "error" && e.stage === "execution"),
    ).toBe(true);
  });

  it("stops at the step cap without hanging or throwing", async () => {
    const tool = fakeTool();
    vi.mocked(chat).mockResolvedValue({
      role: "assistant",
      content: "",
      toolCalls: [{ id: "call_x", name: "getTime", args: {} }],
    });

    const events: AgentEvent[] = [];
    const result = await runAgent(userMessages("loop forever"), [tool], {
      maxSteps: 3,
      onEvent: (e) => events.push(e),
    });

    expect(chat).toHaveBeenCalledTimes(3);
    expect(result).toBe("I wasn't able to finish this within the step budget.");
    expect(events).toContainEqual({
      type: "error",
      stage: "budget",
      message: "step limit (3) reached",
    });
  });

  it("works with no onEvent callback provided", async () => {
    vi.mocked(chat).mockResolvedValueOnce({ role: "assistant", content: "hi" });

    await expect(runAgent(userMessages("hey"), [])).resolves.toBe("hi");
  });

  it("emits events in the expected order for a single tool call", async () => {
    const tool = fakeTool();
    vi.mocked(chat)
      .mockResolvedValueOnce({
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call_1", name: "getTime", args: {} }],
      })
      .mockResolvedValueOnce({ role: "assistant", content: "It is noon." });

    const events: AgentEvent[] = [];
    await runAgent(userMessages("time?"), [tool], {
      onEvent: (e) => events.push(e),
    });

    expect(events.map((e) => e.type)).toEqual([
      "model_call",
      "model_result",
      "tool_call",
      "tool_result",
      "model_call",
      "model_result",
      "done",
    ]);
  });
});

describe("runAgent model results", () => {
  type ModelResult = Extract<AgentEvent, { type: "model_result" }>;

  const usage = (promptTokens: number, extra: Partial<Usage> = {}): Usage => ({
    model: "served-model",
    promptTokens,
    completionTokens: 7,
    totalTokens: promptTokens + 7,
    ...extra,
  });

  // chat() that reports usage the way the real providers do: through the callback.
  const replyWithUsage =
    (u: Usage, content = "ok") =>
    async (
      _m: Message[],
      _t?: Tool[],
      o?: { onUsage?: (u: Usage) => void },
    ): Promise<Message> => {
      o?.onUsage?.(u);
      return { role: "assistant", content };
    };

  const clockOf = (...ticks: number[]) => {
    let i = 0;
    return () => ticks[i++];
  };

  const run = async (opts: Parameters<typeof runAgent>[2] = {}) => {
    const events: AgentEvent[] = [];
    const answer = await runAgent(userMessages("go"), [], {
      ...opts,
      onEvent: (e) => events.push(e),
    });
    return { events, answer };
  };
  const results = (events: AgentEvent[]) =>
    events.filter((e): e is ModelResult => e.type === "model_result");

  beforeEach(() => {
    vi.mocked(chat).mockReset();
  });

  it("emits a model_result right after model_call, carrying the usage the provider reported", async () => {
    vi.mocked(chat).mockImplementationOnce(replyWithUsage(usage(120)));

    const { events } = await run();

    expect(events.map((e) => e.type)).toEqual([
      "model_call",
      "model_result",
      "done",
    ]);
    expect(results(events)[0]).toMatchObject({ usage: usage(120) });
  });

  it("leaves usage out when the provider reported none", async () => {
    vi.mocked(chat).mockResolvedValueOnce({ role: "assistant", content: "ok" });

    const { events } = await run();

    expect(results(events)[0]).not.toHaveProperty("usage");
    expect(results(events)[0]).not.toHaveProperty("failed");
  });

  it("measures latency as the difference of the injected clock, once per call", async () => {
    vi.mocked(chat)
      .mockResolvedValueOnce({
        role: "assistant",
        content: "",
        toolCalls: [{ id: "c1", name: "t", args: {} }],
      })
      .mockResolvedValueOnce({ role: "assistant", content: "done" });
    const tool = fakeTool({ name: "t" });

    const events: AgentEvent[] = [];
    await runAgent(userMessages("go"), [tool], {
      clock: clockOf(1000, 1250, 5000, 5400),
      onEvent: (e) => events.push(e),
    });

    expect(results(events).map((r) => r.latencyMs)).toEqual([250, 400]);
  });

  it("names the model the provider served, then the requested one, then 'default'", async () => {
    vi.mocked(chat)
      .mockImplementationOnce(replyWithUsage(usage(10)))
      .mockResolvedValueOnce({ role: "assistant", content: "ok" })
      .mockResolvedValueOnce({ role: "assistant", content: "ok" });

    expect(results((await run({ model: "asked-for" })).events)[0].model).toBe(
      "served-model",
    );
    expect(results((await run({ model: "asked-for" })).events)[0].model).toBe(
      "asked-for",
    );
    expect(results((await run()).events)[0].model).toBe("default");
  });

  it("emits a failed model_result when chat() throws, then the existing error event", async () => {
    vi.mocked(chat).mockRejectedValueOnce(new Error("boom"));

    const { events, answer } = await run();

    expect(answer).toBe("I ran into an error I couldn't recover from.");
    expect(events.map((e) => e.type)).toEqual([
      "model_call",
      "model_result",
      "error",
    ]);
    expect(results(events)[0]).toMatchObject({ failed: true });
  });

  it("keeps the usage of a call that reported it and then failed (a refusal is still billed)", async () => {
    vi.mocked(chat).mockImplementationOnce(async (_m, _t, o) => {
      o?.onUsage?.(usage(300));
      throw new Error("declined");
    });

    const { events } = await run();

    expect(results(events)[0]).toMatchObject({
      failed: true,
      usage: usage(300),
    });
  });

  it("reports the failed call that triggers the JSON-repair retry, and the retry as a second result", async () => {
    vi.mocked(chat)
      .mockRejectedValueOnce(
        new MalformedToolCallError("llm: unparsable arguments"),
      )
      .mockResolvedValueOnce({ role: "assistant", content: "fixed" });

    const { events, answer } = await run();

    expect(answer).toBe("fixed");
    expect(results(events).map((r) => r.failed)).toEqual([true, undefined]);
  });

  describe("context guard", () => {
    const warnings = (events: AgentEvent[]) =>
      events.filter((e) => e.type === "warning");

    it("warns once, right after the model_result, when the prompt reaches 90% of the context", async () => {
      vi.mocked(chat).mockImplementationOnce(
        replyWithUsage(usage(7373, { contextWindow: 8192 })),
      );

      const { events } = await run();

      expect(events.map((e) => e.type)).toEqual([
        "model_call",
        "model_result",
        "warning",
        "done",
      ]);
      expect(warnings(events)[0]).toEqual({
        type: "warning",
        message:
          "The prompt used 7373 of 8192 context tokens (90%). A longer one will be rejected.",
      });
    });

    it("stays quiet just below 90%", async () => {
      vi.mocked(chat).mockImplementationOnce(
        replyWithUsage(usage(7372, { contextWindow: 8192 })),
      );

      expect(warnings((await run()).events)).toEqual([]);
    });

    it("stays quiet when the provider reports no context window, however large the prompt", async () => {
      vi.mocked(chat).mockImplementationOnce(replyWithUsage(usage(900_000)));

      expect(warnings((await run()).events)).toEqual([]);
    });

    it("warns again on a later call that is still over the line, one warning per call", async () => {
      vi.mocked(chat)
        .mockImplementationOnce(async (_m, _t, o) => {
          o?.onUsage?.(usage(7500, { contextWindow: 8192 }));
          return {
            role: "assistant",
            content: "",
            toolCalls: [{ id: "c1", name: "t", args: {} }],
          };
        })
        .mockImplementationOnce(
          replyWithUsage(usage(7800, { contextWindow: 8192 })),
        );
      const tool = fakeTool({ name: "t" });

      const events: AgentEvent[] = [];
      await runAgent(userMessages("go"), [tool], {
        onEvent: (e) => events.push(e),
      });

      expect(warnings(events)).toHaveLength(2);
    });
  });
});
