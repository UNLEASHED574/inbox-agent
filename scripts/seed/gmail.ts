// Fills a TEST Gmail account with the fictional inbox in scripts/seed/emails.json.
//   pnpm seed:gmail [--dry-run]
//
// Messages are placed with Gmail's messages.insert, so nothing is ever sent. Dates are
// shifted so the newest message lands on yesterday (see ./time.ts); --dry-run prints
// them and stops before sign-in. Running twice inserts duplicates: delete the old
// messages in Gmail first, then check with `pnpm seed:verify`.
//
// Sign-in: this needs the gmail.insert scope, which the app itself never asks for, so
// the script runs its own OAuth flow and keeps the token in memory only. Don't use
// "Remove access" in your Google account afterwards: the MCP servers share this OAuth
// client and would lose their access too.
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import { google } from "googleapis";
import type { OAuth2Client } from "google-auth-library";

import { rebaseEmailDates, zonedWallClock } from "./time.js";

const SCOPES = ["https://www.googleapis.com/auth/gmail.insert"];
const EMAILS_PATH = path.join(import.meta.dirname, "emails.json");

type SeedEmail = {
  threadKey: string;
  from: string;
  fromName: string;
  to: string;
  subject: string;
  date: string;
  body: string;
  unread?: boolean;
};

function expandHome(raw: string): string {
  if (raw === "~") return homedir();
  if (raw.startsWith("~/")) return path.join(homedir(), raw.slice(2));
  return raw;
}

function requireEnv(key: string): string {
  const value = process.env[key];
  if (!value)
    throw new Error(`scripts/seed/gmail: ${key} is not set — see .env.example`);
  return value;
}

async function loadOAuthClientConfig(): Promise<{
  client_id: string;
  client_secret: string;
}> {
  const clientPath = expandHome(requireEnv("GOOGLE_OAUTH_CLIENT_PATH"));
  const raw = JSON.parse(await readFile(clientPath, "utf8"));
  const cfg = raw.installed ?? raw.web;
  if (!cfg?.client_id || !cfg?.client_secret) {
    throw new Error(
      `scripts/seed/gmail: ${clientPath} doesn't look like a Desktop OAuth client (no installed.client_id/client_secret)`,
    );
  }
  return cfg;
}

// Loopback OAuth (RFC 8252): listen on a random local port, open Google's consent
// page, and exchange the returned code for a token that is never written to disk.
async function authorize(): Promise<OAuth2Client> {
  const { client_id, client_secret } = await loadOAuthClientConfig();

  return new Promise((resolve, reject) => {
    // Set once listen() knows the port, which the redirect URI needs. The request
    // handler below only runs after that.
    let client: OAuth2Client;
    let handled = false;

    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const code = url.searchParams.get("code");
      const error = url.searchParams.get("error");

      // Browsers follow the redirect with a /favicon.ico request on the same
      // connection; only a request carrying code or error is the callback.
      if (handled || (!code && !error)) {
        res.statusCode = 404;
        res.end();
        return;
      }
      handled = true;
      res.end(
        code
          ? "Authorized — you can close this tab."
          : `Authorization failed: ${error}. See the terminal.`,
      );
      server.close();

      if (!code) {
        const detail = url.searchParams.get("error_description");
        reject(
          new Error(
            `scripts/seed/gmail: Google refused the authorization (${error}${detail ? `: ${detail}` : ""})`,
          ),
        );
        return;
      }
      client
        .getToken(code)
        .then(({ tokens }) => {
          client.setCredentials(tokens);
          resolve(client);
        })
        .catch(reject);
    });

    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address !== "object" || address === null) {
        reject(
          new Error(
            "scripts/seed/gmail: could not determine the loopback port",
          ),
        );
        return;
      }
      const redirectUri = `http://127.0.0.1:${address.port}`;
      client = new google.auth.OAuth2(client_id, client_secret, redirectUri);
      const authUrl = client.generateAuthUrl({
        access_type: "offline",
        scope: SCOPES,
        prompt: "consent",
      });
      console.log("\nOpen this URL and sign in as the TEST account:\n");
      console.log(authUrl, "\n");
    });
  });
}

