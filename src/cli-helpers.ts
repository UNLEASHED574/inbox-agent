// The parts of the CLI that can be tested without a terminal.
import type { ProviderInfo } from "./llm.js";
import type {
  ConfirmationGate,
  Proposal,
  ProposalKind,
  ProposalStatus,
} from "./safety/confirm.js";
import type { TurnEvent } from "./schemas.js";
import { formatUsage, summarizeUsage } from "./usage-report.js";

// C0 and C1 controls (newline and tab excepted), DEL, and the bidirectional
// overrides: each can change what a terminal shows without changing the text.
const HIDDEN_RE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

// Everything that came from a model, an email, a note or an event goes through
// this before it is printed.
export function stripControl(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(HIDDEN_RE, "");
}

export function hasHiddenCharacters(text: string): boolean {
  return stripControl(text) !== text.replace(/\r\n/g, "\n");
}

export function toDecision(answer: unknown): "yes" | "no" {
  return typeof answer === "string" && answer.trim() === "yes" ? "yes" : "no";
}

export function oneLine(text: string, max = 120): string {
  const flat = stripControl(text).replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function firstLine(text: string): string {
  return text.split("\n").find((line) => line.trim() !== "") ?? "";
}

// The live view of a turn: which agent got what task, its tool calls under it,
// how it ended, and anything that went wrong. Tool results are not printed.
export function displayLine(turnEvent: TurnEvent): string | undefined {
  if (turnEvent.type === "agent_start") {
    return `${turnEvent.agent}: ${oneLine(turnEvent.task)}`;
  }
  if (turnEvent.type === "agent_end") {
    const seconds = (turnEvent.latencyMs / 1000).toFixed(1);
    if (turnEvent.error !== undefined) {
      return `  ${turnEvent.agent} failed (${seconds}s): ${oneLine(turnEvent.error)}`;
    }
    const said = oneLine(firstLine(turnEvent.result?.summary ?? ""));
    return `  ${turnEvent.agent} done (${seconds}s): ${said}`;
  }
  const { agent, event } = turnEvent;
  if (event.type === "error") {
    return `  ${agent} ${event.stage} error: ${oneLine(event.message)}`;
  }
  if (event.type === "warning") return `  warning: ${oneLine(event.message)}`;
  // The orchestrator's own tool calls are the agent lines above.
  if (event.type === "tool_call" && agent !== "orchestrator") {
    return `    ${event.name}(${oneLine(JSON.stringify(event.args), 90)})`;
  }
  return undefined;
}

export function usageLines(events: readonly TurnEvent[]): string[] {
  const report = summarizeUsage(events);
  return [
    ...Object.entries(report.byAgent).map(
      ([agent, totals]) => `${agent}: ${formatUsage(totals)}`,
    ),
    `turn: ${formatUsage(report.total)}`,
  ];
}

export type ConfirmIO = {
  show: (view: { title: string; preview: string; warnings: string[] }) => void;
  // The raw answer: a string, or whatever the prompt returns on cancel.
  ask: (question: string) => Promise<unknown>;
  report: (message: string) => void;
};

export type ConfirmContext = {
  // What the user typed this turn.
  request: string;
  // Drafts already saved earlier in this session.
  savedDrafts: number;
};

export type Outcome = {
  kind: ProposalKind;
  status: ProposalStatus;
  preview: string;
};

function warningsFor(proposal: Proposal, ctx: ConfirmContext, saved: number) {
  const warnings: string[] = [];
  if (hasHiddenCharacters(proposal.preview)) {
    warnings.push(
      "This contains hidden control characters that are not shown here. Saying no is safest.",
    );
  }
  if (proposal.kind !== "gmail_draft") return warnings;

  const request = ctx.request.toLowerCase();
  for (const to of proposal.args.to) {
    if (!request.includes(to.toLowerCase())) {
      warnings.push(
        `Recipient not in your request: ${stripControl(to)}. Check it before saying yes.`,
      );
    }
  }
  if (saved > 0) {
    warnings.push(
      "A draft was already saved earlier in this session: saying yes saves another one.",
    );
  }
  return warnings;
}

// Asks about every pending proposal. The preview is the gate's own, never the
// model's wording, and nothing is left pending afterwards, even if asking fails.
export async function confirmPending(
  gate: ConfirmationGate,
  io: ConfirmIO,
  ctx: ConfirmContext,
): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];
  let saved = ctx.savedDrafts;

  try {
    for (const proposal of gate.pending()) {
      const isDraft = proposal.kind === "gmail_draft";
      io.show({
        title: isDraft ? "Draft to approve" : "Proposed event",
        preview: stripControl(proposal.preview),
        warnings: warningsFor(proposal, ctx, saved),
      });

      let decision: "yes" | "no" = "no";
      if (isDraft) {
        decision = toDecision(
          await io.ask(
            "Type yes to save this to Drafts (anything else discards it)",
          ),
        );
      } else {
        io.report("Events can't be created yet, so nothing will be added.");
      }

      const resolution = await gate.resolve(proposal.id, decision);
      if (resolution.status === "executed") saved++;
      io.report(
        resolution.status === "failed"
          ? `Saving failed: ${oneLine(resolution.message, 300)}`
          : oneLine(resolution.message, 300),
      );
      outcomes.push({
        kind: proposal.kind,
        status: resolution.status,
        preview: proposal.preview,
      });
    }
  } finally {
    for (const left of gate.pending()) await gate.resolve(left.id, "no");
  }
  return outcomes;
}

export function banner(info: ProviderInfo): string[] {
  const lines = [`Model: ${info.provider} / ${info.model}`];
  if (info.hosted) {
    lines.push(
      `Prompts, including note, email and calendar text, are sent to ${info.host}.`,
    );
  }
  if (info.provider === "gemini") {
    lines.push("On the free tier Google may use them: use test data only.");
  }
  return lines;
}

export type ServiceChecks = {
  info: ProviderInfo;
  fetch: typeof fetch;
  countNotes: () => Promise<number>;
  timeoutMs?: number;
};

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out")), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

// Notes needs Ollama (for embeddings) and Chroma even when the chat model is
// hosted. Returns one line per problem; nothing here stops the CLI starting.
export async function checkServices({
  info,
  fetch,
  countNotes,
  timeoutMs = 5_000,
}: ServiceChecks): Promise<string[]> {
  const problems: string[] = [];

  try {
    const res = await within(fetch(`${info.ollamaHost}/api/tags`), timeoutMs);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { models?: { name: string }[] };
    const have = new Set((body.models ?? []).map((m) => m.name));
    const needed = [
      info.embedModel,
      ...(info.provider === "ollama" ? [info.model] : []),
    ];
    for (const model of needed) {
      if (!have.has(model) && !have.has(`${model}:latest`)) {
        problems.push(
          `Ollama doesn't have ${model}: run \`ollama pull ${model}\`.`,
        );
      }
    }
  } catch {
    problems.push(
      `Ollama isn't answering at ${info.ollamaHost}: start it with \`ollama serve\`. Notes need it.`,
    );
  }

  try {
    if ((await within(countNotes(), timeoutMs)) === 0) {
      problems.push("No notes are indexed: run `pnpm ingest`.");
    }
  } catch {
    problems.push(
      "Chroma isn't answering: run `pnpm chroma`. Notes won't work.",
    );
  }

  return problems;
}
