// Starts the Gmail and Calendar MCP servers as child processes, talks to them over
// stdio, and exposes only the allowlisted tools. callTool() is for reads;
// callWriteTool() is the single write path, used by the confirmation gate.

import { homedir } from "node:os";
import path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  CallToolResultSchema,
  type CompatibilityCallToolResult,
} from "@modelcontextprotocol/sdk/types.js";

export type ServerId = "gmail" | "calendar";

export type ServerSpec = {
  id: ServerId;
  command: string;
  args: string[];
  env: Record<string, string>;
  allowedTools: readonly string[];
  // The subset of allowedTools that writes something. They are optional at
  // connect time (a grant without the matching scope simply doesn't advertise
  // them) and callable only through Workspace.callWriteTool().
  writeTools: readonly string[];
};

export type McpToolInfo = {
  server: ServerId;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export type McpCallResult = {
  text: string;
  isError: boolean;
};

export type WorkspaceEvent =
  | { type: "stderr"; server: ServerId; line: string }
  | { type: "exit"; server: ServerId; reason: string };

// Everything this app is allowed to call. It is a second gate, on top of whatever each
// server already hides by scope. Google has no scope that allows drafts without also
// allowing sending (gmail.compose covers both), so "we never hold gmail.send" does not
// by itself rule out sending. This allowlist does.
export const GMAIL_READ_TOOLS = ["search_emails", "read_email"] as const;

// The one tool that writes anything to Gmail: it saves a draft, it does not
// send. update_draft, send_draft, send_email and reply_all are deliberately
// absent. Reached only through callWriteTool().
export const GMAIL_WRITE_TOOLS = ["draft_email"] as const;

export const GMAIL_ALLOWED_TOOLS = [
  ...GMAIL_READ_TOOLS,
  ...GMAIL_WRITE_TOOLS,
] as const;

// google-calendar-mcp always asks for the full `calendar` scope, so this list, not the
// OAuth grant, is what keeps the create, update and delete tools out. The calendar
// agent only proposes events; nothing here can create one.
export const CALENDAR_ALLOWED_TOOLS = [
  "list-events",
  "list-calendars",
  "get-freebusy",
] as const;

const FORBIDDEN_TOOL_PATTERN =
  /send|forward|reply|delete|trash|spam|modify|filter|label|create|update|download|account|insert|import|patch|move/i;

for (const name of [...GMAIL_ALLOWED_TOOLS, ...CALENDAR_ALLOWED_TOOLS]) {
  if (FORBIDDEN_TOOL_PATTERN.test(name)) {
    throw new Error(
      `workspace: "${name}" is allowlisted but matches the forbidden-tool pattern — this is a bug, not a config error`,
    );
  }
}

const DEFAULT_CONNECT_TIMEOUT_MS = 20_000;
const DEFAULT_CALL_TIMEOUT_MS = 30_000;
const STDERR_RING_SIZE = 20;

function expandHome(raw: string): string {
  if (raw === "~") return homedir();
  if (raw.startsWith("~/")) return path.join(homedir(), raw.slice(2));
  return raw;
}

// Refuses a secret path that resolves inside the repo, so a credential can't be
// committed by accident. .gitignore is only the second line of defense.
function resolveSecretPath(
  raw: string,
  label: string,
  repoRoot: string,
): string {
  const resolved = path.resolve(expandHome(raw));
  const rel = path.relative(repoRoot, resolved);
  const insideRepo =
    rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  if (insideRepo) {
    throw new Error(
      `workspace: ${label} ("${raw}") resolves inside the repo (${repoRoot}) — secrets must live outside the working tree, e.g. ~/.config/inbox-agent/. See .env.example.`,
    );
  }
  return resolved;
}

function requireEnv(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  if (!value) {
    throw new Error(`workspace: ${key} is not set — see .env.example`);
  }
  return value;
}

// Pure and side-effect-free so tests can call it directly. The child env is
// built explicitly from the SDK's safe default subset (HOME, PATH, USER, …)
// plus only the two or three variables each server actually needs — GROQ_API_KEY
// and everything else in our own .env never reaches third-party code.
export function buildServerSpecs(
  env: NodeJS.ProcessEnv = process.env,
  repoRoot: string = process.cwd(),
): ServerSpec[] {
  const oauthClient = resolveSecretPath(
    requireEnv(env, "GOOGLE_OAUTH_CLIENT_PATH"),
    "GOOGLE_OAUTH_CLIENT_PATH",
    repoRoot,
  );
  const gmailToken = resolveSecretPath(
    requireEnv(env, "GMAIL_TOKEN_PATH"),
    "GMAIL_TOKEN_PATH",
    repoRoot,
  );
  const calendarToken = resolveSecretPath(
    requireEnv(env, "CALENDAR_TOKEN_PATH"),
    "CALENDAR_TOKEN_PATH",
    repoRoot,
  );
  const base = getDefaultEnvironment();

  return [
    {
      id: "gmail",
      command: "npx",
      args: ["--no", "gmail-mcp"],
      env: {
        ...base,
        GMAIL_OAUTH_PATH: oauthClient,
        GMAIL_CREDENTIALS_PATH: gmailToken,
      },
      allowedTools: GMAIL_ALLOWED_TOOLS,
      writeTools: GMAIL_WRITE_TOOLS,
    },
    {
      id: "calendar",
      command: "npx",
      args: [
        "--no",
        "google-calendar-mcp",
        "start",
        "--enable-tools",
        CALENDAR_ALLOWED_TOOLS.join(","),
      ],
      env: {
        ...base,
        GOOGLE_OAUTH_CREDENTIALS: oauthClient,
        GOOGLE_CALENDAR_MCP_TOKEN_PATH: calendarToken,
      },
      allowedTools: CALENDAR_ALLOWED_TOOLS,
      writeTools: [],
    },
  ];
}

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

type ConnectedServer = {
  spec: ServerSpec;
  client: Client;
  transport: Transport;
  stderrRing: string[];
  readonly alive: boolean;
  markClosing(): void;
};

function defaultTransportFactory(spec: ServerSpec): Transport {
  return new StdioClientTransport({
    command: spec.command,
    args: spec.args,
    env: spec.env,
    stderr: "pipe",
  });
}

async function connectOne(
  spec: ServerSpec,
  opts: {
    onEvent?: (event: WorkspaceEvent) => void;
    transportFactory: (spec: ServerSpec) => Transport;
    connectTimeoutMs: number;
  },
): Promise<ConnectedServer> {
  const transport = opts.transportFactory(spec);
  const stderrRing: string[] = [];
  const state = { alive: true, intentionalClose: false };

  // Only the real StdioClientTransport exposes .stderr (piped above); the
  // in-memory transport used by tests doesn't, and that's fine — there's no
  // child process to log from.
  const stderrStream = (
    transport as unknown as { stderr?: NodeJS.ReadableStream | null }
  ).stderr;
  if (stderrStream) {
    stderrStream.setEncoding?.("utf8");
    stderrStream.on("data", (chunk: string) => {
      for (const line of chunk.split("\n")) {
        if (!line) continue;
        stderrRing.push(line);
        if (stderrRing.length > STDERR_RING_SIZE) stderrRing.shift();
        opts.onEvent?.({ type: "stderr", server: spec.id, line });
      }
    });
  }

  // Chain rather than overwrite: transportFactory is a pluggable injection
  // point (the tests hand in an InMemoryTransport that already carries its
  // own onclose), and client.connect() below does the same chaining trick
  // for its own internal bookkeeping — overwriting here would silently drop
  // whatever the transport's creator already attached.
  const previousOnClose = transport.onclose;
  transport.onclose = () => {
    previousOnClose?.();
    state.alive = false;
    if (!state.intentionalClose) {
      opts.onEvent?.({
        type: "exit",
        server: spec.id,
        reason:
          "the server process exited or the connection closed unexpectedly",
      });
    }
  };
  const previousOnError = transport.onerror;
  transport.onerror = (err) => {
    previousOnError?.(err);
    opts.onEvent?.({
      type: "stderr",
      server: spec.id,
      line: `[transport error] ${errMessage(err)}`,
    });
  };

  const client = new Client(
    { name: "inbox-agent", version: "0.1.0" },
    { capabilities: {} },
  );

  try {
    await withTimeout(
      client.connect(transport),
      opts.connectTimeoutMs,
      `${spec.id} MCP server did not complete the initialize handshake within ${opts.connectTimeoutMs}ms`,
    );
  } catch (e) {
    await transport.close().catch(() => {});
    const tail = stderrRing.length
      ? `\nstderr tail:\n${stderrRing.join("\n")}`
      : "";
    throw new Error(
      `${spec.id} MCP server failed to start: ${errMessage(e)}${tail}\nIf this looks like an auth problem, run: pnpm mcp:auth ${spec.id}`,
    );
  }

  return {
    spec,
    client,
    transport,
    stderrRing,
    get alive() {
      return state.alive;
    },
    markClosing() {
      state.intentionalClose = true;
    },
  };
}

async function closeAll(connected: ConnectedServer[]): Promise<void> {
  await Promise.all(
    connected.map((c) => {
      c.markClosing();
      return c.client.close().catch(() => {});
    }),
  );
}

async function listAllForServer(
  server: ConnectedServer,
  timeoutMs: number,
): Promise<McpToolInfo[]> {
  const out: McpToolInfo[] = [];
  let cursor: string | undefined;
  do {
    const page = await server.client.listTools(
      cursor ? { cursor } : undefined,
      { timeout: timeoutMs },
    );
    for (const t of page.tools) {
      out.push({
        server: server.spec.id,
        name: t.name,
        description: t.description ?? "",
        inputSchema: (t.inputSchema ?? {}) as Record<string, unknown>,
      });
    }
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

// The SDK types this result loosely, even with CallToolResultSchema passed, and an
// old server could return no `content` at all, so each field is checked here.
function normalizeResult(result: CompatibilityCallToolResult): McpCallResult {
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) {
    return {
      text: `[legacy tool result with no content array: ${JSON.stringify((result as { toolResult?: unknown }).toolResult)}]`,
      isError: true,
    };
  }
  const parts: string[] = [];
  for (const item of content as Array<{ type?: unknown; text?: unknown }>) {
    if (item.type === "text" && typeof item.text === "string") {
      parts.push(item.text);
    } else {
      parts.push(`[non-text content omitted: ${String(item.type)}]`);
    }
  }
  return {
    text: parts.join("\n"),
    isError: (result as { isError?: unknown }).isError === true,
  };
}

export type ServerInfo = {
  id: ServerId;
  name?: string;
  version?: string;
  pid: number | null;
};

export type Workspace = {
  // Allowlisted tools only — what an agent is actually permitted to see.
  listTools(): Promise<McpToolInfo[]>;
  // The raw, unfiltered list each server advertises. Diagnostic only — never
  // hand this to an agent or the model; it's for the smoke test's allowlist
  // diff and for catching drift after a package upgrade.
  listAllTools(): Promise<McpToolInfo[]>;
  // Read-only tools. Refuses any write tool, even an allowlisted one.
  callTool(name: string, args: Record<string, unknown>): Promise<McpCallResult>;
  // The only path to a write tool (today: draft_email). Called by the
  // confirmation gate after an explicit user approval, and nowhere else.
  callWriteTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<McpCallResult>;
  // Diagnostic only, for the smoke test and troubleshooting — the
  // implementation/version each server reported at handshake, and the child
  // pid where the transport exposes one (real StdioClientTransport does; the
  // in-memory transport used by tests doesn't, and that's fine).
  serverInfo(): ServerInfo[];
  close(): Promise<void>;
};

export type ConnectWorkspaceOptions = {
  servers?: ServerId[];
  onEvent?: (event: WorkspaceEvent) => void;
  transportFactory?: (spec: ServerSpec) => Transport;
  connectTimeoutMs?: number;
  callTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  repoRoot?: string;
};

export async function connectWorkspace(
  opts: ConnectWorkspaceOptions = {},
): Promise<Workspace> {
  const allSpecs = buildServerSpecs(opts.env, opts.repoRoot);
  const specs = opts.servers
    ? allSpecs.filter((s) => opts.servers!.includes(s.id))
    : allSpecs;
  const transportFactory = opts.transportFactory ?? defaultTransportFactory;
  const connectTimeoutMs = opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const callTimeoutMs = opts.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;

  const connected: ConnectedServer[] = [];
  try {
    for (const spec of specs) {
      connected.push(
        await connectOne(spec, {
          onEvent: opts.onEvent,
          transportFactory,
          connectTimeoutMs,
        }),
      );
    }
  } catch (e) {
    await closeAll(connected);
    throw e;
  }

  const toolIndex = new Map<
    string,
    { server: ConnectedServer; info: McpToolInfo }
  >();

  try {
    for (const server of connected) {
      const raw = await listAllForServer(server, callTimeoutMs);
      for (const info of raw) {
        const existing = toolIndex.get(info.name);
        if (existing) {
          throw new Error(
            `workspace: tool "${info.name}" is advertised by both ${existing.server.spec.id} and ${server.spec.id} — routing would be ambiguous`,
          );
        }
        toolIndex.set(info.name, { server, info });
      }
      for (const name of server.spec.allowedTools) {
        if (server.spec.writeTools.includes(name)) continue;
        if (!raw.some((t) => t.name === name)) {
          throw new Error(
            `workspace: expected tool "${name}" was not advertised by the ${server.spec.id} MCP server — the installed package may have changed underneath us. Run smoketest/try-workspace.ts to see the live tool list.`,
          );
        }
      }
    }
  } catch (e) {
    await closeAll(connected);
    throw e;
  }

  async function invoke(
    server: ConnectedServer,
    name: string,
    args: Record<string, unknown>,
  ): Promise<McpCallResult> {
    if (!server.alive) {
      throw new Error(
        `workspace: ${server.spec.id} MCP server is not running — it exited earlier in this session`,
      );
    }
    // CallToolResultSchema, not the default CompatibilityCallToolResultSchema:
    // the compatibility union also accepts a pre-2025 { toolResult } shape
    // with no `content`, which normalizeResult below can't handle. Forcing
    // the modern schema means the SDK itself rejects a server that only
    // speaks the legacy shape, rather than us normalizing it silently.
    const result = await server.client.callTool(
      { name, arguments: args },
      CallToolResultSchema,
      { timeout: callTimeoutMs },
    );
    return normalizeResult(result);
  }

  return {
    async listTools() {
      return [...toolIndex.values()]
        .filter(({ server, info }) =>
          server.spec.allowedTools.includes(info.name),
        )
        .map(({ info }) => info);
    },
    async listAllTools() {
      return [...toolIndex.values()].map(({ info }) => info);
    },
    serverInfo() {
      return connected.map((server) => {
        const impl = server.client.getServerVersion();
        const pid =
          (server.transport as unknown as { pid?: number | null }).pid ?? null;
        return {
          id: server.spec.id,
          name: impl?.name,
          version: impl?.version,
          pid,
        };
      });
    },
    async callTool(name, args) {
      const entry = toolIndex.get(name);
      if (!entry || !entry.server.spec.allowedTools.includes(name)) {
        throw new Error(
          `workspace: "${name}" is not an allowlisted tool — refusing to call it`,
        );
      }
      if (entry.server.spec.writeTools.includes(name)) {
        throw new Error(
          `workspace: "${name}" is a write tool — it can only run through the confirmation gate`,
        );
      }
      return invoke(entry.server, name, args);
    },
    async callWriteTool(name, args) {
      const spec = connected
        .map((c) => c.spec)
        .find((sp) => sp.writeTools.includes(name));
      if (!spec) {
        throw new Error(
          `workspace: "${name}" is not an allowlisted write tool — refusing to call it`,
        );
      }
      const entry = toolIndex.get(name);
      if (!entry) {
        throw new Error(
          `workspace: write tool "${name}" is not available — the ${spec.id} server did not advertise it (the grant probably lacks gmail.compose; re-run pnpm mcp:auth ${spec.id})`,
        );
      }
      return invoke(entry.server, name, args);
    },
    async close() {
      await closeAll(connected);
    },
  };
}
