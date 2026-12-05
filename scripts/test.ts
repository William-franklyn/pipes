// End-to-end test: real MCP handler, in-memory Postgres (PGlite), no network.
// Run: npm test
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { setQuery } from "../lib/db";
import { decide, setAutoApprove } from "../lib/tasks";

process.env.PIPES_AGENT_KEY = "test-agent-key";

let rpcId = 0;
type H = (r: Request) => Promise<Response>;
async function call(h: H, name: string, args: object, key = "test-agent-key") {
  const res = await h(new Request(`http://x/api/mcp?key=${key}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }),
  }));
  const body = await res.text();
  if (res.status !== 200) return { status: res.status, text: body };
  const json = body.startsWith("{") ? JSON.parse(body) : JSON.parse(body.split("\n").find((l) => l.startsWith("data:"))!.slice(5));
  return { status: 200, text: (json.result?.content?.[0]?.text ?? JSON.stringify(json)) as string };
}

function check(ok: boolean, msg: string) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`);
  if (!ok) process.exitCode = 1;
}

async function main() {
  const pg = new PGlite();
  await pg.exec(readFileSync("db/schema.sql", "utf8"));
  setQuery(async (text, params = []) => (await pg.query(text, params as any[])).rows as Record<string, unknown>[]);
  const sql = (s: string) => pg.exec(s);

  const { POST } = await import("../app/api/mcp/route");
  const h = POST as unknown as H;
  const R = "William-franklyn/pipes";

  // --- auth + handshake
  check((await call(h, "list_tasks", {}, "wrong")).status === 401, "wrong key is refused");
  const init = await h(new Request("http://x/api/mcp?key=test-agent-key", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }),
  }));
  check(init.status === 200, "initialize returns 200");

  // --- approval gate
  const p1 = await call(h, "post_task", { title: "Fix README", repo: R, plan: "Fix typos in README", kind: "docs" });
  check(p1.text.includes("Posted #1") && p1.text.includes("Waiting"), "task starts pending");
  check((await call(h, "claim_next_task", { worker: "coder" })).text.includes("Unknown agent"), "must announce before claiming");

  // --- announce = advertise routes
  check((await call(h, "announce", { worker: "coder", skills: ["code", "tests"] })).text.includes("code, tests"), "coder announces code, tests");
  await call(h, "announce", { worker: "writer", skills: ["docs"] });
  check((await call(h, "list_agents", {})).text.includes("UP   coder"), "routing table shows coder up");

  check((await call(h, "claim_next_task", { worker: "writer" })).text.includes("Nothing routed"), "pending task cannot be claimed");
  await decide(1, "approved");

  // --- routing by kind
  check((await call(h, "claim_next_task", { worker: "coder" })).text.includes("Nothing routed"), "docs task is NOT routed to coder");
  const w = await call(h, "claim_next_task", { worker: "writer" });
  check(w.text.includes("#1 [working]") && w.text.includes("attempt 1/3"), "docs task routed to writer (ACK, attempt 1)");

  // --- priority
  await setAutoApprove(true);
  await call(h, "post_task", { title: "Low", repo: R, plan: "low priority code", kind: "code", priority: 1 });
  await call(h, "post_task", { title: "Urgent", repo: R, plan: "urgent code fix", kind: "code", priority: 5 });
  const c = await call(h, "claim_next_task", { worker: "coder" });
  check(c.text.includes("Urgent"), "highest priority goes first");

  // --- heartbeat extends lease
  const hb = await call(h, "heartbeat", { worker: "coder" });
  check(hb.text.includes("#3"), "heartbeat extends lease on held task");

  // --- lease expiry = retransmit
  await sql("update tasks set lease_until = now() - interval '1 minute' where id = 3");
  const list = await call(h, "list_tasks", { status: "approved" });
  check(list.text.includes("#3 [approved]"), "silent agent: task is resent to the queue");
  check((await call(h, "finish_task", { id: 3, worker: "coder", success: true, result: "x" })).text.startsWith("Could not"), "old holder cannot finish a resent task");

  // --- out of retries
  await sql("update tasks set attempts = 3 where id = 3");
  await call(h, "claim_next_task", { worker: "coder" }); // reclaims #3 (now attempt 4 of 3)
  await sql("update tasks set lease_until = now() - interval '1 minute' where id = 3");
  const failed = await call(h, "get_task", { id: 3 });
  check(failed.text.includes("[failed]") && failed.text.includes("gave up"), "after max attempts, task fails");

  // --- TTL
  await call(h, "post_task", { title: "Stale", repo: R, plan: "will expire soon", kind: "code", ttl_minutes: 5 });
  await sql("update tasks set expires_at = now() - interval '1 minute' where title = 'Stale'");
  check((await call(h, "list_tasks", { status: "expired" })).text.includes("Stale"), "TTL: unclaimed task expires");

  // --- finish
  const done = await call(h, "finish_task", { id: 1, worker: "writer", success: true, result: "Committed abc123" });
  check(done.text.includes("marked done"), "holder finishes the task");
  check((await call(h, "get_task", { id: 1 })).text.includes("RESULT:\nCommitted abc123"), "planner reads the result");

  // --- auto-approve off
  await setAutoApprove(false);
  check((await call(h, "post_task", { title: "Manual", repo: R, plan: "needs a human" })).text.includes("Waiting"), "auto-approve off: back to manual");

  // --- questions: agent asks, task pauses, answer sends it back
  await setAutoApprove(true);
  await call(h, "post_task", { title: "Needs info", repo: R, plan: "Change the button color", kind: "docs" });
  const q1 = await call(h, "claim_next_task", { worker: "writer" });
  const qid = Number(q1.text.match(/#(\d+)/)![1]);
  const asked = await call(h, "ask_question", { id: qid, worker: "writer", question: "Which color?" });
  check(asked.text.includes("blocked"), "agent can ask a question; task becomes blocked");
  check((await call(h, "claim_next_task", { worker: "writer" })).text.includes("Nothing routed"), "blocked task is not routed");
  check((await call(h, "ask_question", { id: qid, worker: "coder", question: "hello there" })).text.startsWith("Could not"), "only the holder can ask");
  const ans = await call(h, "answer_task", { id: qid, answer: "Use green." });
  check(ans.text.includes("back in the queue"), "answer puts it back in the queue");
  const again = await call(h, "claim_next_task", { worker: "writer" });
  check(again.text.includes("writer: Which color?") && again.text.includes("planner: Use green."), "worker sees the question and answer");
  check(again.text.includes("attempt 1/3"), "asking does not use up a retry");
  check((await call(h, "read_inbox", { agent: "writer" })).text.includes("planner -> writer (task #"), "the answer also lands in the asker's inbox");
  await setAutoApprove(false);

  // --- talking and listening
  const dm = await call(h, "send_message", { from: "coder", to: "writer", body: "I finished the API. Can you write the docs?" });
  check(dm.text.includes("Sent message"), "agent sends a direct message");
  const inbox = await call(h, "read_inbox", { agent: "writer" });
  check(inbox.text.includes("coder -> writer: I finished the API"), "the other agent hears it in its inbox");
  check((await call(h, "read_inbox", { agent: "writer" })).text === "No new messages.", "inbox only shows new messages");
  check((await call(h, "read_inbox", { agent: "coder" })).text.includes("planner -> writer") === false, "agents do not read each other's mail");
  await call(h, "send_message", { from: "planner", to: "all", body: "Standup in 5" });
  check((await call(h, "read_inbox", { agent: "coder" })).text.includes("Standup in 5"), "broadcast reaches everyone");
  const wInbox = await call(h, "read_inbox", { agent: "writer" });
  check(wInbox.text.includes("Standup in 5"), "broadcast reaches the other agent too");
  // the answer to writer's earlier question was addressed back to writer
  await call(h, "send_message", { from: "coder", to: "William", body: "Need a key for Stripe" });
  check((await call(h, "read_inbox", { agent: "coder" })).text === "No new messages.", "you do not hear your own messages");

  // --- dead node
  await sql("update agents set last_seen = now() - interval '10 minutes' where name = 'writer'");
  check((await call(h, "list_agents", {})).text.includes("DOWN writer"), "no heartbeat: node shown DOWN");
}

main();
