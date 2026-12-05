// End-to-end test: real MCP handler, in-memory Postgres (PGlite), no network.
// Run: npm test
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { setQuery } from "../lib/db";
import { decide, setAutoApprove } from "../lib/tasks";

process.env.PIPES_AGENT_KEY = "test-agent-key";

let id = 0;
async function call(handler: (r: Request) => Promise<Response>, name: string, args: object, key = "test-agent-key") {
  const res = await handler(new Request(`http://x/api/mcp?key=${key}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }),
  }));
  const body = await res.text();
  if (res.status !== 200) return { status: res.status, text: body };
  const json = body.startsWith("{") ? JSON.parse(body) : JSON.parse(body.split("\n").find((l) => l.startsWith("data:"))!.slice(5));
  return { status: 200, text: json.result?.content?.[0]?.text ?? JSON.stringify(json) };
}

function check(ok: boolean, msg: string) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`);
  if (!ok) process.exitCode = 1;
}

async function main() {
  const pg = new PGlite();
  await pg.exec(readFileSync("db/schema.sql", "utf8"));
  setQuery(async (text, params = []) => (await pg.query(text, params as any[])).rows as Record<string, unknown>[]);

  const { GET: handle } = await import("../app/api/mcp/route");
  const h = handle as unknown as (r: Request) => Promise<Response>;

  const bad = await call(h, "list_tasks", {}, "wrong");
  check(bad.status === 401, "wrong key is refused");

  // initialize handshake works
  const init = await h(new Request("http://x/api/mcp?key=test-agent-key", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }),
  }));
  check(init.status === 200, `initialize returns 200 (got ${init.status})`);

  const posted = await call(h, "post_task", { title: "Add README badge", repo: "William-franklyn/Market-radar", plan: "1. Open README.md\n2. Add a badge" });
  check(posted.text.includes("Posted #1"), `post_task: ${posted.text}`);

  const early = await call(h, "claim_next_task", { worker: "claude-code" });
  check(early.text.includes("Nothing approved"), "pending task cannot be claimed");

  await decide(1, "approved");
  const claimed = await call(h, "claim_next_task", { worker: "claude-code" });
  check(claimed.text.includes("#1 [working]"), "approved task gets claimed");

  const wrongWorker = await call(h, "finish_task", { id: 1, worker: "someone-else", success: true, result: "x" });
  check(wrongWorker.text.startsWith("Could not"), "other worker cannot finish it");

  const done = await call(h, "finish_task", { id: 1, worker: "claude-code", success: true, result: "Committed abc123" });
  check(done.text.includes("marked done"), `finish_task: ${done.text}`);

  const got = await call(h, "get_task", { id: 1 });
  check(got.text.includes("RESULT:\nCommitted abc123"), "planner can read the result");

  const list = await call(h, "list_tasks", { status: "done" });
  check(list.text.includes("#1 [done]"), "list_tasks filters by status");

  await setAutoApprove(true);
  const auto = await call(h, "post_task", { title: "Auto task", repo: "William-franklyn/pipes", plan: "Do a small thing" });
  check(auto.text.includes("Auto-approve is on"), "auto-approve: task is approved on arrival");
  const autoClaim = await call(h, "claim_next_task", { worker: "claude-code" });
  check(autoClaim.text.includes("#2 [working]"), "auto-approve: worker can claim it right away");

  await setAutoApprove(false);
  const manual = await call(h, "post_task", { title: "Manual task", repo: "William-franklyn/pipes", plan: "Another small thing" });
  check(manual.text.includes("Waiting for William"), "auto-approve off: back to manual approval");
}

main();
