// Shared by the agent smoke tests: collects one scenario's events so it can end
// with a token and latency line, and prints the loop's warnings as they arrive.
import type { AgentEvent } from "../src/schemas.js";
import { formatUsage, summarizeModelResults } from "../src/usage-report.js";

export function collectUsage(onEvent?: (event: AgentEvent) => void) {
  const events: AgentEvent[] = [];
  return {
    onEvent: (event: AgentEvent) => {
      events.push(event);
      if (event.type === "warning") console.log(`  warning: ${event.message}`);
      onEvent?.(event);
    },
    print: () => {
      const calls = events.flatMap((e) =>
        e.type === "model_result"
          ? [`${(e.latencyMs / 1000).toFixed(1)}s${e.failed ? " FAILED" : ""}`]
          : [],
      );
      console.log(
        `  usage: ${formatUsage(summarizeModelResults(events))} (per call: ${calls.join(", ")})`,
      );
    },
  };
}
