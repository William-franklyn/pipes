import { db } from "./db";

export const STATUSES = ["pending", "approved", "rejected", "working", "done", "failed"] as const;
export type Status = (typeof STATUSES)[number];

export type Task = {
  id: number;
  title: string;
  repo: string;
  plan: string;
  status: Status;
  created_by: string;
  worker: string | null;
  result: string | null;
  created_at: string;
  updated_at: string;
};

const asTask = (r: Record<string, unknown>) => r as unknown as Task;

// Auto-approve mode: when on, new tasks skip "pending" and go straight to "approved".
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

export async function postTask(title: string, repo: string, plan: string, createdBy = "planner") {
  const status = (await getAutoApprove()) ? "approved" : "pending";
  const rows = await db()(
    "insert into tasks (title, repo, plan, created_by, status) values ($1, $2, $3, $4, $5) returning *",
    [title, repo, plan, createdBy, status],
  );
  return asTask(rows[0]);
}

export async function listTasks(status?: Status, limit = 50) {
  const rows = status
    ? await db()("select * from tasks where status = $1 order by id desc limit $2", [status, limit])
    : await db()("select * from tasks order by id desc limit $1", [limit]);
  return rows.map(asTask);
}

export async function getTask(id: number) {
  const rows = await db()("select * from tasks where id = $1", [id]);
  return rows[0] ? asTask(rows[0]) : null;
}

// Only the human approves or rejects (from the web board), and only pending tasks.
export async function decide(id: number, decision: "approved" | "rejected") {
  const rows = await db()(
    "update tasks set status = $2, updated_at = now() where id = $1 and status = 'pending' returning *",
    [id, decision],
  );
  return rows[0] ? asTask(rows[0]) : null;
}

// A worker takes the oldest approved task. "for update skip locked" means two
// workers asking at the same moment can never grab the same task.
export async function claimNext(worker: string, repo?: string) {
  const rows = await db()(
    `update tasks set status = 'working', worker = $1, updated_at = now()
     where id = (
       select id from tasks
       where status = 'approved' and ($2::text is null or repo = $2)
       order by id
       limit 1
       for update skip locked
     )
     returning *`,
    [worker, repo ?? null],
  );
  return rows[0] ? asTask(rows[0]) : null;
}

// Only the worker that claimed a task can finish it.
export async function finish(id: number, worker: string, success: boolean, result: string) {
  const rows = await db()(
    `update tasks set status = $3, result = $4, updated_at = now()
     where id = $1 and worker = $2 and status = 'working' returning *`,
    [id, worker, success ? "done" : "failed", result],
  );
  return rows[0] ? asTask(rows[0]) : null;
}
