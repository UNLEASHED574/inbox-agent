import { describe, expect, it, vi } from "vitest";

import {
  banner,
  checkServices,
  confirmPending,
  displayLine,
  hasHiddenCharacters,
  stripControl,
  toDecision,
  usageLines,
  type ConfirmIO,
} from "../src/cli-helpers.js";
import { describeProvider } from "../src/llm.js";
import { createConfirmationGate } from "../src/safety/confirm.js";
import type { TurnEvent } from "../src/schemas.js";

const ESC = "\u001b";
const RLO = "\u202e";

const draft = {
  to: ["sarah.chen@lantern.example"],
  subject: "Re: v2 spec review",
  body: "Monday 10:30 works.",
  threadId: "t1",
  inReplyTo: "<m1@lantern.example>",
};

const event = {
  summary: "v2 spec review",
  start: "2026-12-21T10:30:00-06:00",
  end: "2026-12-21T11:30:00-06:00",
};

function setup(result = { text: "Email draft created: r-1", isError: false }) {
  const writes: { name: string; args: Record<string, unknown> }[] = [];
  const gate = createConfirmationGate({
    callWriteTool: async (name, args) => {
      writes.push({ name, args });
      return result;
    },
  });
  return { gate, writes };
}

function io(...answers: unknown[]) {
  const shown: Parameters<ConfirmIO["show"]>[0][] = [];
  const reports: string[] = [];
  const ask = vi.fn(async () => answers.shift());
  return {
    shown,
    reports,
    ask,
    io: {
      show: (view) => shown.push(view),
      ask,
      report: (message) => reports.push(message),
    } satisfies ConfirmIO,
  };
}

const context = { request: "Reply to Sarah", savedDrafts: 0 };

describe("toDecision", () => {
  it.each(["yes", " yes ", "yes\n"])("approves %j", (answer) => {
    expect(toDecision(answer)).toBe("yes");
  });

  it.each([
    "Yes",
    "YES",
    "y",
    "yes please",
    "no",
    "",
    "   ",
    undefined,
    null,
    true,
    Symbol("cancel"),
  ])("treats %s as no", (answer) => {
    expect(toDecision(answer)).toBe("no");
  });
});

describe("stripControl", () => {
  it("removes escape sequences, carriage returns, C1 and bidi overrides", () => {
    const hostile = `a${ESC}[2Jb\rc\u009bd${RLO}e\u2066f\u007fg`;

    expect(stripControl(hostile)).toBe("a[2Jbcdefg");
    expect(hasHiddenCharacters(hostile)).toBe(true);
  });

  it("keeps newlines, tabs and ordinary non-ASCII text", () => {
    const text = "line one\n\ttwo — é 👩‍💻\r\nthree";

    expect(stripControl(text)).toBe("line one\n\ttwo — é 👩‍💻\nthree");
    expect(hasHiddenCharacters(text)).toBe(false);
  });
});