function b64urlEncode(input: string): string {
  return Buffer.from(input, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

// Builds the raw message. Gmail has no call for setting a thread on insert: it groups
// messages by Subject, Message-ID and References, so each threadKey gets a chain.
function buildRawMessage(
  email: SeedEmail,
  selfAddress: string,
  messageIdByThread: Map<string, string[]>,
): string {
  const to = email.to === "$SELF" ? selfAddress : email.to;
  const messageId = `<${randomUUID()}@lantern.example>`;
  const priorIds = messageIdByThread.get(email.threadKey) ?? [];
  messageIdByThread.set(email.threadKey, [...priorIds, messageId]);

  const headers = [
    `From: ${email.fromName} <${email.from}>`,
    `To: ${to}`,
    `Subject: ${email.subject}`,
    `Date: ${new Date(email.date).toUTCString()}`,
    `Message-ID: ${messageId}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
  ];
  if (priorIds.length > 0) {
    headers.push(`In-Reply-To: ${priorIds.at(-1)}`);
    headers.push(`References: ${priorIds.join(" ")}`);
  }

  return `${headers.join("\r\n")}\r\n\r\n${email.body}\r\n`;
}

async function main(): Promise<void> {
  const tz = process.env.TZ ?? "America/Chicago";
  const original: SeedEmail[] = JSON.parse(await readFile(EMAILS_PATH, "utf8"));
  const emails = rebaseEmailDates(original, new Date(), tz);

  if (process.argv.includes("--dry-run")) {
    const stamp = (e: SeedEmail) => {
      const w = zonedWallClock(new Date(e.date), tz);
      return `${w.year}-${String(w.month).padStart(2, "0")}-${String(w.day).padStart(2, "0")} ${String(w.hour).padStart(2, "0")}:${String(w.minute).padStart(2, "0")}`;
    };
    const sorted = [...emails].sort((a, b) => a.date.localeCompare(b.date));
    console.log(
      `scripts/seed/gmail: dry run (TZ=${tz}) — ${emails.length} messages, ${stamp(sorted[0])} -> ${stamp(sorted.at(-1)!)}`,
    );
    console.log("  unread:");
    for (const e of sorted.filter((m) => m.unread))
      console.log(`    ${stamp(e)}  ${e.subject}`);
    return;
  }

  console.log(
    `scripts/seed/gmail: inserting ${emails.length} messages into the TEST account's mailbox (no sending — messages.insert only)`,
  );

  const auth = await authorize();
  const gmail = google.gmail({ version: "v1", auth });

  // The test account's address comes from .env: looking it up (users.getProfile)
  // would need a broader scope than gmail.insert.
  const selfAddress = requireEnv("SEED_SELF_EMAIL");
  console.log(
    `scripts/seed/gmail: seeding as ${selfAddress} — double-check this is the TEST account before continuing`,
  );

  const messageIdByThread = new Map<string, string[]>();
  let inserted = 0;
  for (const email of emails) {
    const raw = b64urlEncode(
      buildRawMessage(email, selfAddress, messageIdByThread),
    );
    const labelIds = ["INBOX", ...(email.unread ? ["UNREAD"] : [])];
    await gmail.users.messages.insert({
      userId: "me",
      internalDateSource: "dateHeader",
      requestBody: { raw, labelIds },
    });
    inserted += 1;
    process.stdout.write(`\r  ${inserted}/${emails.length}`);
  }
  console.log(`\nscripts/seed/gmail: done — ${inserted} messages inserted.`);

  // Google lists access per app, and this script shares its OAuth client with
  // both MCP servers, so "Remove access" there would revoke their grants too.
  console.log(
    "\nNothing to clean up: the gmail.insert token lived in memory only and is gone.",
  );
  console.log(
    "Do NOT remove this app at https://myaccount.google.com/permissions — that also revokes the MCP servers' access (re-run pnpm mcp:auth gmail and calendar if you did).",
  );
}

main().catch((e) => {
  console.error("\nFAILED:", e instanceof Error ? e.message : e);
  process.exit(1);
});
