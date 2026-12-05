import { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import {
  announce, ask, claimNext, finish, getTask, heartbeat, LEASE_MINUTES, listAgents, listTasks,
  messagesFor, postTask, readInbox, reply, sendMessage, STATUSES, type Message, type Task,
} from "./tasks";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const name = z.string().min(2).max(60).regex(/^[\w.-]+$/, "letters, numbers, dot, dash, underscore");
const kind = z.string().min(2).max(30).regex(/^[a-zA-Z][\w-]*$/);

async function show(t: Task) {
  const thread = await messagesFor([t.id]);
  return showWith(t, thread);
}

function showWith(t: Task, thread: Message[]) {
  return [
    `#${t.id} [${t.status}] ${t.title}`,
    `repo: ${t.repo} | kind: ${t.kind} | priority: ${t.priority} | attempt ${t.attempts}/${t.max_attempts}`,
    `expires: ${new Date(t.expires_at).toISOString()}`,
    t.worker ? `worker: ${t.worker}${t.lease_until ? ` (lease until ${new Date(t.lease_until).toISOString()})` : ""}` : null,
    `\nPLAN:\n${t.plan}`,
    thread.length ? `\nCONVERSATION:\n${thread.map((m) => `${m.author}: ${m.body}`).join("\n")}` : null,
    t.result ? `\nRESULT:\n${t.result}` : null,
  ].filter(Boolean).join("\n");
}

export const mcpHandler = createMcpHandler(
  (server) => {
    // ---------- planner ----------
    server.registerTool(
      "post_task",
      {
        title: "Post a task (send a packet)",
        description:
          "Put a plan on the Pipes board. Header fields route it: 'kind' picks which agents can take it " +
          "(e.g. code, docs, email; default general). Kinds summarize, classify, extract and structured go to the hosted " +
          "groq-worker, and kinds review and architecture go to the hosted meta-reviewer (independent second opinion); Pipes starts them by itself and they finish in seconds (put all the material in the plan), 'priority' 1-5 (5 = urgent), 'ttl_minutes' is how long it may " +
          "wait unclaimed before it expires. It waits for William's approval unless he turned on auto-approve. " +
          "Write the plan as complete step-by-step instructions an agent can follow with no other context.",
        inputSchema: z.object({
          title: z.string().min(3).max(120),
          repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "use owner/name"),
          plan: z.string().min(10).max(50_000),
          kind: kind.optional(),
          priority: z.number().int().min(1).max(5).optional(),
          ttl_minutes: z.number().int().min(5).max(60 * 24 * 14).optional(),
        }),
      },
      async ({ title, repo, plan, kind, priority, ttl_minutes }) => {
        const t = await postTask({ title, repo, plan, kind, priority, ttlMinutes: ttl_minutes });
        const next = t.status === "approved"
          ? "Auto-approve is on, so it is ready for an agent now."
          : "Waiting for William to approve it on the board.";
        return text(`Posted #${t.id} "${t.title}" (kind ${t.kind}, priority ${t.priority}). ${next}`);
      },
    );

    // ---------- shared ----------
    server.registerTool(
      "list_tasks",
      {
        title: "List tasks",
        description: "List tasks on the board, newest first. Optionally filter by status.",
        inputSchema: z.object({ status: z.enum(STATUSES).optional() }),
      },
      async ({ status }) => {
        const tasks = await listTasks(status);
        if (!tasks.length) return text("No tasks.");
        return text(tasks.map((t) => `#${t.id} [${t.status}] p${t.priority} ${t.kind}: ${t.title} (${t.repo})`).join("\n"));
      },
    );

    server.registerTool(
      "get_task",
      {
        title: "Get a task",
        description: "Read one task in full: header, plan, status and the agent's result.",
        inputSchema: z.object({ id: z.number().int().positive() }),
      },
      async ({ id }) => {
        const t = await getTask(id);
        return text(t ? await show(t) : `No task #${id}.`);
      },
    );

    server.registerTool(
      "list_agents",
      {
        title: "Show the routing table",
        description: "List every agent (node), the kinds of task it handles, and whether it is up (recent heartbeat).",
        inputSchema: z.object({}),
      },
      async () => {
        const agents = await listAgents();
        if (!agents.length) return text("No agents have announced yet.");
        return text(agents.map((a) =>
          `${a.alive ? "UP  " : "DOWN"} ${a.name}${a.mode === "hosted" ? ` [hosted: ${a.provider}/${a.model}]` : ""}: ${a.skills.join(", ")}`,
        ).join("\n"));
      },
    );

    // ---------- agents ----------
    server.registerTool(
      "announce",
      {
        title: "Announce skills (advertise routes)",
        description:
          "Call this first. Tell Pipes your agent name and the kinds of task you can do (e.g. ['code','tests']). " +
          "'general' is always included. You will only be routed tasks whose kind is in this list.",
        inputSchema: z.object({ worker: name, skills: z.array(kind).max(20) }),
      },
      async ({ worker, skills }) => {
        const a = await announce(worker, skills);
        return text(`Hello ${a.name}. Routing you: ${a.skills.join(", ")}.`);
      },
    );

    server.registerTool(
      "heartbeat",
      {
        title: "Heartbeat",
        description:
          `Say you are still alive. Extends the lease on tasks you hold by ${LEASE_MINUTES} minutes. ` +
          `If you hold a task and send no heartbeat for ${LEASE_MINUTES} minutes, it is given to another agent.`,
        inputSchema: z.object({ worker: name }),
      },
      async ({ worker }) => {
        const held = await heartbeat(worker);
        if (held === null) return text(`Unknown agent "${worker}". Call announce first.`);
        return text(held.length ? `Alive. Lease extended on #${held.join(", #")}.` : "Alive. You hold no tasks.");
      },
    );

    server.registerTool(
      "claim_next_task",
      {
        title: "Claim the next task (ACK)",
        description:
          "Take the best approved task routed to you: its kind matches your skills, highest priority first, then oldest. " +
          `It becomes 'working' with a ${LEASE_MINUTES}-minute lease. Read the CONVERSATION too: it holds answers to earlier questions. ` +
          "Send heartbeats during long work, then call finish_task, or ask_question if something is missing.",
        inputSchema: z.object({ worker: name, repo: z.string().optional() }),
      },
      async ({ worker, repo }) => {
        const r = await claimNext(worker, repo);
        if (!r.ok) return text(r.error);
        return text(r.task ? await show(r.task) : "Nothing routed to you right now.");
      },
    );

    server.registerTool(
      "send_message",
      {
        title: "Send a message",
        description:
          "Talk to another agent, to William, or to everyone. 'to' is an agent name (see list_agents), 'William', or 'all'. " +
          "Use it to share progress, hand over results, ask another agent something, or reply to a message. " +
          "Optionally link it to a task with task_id.",
        inputSchema: z.object({
          from: name,
          to: z.string().min(2).max(60),
          body: z.string().min(1).max(10_000),
          task_id: z.number().int().positive().optional(),
        }),
      },
      async ({ from, to, body, task_id }) => {
        const m = await sendMessage(from, to, body, task_id);
        return text(`Sent message ${m.id} to ${to}.`);
      },
    );

    server.registerTool(
      "read_inbox",
      {
        title: "Read your inbox (listen)",
        description:
          "Get new messages sent to you (or to 'all') since you last read, including answers to your questions. " +
          "Check it often: before claiming work, after finishing a task, and while waiting.",
        inputSchema: z.object({ agent: name }),
      },
      async ({ agent }) => {
        const msgs = await readInbox(agent);
        if (msgs === null) return text(`Unknown agent "${agent}". Call announce first.`);
        if (!msgs.length) return text("No new messages.");
        return text(msgs.map((m) => `[${m.id}] ${m.author} -> ${m.to_agent}${m.task_id ? ` (task #${m.task_id})` : ""}: ${m.body}`).join("\n"));
      },
    );

    server.registerTool(
      "ask_question",
      {
        title: "Ask a question (pause the task)",
        description:
          "Use when the plan is missing something or needs William's confirmation. The task pauses as 'blocked', " +
          "your lease is released, and the question shows on the board. When someone answers, the task returns to the queue " +
          "with the answer in its CONVERSATION. Do not guess on anything risky; ask.",
        inputSchema: z.object({ id: z.number().int().positive(), worker: name, question: z.string().min(5).max(5000) }),
      },
      async ({ id, worker, question }) => {
        const t = await ask(id, worker, question);
        return text(t ? `#${t.id} is now blocked. Your question is on the board. Move on to other work.` : `Could not ask on #${id}: you do not hold it.`);
      },
    );

    server.registerTool(
      "answer_task",
      {
        title: "Answer a question",
        description:
          "Reply on a task's conversation. If the task is blocked, this puts it back in the queue with your answer. " +
          "Use it to answer an agent's question, or to add details to any task.",
        inputSchema: z.object({ id: z.number().int().positive(), answer: z.string().min(1).max(10_000), from: name.optional() }),
      },
      async ({ id, answer, from }) => {
        const r = await reply(id, from ?? "planner", answer);
        if (!r) return text(`No task #${id}.`);
        return text(r.unblocked ? `Answered #${id}. It is back in the queue.` : `Added your note to #${id} (status: ${r.task.status}).`);
      },
    );

    server.registerTool(
      "finish_task",
      {
        title: "Finish a task",
        description:
          "Report back on a task you hold: what you changed, commit or PR link, test results, and anything William must do by hand.",
        inputSchema: z.object({
          id: z.number().int().positive(),
          worker: name,
          success: z.boolean(),
          result: z.string().min(1).max(20_000),
        }),
      },
      async ({ id, worker, success, result }) => {
        const t = await finish(id, worker, success, result);
        return text(t ? `#${t.id} marked ${t.status}.` : `Could not finish #${id}: you do not hold it (it may have been resent after your lease ran out).`);
      },
    );
  },
  {
    serverInfo: { name: "pipes", version: "0.6.0" },
    instructions:
      "Pipes is how agents and William communicate: talk and listen, ask and answer. " +
      "Announce yourself, check read_inbox often, reply with send_message, use ask_question instead of guessing, " +
      "and use post_task / claim_next_task for work that needs doing.",
  },
);
