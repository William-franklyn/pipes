import { db } from "./db";
import { dispatch } from "./agents/dispatch";
import { ensureHostedAgents } from "./agents/registry";

export const STATUSES = ["pending", "approved", "rejected", "working", "done", "failed", "expired", "blocked"] as const;
export type Status = (typeof STATUSES)[number];

export const LEASE_MINUTES = 10;   // how long a claim lasts without a heartbeat
export const ALIVE_SECONDS = 120;  // a node is "up" if it pinged within this window

export type Task = {
  id: number;
  title: string;
  repo: string;
  plan: string;
  kind: string;
  priority: number;
  expires_at: string;
  status: Status;
  worker: string | null;
  lease_until: string | null;
  attempts: number;
  max_attempts: number;
  created_by: string;
  result: string | null;
  created_at: string;
  updated_at: string;
};

export type Message = { id: number; task_id: number | null; author: string; to_agent: string | null; body: string; created_at: string };

export type Agent = { name: string; skills: string[]; last_seen: string; alive: boolean; mode: string; provider: string | null; model: string | null };

const asTask = (r: Record<string, unknown>) => r as unknown as Task;
const clean = (s: string) => s.trim().toLowerCase();

// ---------- settings ----------

export async function getAutoApprove() {
  const rows = await db()("select auto_approve from settings where id = 1");
  return Boolean(rows[0]?.auto_approve);
}

export async function setAutoApprove(on: boolean) {
  await db()(
    "insert into settings (id, auto_approve) values (1, $1) on conflict (id) do update set auto_approve = $1",
    [on],
  );
}

// ---------- housekeeping (like a router dropping dead packets) ----------

// 1. TTL: approved tasks nobody claimed in time become "expired".
// 2. Lease: a "working" task whose agent stopped sending heartbeats is resent
//    (back to "approved") or, after max_attempts, marked "failed".
export async function sweep() {
  const q = db();
  await q(`update tasks set status = 'expired', updated_at = now()
           where status in ('pending','approved') and expires_at < now()`);
  await q(`update tasks set
             status = case when attempts >= max_attempts then 'failed' else 'approved' end,
             result = case when attempts >= max_attempts
                      then coalesce(result, '') || 'Lease expired ' || attempts || ' times; gave up.'
                      else result end,
             worker = null, lease_until = null, updated_at = now()
           where status = 'working' and lease_until < now()`);
}

// ---------- planner ----------

export async function postTask(input: {
  title: string; repo: string; plan: string;
  kind?: string; priority?: number; ttlMinutes?: number; createdBy?: string;
}) {
  const status = (await getAutoApprove()) ? "approved" : "pending";
  const rows = await db()(
    `insert into tasks (title, repo, plan, kind, priority, expires_at, created_by, status)
     values ($1, $2, $3, $4, $5, now() + make_interval(mins => $6), $7, $8) returning *`,
    [
      input.title, input.repo, input.plan,
      clean(input.kind ?? "general"), input.priority ?? 3, input.ttlMinutes ?? 1440,
      input.createdBy ?? "planner", status,
    ],
  );
  const t = asTask(rows[0]);
  if (t.status === "approved") dispatch(t.kind);
  return t;
}

export async function listTasks(status?: Status, limit = 50) {
  await sweep();
  const rows = status
    ? await db()("select * from tasks where status = $1 order by id desc limit $2", [status, limit])
    : await db()("select * from tasks order by id desc limit $1", [limit]);
  return rows.map(asTask);
}

export async function getTask(id: number) {
  await sweep();
  const rows = await db()("select * from tasks where id = $1", [id]);
  return rows[0] ? asTask(rows[0]) : null;
}

// Only the human approves or rejects (from the web board), and only pending tasks.
export async function decide(id: number, decision: "approved" | "rejected") {
  const rows = await db()(
    "update tasks set status = $2, updated_at = now() where id = $1 and status = 'pending' returning *",
    [id, decision],
  );
  const t = rows[0] ? asTask(rows[0]) : null;
  if (t?.status === "approved") dispatch(t.kind);
  return t;
}

// ---------- nodes ----------

// Like a router advertising its routes: "I can handle these kinds of packets."
export async function announce(name: string, skills: string[]) {
  const list = [...new Set(["general", ...skills.map(clean).filter(Boolean)])];
  const rows = await db()(
    `insert into agents (name, skills, last_seen) values ($1, $2, now())
     on conflict (name) do update set skills = $2, last_seen = now() returning *`,
    [name, list],
  );
  return rows[0] as unknown as Agent;
}

