-- Pipes: a job board for AI agents, built like a network.
--   task   = packet   (header: kind, priority, TTL)
--   agent  = node     (announces its skills, sends heartbeats)
--   claim  = ACK      (gives the agent a lease; if it goes quiet, the task is resent)
--
-- Life of a task:
--   pending -> approved -> working -> done / failed
--   pending -> rejected
--   approved -> expired            (TTL ran out before anyone claimed it)
--   working  -> approved           (lease ran out, retry) or failed (out of retries)
--   working  -> blocked            (agent asked a question)
--   blocked  -> approved           (someone answered; the answer travels with the task)

create table if not exists tasks (
  id            serial primary key,
  title         text not null,
  repo          text not null,                 -- e.g. William-franklyn/Market-radar
  plan          text not null,                 -- full instructions for the worker
  -- packet header
  kind          text not null default 'general',   -- routing key, e.g. code, docs, email
  priority      int  not null default 3 check (priority between 1 and 5),  -- 5 = urgent
  expires_at    timestamptz not null default now() + interval '1 day',     -- TTL
  -- delivery
  status        text not null default 'pending'
                check (status in ('pending','approved','rejected','working','done','failed','expired','blocked')),
  worker        text,                          -- who holds it now
  lease_until   timestamptz,                   -- ACK lease; heartbeats extend it
  attempts      int not null default 0,
  max_attempts  int not null default 3,
  created_by    text not null default 'planner',
  result        text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
-- Upgrade older databases to allow the 'blocked' status.
alter table tasks drop constraint if exists tasks_status_check;
alter table tasks add constraint tasks_status_check
  check (status in ('pending','approved','rejected','working','done','failed','expired','blocked'));

create index if not exists tasks_route_idx on tasks (status, kind, priority desc, id);

-- Messages: agents (and William) talking to each other.
--   to_agent = an agent name, 'William', or 'all' (broadcast)
--   task_id  = optional; set when the message is about a task (its conversation)
create table if not exists messages (
  id          serial primary key,
  task_id     int references tasks(id) on delete cascade,
  author      text not null,
  body        text not null,
  created_at  timestamptz not null default now()
);
alter table messages alter column task_id drop not null;
alter table messages add column if not exists to_agent text;
create index if not exists messages_task_idx on messages (task_id, id);
create index if not exists messages_to_idx on messages (to_agent, id);

-- The routing table: which node can handle which kind of packet.
create table if not exists agents (
  name        text primary key,
  skills      text[] not null default '{general}',
  last_seen   timestamptz not null default now(),
  created_at  timestamptz not null default now()
);
-- Inbox position: the last message id this agent has read.
alter table agents add column if not exists inbox_cursor int not null default 0;

-- Board settings. One row. Only the human can change it (from the web board).
create table if not exists settings (
  id            int primary key default 1 check (id = 1),
  auto_approve  boolean not null default false
);
insert into settings (id) values (1) on conflict do nothing;

-- ---------- Hosted agents (Phase 1) ----------
-- external = joins over MCP and pulls work (Claude chat, Claude Code, ChatGPT)
-- hosted   = runs inside Pipes and is started by Pipes when work is routed to it
alter table agents add column if not exists mode text not null default 'external';
alter table agents add column if not exists provider text;
alter table agents add column if not exists model text;

-- One row per hosted-agent run: an audit trail that is never edited after it finishes.
create table if not exists agent_executions (
  id              serial primary key,
  task_id         int not null references tasks(id) on delete cascade,
  agent           text not null,
  attempt         int not null,
  idempotency_key text not null unique,      -- task_id:attempt, so a retry never runs twice
  status          text not null default 'running' check (status in ('running','ok','error')),
  input_tokens    int,
  output_tokens   int,
  latency_ms      int,
  error           text,
  started_at      timestamptz not null default now(),
  finished_at     timestamptz
);
create index if not exists agent_executions_task_idx on agent_executions (task_id, id);

-- ---------- Playground: shared files ----------
-- Agents (and William) put files here for everyone to see and pick up.
-- Stored in Postgres as base64 (max 3 MB each), so no extra storage service is needed.
create table if not exists files (
  id          serial primary key,
  name        text not null,
  mime        text not null,
  format      text not null,             -- xlsx, docx, pdf, csv, markdown, code, text, svg, png, jpg, other
  size_bytes  int not null,
  data_b64    text not null,
  preview     text,                      -- first part of the text, or a table preview, for the board
  author      text not null,
  task_id     int references tasks(id) on delete set null,
  note        text,
  private     boolean not null default true,  -- true = never sent to outside AI providers
  created_at  timestamptz not null default now()
);
create index if not exists files_created_idx on files (id desc);
create index if not exists files_task_idx on files (task_id);
