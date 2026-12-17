// Live check of the MCP connection against the test account: connect, list the tools,
// search Gmail for "review", read one message, list this week's events, and confirm
// that sending is refused. Run after:
//   1. Google Cloud setup (see the README)
//   2. pnpm mcp:auth gmail       (grants gmail.readonly and gmail.compose)
//   3. pnpm mcp:auth calendar
//   4. the seed scripts under scripts/seed/, so there's something to find
//
//   pnpm tsx --env-file=.env smoketest/try-workspace.ts
import {
  connectWorkspace,
  GMAIL_ALLOWED_TOOLS,
  GMAIL_WRITE_TOOLS,
  CALENDAR_ALLOWED_TOOLS,
} from "../src/mcp/workspace.js";
import type { WorkspaceEvent } from "../src/mcp/workspace.js";
import { checkGmailTokenScopes } from "../src/mcp/scopes.js";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";

const TZ = process.env.TZ ?? "America/Chicago";

function onEvent(event: WorkspaceEvent) {
  if (event.type === "stderr")
    console.log(`  [${event.server} stderr] ${event.line}`);
  if (event.type === "exit")
    console.log(`  [${event.server} exit] ${event.reason}`);
}

// "This week" computed in code, in the configured TZ, following the "date
// math in code" rule — not left to the model or to the calendar server's
// own notion of "today". Only calendar-date arithmetic (day-granularity
// shifts off a UTC-noon anchor), so DST transitions inside the week can't
// perturb it; list-events wants a naked "YYYY-MM-DDTHH:MM:SS" local to the
// separate `timeZone` param, not a UTC instant.
function zonedYMD(date: Date, tz: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    weekday: weekdayMap[get("weekday")],
  };
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, "0");
}

function naiveIso(
  y: number,
  m: number,
  d: number,
  h: number,
  mi: number,
  s: number,
): string {
  return `${pad(y, 4)}-${pad(m)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(s)}`;
}

function thisWeekRange(
  tz: string,
  now: Date,
): { timeMin: string; timeMax: string } {
  const { year, month, day, weekday } = zonedYMD(now, tz);
  const anchor = Date.UTC(year, month - 1, day, 12);
  const mondayOffset = weekday === 0 ? -6 : 1 - weekday;
  const DAY_MS = 86_400_000;
  const monday = new Date(anchor + mondayOffset * DAY_MS);
  const sunday = new Date(anchor + (mondayOffset + 6) * DAY_MS);
  return {
    timeMin: naiveIso(
      monday.getUTCFullYear(),
      monday.getUTCMonth() + 1,
      monday.getUTCDate(),
      0,
      0,
      0,
    ),
    timeMax: naiveIso(
      sunday.getUTCFullYear(),
      sunday.getUTCMonth() + 1,
      sunday.getUTCDate(),
      23,
      59,
      59,
    ),
  };
}

function isAlive(pid: number | null): boolean {
  if (pid === null) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function checkGrantedScopes() {
  const raw = process.env.GMAIL_TOKEN_PATH;
  if (!raw) return;
  const file = raw.startsWith("~/") ? homedir() + raw.slice(1) : raw;
  try {
    const check = checkGmailTokenScopes(JSON.parse(readFileSync(file, "utf8")));
    console.log(
      `  ${check.ok ? "PASS" : "FAIL"}: gmail token scopes — ${check.message}`,
    );
  } catch (e) {
    console.log(
      `  FAIL: could not read gmail token scopes: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

async function main() {
  console.log(
    "=== Step 0: granted Gmail scopes (scope names only, never tokens) ===",
  );
  checkGrantedScopes();
  console.log("\n=== Step 1: connect ===");
  const ws = await connectWorkspace({ onEvent });
  for (const info of ws.serverInfo()) {
    console.log(
      `  ${info.id}: ${info.name ?? "?"}@${info.version ?? "?"} (pid ${info.pid ?? "n/a"})`,
    );
  }

  console.log("\n=== Step 2: tool discovery — allowlisted vs. raw ===");
  const allowed = await ws.listTools();
  const raw = await ws.listAllTools();
  console.log("  allowlisted:", allowed.map((t) => t.name).sort());
  console.log(
    "  raw (everything the servers advertise):",
    raw.map((t) => t.name).sort(),
  );
  const extra = raw
    .filter((t) => !allowed.some((a) => a.name === t.name))
    .map((t) => t.name);
  if (extra.length)
    console.log(
      "  advertised but NOT allowlisted (expected — this is the gate working):",
      extra,
    );
  // Every allowlisted tool should be advertised by its server. Write tools are optional:
  // without the gmail.compose grant, draft_email is not offered, which is correct.
  const expected = [...GMAIL_ALLOWED_TOOLS, ...CALENDAR_ALLOWED_TOOLS]
    .filter(
      (n) =>
        !(GMAIL_WRITE_TOOLS as readonly string[]).includes(n) ||
        raw.some((t) => t.name === n),
    )
    .sort();
  const actual = allowed.map((t) => t.name).sort();
  console.log(
    JSON.stringify(actual) === JSON.stringify(expected)
      ? "  PASS: allowlist matches exactly"
      : "  FAIL: allowlist mismatch",
  );

  console.log('\n=== Step 3: search Gmail for "review" ===');
  const search = await ws.callTool("search_emails", {
    query: "review",
    maxResults: 5,
  });
  console.log(" ", search.text);
  const idMatch = search.text.match(/^ID:\s*(\S+)/m);

  console.log("\n=== Step 4: read one email ===");
  if (idMatch) {
    const read = await ws.callTool("read_email", { messageId: idMatch[1] });
    console.log(" ", read.text.slice(0, 500));
  } else {
    console.log(
      "  SKIPPED: could not parse a message id out of step 3's result — inspect its raw text above and fix the regex",
    );
  }

  console.log("\n=== Step 5: list this week's calendar events ===");
  const { timeMin, timeMax } = thisWeekRange(TZ, new Date());
  console.log(`  TZ=${TZ} timeMin=${timeMin} timeMax=${timeMax}`);
  const events = await ws.callTool("list-events", {
    calendarId: "primary",
    timeMin,
    timeMax,
    timeZone: TZ,
  });
  console.log(" ", events.text);

  console.log("\n=== Step 7: the no-send guarantee ===");
  try {
    await ws.callTool("send_email", {
      to: "nobody@example.com",
      subject: "x",
      body: "x",
    });
    console.log("  FAIL: send_email did not throw");
  } catch (e) {
    console.log(
      `  PASS: blocked before reaching the server — ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  console.log(
    "\n=== Step 6: close, then confirm the child processes are gone ===",
  );
  const pids = ws.serverInfo().map((i) => i.pid);
  await ws.close();
  for (const pid of pids) {
    console.log(
      pid === null
        ? "  (no pid to check)"
        : isAlive(pid)
          ? `  FAIL: pid ${pid} still alive`
          : `  PASS: pid ${pid} exited`,
    );
  }
}

main().catch((e) => {
  console.error("\nFAILED:", e instanceof Error ? e.message : e);
  process.exit(1);
});