// "Still alive." Also extends the lease on every task this agent holds.
export async function heartbeat(name: string) {
  const q = db();
  const seen = await q("update agents set last_seen = now() where name = $1 returning name", [name]);
  if (!seen.length) return null;
  const held = await q(
    `update tasks set lease_until = now() + make_interval(mins => $2), updated_at = now()
     where worker = $1 and status = 'working' returning id`,
    [name, LEASE_MINUTES],
  );
  return held.map((r) => Number(r.id));
}

export async function listAgents() {
  await ensureHostedAgents();
  const rows = await db()(
    `select name, skills, last_seen, mode, provider, model,
       (mode = 'hosted' or last_seen > now() - make_interval(secs => $1)) as alive
     from agents order by mode desc, name`,
    [ALIVE_SECONDS],
  );
  return rows as unknown as Agent[];
}

// ---------- worker ----------

// Routing: take the best approved task whose kind is in this agent's skills.
// Highest priority first, then oldest. "for update skip locked" means two agents
// asking at the same moment can never grab the same task.
export type ClaimResult = { ok: false; error: string } | { ok: true; task: Task | null };

export async function claimNext(worker: string, repo?: string): Promise<ClaimResult> {
  await sweep();
  const q = db();
  const agent = await q("select skills from agents where name = $1", [worker]);
  if (!agent.length) return { ok: false, error: `Unknown agent "${worker}". Call announce first.` };
  await q("update agents set last_seen = now() where name = $1", [worker]);

  const rows = await q(
    `update tasks set status = 'working', worker = $1, attempts = attempts + 1,
       lease_until = now() + make_interval(mins => $3), updated_at = now()
     where id = (
       select t.id from tasks t
       where t.status = 'approved'
         and exists (select 1 from agents a where a.name = $1 and t.kind = any(a.skills))
         and ($2::text is null or t.repo = $2)
       order by t.priority desc, t.id
       limit 1
       for update skip locked
     )
     returning *`,
    [worker, repo ?? null, LEASE_MINUTES],
  );
  return { ok: true, task: rows[0] ? asTask(rows[0]) : null };
}

// Only the agent holding the task can finish it.
export async function finish(id: number, worker: string, success: boolean, result: string) {
  const rows = await db()(
    `update tasks set status = $3, result = $4, lease_until = null, updated_at = now()
     where id = $1 and worker = $2 and status = 'working' returning *`,
    [id, worker, success ? "done" : "failed", result],
  );
  return rows[0] ? asTask(rows[0]) : null;
}

// ---------- conversation ----------

export async function messagesFor(taskIds: number[]) {
  if (!taskIds.length) return [] as Message[];
  const rows = await db()("select * from messages where task_id = any($1::int[]) order by id", [taskIds]);
  return rows as unknown as Message[];
}

// An agent holding a task asks for help. The task pauses as "blocked" and its
// lease is released. This try does not count against max_attempts.
export async function ask(id: number, worker: string, question: string) {
  const q = db();
  const rows = await q(
    `update tasks set status = 'blocked', worker = null, lease_until = null,
       attempts = greatest(attempts - 1, 0), updated_at = now()
     where id = $1 and worker = $2 and status = 'working' returning *`,
    [id, worker],
  );
  if (!rows[0]) return null;
  await q("insert into messages (task_id, author, to_agent, body) values ($1, $2, 'William', $3)", [id, worker, question]);
  return asTask(rows[0]);
}

// Anyone (William on the board, or the planner) replies. A blocked task goes
// back in the queue; the answer travels with it in the thread.
export async function reply(id: number, author: string, body: string) {
  const q = db();
  const exists = await q("select id from tasks where id = $1", [id]);
  if (!exists.length) return null;
  // Address the reply to the last other person who spoke on this task.
  const last = await q(
    "select author from messages where task_id = $1 and author <> $2 order by id desc limit 1",
    [id, author],
  );
  const to = (last[0]?.author as string | undefined) ?? null;
  await q("insert into messages (task_id, author, to_agent, body) values ($1, $2, $3, $4)", [id, author, to, body]);
  const rows = await q(
    `update tasks set status = 'approved', updated_at = now(),
       expires_at = greatest(expires_at, now() + interval '1 day')
     where id = $1 and status = 'blocked' returning *`,
    [id],
  );
  const now = await q("select * from tasks where id = $1", [id]);
  const task = asTask(now[0]);
  if (rows.length) dispatch(task.kind);
  return { task, unblocked: rows.length > 0 };
}

