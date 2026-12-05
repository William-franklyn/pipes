-- Pipes: one table. Every plan is a task.
-- Life of a task: pending -> approved -> working -> done / failed
--                 pending -> rejected
create table if not exists tasks (
  id          serial primary key,
  title       text not null,
  repo        text not null,              -- e.g. William-franklyn/Market-radar
  plan        text not null,              -- the full instructions for the worker
  status      text not null default 'pending'
              check (status in ('pending','approved','rejected','working','done','failed')),
  created_by  text not null default 'planner',
  worker      text,                       -- who claimed it, e.g. claude-code-laptop
  result      text,                       -- what the worker reports back
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists tasks_status_idx on tasks (status, id);

-- Board settings. One row. Only the human can change it (from the web board).
create table if not exists settings (
  id            int primary key default 1 check (id = 1),
  auto_approve  boolean not null default false
);
insert into settings (id) values (1) on conflict do nothing;
