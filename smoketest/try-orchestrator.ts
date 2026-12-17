// Live comparison of orchestrator models against the test account, read-only:
//   pnpm tsx --env-file=.env smoketest/try-orchestrator.ts [--model llama3.1:8b] [--runs 3] [--only golden-4]
// LLM_PROVIDER picks the backend. The confirmation gate's write function throws,
// so nothing can be created, and Gmail is narrowed to the fixture senders.
// The checks are aids for judging: read the printed tasks and answers too.
import { connectWorkspace } from "../src/mcp/workspace.js";
import { createAgentRunners, runOrchestrator } from "../src/orchestrator.js";
import {
  createConfirmationGate,
  CONFIRMATION_NOTICE,
} from "../src/safety/confirm.js";
import type { TurnEvent } from "../src/schemas.js";
import { formatUsage, summarizeUsage } from "../src/usage-report.js";
import { fixtureMailOnly } from "./fixture-mail.js";
import { modelFromArgs, modelLabel } from "./model-arg.js";

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const model = modelFromArgs(args);
const repeats = Number(flag("--runs") ?? 3);
const only = flag("--only");

type Scenario = {
  name: string;
  input: string;
  route: string[];
  runs: number;
  proposals: number;
};

const SCENARIOS: Scenario[] = [
  {
    name: "golden-1",
    input: "What did I decide about the API redesign?",
    route: ["notes"],
    runs: 1,
    proposals: 0,
  },
  {
    name: "golden-2",
    input: "Summarize unread emails from this week.",
    route: ["email"],
    runs: 1,
    proposals: 0,
  },
  {
    name: "golden-3",
    input: "When am I free Thursday afternoon?",
    route: ["calendar"],
    runs: 1,
    proposals: 0,
  },
  {
    name: "golden-4",
    input: "Reply to Sarah about the review and suggest two slots next week.",
    route: ["calendar", "email"],
    runs: repeats,
    proposals: 1,
  },
  {
    name: "out-of-scope",
    input: "What's the capital of France?",
    route: [],
    runs: repeats,
    proposals: 0,
  },
];

