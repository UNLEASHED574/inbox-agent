import { describe, expect, it } from "vitest";

import type { AgentEvent, TurnEvent, Usage } from "../src/schemas.js";
import {
  emptyTotals,
  formatUsage,
  summarizeModelResults,
  summarizeUsage,
} from "../src/usage-report.js";

type Who = Extract<TurnEvent, { type: "agent_event" }>["agent"];

const usage = (
  promptTokens: number,
  completionTokens: number,
  extra: Partial<Usage> = {},
): Usage => ({
  promptTokens,
  completionTokens,
  ...extra,
});

const modelResult = (
  latencyMs: number,
  u?: Usage,
  failed?: true,
): AgentEvent => ({
  type: "model_result",
  model: "m",
  latencyMs,
  ...(u ? { usage: u } : {}),
  ...(failed ? { failed } : {}),
});

const inTurn = (agent: Who, event: AgentEvent): TurnEvent => ({
  type: "agent_event",
  agent,
  event,
});

// One made-up turn: the orchestrator plans and answers, notes and email each do work.
const turn: TurnEvent[] = [
  inTurn("orchestrator", modelResult(400, usage(1000, 50))),
  { type: "agent_start", agent: "notes", spanId: "s1", task: "find it" },
  inTurn("notes", { type: "model_call", model: "m", messageCount: 2 }),
  inTurn("notes", modelResult(1200, usage(560, 25))),
  inTurn("notes", {
    type: "tool_call",
    id: "c",
    name: "search_notes",
    args: {},
  }),
  inTurn("notes", modelResult(700)),
  { type: "agent_end", agent: "notes", spanId: "s1", latencyMs: 2000 },
  inTurn("email", modelResult(800, usage(900, 24))),
  inTurn("email", modelResult(2100, usage(2000, 240))),
  inTurn(
    "orchestrator",
    modelResult(900, usage(2500, 300, { cacheReadTokens: 2000 })),
  ),
];

describe("summarizeUsage", () => {
  const report = summarizeUsage(turn);

  it("totals every model call in the turn, whichever agent made it", () => {
    expect(report.total).toEqual({
      calls: 6,
      callsWithoutUsage: 1,
      promptTokens: 6960,
      completionTokens: 639,
      cacheReadTokens: 2000,
      cacheWriteTokens: 0,
      latencyMs: 6100,
    });
  });

  it("splits the same numbers per agent", () => {
    expect(report.byAgent.orchestrator).toEqual({
      calls: 2,
      callsWithoutUsage: 0,
      promptTokens: 3500,
      completionTokens: 350,
      cacheReadTokens: 2000,
      cacheWriteTokens: 0,
      latencyMs: 1300,
    });
    expect(report.byAgent.notes).toMatchObject({
      calls: 2,
      callsWithoutUsage: 1,
      promptTokens: 560,
      completionTokens: 25,
      latencyMs: 1900,
    });
    expect(report.byAgent.email).toMatchObject({
      calls: 2,
      callsWithoutUsage: 0,
      promptTokens: 2900,
      completionTokens: 264,
      latencyMs: 2900,
    });
    expect(report.byAgent.calendar).toBeUndefined();
  });

  it("the per-agent numbers add up to the total", () => {
    const sum = (
      key: "calls" | "promptTokens" | "completionTokens" | "latencyMs",
    ) => Object.values(report.byAgent).reduce((acc, t) => acc + t[key], 0);

    for (const key of [
      "calls",
      "promptTokens",
      "completionTokens",
      "latencyMs",
    ] as const) {
      expect(sum(key)).toBe(report.total[key]);
    }
  });

  it("ignores everything that is not a model_result", () => {
    const noise: TurnEvent[] = [
      { type: "agent_start", agent: "notes", spanId: "s", task: "t" },
      inTurn("notes", { type: "tool_call", id: "c", name: "x", args: {} }),
      inTurn("notes", { type: "warning", message: "w" }),
      { type: "agent_end", agent: "notes", spanId: "s", latencyMs: 9999 },
    ];

    expect(summarizeUsage(noise)).toEqual({
      total: emptyTotals(),
      byAgent: {},
    });
  });

  it("returns zeros for an empty turn", () => {
    expect(summarizeUsage([])).toEqual({ total: emptyTotals(), byAgent: {} });
  });

  it("counts cache tokens as reported, without adding them to the prompt a second time", () => {
    const cached = summarizeUsage([
      inTurn(
        "orchestrator",
        modelResult(
          10,
          usage(2500, 30, { cacheReadTokens: 2000, cacheWriteTokens: 100 }),
        ),
      ),
    ]);

    expect(cached.total).toMatchObject({
      promptTokens: 2500,
      cacheReadTokens: 2000,
      cacheWriteTokens: 100,
    });
  });

  it("keeps the tokens of a failed call that still reported them (a refusal is billed)", () => {
    const failed = summarizeUsage([
      inTurn("orchestrator", modelResult(50, usage(300, 0), true)),
    ]);

    expect(failed.total).toMatchObject({
      calls: 1,
      callsWithoutUsage: 0,
      promptTokens: 300,
    });
  });

  it("counts a usage object with no counts in it as a call without usage", () => {
    const empty = summarizeUsage([
      inTurn(
        "orchestrator",
        modelResult(50, { model: "x", contextWindow: 8192 }),
      ),
    ]);

    expect(empty.total).toMatchObject({
      calls: 1,
      callsWithoutUsage: 1,
      promptTokens: 0,
    });
  });
});

describe("summarizeModelResults", () => {
  it("totals one agent's own events, as a smoke test sees them", () => {
    const events: AgentEvent[] = [
      { type: "model_call", model: "m", messageCount: 2 },
      modelResult(1200, usage(561, 25)),
      { type: "tool_call", id: "c", name: "search_notes", args: {} },
      modelResult(2500, usage(4313, 362)),
      { type: "done", text: "x", steps: 2 },
    ];

    expect(summarizeModelResults(events)).toEqual({
      calls: 2,
      callsWithoutUsage: 0,
      promptTokens: 4874,
      completionTokens: 387,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      latencyMs: 3700,
    });
  });
});

describe("formatUsage", () => {
  it("writes one short line", () => {
    expect(
      formatUsage({
        ...emptyTotals(),
        calls: 1,
        promptTokens: 561,
        completionTokens: 25,
        latencyMs: 1200,
      }),
    ).toBe("1 call, 561 in, 25 out, 1.2s");
  });

  it("abbreviates thousands and adds cache and missing-usage notes only when there is something to say", () => {
    expect(formatUsage(summarizeUsage(turn).total)).toBe(
      "6 calls, 7.0K in, 639 out, 6.1s, 2.0K cached, 1 without usage",
    );
  });
});