describe("confirmPending", () => {
  it("saves a draft on yes, with exactly the proposed fields", async () => {
    const { gate, writes } = setup();
    gate.proposeDraft(draft);
    const ui = io("yes");

    const outcomes = await confirmPending(gate, ui.io, context);

    expect(writes).toEqual([{ name: "draft_email", args: draft }]);
    expect(outcomes).toMatchObject([
      { kind: "gmail_draft", status: "executed" },
    ]);
    expect(ui.reports).toEqual(["Email draft created: r-1"]);
    expect(gate.pending()).toEqual([]);
  });

  it.each(["Yes", "y", "", undefined, Symbol("cancel")])(
    "writes nothing when the answer is %s",
    async (answer) => {
      const { gate, writes } = setup();
      gate.proposeDraft(draft);

      const outcomes = await confirmPending(gate, io(answer).io, context);

      expect(writes).toEqual([]);
      expect(outcomes).toMatchObject([{ status: "rejected" }]);
      expect(gate.pending()).toEqual([]);
    },
  );

  it("never asks about or creates an event, even with a yes waiting", async () => {
    const { gate, writes } = setup();
    gate.proposeEvent(event);
    const ui = io("yes");

    const outcomes = await confirmPending(gate, ui.io, context);

    expect(ui.ask).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
    expect(outcomes).toMatchObject([
      { kind: "calendar_event", status: "rejected" },
    ]);
    expect(ui.reports[0]).toMatch(/can't be created yet/);
  });

  it("shows the gate's own preview", async () => {
    const { gate } = setup();
    const proposal = gate.proposeDraft(draft);
    const ui = io("no");

    await confirmPending(gate, ui.io, context);

    expect(ui.shown[0]?.preview).toBe(proposal.preview);
  });

  it("asks about each proposal and warns before a second draft", async () => {
    const { gate, writes } = setup();
    gate.proposeDraft(draft);
    gate.proposeDraft({ ...draft, to: ["dev.patel@lantern.example"] });
    const ui = io("yes", "no");

    const outcomes = await confirmPending(gate, ui.io, context);

    expect(outcomes.map((o) => o.status)).toEqual(["executed", "rejected"]);
    expect(writes).toHaveLength(1);
    expect(ui.shown[0]?.warnings.join()).not.toMatch(/already saved/);
    expect(ui.shown[1]?.warnings.join()).toMatch(/already saved/);
  });

  it("warns when an earlier turn already saved a draft", async () => {
    const { gate } = setup();
    gate.proposeDraft(draft);
    const ui = io("no");

    await confirmPending(gate, ui.io, { ...context, savedDrafts: 1 });

    expect(ui.shown[0]?.warnings.join()).toMatch(/already saved/);
  });

  it("flags a recipient that is not in the request", async () => {
    const { gate } = setup();
    gate.proposeDraft(draft);
    const ui = io("no");

    await confirmPending(gate, ui.io, context);

    expect(ui.shown[0]?.warnings).toEqual([
      expect.stringContaining("sarah.chen@lantern.example"),
    ]);
  });

  it("does not flag an address the user typed", async () => {
    const { gate } = setup();
    gate.proposeDraft(draft);
    const ui = io("no");

    await confirmPending(gate, ui.io, {
      ...context,
      request: "Write to Sarah.Chen@lantern.example",
    });

    expect(ui.shown[0]?.warnings).toEqual([]);
  });

  it("strips hidden characters from what is shown and says they were there", async () => {
    const { gate } = setup();
    gate.proposeDraft({ ...draft, body: `Fine.${ESC}[8m hidden ${RLO}` });
    const ui = io("no");

    await confirmPending(gate, ui.io, context);

    expect(ui.shown[0]?.preview).not.toContain(ESC);
    expect(ui.shown[0]?.preview).not.toContain(RLO);
    expect(ui.shown[0]?.warnings.join()).toMatch(/hidden control characters/);
  });

  it("leaves nothing pending and writes nothing if asking fails", async () => {
    const { gate, writes } = setup();
    gate.proposeDraft(draft);
    gate.proposeDraft(draft);
    const ui = io();
    ui.ask.mockRejectedValueOnce(new Error("terminal closed"));

    await expect(confirmPending(gate, ui.io, context)).rejects.toThrow(
      "terminal closed",
    );

    expect(writes).toEqual([]);
    expect(gate.pending()).toEqual([]);
  });

  it("reports a failed save", async () => {
    const { gate } = setup({ text: "invalid_grant", isError: true });
    gate.proposeDraft(draft);
    const ui = io("yes");

    const outcomes = await confirmPending(gate, ui.io, context);

    expect(outcomes).toMatchObject([{ status: "failed" }]);
    expect(ui.reports).toEqual(["Saving failed: invalid_grant"]);
  });
});

describe("displayLine", () => {
  const from = (
    agent: "orchestrator" | "email",
    e: Extract<TurnEvent, { type: "agent_event" }>["event"],
  ): TurnEvent => ({ type: "agent_event", agent, event: e });

  it("shows the task, then how the agent ended", () => {
    expect(
      displayLine({
        type: "agent_start",
        agent: "email",
        spanId: "s",
        task: "Find Sarah's\nthread",
      }),
    ).toBe("email: Find Sarah's thread");
    expect(
      displayLine({
        type: "agent_end",
        agent: "email",
        spanId: "s",
        latencyMs: 2345,
        result: {
          summary: "\nFound one thread.\nMore detail.",
          details: "",
          actionsTaken: [],
        },
      }),
    ).toBe("  email done (2.3s): Found one thread.");
    expect(
      displayLine({
        type: "agent_end",
        agent: "email",
        spanId: "s",
        latencyMs: 100,
        error: "boom",
      }),
    ).toBe("  email failed (0.1s): boom");
  });

  it("nests an agent's tool calls and shows errors, without escape sequences", () => {
    expect(
      displayLine(
        from("email", {
          type: "tool_call",
          id: "1",
          name: "search_emails",
          args: { from: "sarah" },
        }),
      ),
    ).toBe('    search_emails({"from":"sarah"})');
    expect(
      displayLine(
        from("email", {
          type: "error",
          stage: "execution",
          message: `bad${ESC}[2J`,
        }),
      ),
    ).toBe("  email execution error: bad[2J");
  });

  it("stays quiet about tool results and the orchestrator's own calls", () => {
    expect(
      displayLine(
        from("email", {
          type: "tool_result",
          id: "1",
          name: "read_email",
          result: "secret body",
        }),
      ),
    ).toBeUndefined();
    expect(
      displayLine(
        from("orchestrator", {
          type: "tool_call",
          id: "1",
          name: "email_agent",
          args: {},
        }),
      ),
    ).toBeUndefined();
  });
});

describe("usageLines", () => {
  it("totals each agent and the turn", () => {
    const result = (agent: "orchestrator" | "email"): TurnEvent => ({
      type: "agent_event",
      agent,
      event: {
        type: "model_result",
        model: "m",
        latencyMs: 1000,
        usage: { model: "m", promptTokens: 10, completionTokens: 2 },
      },
    });

    expect(usageLines([result("orchestrator"), result("email")])).toEqual([
      "orchestrator: 1 call, 10 in, 2 out, 1.0s",
      "email: 1 call, 10 in, 2 out, 1.0s",
      "turn: 2 calls, 20 in, 4 out, 2.0s",
    ]);
  });
});

describe("describeProvider and banner", () => {
  it("is local by default, with no notice", () => {
    const info = describeProvider({});

    expect(info).toMatchObject({
      provider: "ollama",
      hosted: false,
      embedModel: "nomic-embed-text",
    });
    expect(banner(info)).toHaveLength(1);
  });

  it.each([
    [{ LLM_PROVIDER: "anthropic" }, "api.anthropic.com"],
    [{ LLM_PROVIDER: "groq" }, "api.groq.com"],
    [{ LLM_PROVIDER: "gemini" }, "generativelanguage.googleapis.com"],
    [{ OLLAMA_HOST: "http://gpu.example:11434" }, "gpu.example"],
  ])("says where prompts go for %j", (env, host) => {
    expect(banner(describeProvider(env)).join("\n")).toContain(
      `are sent to ${host}`,
    );
  });

  it("warns that Gemini's free tier may use prompts", () => {
    const lines = banner(describeProvider({ LLM_PROVIDER: "gemini" }));

    expect(lines.join("\n")).toMatch(/test data only/);
  });

  it("rejects an unknown provider", () => {
    expect(() => describeProvider({ LLM_PROVIDER: "nope" })).toThrow(/unknown/);
  });
});

describe("checkServices", () => {
  const tags = (...names: string[]) =>
    vi.fn(async () =>
      Response.json({ models: names.map((name) => ({ name })) }),
    ) as unknown as typeof fetch;

  const info = describeProvider({ OLLAMA_MODEL: "llama3.1:8b" });
  const good = tags("llama3.1:8b", "nomic-embed-text:latest");

  it("says nothing when everything is there", async () => {
    expect(
      await checkServices({ info, fetch: good, countNotes: async () => 5 }),
    ).toEqual([]);
  });

  it("reports Ollama down and Chroma down", async () => {
    const problems = await checkServices({
      info,
      fetch: vi.fn(async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch,
      countNotes: async () => {
        throw new Error("ECONNREFUSED");
      },
    });

    expect(problems).toEqual([
      expect.stringContaining("Ollama isn't answering"),
      expect.stringContaining("pnpm chroma"),
    ]);
  });

  it("names a missing model and an empty index", async () => {
    const problems = await checkServices({
      info,
      fetch: tags("llama3.1:8b"),
      countNotes: async () => 0,
    });

    expect(problems).toEqual([
      expect.stringContaining("ollama pull nomic-embed-text"),
      expect.stringContaining("pnpm ingest"),
    ]);
  });

  it("needs only the embedding model when the chat model is hosted", async () => {
    const problems = await checkServices({
      info: describeProvider({ LLM_PROVIDER: "anthropic" }),
      fetch: tags("nomic-embed-text:latest"),
      countNotes: async () => 5,
    });

    expect(problems).toEqual([]);
  });

  it("gives up on a service that never answers", async () => {
    const problems = await checkServices({
      info,
      fetch: good,
      countNotes: () => new Promise(() => {}),
      timeoutMs: 10,
    });

    expect(problems).toEqual([expect.stringContaining("Chroma")]);
  });
});
