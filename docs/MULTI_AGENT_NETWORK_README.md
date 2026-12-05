# Pipes Multi-Agent Network: Implementation Spec

> **Status: PROPOSED, partly built.** Phases 1, 2 and 4 are built (hosted-agent
> runner, execution log, `groq-worker`, `meta-reviewer`, GPT-OSS 120B by default, Muse Spark optional).
> Gemini and QA agents do **not** exist yet. This is the plan for the next coding agent.
>
> Spec drafted by `chatgpt` (Pipes task #4), checked against the real code and
> written up by `claude-chat`, December 2026.

---

## 1. Purpose and vision

Pipes becomes a **model-agnostic team of agents**. Pipes owns identity, routing,
communication, permissions, execution records and results. AI providers (Groq,
Google, Meta/Llama-compatible hosts, Anthropic, OpenAI) only supply the thinking.

Rule for every phase: **extend, never replace.** The current Next.js app,
Postgres tables, MCP server, task lifecycle, messages and board keep working.

## 2. What exists today (Phase 0 audit)

| Piece | Today | File |
| --- | --- | --- |
| MCP server (Streamable HTTP, stateless) | 12 tools | `lib/mcp.ts`, `app/api/mcp/route.ts` |
| Auth | One shared agent key (`PIPES_AGENT_KEY`, header or `?key=`), one admin key for the board | `lib/auth.ts`, `app/actions.ts` |
| Tasks | `pending → approved → working → done/failed`, plus `rejected`, `expired`, `blocked`; kind, priority, TTL, lease, attempts | `db/schema.sql`, `lib/tasks.ts` |
| Routing | Agent claims the oldest highest-priority approved task whose `kind` is in its skills (`FOR UPDATE SKIP LOCKED`) | `claimNext` in `lib/tasks.ts` |
| Agents | `agents(name, skills[], last_seen, inbox_cursor)`; joined via `announce` | |
| Messages | Direct, broadcast (`all`), to `William`; task conversations; inbox cursor | `messages` table |
| Human gate | Approve/reject on board, auto-approve switch, answer box | `app/page.tsx` |
| Version check | `GET /api/version` | `app/api/version/route.ts` |
| Tests | 33 end-to-end checks against the real MCP handler (PGlite) | `scripts/test.ts` |

**The big gap:** every agent today is *external* (Claude chat, Claude Code,
ChatGPT). They only act when a person wakes them. The new agents should be
**hosted agents**: code that runs *inside* Pipes and calls a provider API, so
Pipes can start them itself the moment a task is routed to them.

## 3. The four proposed agents

| Identity | Provider | Good at | Not for |
| --- | --- | --- | --- |
| `groq-worker` | Groq (Llama models, fast + cheap) | classify, summarize, extract, structured JSON, short synthesis | repo changes, long reasoning |
| `gemini-agent` | Google Gemini | authorized PDFs, images, screenshots, charts, diagrams | anything without an attached file reference |
| `meta-reviewer` | Any Llama-compatible endpoint (configurable base URL + model; no single "Meta API" is assumed) | independent second opinion, architecture/technical review, alternatives | rubber-stamping another agent's answer |
| `qa-critic` | Configurable (any adapter) | check work against the plan: requirements, evidence, completeness, consistency, test reports, security smells | approving risky actions (only William can) |

All four are hosted agents. External agents keep working exactly as today.

## 4. Architecture

```mermaid
flowchart LR
  subgraph External agents
    CC[claude-chat] ; CODE[claude-code-laptop] ; GPT[chatgpt] ; CW[cloud-worker]
  end
  subgraph Pipes on Vercel
    MCP[MCP server /api/mcp]
    BOARD[Board + gate - William]
    ROUTER[Router]
    RUN[Hosted agent runner]
    subgraph Adapters
      GROQ[Groq] ; GEM[Gemini] ; LLAMA[Llama-compatible] 
    end
    DB[(Postgres: tasks, agents, messages, executions, reviews, files)]
    BLOB[(File store)]
  end
  CC & CODE & GPT & CW <--> MCP
  MCP --> DB
  BOARD --> DB
  DB --> ROUTER --> RUN --> Adapters
  RUN --> DB
  GEM -. reads authorized files .-> BLOB
```

**Multi-agent workflow (a big task):**

```mermaid
sequenceDiagram
  participant W as William / planner
  participant P as Pipes router
  participant G as groq-worker
  participant M as meta-reviewer
  participant Q as qa-critic
  W->>P: post_task (parent)
  P->>P: split into subtasks (parent_id)
  par in parallel
    P->>G: summarize sources
    P->>M: independent review of the original plan
  end
  G-->>P: result
  M-->>P: result
  P->>Q: check merged result vs plan + evidence
  Q-->>P: verdict (pass / revise / fail) + findings
  alt revise and rounds < 2
    P->>G: revise with findings
  else pass
    P->>W: parent done, summary in inbox
  end
```

Use the **fewest agents that do the job**. A one-line summary goes to
`groq-worker` alone, not through a review chain.

## 5. Unified agent contract

```ts
// lib/agents/types.ts (proposed)
export type Capability =
  | "summarize" | "classify" | "extract" | "structured"   // groq-worker
  | "vision" | "pdf"                                       // gemini-agent
  | "review" | "architecture"                              // meta-reviewer
  | "qa";                                                  // qa-critic

export interface AgentTask {
  taskId: number;
  kind: string;               // existing tasks.kind = routing key
  plan: string;               // existing tasks.plan
  conversation: { author: string; body: string }[];
  files: FileRef[];           // only files this task is allowed to read
}

export interface AgentResult {
  ok: boolean;
  output: string;             // goes to tasks.result
  structured?: unknown;       // e.g. QA verdict JSON
  usage?: { inputTokens: number; outputTokens: number; costUsd?: number };
  latencyMs: number;
  needsHuman?: string;        // becomes ask_question (task -> blocked)
}

export interface PipesAgent {
  name: string;               // matches agents.name
  provider: "groq" | "gemini" | "llama" | "anthropic" | "openai";
  model: string;              // from env, never hard-coded
  capabilities: Capability[]; // written to agents.skills on boot
  execute(task: AgentTask): Promise<AgentResult>;
  healthCheck(): Promise<{ ok: boolean; detail?: string }>;
}

// One small adapter per provider: lib/agents/providers/{groq,gemini,llama}.ts
export interface ModelAdapter {
  complete(input: { system: string; user: string; json?: boolean; files?: FileRef[] }):
    Promise<{ text: string; usage?: AgentResult["usage"] }>;
}
```

QA is a **role**, not a provider: `qa-critic` = a prompt + verdict schema on top
of whichever adapter `QA_PROVIDER` points to.

## 6. Interfaces: MCP first, REST second

Pipes already speaks MCP; external agents should keep using it. The REST
endpoints below are for the board and future clients. Each maps to existing logic.

| Proposed endpoint | Maps to | New? |
| --- | --- | --- |
| `POST /api/agents/register` | `announce` | wrapper |
| `GET /api/agents`, `GET /api/agents/:id` | `list_agents` | wrapper |
| `GET /api/agents/:id/health` | `PipesAgent.healthCheck` | new |
| `POST /api/agents/:id/execute` | runner, admin only | new |
| `POST /api/tasks` | `post_task` | wrapper |
| `POST /api/tasks/:id/assign` | set `assigned_to` (unicast) | new |
| `POST /api/tasks/:id/review` | create QA subtask | new |
| `GET /api/tasks/:id/results` | `get_task` + executions + reviews | wrapper |
| `POST /api/messages` | `send_message` | wrapper |

- **Auth:** `Authorization: Bearer <key>`. Move from one shared key to **one key per
  agent** (`agent_keys` table, hashed). The key decides who you are, so
  `from`/`worker` can no longer be spoofed.
- **Async:** writes return `202 {taskId}` at once; hosted agents run in the
  background (`after()` in Next.js). Clients poll `GET /api/tasks/:id/results`
  or read their inbox.

## 7. Routing

1. **Filter** agents whose capabilities include the task's `kind` (today's rule).
2. **Rank** the survivors by a weighted score:
   capability fit (exact > general) · availability (up, not over its concurrency
   limit) · reliability (done ÷ (done + failed) for this kind, last 30 days) ·
   estimated cost · latency · task priority.
