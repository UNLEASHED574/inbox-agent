// Tags each agent's events with who produced them, so the command line can show
// which agent is doing what.

import { randomUUID } from "node:crypto";

import type {
  AgentEvent,
  AgentName,
  AgentResult,
  TurnEvent,
} from "./schemas.js";

export type TurnEmit = (event: TurnEvent) => void;

const defaultClock = () => performance.now();

// Wraps one agent's plain AgentEvents with who produced them. Agents keep
// emitting AgentEvents; only the subscriber at the top sees the tags.
export function tagEvents(
  agent: "orchestrator" | AgentName,
  spanId: string | undefined,
  emit: TurnEmit,
): (event: AgentEvent) => void {
  return (event) =>
    emit({ type: "agent_event", agent, ...(spanId ? { spanId } : {}), event });
}

export function tagOrchestratorEvents(
  emit: TurnEmit,
): (event: AgentEvent) => void {
  return tagEvents("orchestrator", undefined, emit);
}

// One agent call as a span: start, the agent's own events tagged with the
// span id, then end with latency and the AgentResult, or with the error (which
// is rethrown, so the caller still decides what a failed agent means).
export async function traceAgentCall(
  agent: AgentName,
  task: string,
  emit: TurnEmit,
  run: (onEvent: (event: AgentEvent) => void) => Promise<AgentResult>,
  clock: () => number = defaultClock,
): Promise<AgentResult> {
  const spanId = randomUUID();
  emit({ type: "agent_start", agent, spanId, task });
  const started = clock();

  try {
    const result = await run(tagEvents(agent, spanId, emit));
    emit({
      type: "agent_end",
      agent,
      spanId,
      latencyMs: Math.round(clock() - started),
      result,
    });
    return result;
  } catch (e) {
    emit({
      type: "agent_end",
      agent,
      spanId,
      latencyMs: Math.round(clock() - started),
      error: e instanceof Error ? e.message : String(e),
    });
    throw e;
  }
}
