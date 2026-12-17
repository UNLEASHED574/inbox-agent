// Adds up tokens and time from the loop's events, in total and per agent.

import type { AgentEvent, AgentName, TurnEvent } from "./schemas.js";

export type UsageTotals = {
  calls: number;
  // Calls whose provider reported no token counts. They are counted, never
  // estimated, so a total with a non-zero here is a lower bound.
  callsWithoutUsage: number;
  promptTokens: number;
  completionTokens: number;
  // Already inside promptTokens; kept apart because cache reads are cheaper.
  cacheReadTokens: number;
  cacheWriteTokens: number;
  latencyMs: number;
};

export type UsageReport = {
  total: UsageTotals;
  byAgent: Partial<Record<"orchestrator" | AgentName, UsageTotals>>;
};

type ModelResult = Extract<AgentEvent, { type: "model_result" }>;

export function emptyTotals(): UsageTotals {
  return {
    calls: 0,
    callsWithoutUsage: 0,
    promptTokens: 0,
    completionTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    latencyMs: 0,
  };
}

function add(totals: UsageTotals, result: ModelResult): UsageTotals {
  const u = result.usage;
  const reported =
    u !== undefined &&
    (u.promptTokens !== undefined || u.completionTokens !== undefined);
  return {
    calls: totals.calls + 1,
    callsWithoutUsage: totals.callsWithoutUsage + (reported ? 0 : 1),
    promptTokens: totals.promptTokens + (u?.promptTokens ?? 0),
    completionTokens: totals.completionTokens + (u?.completionTokens ?? 0),
    cacheReadTokens: totals.cacheReadTokens + (u?.cacheReadTokens ?? 0),
    cacheWriteTokens: totals.cacheWriteTokens + (u?.cacheWriteTokens ?? 0),
    latencyMs: totals.latencyMs + result.latencyMs,
  };
}

// One agent's own events, as a smoke test or a single runAgent call sees them.
export function summarizeModelResults(
  events: readonly AgentEvent[],
): UsageTotals {
  let totals = emptyTotals();
  for (const event of events) {
    if (event.type === "model_result") totals = add(totals, event);
  }
  return totals;
}

// A whole turn: every model call, whichever agent made it, in total and per agent.
export function summarizeUsage(events: readonly TurnEvent[]): UsageReport {
  const report: UsageReport = { total: emptyTotals(), byAgent: {} };
  for (const turnEvent of events) {
    if (
      turnEvent.type !== "agent_event" ||
      turnEvent.event.type !== "model_result"
    )
      continue;
    report.total = add(report.total, turnEvent.event);
    report.byAgent[turnEvent.agent] = add(
      report.byAgent[turnEvent.agent] ?? emptyTotals(),
      turnEvent.event,
    );
  }
  return report;
}

function formatCount(n: number): string {
  return n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}K`;
}

export function formatUsage(totals: UsageTotals): string {
  const parts = [
    `${totals.calls} ${totals.calls === 1 ? "call" : "calls"}`,
    `${formatCount(totals.promptTokens)} in`,
    `${formatCount(totals.completionTokens)} out`,
    `${(totals.latencyMs / 1000).toFixed(1)}s`,
  ];
  if (totals.cacheReadTokens > 0)
    parts.push(`${formatCount(totals.cacheReadTokens)} cached`);
  if (totals.callsWithoutUsage > 0)
    parts.push(`${totals.callsWithoutUsage} without usage`);
  return parts.join(", ");
}
