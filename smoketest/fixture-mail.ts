// Narrows Gmail to the fictional fixture senders for checks that run against
// hosted models: the test inbox also receives real account notices, and some
// free tiers train on what they are sent.
import type { EmailWorkspace } from "../src/agents/email.js";
import { parseSearchResults } from "../src/agents/email-parse.js";

// The sender domains in scripts/seed/emails.json, as scripts/seed/verify.ts queries them.
const FIXTURE_SENDERS =
  "from:(lantern.example OR cloudhost.example OR calendarapp.example OR devtools.example OR github.example OR saasreviews.example OR statuspage.example OR teamchat.example OR techweekly.example)";

export function fixtureMailOnly(workspace: EmailWorkspace): EmailWorkspace {
  const found = new Set<string>();
  return {
    callTool: async (name, args) => {
      if (name === "search_emails") {
        const query = `${String(args.query ?? "")} ${FIXTURE_SENDERS}`.trim();
        const result = await workspace.callTool(name, { ...args, query });
        for (const hit of parseSearchResults(result.text)) found.add(hit.id);
        return result;
      }
      // Only a message a narrowed search returned can be read.
      if (name === "read_email" && found.has(String(args.messageId))) {
        return workspace.callTool(name, args);
      }
      throw new Error(`fixture-mail: ${name} is outside the fixture set`);
    },
  };
}
