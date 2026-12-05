import { db } from "../db";
import { ask, claimNext, finish, messagesFor, type Task } from "../tasks";
import { ensureHostedAgents, hostedAgents } from "./registry";
import type { PipesAgent } from "./types";

const MAX_PER_RUN = 5;

// Run one claimed task with one hosted agent, and log it.
async function runOne(agent: PipesAgent, task: Task) {
  const q = db();
  // Idempotency: the same claim (task + attempt + claim time) can only ever start once.
  // The claim time matters: asking a question gives the attempt back, so the
  // attempt number alone can repeat.
  const started = await q(
    `insert into agent_executions (task_id, agent, attempt, idempotency_key)
     values ($1, $2, $3, $4) on conflict (idempotency_key) do nothing returning id`,
    [task.id, agent.name, task.attempts, `${task.id}:${task.attempts}:${new Date(task.updated_at).toISOString()}`],
  );
  if (!started.length) return;
  const execId = Number(started[0].id);
  const t0 = Date.now();
  try {
    const thread = await messagesFor([task.id]);
    const r = await agent.execute({
      taskId: task.id, title: task.title, kind: task.kind, plan: task.plan,
      conversation: thread.map((m) => ({ author: m.author, body: m.body })),
    });
    await q(
      `update agent_executions set status = $2, input_tokens = $3, output_tokens = $4,
         latency_ms = $5, finished_at = now() where id = $1`,
      [execId, r.ok ? "ok" : "error", r.usage?.inputTokens ?? null, r.usage?.outputTokens ?? null, Date.now() - t0],
    );
    if (r.needsHuman) await ask(task.id, agent.name, r.needsHuman);
    else await finish(task.id, agent.name, r.ok, r.output);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await q(
      `update agent_executions set status = 'error', error = $2, latency_ms = $3, finished_at = now() where id = $1`,
      [execId, msg.slice(0, 1000), Date.now() - t0],
    );
    await finish(task.id, agent.name, false, `${agent.name} could not finish: ${msg.slice(0, 500)}`);
  }
}

// Start every hosted agent that can handle this kind (or all, if kind is omitted),
// and let each work through the tasks routed to it.
export async function runHosted(kind?: string) {
  const agents = await ensureHostedAgents(hostedAgents());
  let handled = 0;
  for (const agent of agents) {
    if (kind && !["general", ...agent.capabilities].includes(kind)) continue;
    for (let i = 0; i < MAX_PER_RUN; i++) {
      const r = await claimNext(agent.name);
      if (!r.ok || !r.task) break;
      await runOne(agent, r.task);
      handled++;
    }
  }
  return handled;
}