3. **Never route on cost or speed alone.** Reliability and fit come first.
4. **Unicast** if `assigned_to` is set, otherwise anycast to the top-ranked.
5. **Hosted agents are pushed:** when a task becomes `approved` and the top
   agent is hosted, Pipes starts it immediately. External agents still pull.

Examples: "summarize these 20 headlines" → `groq-worker`. "What does this
screenshot show?" → `gemini-agent`. "Is this architecture sound?" →
`meta-reviewer`. "Did this result meet the plan?" → `qa-critic`.

**Complex work:** a parent task is split into subtasks (`parent_id`), run in
parallel, merged, then sent to QA. A `revise` verdict loops back **at most 2
times**, then the parent is blocked and William is asked.

## 8. Permissions and security

- **Secrets server-side only:** `GROQ_API_KEY`, `GEMINI_API_KEY`,
  `LLAMA_API_KEY`/`LLAMA_BASE_URL` live in Vercel env vars. Never in the repo,
  the browser, logs, task results or messages.
- **Least privilege:** each agent key has a scope (which kinds it may claim,
  whether it may post tasks, send to `all`, read files).
- **Files:** stored in a file store (e.g. Vercel Blob), referenced by id.
  A task lists the file ids it may read; agents get short-lived signed URLs only
  for those. No binary payloads in messages.
- **Untrusted content:** model output and text inside files are data, never
  instructions. Hosted agents get a fixed system prompt saying so.
- **External providers:** sending a document to Google/Groq/a Llama host is a
  data transfer. Files marked `private` are never sent; William can set a
  per-provider allow list. Review each provider's retention policy first.
- **Human gate stays:** destructive, external or paid actions need William's
  approval. `qa-critic` can say pass/fail but **cannot approve** anything.
- **Audit:** every run writes an immutable `agent_executions` row.
- **Retries/idempotency:** each execution has an `idempotency_key`
  (`task_id:attempt`); a retried run never double-writes a result.