// ---------- direct messages (talk and listen) ----------

// Send to an agent by name, to "William", or to "all" (broadcast).
export async function sendMessage(from: string, to: string, body: string, taskId?: number) {
  const rows = await db()(
    "insert into messages (task_id, author, to_agent, body) values ($1, $2, $3, $4) returning *",
    [taskId ?? null, from, to, body],
  );
  // Hosted agents don't read messages, but a message to everyone (like "everyone pick
  // a task") or to a hosted agent by name wakes them to check the board. No model
  // call happens unless a task is actually waiting for them.
  if (to === "all") dispatch();
  else {
    const a = await db()("select 1 from agents where name = $1 and mode = 'hosted'", [to]);
    if (a.length) dispatch();
  }
  return rows[0] as unknown as Message;
}

// Listen: new messages for this agent (direct or broadcast) since it last read.
// Reading moves the inbox cursor forward, like acknowledging received packets.
export async function readInbox(agent: string) {
  const q = db();
  const a = await q("select inbox_cursor from agents where name = $1", [agent]);
  if (!a.length) return null;
  const rows = await q(
    `select * from messages
     where id > $2 and author <> $1 and (to_agent = $1 or to_agent = 'all')
     order by id limit 50`,
    [agent, Number(a[0].inbox_cursor)],
  );
  const msgs = rows as unknown as Message[];
  if (msgs.length) {
    await q("update agents set inbox_cursor = $2, last_seen = now() where name = $1", [agent, msgs[msgs.length - 1].id]);
  }
  return msgs;
}

export async function recentMessages(limit = 40) {
  const rows = await db()("select * from messages order by id desc limit $1", [limit]);
  return (rows as unknown as Message[]).reverse();
}

// ---------- board views ----------

export type AgentStats = {
  name: string; done: number; failed: number; working: number; asked: number;
  messages: number; avg_latency_ms: number | null; runs: number;
};

export async function agentStats() {
  const rows = await db()(
    `with t as (
       select worker as name,
         count(*) filter (where status = 'done')::int as done,
         count(*) filter (where status = 'failed')::int as failed,
         count(*) filter (where status = 'working')::int as working
       from tasks where worker is not null group by worker),
     m as (
       select author as name, count(*)::int as messages,
         count(*) filter (where task_id is not null and to_agent = 'William')::int as asked
       from messages group by author),
     e as (
       select agent as name, count(*)::int as runs, avg(latency_ms)::int as avg_latency_ms
       from agent_executions group by agent)
     select a.name,
       coalesce(t.done,0) as done, coalesce(t.failed,0) as failed, coalesce(t.working,0) as working,
       coalesce(m.asked,0) as asked, coalesce(m.messages,0) as messages,
       e.avg_latency_ms, coalesce(e.runs,0) as runs
     from agents a left join t using (name) left join m using (name) left join e using (name)`,
  );
  return rows as unknown as AgentStats[];
}

// A single timeline of what happened: messages plus task events, newest last.
export type FeedFile = { id: number; name: string; format: string; author: string; task_id: number | null; created_at: string };
export type FeedItem =
  | { type: "message"; at: string; id: string; m: Message }
  | { type: "file"; at: string; id: string; f: FeedFile }
  | { type: "task"; at: string; id: string; event: "posted" | "done" | "failed" | "blocked" | "working"; t: Task };

export async function feed(limit = 80): Promise<FeedItem[]> {
  const [msgs, tasks, files] = await Promise.all([
    recentMessages(limit),
    db()("select * from tasks order by greatest(created_at, updated_at) desc limit $1", [limit]),
    db()("select id, name, format, author, task_id, created_at from files order by id desc limit $1", [limit]),
  ]);
  const items: FeedItem[] = msgs.map((m) => ({ type: "message", at: m.created_at, id: `m${m.id}`, m }));
  for (const f of files as unknown as FeedFile[]) items.push({ type: "file", at: f.created_at, id: `f${f.id}`, f });
  for (const raw of tasks) {
    const t = asTask(raw);
    items.push({ type: "task", at: t.created_at, id: `t${t.id}p`, event: "posted", t });
    // Blocked tasks already show up as the agent's question message.
    if (t.worker && ["done", "failed", "working"].includes(t.status)) {
      items.push({ type: "task", at: t.updated_at, id: `t${t.id}${t.status}`, event: t.status as "done", t });
    }
  }
  items.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  return items.slice(-limit);
}
