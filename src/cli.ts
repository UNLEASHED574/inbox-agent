// pnpm dev. The only place a proposal can turn into a write: the gate is created
// here, and only a typed "yes" at the end of a turn approves a draft.
import {
  intro,
  isCancel,
  log,
  note,
  outro,
  spinner,
  text,
} from "@clack/prompts";

import {
  banner,
  checkServices,
  confirmPending,
  displayLine,
  stripControl,
  usageLines,
} from "./cli-helpers.js";
import { describeProvider } from "./llm.js";
import {
  connectWorkspace,
  type ServerId,
  type Workspace,
} from "./mcp/workspace.js";
import { createAgentRunners, runOrchestrator } from "./orchestrator.js";
import { getCollection } from "./rag/chroma.js";
import { createConfirmationGate } from "./safety/confirm.js";
import type { TurnEvent } from "./schemas.js";

const SERVERS: { id: ServerId; agent: "email" | "calendar"; label: string }[] =
  [
    { id: "gmail", agent: "email", label: "Gmail" },
    { id: "calendar", agent: "calendar", label: "Google Calendar" },
  ];

const open: Workspace[] = [];

async function closeAll(): Promise<void> {
  await Promise.allSettled(open.splice(0).map((w) => w.close()));
}

process.on("SIGINT", () => {
  void closeAll().finally(() => process.exit(130));
});

// Each server connects on its own, so one failing leaves the other usable.
async function connect() {
  const connected: Partial<Record<"email" | "calendar", Workspace>> = {};
  const unavailable: Partial<Record<"email" | "calendar", string>> = {};
  const progress = spinner();

  for (const { id, agent, label } of SERVERS) {
    progress.start(`Connecting ${label}`);
    try {
      const workspace = await connectWorkspace({ servers: [id] });
      open.push(workspace);
      connected[agent] = workspace;
      progress.stop(`${label} connected`);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      unavailable[agent] =
        `${label} could not connect (try \`pnpm mcp:auth ${id}\`)`;
      progress.error(`${label} unavailable: ${stripControl(why)}`);
    }
  }
  return { ...connected, unavailable };
}

async function main(): Promise<void> {
  intro("inbox-agent");
  const info = describeProvider();
  log.info(banner(info).join("\n"));

  for (const problem of await checkServices({
    info,
    fetch,
    countNotes: async () => (await getCollection()).count(),
  })) {
    log.warn(problem);
  }

  const { email, calendar, unavailable } = await connect();
  let savedDrafts = 0;

  log.message(
    'Ask about your notes, email or calendar. Type "exit" to quit. Each request stands alone for now.',
  );

  while (true) {
    const input = await text({ message: "You" });
    if (isCancel(input)) break;
    const request = (input ?? "").trim();
    if (!request) continue;
    if (request === "exit" || request === "quit") break;

    // One gate per request, so a proposal can never carry over to the next.
    // The gate takes the workspace itself; without Gmail no draft can be
    // proposed, so it is never asked to write.
    const gate = createConfirmationGate(email as Workspace);
    const events: TurnEvent[] = [];

    try {
      const turn = await runOrchestrator(request, {
        runners: createAgentRunners({
          gmail: email,
          calendar,
          gate,
          unavailable,
        }),
        askUser: async (question) => {
          const answer = await text({ message: stripControl(question) });
          return isCancel(answer) ? "the user declined to answer" : answer;
        },
        onEvent: (event) => {
          events.push(event);
          const line = displayLine(event);
          if (line !== undefined) log.message(line, { spacing: 0 });
        },
      });
      log.success(stripControl(turn.answer));
    } catch (e) {
      log.error(stripControl(e instanceof Error ? e.message : String(e)));
    }

    log.message(usageLines(events).join("\n"));

    const outcomes = await confirmPending(
      gate,
      {
        show: ({ title, preview, warnings }) => {
          note(preview, title, { format: (line) => line });
          for (const warning of warnings) log.warn(warning);
        },
        ask: (question) => text({ message: question }),
        report: (message) => log.info(message),
      },
      { request, savedDrafts },
    );
    savedDrafts += outcomes.filter((o) => o.status === "executed").length;
  }

  outro("Bye");
}

try {
  await main();
} finally {
  await closeAll();
}