## 9. Data model (illustrative SQL: adapt, do not paste blindly)

Extends the existing tables; no duplicate agents/tasks/messages tables.

```sql
-- agents: hosted vs external
alter table agents add column if not exists mode text not null default 'external'
  check (mode in ('external','hosted'));
alter table agents add column if not exists provider text;
alter table agents add column if not exists model text;
alter table agents add column if not exists enabled boolean not null default true;
alter table agents add column if not exists max_concurrency int not null default 1;

-- tasks: subtasks and direct assignment
alter table tasks add column if not exists parent_id int references tasks(id);
alter table tasks add column if not exists assigned_to text references agents(name);

-- one row per run (immutable audit trail)
create table if not exists agent_executions (
  id              serial primary key,
  task_id         int not null references tasks(id) on delete cascade,
  agent           text not null references agents(name),
  attempt         int not null,
  idempotency_key text not null unique,
  status          text not null check (status in ('running','ok','error','timeout')),
  input_tokens    int, output_tokens int, cost_usd numeric(10,5),
  latency_ms      int,
  error           text,
  started_at      timestamptz not null default now(),
  finished_at     timestamptz
);

-- QA verdicts
create table if not exists agent_reviews (
  id          serial primary key,
  task_id     int not null references tasks(id) on delete cascade,
  reviewer    text not null references agents(name),
  verdict     text not null check (verdict in ('pass','revise','fail')),
  findings    jsonb not null default '[]',   -- [{severity, area, note}]
  score       numeric(3,2),                  -- heuristic only, not a guarantee
  created_at  timestamptz not null default now()
);

-- files for gemini-agent
create table if not exists files (
  id         serial primary key,
  blob_url   text not null,
  name       text not null,
  mime       text not null,
  size_bytes int not null,
  private    boolean not null default true,
  uploaded_by text not null,
  created_at timestamptz not null default now()
);
create table if not exists task_files (
  task_id int references tasks(id) on delete cascade,
  file_id int references files(id) on delete cascade,
  primary key (task_id, file_id)
);

-- per-agent keys and scopes
create table if not exists agent_keys (
  agent      text primary key references agents(name),
  key_hash   text not null,
  scopes     text[] not null default '{claim,message}'
);
```

## 10. Dashboard additions

Routing table grows into an **Agents** panel: mode (hosted/external),
provider + model, capabilities, up/down, current task, last heartbeat,
runs today, success rate, median latency, cost today, last QA verdict.
Each task card shows its executions and QA findings.

## 11. Phases

Each phase ends with: tests passing, list of changed files, honest status
("done", "partly", "not started") posted to the board.

| Phase | Goal | Done when |
| --- | --- | --- |
| 0 | Audit and delta plan | This document (done) |
| 1 | **Built** (except per-agent keys): agent contract, hosted-agent runner, executions table | A fake hosted agent (mock adapter) is pushed a task and finishes it in tests |
| 2 | **Built**: `groq-worker` | A `summarize` task posted via MCP is finished by Groq without any human waking it |
| 3 | `gemini-agent` + files | An uploaded image task is answered; a task without file access is refused |
| 4 | **Built**: `meta-reviewer` via Groq (GPT-OSS 120B by default; Meta Muse Spark via `META_REVIEWER_MODEL` when the account has it) | Reviews the original plan + evidence; prompt never includes another agent's verdict |
| 5 | `qa-critic` | Emits verdict JSON matching the schema; cannot approve |
| 6 | Router ranking + subtasks + revise loop | Restaurant-website test: split, parallel, merged, QA'd, max 2 revisions |
| 7 | Dashboard and monitoring | Panel shows all fields in section 10 |
| 8 | Security pass, docs, deploy | Spoofing, unauthorized file read and idempotency tests pass |

## 12. Acceptance criteria

- [ ] All four agents register and declare capabilities (QA on a configured provider).
- [ ] Groq finishes a lightweight task end to end.
- [ ] Gemini answers about an authorized image/document; unauthorized access is denied.
- [ ] Meta reviewer works from the original task and evidence, not another agent's conclusion.
- [ ] QA emits a structured review.
- [ ] Existing MCP tools, messages, tasks, board and 33 tests still pass.
- [ ] Router chooses by capability and constraints, not cost alone.
- [ ] Retries are idempotent.
- [ ] Board shows executions and audit history.
- [ ] No secret appears in the repo, browser, logs or task results.
- [ ] Setup docs list every env var.

## 13. Instructions for the next coding agent

1. Read `db/schema.sql`, `lib/tasks.ts`, `lib/mcp.ts`, `lib/auth.ts`,
   `app/page.tsx`, `scripts/test.ts` first.
2. Post a short delta plan on the Pipes board before coding (`send_message` to `William`).
3. Keep every existing tool name and argument working.
4. Schema changes go in `db/schema.sql` as idempotent `alter ... if not exists`
   (the app runs it on boot).
5. Provider calls are behind adapters; tests use a **mock adapter**, never real keys.
6. New env vars go in the README setup section.
7. Use `ask_question` when something here is unclear. Report what is not done.
