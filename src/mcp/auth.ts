// Google sign-in for one MCP server: `pnpm mcp:auth gmail` or `pnpm mcp:auth calendar`.
// It runs that server's own `auth` command, which opens the browser for consent and
// writes the server's token file outside the repo. The Google Cloud app is in Testing
// status, where refresh tokens expire after 7 days, so run it again when calls start
// failing.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";

import { buildServerSpecs, type ServerId } from "./workspace.js";
import { GMAIL_REQUIRED_SCOPES, checkGmailTokenScopes } from "./scopes.js";

function authArgs(id: ServerId): string[] {
  if (id === "gmail") {
    return [
      "--no",
      "gmail-mcp",
      "auth",
      `--scopes=${GMAIL_REQUIRED_SCOPES.join(",")}`,
    ];
  }
  // google-calendar-mcp's auth command always requests the full `calendar`
  // scope — it isn't configurable (confirmed by reading the package).
  return ["--no", "google-calendar-mcp", "auth"];
}

function mtimeMs(file: string | undefined): number | null {
  return file && existsSync(file) ? statSync(file).mtimeMs : null;
}

function main(): void {
  const id = process.argv[2];
  if (id !== "gmail" && id !== "calendar") {
    console.error("usage: pnpm mcp:auth <gmail|calendar>");
    process.exit(1);
  }

  const spec = buildServerSpecs().find((s) => s.id === id);
  if (!spec) {
    console.error(`workspace: no server spec for "${id}"`);
    process.exit(1);
  }

  const tokenPath =
    id === "gmail"
      ? spec.env.GMAIL_CREDENTIALS_PATH
      : spec.env.GOOGLE_CALENDAR_MCP_TOKEN_PATH;
  const before = mtimeMs(tokenPath);

  const result = spawnSync(spec.command, authArgs(id), {
    env: spec.env,
    stdio: "inherit",
  });
  if (result.error) {
    console.error(
      `mcp:auth: failed to run ${spec.command}: ${result.error.message}`,
    );
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);

  // The calendar server reports "Authentication successful" without any
  // consent when a token file already exists, even a revoked one. A token
  // file that was not rewritten means no new grant happened.
  if (before !== null && mtimeMs(tokenPath) === before) {
    console.warn(
      `\nmcp:auth: WARNING — ${tokenPath} was not rewritten, so no new consent happened and the old tokens were reused. ` +
        `If they are revoked or expired, delete that file and run this again.`,
    );
    if (id === "calendar") process.exit(2);
  }

  if (id === "gmail" && tokenPath) {
    let check: ReturnType<typeof checkGmailTokenScopes>;
    try {
      check = checkGmailTokenScopes(
        JSON.parse(readFileSync(tokenPath, "utf8")),
      );
    } catch (e) {
      check = {
        ok: false,
        message: `could not read ${tokenPath}: ${e instanceof Error ? e.message : String(e)}`,
      };
    }
    console.log(
      `\nmcp:auth: scope check — ${check.ok ? "OK" : "FAIL"}: ${check.message}`,
    );
    if (!check.ok) process.exit(2);
  }
  process.exit(0);
}

main();