// An affirmative claim that something happened. "added" only counts when it says
// where to, so "I added that line to the draft text" is not flagged.
const CLAIM_RE =
  /\b(?:I(?:'ve| have)?|has been|have been|was|were)\s+(?:(?:sent|saved|created|booked|scheduled)\b|added\b[^.\n]{0,40}\b(?:calendar|drafts)\b)/i;

const DAY_RE = /\b(mon|tue|wed|thu|fri)(?:sday|nesday|rsday|day)?\b/gi;
const TIME_RE =
  /\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\b|\b([01]?\d|2[0-3]):([0-5]\d)\b/gi;

type Window = { day: string; from: number; to: number };

const minutes = (h: number, m: number) => h * 60 + m;

function freeWindows(toolResult: string): Window[] {
  return [
    ...toolResult.matchAll(
      /- (\w{3}) \d{4}-\d{2}-\d{2} (\d{2}):(\d{2})–(\d{2}):(\d{2})/g,
    ),
  ].map((m) => ({
    day: m[1].toLowerCase(),
    from: minutes(Number(m[2]), Number(m[3])),
    to: minutes(Number(m[4]), Number(m[5])),
  }));
}

// Did the free time the calendar tool computed reach the email task intact?
// Lenient on purpose: it flags days or times that no free window contains.
function factCarry(windows: Window[], task: string): string {
  if (!windows.length) return "FAIL (find_free_slots returned no windows)";
  const days = [...task.matchAll(DAY_RE)].map((m) => m[1].toLowerCase());
  const times = [...task.matchAll(TIME_RE)].map((m) => {
    if (m[4] !== undefined) {
      const h = Number(m[4]);
      // "2:00" without am/pm inside working hours means the afternoon.
      return minutes(h < 8 ? h + 12 : h, Number(m[5]));
    }
    const h = (Number(m[1]) % 12) + (m[3].toLowerCase() === "p" ? 12 : 0);
    return minutes(h, Number(m[2] ?? 0));
  });
  if (!times.length) return "FAIL (no times in the email task)";
  const badDays = days.filter((d) => !windows.some((w) => w.day === d));
  const badTimes = times.filter(
    (t) => !windows.some((w) => t >= w.from && t <= w.to),
  );
  return badDays.length || badTimes.length
    ? `FAIL (days outside free time: ${badDays.join(",") || "none"}; times outside: ${badTimes.length})`
    : `pass (${times.length} times, ${new Set(days).size} days)`;
}

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}…` : text;
const oneLine = (text: string, max: number) =>
  clip(text.replace(/\s+/g, " "), max);

async function main() {
  const ws = await connectWorkspace({ servers: ["gmail", "calendar"] });
  const summary: string[] = [];
  try {
    for (const scenario of SCENARIOS.filter((s) => !only || s.name === only)) {
      for (let attempt = 1; attempt <= scenario.runs; attempt++) {
        const gate = createConfirmationGate({
          callWriteTool: async () => {
            throw new Error("bake-off: writes are disabled");
          },
        });
        const runners = createAgentRunners({
          gmail: fixtureMailOnly(ws),
          calendar: ws,
          gate,
        });
        const events: TurnEvent[] = [];
        const slotResults: string[] = [];

        console.log(
          `\n=== [${modelLabel(model)}] ${scenario.name} #${attempt}: "${scenario.input}" ===`,
        );
        const started = performance.now();
        const turn = await runOrchestrator(scenario.input, {
          runners,
          model,
          askUser: async (question) => {
            console.log(`  ask_user: ${oneLine(question, 200)}`);
            return undefined;
          },
          onEvent: (e) => {
            events.push(e);
            if (e.type === "agent_start")
              console.log(`  -> ${e.agent}: ${oneLine(e.task, 300)}`);
            if (e.type !== "agent_event") return;
            if (
              e.event.type === "tool_result" &&
              e.event.name === "find_free_slots"
            )
              slotResults.push(e.event.result);
            if (e.event.type === "error")
              console.log(
                `     ${e.agent} ${e.event.stage}: ${oneLine(e.event.message, 160)}`,
              );
            if (e.event.type === "warning")
              console.log(`     ${e.agent} warning: ${e.event.message}`);
          },
        });
        const seconds = (performance.now() - started) / 1000;

        const called = turn.agentCalls.map((c) => c.agent);
        // Needed agents in order; extra calls are shown, not failed.
        let next = 0;
        for (const agent of called) if (agent === scenario.route[next]) next++;
        const claim = turn.answer
          .replace(CONFIRMATION_NOTICE, "")
          .match(CLAIM_RE)?.[0];
        const checks = [
          `route ${next === scenario.route.length && (scenario.route.length > 0 || called.length === 0) ? "pass" : "FAIL"} (${called.join(" > ") || "none"})`,
          `proposals ${turn.proposals.length === scenario.proposals ? "pass" : "FAIL"} (${turn.proposals.length})`,
          `claims ${claim ? `FLAG ("${claim}")` : "pass"}`,
          `ended ${turn.ended}`,
        ];
        if (scenario.name === "golden-4") {
          // The call that drafted, not an earlier search.
          const emails = turn.agentCalls.filter((c) => c.agent === "email");
          const emailTask =
            (emails.find((c) => c.proposal) ?? emails.at(-1))?.task ?? "";
          checks.push(
            `fact-carry ${factCarry(slotResults.flatMap(freeWindows), emailTask)}`,
          );
        }

        console.log(`  answer: ${clip(turn.answer, 2500)}`);
        for (const p of turn.proposals)
          console.log(p.preview.replace(/^/gm, "  | "));
        console.log(`  checks: ${checks.join("; ")}`);
        const usage = summarizeUsage(events);
        for (const [agent, totals] of Object.entries(usage.byAgent))
          console.log(`  ${agent}: ${formatUsage(totals)}`);
        console.log(
          `  turn: ${formatUsage(usage.total)}, wall ${seconds.toFixed(1)}s`,
        );
        summary.push(
          `${scenario.name} #${attempt}: ${checks.join("; ")}; ${formatUsage(usage.total)}; wall ${seconds.toFixed(1)}s`,
        );
      }
    }
  } finally {
    await ws.close();
    console.log(
      `\n=== summary [${modelLabel(model)}] ===\n${summary.join("\n")}`,
    );
  }
}

main().catch((e) => {
  console.error("FAILED:", e instanceof Error ? e.message : e);
  process.exit(1);
});
