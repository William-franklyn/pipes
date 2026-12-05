import { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import { claimNext, finish, getTask, listTasks, postTask, STATUSES, type Task } from "./tasks";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

function show(t: Task) {
  return [
    `#${t.id} [${t.status}] ${t.title}`,
    `repo: ${t.repo}`,
    t.worker ? `worker: ${t.worker}` : null,
    `\nPLAN:\n${t.plan}`,
    t.result ? `\nRESULT:\n${t.result}` : null,
  ].filter(Boolean).join("\n");
}

export const mcpHandler = createMcpHandler(
  (server) => {
    // PLANNER side (Claude in chat)
    server.registerTool(
      "post_task",
      {
        title: "Post a task",
        description:
          "Put a plan on the Pipes board. It waits for William to approve it, unless he has turned on auto-approve. " +
          "Write the plan as complete, step-by-step instructions a coding agent can follow without any other context.",
        inputSchema: z.object({
          title: z.string().min(3).max(120),
          repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "use owner/name"),
          plan: z.string().min(10).max(50_000),
        }),
      },
      async ({ title, repo, plan }) => {
        const t = await postTask(title, repo, plan);
        const next = t.status === "approved"
          ? "Auto-approve is on, so it is ready for a worker now."
          : "Waiting for William to approve it on the board.";
        return text(`Posted #${t.id} "${t.title}". ${next}`);
      },
    );

    // BOTH sides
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
        return text(tasks.map((t) => `#${t.id} [${t.status}] ${t.title} (${t.repo})`).join("\n"));
      },
    );

    server.registerTool(
      "get_task",
      {
        title: "Get a task",
        description: "Read one task in full: its plan, status and the worker's result.",
        inputSchema: z.object({ id: z.number().int().positive() }),
      },
      async ({ id }) => {
        const t = await getTask(id);
        return text(t ? show(t) : `No task #${id}.`);
      },
    );

    // WORKER side (Claude Code)
    server.registerTool(
      "claim_next_task",
      {
        title: "Claim the next approved task",
        description:
          "Take the oldest APPROVED task and mark it 'working' under your worker name. " +
          "Only approved tasks can be claimed. Follow the plan, then call finish_task.",
        inputSchema: z.object({
          worker: z.string().min(2).max(60),
          repo: z.string().optional(),
        }),
      },
      async ({ worker, repo }) => {
        const t = await claimNext(worker, repo);
        return text(t ? show(t) : "Nothing approved right now.");
      },
    );

    server.registerTool(
      "finish_task",
      {
        title: "Finish a task",
        description:
          "Report back on a task you claimed: what you changed, commit or PR link, test results, and anything William must do by hand.",
        inputSchema: z.object({
          id: z.number().int().positive(),
          worker: z.string(),
          success: z.boolean(),
          result: z.string().min(1).max(20_000),
        }),
      },
      async ({ id, worker, success, result }) => {
        const t = await finish(id, worker, success, result);
        return text(t ? `#${t.id} marked ${t.status}.` : `Could not finish #${id}: it is not 'working' under worker "${worker}".`);
      },
    );
  },
  { serverInfo: { name: "pipes", version: "0.1.0" } },
);
