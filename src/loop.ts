// The one agent loop, shared by the orchestrator and all three agents: ask the model,
// check each tool call's arguments with zod, run the tool, feed the result back, and
// repeat until the model answers in text or the step limit is reached. A failed tool
// call goes back to the model as an error. Progress is reported through onEvent.

import { chat } from "./llm.js";
import { MalformedToolCallError } from "./llm-errors.js";
import type { AgentEvent, Message, Tool, Usage } from "./schemas.js";

export type RunAgentOptions = {
  model?: string;
  maxSteps?: number;
  onEvent?: (event: AgentEvent) => void;
  // Milliseconds from any fixed origin; only differences are used. A seam for
  // tests, so latency does not depend on real time.
  clock?: () => number;
};

const DEFAULT_MAX_STEPS = 8;

// A prompt this close to the context size is one longer tool result away from
// being rejected, so it is worth saying so before that happens.
const CONTEXT_WARN_FRACTION = 0.9;

function contextWarning(usage: Usage | undefined): string | undefined {
  const { promptTokens, contextWindow } = usage ?? {};
  if (
    !promptTokens ||
    !contextWindow ||
    promptTokens < CONTEXT_WARN_FRACTION * contextWindow
  ) {
    return undefined;
  }
  const percent = Math.round((promptTokens / contextWindow) * 100);
  return `The prompt used ${promptTokens} of ${contextWindow} context tokens (${percent}%). A longer one will be rejected.`;
}

const JSON_REPAIR_PROMPT =
  "Your last tool call had malformed JSON arguments. Reply with a single valid tool call using valid JSON.";

function isUnparsableArgsError(e: unknown): boolean {
  return (
    e instanceof MalformedToolCallError ||
    (e instanceof Error && e.message.includes("unparsable arguments"))
  );
}

export async function runAgent(
  initialMessages: Message[],
  tools: Tool<any>[],
  opts: RunAgentOptions = {},
): Promise<string> {
  const messages = [...initialMessages];
  const toolsByName = new Map<string, Tool<any>>(tools.map((t) => [t.name, t]));
  const maxSteps = opts.maxSteps ?? DEFAULT_MAX_STEPS;
  const model = opts.model ?? "default";
  const clock = opts.clock ?? (() => performance.now());
  let jsonRepairUsed = false;

  for (let step = 0; step < maxSteps; step++) {
    opts.onEvent?.({
      type: "model_call",
      model,
      messageCount: messages.length,
    });

    // A holder, not a variable: TypeScript does not see assignments made inside
    // the callback and would narrow a plain `let` to undefined.
    const captured: { usage?: Usage } = {};
    const started = clock();
    const reportModelResult = (failed: boolean) => {
      const { usage } = captured;
      opts.onEvent?.({
        type: "model_result",
        model: usage?.model ?? opts.model ?? "default",
        latencyMs: Math.round(clock() - started),
        ...(usage ? { usage } : {}),
        ...(failed ? { failed: true as const } : {}),
      });
      const warning = contextWarning(usage);
      if (warning) opts.onEvent?.({ type: "warning", message: warning });
    };

    let assistant: Message;
    try {
      assistant = await chat(messages, tools, {
        model: opts.model,
        onUsage: (usage) => {
          captured.usage = usage;
        },
      });
    } catch (e) {
      reportModelResult(true);
      if (!jsonRepairUsed && isUnparsableArgsError(e)) {
        jsonRepairUsed = true;
        messages.push({ role: "user", content: JSON_REPAIR_PROMPT });
        continue;
      }
      const message = e instanceof Error ? e.message : String(e);
      opts.onEvent?.({ type: "error", stage: "execution", message });
      return "I ran into an error I couldn't recover from.";
    }

    reportModelResult(false);
    messages.push(assistant);

    if (!assistant.toolCalls?.length) {
      opts.onEvent?.({
        type: "done",
        text: assistant.content,
        steps: step + 1,
      });
      return assistant.content;
    }

    for (const tc of assistant.toolCalls) {
      const tool = toolsByName.get(tc.name);
      if (!tool) {
        const message = `Error: unknown tool "${tc.name}"`;
        opts.onEvent?.({ type: "error", stage: "validation", message });
        messages.push({ role: "tool", content: message, toolCallId: tc.id });
        continue;
      }

      let args: unknown;
      try {
        args = tool.input.parse(tc.args);
      } catch (e) {
        const message = `Error: invalid arguments for "${tc.name}": ${String(e)}`;
        opts.onEvent?.({ type: "error", stage: "validation", message });
        messages.push({ role: "tool", content: message, toolCallId: tc.id });
        continue;
      }

      opts.onEvent?.({ type: "tool_call", id: tc.id, name: tc.name, args });

      let result: string;
      try {
        result = await tool.run(args);
      } catch (e) {
        result = `Error: ${e instanceof Error ? e.message : String(e)}`;
        opts.onEvent?.({ type: "error", stage: "execution", message: result });
      }

      opts.onEvent?.({ type: "tool_result", id: tc.id, name: tc.name, result });
      messages.push({ role: "tool", content: result, toolCallId: tc.id });
    }
  }

  const message = `step limit (${maxSteps}) reached`;
  opts.onEvent?.({ type: "error", stage: "budget", message });
  return "I wasn't able to finish this within the step budget.";
}
