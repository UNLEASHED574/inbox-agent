# Inbox Agent

A multi-agent personal assistant for your notes, email and calendar, written in TypeScript.

- **Multi-agent orchestration:** an orchestrator delegates to three specialist agents, each with its own instructions and tools, and chains them for multi-step requests.
- **MCP:** Gmail and Google Calendar are reached through two Model Context Protocol servers, behind a code-level tool allowlist.
- **RAG:** questions about your notes are answered from a local vector store, with citations.
- **No agent framework:** one hand-written agent loop runs the orchestrator and every agent.

Ask it to *"reply to Sarah about the review and suggest two slots next week"*. It finds the thread, computes your free time from the calendar, drafts the reply and shows it to you. Nothing is saved until you type `yes`, and it has no way to send.

In development: the multi-step request works on Claude Haiku, not yet on local 8B models. [MIT licensed](LICENSE).

**Contents:** [Architecture](#architecture) · [Code base](#code-base) · [Safety](#safety) · [Run it yourself](#run-it-yourself) · [Test suite](#test-suite)

## Architecture

```mermaid
flowchart TB
    U([You]) --> CLI["Command line (pnpm dev)"]
    CLI --> O["Orchestrator"]
    O --> N["notes_agent"]
    O --> E["email_agent"]
    O --> C["calendar_agent"]
    O -. "ask_user" .-> CLI
    N --> DB[("Chroma<br/>nomic-embed-text")]
    E --> GM["Gmail MCP server<br/>stdio, allowlisted"]
    C --> CM["Calendar MCP server<br/>stdio, read only"]
    E -. "proposes a draft" .-> G{{"Confirmation gate"}}
    C -. "proposes an event" .-> G
    CLI -- "you type yes" --> G
    G -- "draft_email" --> GM
```

### Agents as tools

The orchestrator sees exactly four tools: `notes_agent`, `email_agent`, `calendar_agent` and `ask_user`. It never touches Google or the vector store. Each agent is its own model loop with a narrow toolset:

| Agent | Its tools | Backed by | What its instructions insist on |
|---|---|---|---|
| Orchestrator | the four above | the three agents | Write self-contained tasks, pass date words as you said them, gather facts before drafting, decline what is out of scope |
| Notes | `search_notes` | Chroma | Search before answering, cite file and date, prefer the current decision, say "not in your notes" |
| Email | `search_emails`, `read_email`, `create_draft` | Gmail MCP | Cannot send, only proposes drafts, treats email text as data |
| Calendar | `list_events`, `find_free_slots`, `create_event` | Calendar MCP | Never does date math, only proposes events |

### One request, end to end

```mermaid
sequenceDiagram
    actor You
    participant O as Orchestrator
    participant C as Calendar agent
    participant E as Email agent
    participant G as Gate
    participant M as Google via MCP
    You->>O: Reply to Sarah about the review and suggest two slots next week
    O->>C: task - find two free slots next week
    C->>M: list-events
    C-->>O: free slots, computed by code
    O->>E: task - find Sarah's thread
    E->>M: search_emails, read_email
    E-->>O: who she is and what she asked
    O->>E: task - draft a reply offering these slots
    E->>G: propose a draft
    O-->>You: answer, plus a preview built by code
    You->>G: yes
    G->>M: draft_email (saved, not sent)
```

The model chooses the route, so the order of the steps can differ between runs.

### How the agents work together

- **Each agent sees only its task.** The orchestrator has to put every name and fact into it.
- **Agents return a structured result** (`AgentResult`): a summary, the actions actually taken (recorded from real tool calls, not from the model's account) and, if there is one, a proposal awaiting your `yes`.
- **Failures are tracked.** An agent that hit an error or ran out of steps is reported as failed, even if its reply reads like a normal answer.
- **One loop for everything** (`src/loop.ts`): tool arguments are validated with zod before any code runs, a bad call is returned to the model as an error, malformed JSON gets one repair attempt, and every run has a step limit.
- **The loop emits events** instead of printing. The command line turns them into a live view of each agent's task, tool calls, time and tokens.

### MCP

Two servers run locally over stdio: [`@klodr/gmail-mcp`](https://www.npmjs.com/package/@klodr/gmail-mcp) and [`@cocal/google-calendar-mcp`](https://www.npmjs.com/package/@cocal/google-calendar-mcp), both pinned to exact versions.

The agents never see the raw MCP tools. They get their own narrower ones, and code turns those into MCP calls:

| Agent tool | MCP call |
|---|---|
| `search_emails`, `read_email` | `search_emails`, `read_email` |
| `create_draft` | `read_email` on the original for a reply, then `draft_email` only after your `yes` |
| `list_events`, `find_free_slots` | `list-events`, then code computes the free time |
| `create_event` | proposal only, no call |

`src/mcp/workspace.ts` holds the allowlist. It refuses to connect if an expected tool is missing or two servers offer the same name, and gives each server process only the variables it needs, never your model API keys.

### RAG

| Part | Choice |
|---|---|
| Embedding model | `nomic-embed-text`, run locally by Ollama |
| Vector store | Chroma, in Docker |
| Answering model | whichever backend you choose |
| Corpus | 25 fictional Markdown notes with frontmatter: date, type, people, `current` or `superseded` |

**Chunking** (`src/rag/ingest.ts`)

1. Split each note on its `##` headings, ignoring headings inside code blocks.
2. Pack small sections together up to about 400 tokens (estimated at 4 characters each).
3. Split a section that is bigger than that into windows overlapping by about 50 tokens.
4. Never pack across two notes.
5. Prefix each chunk with the embedding model's task instruction and its context: `search_document: <title> — <heading>`. Questions are embedded as `search_query: <question>`.

Re-ingest is incremental: unchanged files (by content hash) are not embedded again, and deleted files are removed.

**Retrieval** (`src/rag/retrieve.ts`) fetches more candidates than needed, then ranks by similarity, plus a boost for `current` notes and a smaller one for recent notes, and keeps the best chunk per note. The boost comes from a measured failure: a superseded decision outranked the current one. Results reach the agent with source, date, status and what they supersede, and without scores.

**Evaluation:** 30 questions, scored over distinct notes (`pnpm eval retrieval`):

| Chunk size (tokens) | recall@5 | MRR |
|---|---|---|
| 300 | 0.907 | 0.828 |
| 400 (default) | 0.920 | 0.859 |
| 800 | 0.920 | 0.844 |

Scored as of 2026-09-30. The recency boost uses today's date, so later runs differ (on 2026-12-17 the 400-token row was 0.883 and 0.827).

## Code base

```
src/
  cli.ts              the assistant you run
  cli-helpers.ts      confirmation, live view, startup checks
  orchestrator.ts     the four tools, their instructions, the result of a turn
  loop.ts             the agent loop
  events.ts           tags every event with the agent that produced it
  llm.ts              chat() for Ollama, Claude, Gemini and Groq; embeddings
  llm-errors.ts       malformed tool call, model refusal
  usage-report.ts     token and time totals per agent
  schemas.ts          zod schemas for what crosses a trust boundary
  agents/
    notes.ts          Notes agent
    email.ts          Email agent
    calendar.ts       Calendar agent
    dates.ts          "thursday", "next week", time zones, daylight saving
    free-slots.ts     free-time computation
    calendar-events.ts, email-parse.ts    parse what the MCP servers return
    result.ts, tool-args.ts               shared agent helpers
  rag/                ingest.ts (chunking), retrieve.ts (ranking), chroma.ts
  mcp/                workspace.ts (servers, allowlist), auth.ts, scopes.ts
  safety/             confirm.ts (confirmation gate), injection.ts (wrapping)
test/                 offline tests
evals/                retrieval eval; routing, end-to-end and injection to come
smoketest/            live checks against real models and a test account
scripts/seed/         fictional emails and calendar for a test account
notes/                the fictional note corpus
```

## Safety

An assistant that reads your email reads text that strangers wrote, so the limits are in code and not only in prompts.

- **It cannot send.** Google has no OAuth scope that allows creating drafts without also allowing sending (`gmail.compose` covers both). The guarantee is therefore the allowlist: no send, delete or modify tool can be called, and tests assert it. It matters in practice, since the calendar server still advertised an account-management tool after being told which tools to enable.
- **Writes need a typed `yes`.** Agents can only propose. A proposal is inert, and the only path from it to Gmail is the confirmation gate, which the command line calls after you answer. The preview is built by code from the exact fields that will be saved.
- **Replies can't be redirected.** In a reply, the recipient, subject and threading are read from the original email by code. Whatever the model supplies for them is ignored.
- **Tool output is labeled as data.** Email bodies, note chunks, event text and agent answers are wrapped in markers with a random id, and look-alike markers inside them are neutralized.
- **The preview warns you** about a recipient you didn't type, a second draft, or hidden control characters.
- **Least privilege.** Scopes are `gmail.readonly`, `gmail.compose` and `calendar`. OAuth files live outside the repository, and it refuses to connect to Google if they don't.

**What this does not protect against:** an email could still steer what a model *writes*. Nothing in code stops a draft that states availability nobody checked, so read the preview. A prompt-injection eval with hostile emails is planned and not built yet.

## Run it yourself

You need Node 22, pnpm, Docker and [Ollama](https://ollama.com). Ollama is needed even with a hosted model, because it computes the note embeddings.

### 1. Install and index the notes

```sh
pnpm install
pnpm test                       # optional, needs none of what follows
cp .env.example .env
ollama pull nomic-embed-text
pnpm chroma                     # starts Chroma in Docker
pnpm ingest                     # indexes notes/
```

### 2. Choose a model

**Local and free, with Ollama:**

```sh
ollama pull llama3.1:8b
```

Set `OLLAMA_MODEL=llama3.1:8b` in `.env`. Single-agent requests work. Multi-step requests usually fail.

**Hosted, with your own key.** Set these in `.env`:

| Backend | Settings | Notes |
|---|---|---|
| Claude (recommended) | `LLM_PROVIDER=anthropic`, then [`ant auth login`](https://github.com/anthropics/anthropic-cli) (a Claude Console account) or `ANTHROPIC_API_KEY` | Paid. The one backend that passed the multi-step request |
| Gemini | `LLM_PROVIDER=gemini`, `GEMINI_API_KEY` from Google AI Studio | Free tier was unreliable, the full multi-step flow is untested, and Google may use what you send |
| Groq | `LLM_PROVIDER=groq`, `GROQ_API_KEY` | The free tier's limits are too small for the multi-step flow |

With a hosted backend, the text of your notes, email and calendar is sent to that provider.

### 3. Connect Google (skip for notes only)

**Use a throwaway Google account.** The seed script fills it with fictional mail.

1. In a Google Cloud project, enable the Gmail and Calendar APIs, set up the OAuth consent screen (External, Testing, with your test account as a test user) and create a **Desktop** OAuth client.
2. Save its JSON as `~/.config/inbox-agent/credentials.json`.
3. Sign in and load the test data:

```sh
pnpm mcp:auth gmail
pnpm mcp:auth calendar
pnpm seed:gmail       # set SEED_SELF_EMAIL in .env to the test account first
pnpm seed:calendar    # writes scripts/seed/atlas-calendar.ics; import it into the test calendar
pnpm seed:verify
```

Google expires these sign-ins after seven days for apps in Testing, so run `pnpm mcp:auth` again when calls start failing. With no sign-in set up, the Gmail warning currently reads only `Method not found`.

### 4. Start

```sh
pnpm dev
```

### What to expect

Measured on 2026-12-17: the single-agent requests once each, the other two checks three times each. Read it as a smoke test, not a benchmark.

| Model | Single-agent requests | Reply with two slots | Declines out of scope |
|---|---|---|---|
| Claude Haiku 5.5 | pass | **3 of 3**, 18–26 s, under 1¢ | 3 of 3 |
| `llama3.1:8b` | pass | 0 of 3 | 2 of 3 |
| `qwen3:8b` | pass | 0 of 3 | 3 of 3 |

Not there yet: conversation memory (each request stands alone), creating calendar events (they are only proposed), and "prep me for my next meeting". Draft quality varies: one run offered multi-hour free windows where it should have offered meeting slots.

## Test suite

599 tests run fully offline: no model, database, Google account or API key. The model is scripted, the Google servers are in-memory fakes, the network is replaced and dates are fixed. They test what the code does with a model's choices, not whether a model chooses well.

| Area | Tests | What is covered |
|---|---|---|
| Safety | 93 | The allowlist (send and delete are refused even though the fake server offers them), the confirmation gate (only `yes` writes, a double `yes` makes one draft), untrusted wrapping, OAuth scopes |
| Orchestrator and loop | 92 | Exactly four tools, tasks reaching the right agent, proposals only from agents, failed agents reported as failed, step limits, events and token totals |
| Agents | 89 | No send tool, replies addressed from the original email, dates resolved by code, errors not passed off as empty results |
| Dates, free time, parsing | 104 | Daylight saving changes, overlapping and all-day events, parsing output captured from the real MCP servers |
| Retrieval | 67 | Frontmatter, chunking and overlap, incremental re-ingest, ranking of current over superseded notes, recall and MRR arithmetic |
| Model providers and command line | 141 | Exact requests to each provider, retries on rate limits and server errors, the confirmation prompt, stripping terminal control characters |
| Test data | 13 | The fictional mail and calendar fixtures |

Not covered: real models and real Google are checked by hand with the scripts in `smoketest/`, no coverage percentage has been measured, and the routing, end-to-end and injection evals are not built.
