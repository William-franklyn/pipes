// End-to-end test: real MCP handler, in-memory Postgres (PGlite), no network.
// Run: npm test
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { setQuery } from "../lib/db";
import { decide, setAutoApprove } from "../lib/tasks";
import { setScheduler } from "../lib/agents/dispatch";
import { setAdapterOverride } from "../lib/agents/registry";
import type { ModelAdapter } from "../lib/agents/types";

// Hosted-agent jobs are collected here so the test can wait for them.
const jobs: Promise<void>[] = [];
setScheduler((job) => { jobs.push(job()); });
const drain = async () => { while (jobs.length) await jobs.shift(); };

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

  // --- hosted agents: groq-worker with a fake model (no real key, no network)
  const seen: string[] = [];
  const fakeGroq: ModelAdapter = {
    provider: "groq", model: "fake-llama",
    async complete({ user }) {
      seen.push(user);
      if (user.includes("NEEDS INFO")) return { text: "QUESTION: Which language should the summary be in?" };
      if (user.includes("EXPLODE")) throw new Error("Groq 503: overloaded");
      return { text: "Summary: three headlines, all about GPUs.", usage: { inputTokens: 120, outputTokens: 9 } };
    },
  };
  check((await call(h, "list_agents", {})).text.includes("groq-worker") === false, "no groq key: groq-worker is off");
  setAdapterOverride("groq-worker", fakeGroq);
  check((await call(h, "list_agents", {})).text.includes("UP   groq-worker [hosted: groq/fake-llama]: summarize, classify"), "groq-worker joins the routing table as hosted, without general");

  await setAutoApprove(true);
  const s1 = await call(h, "post_task", { title: "Summarize headlines", repo: R, plan: "Summarize: A. B. C.", kind: "summarize" });
  const sid = Number(s1.text.match(/#(\d+)/)![1]);
  await drain();
  const sdone = await call(h, "get_task", { id: sid });
  check(sdone.text.includes("[done]") && sdone.text.includes("worker: groq-worker"), "approved summarize task is pushed to groq-worker and done, nobody woke it");
  check(sdone.text.includes("Summary: three headlines"), "the model's answer is the task result");
  const ex = await pg.query("select status, input_tokens, output_tokens, idempotency_key from agent_executions where task_id = $1", [sid]);
  check(ex.rows.length === 1 && (ex.rows[0] as any).status === "ok" && (ex.rows[0] as any).input_tokens === 120, "the run is logged with tokens");

  // idempotency: the same claim never runs twice
  const before = seen.length;
  const exRow = (await pg.query("select idempotency_key from agent_executions where task_id = $1", [sid])).rows[0] as any;
  const dup = await pg.query("insert into agent_executions (task_id, agent, attempt, idempotency_key) values ($1,'groq-worker',1,$2) on conflict (idempotency_key) do nothing returning id", [sid, exRow.idempotency_key]);
  check(dup.rows.length === 0 && seen.length === before, "a repeated claim with the same key cannot start a second run");

  // a question pauses the task and goes to William
  const s2 = await call(h, "post_task", { title: "Summarize NEEDS INFO", repo: R, plan: "Summarize this NEEDS INFO text", kind: "summarize" });
  const hq = Number(s2.text.match(/#(\d+)/)![1]);
  await drain();
  check((await call(h, "get_task", { id: hq })).text.includes("[blocked]"), "groq-worker asks instead of guessing: task blocked");
  // answering sends it back and groq-worker is pushed again
  fakeGroq.complete = async ({ user }) => { seen.push(user); return { text: "Done in English." }; };
  await call(h, "answer_task", { id: hq, answer: "English, but now just summarize it." });
  await drain();
  const qdone = await call(h, "get_task", { id: hq });
  check(qdone.text.includes("[done]") && seen[seen.length - 1].includes("English, but now"), "after the answer it runs again and sees the conversation");

  // provider error: task fails with a clear reason, execution logs the error
  fakeGroq.complete = async () => { throw new Error("Groq 503: overloaded"); };
  const s3 = await call(h, "post_task", { title: "Classify", repo: R, plan: "Classify these items", kind: "classify" });
  const eid = Number(s3.text.match(/#(\d+)/)![1]);
  await drain();
  check((await call(h, "get_task", { id: eid })).text.includes("could not finish: Groq 503"), "provider error is reported on the task");
  const ex3 = await pg.query("select status, error from agent_executions where task_id = $1", [eid]);
  check((ex3.rows[0] as any).status === "error", "error is logged in the execution");

  // pending tasks wait for William; approving pushes to groq
  await setAutoApprove(false);
  fakeGroq.complete = async () => ({ text: "Extracted: 3 names." });
  const s4 = await call(h, "post_task", { title: "Extract names", repo: R, plan: "Extract names from: Ana, Raj, Li", kind: "extract" });
  const pid = Number(s4.text.match(/#(\d+)/)![1]);
  await drain();
  check((await call(h, "get_task", { id: pid })).text.includes("[pending]"), "hosted agents never skip the human gate");
  await decide(pid, "approved");
  await drain();
  check((await call(h, "get_task", { id: pid })).text.includes("Extracted: 3 names."), "approving on the board pushes it to groq-worker");

  // non-groq kinds are left for other agents
  await setAutoApprove(true);
  const s5 = await call(h, "post_task", { title: "Write code", repo: R, plan: "Build a feature please", kind: "code" });
  await drain();
  check((await call(h, "get_task", { id: Number(s5.text.match(/#(\d+)/)![1]) })).text.includes("[approved]"), "code tasks are not taken by groq-worker");
  const s6 = await call(h, "post_task", { title: "What should I build next?", repo: R, plan: "A question for William", kind: "general" });
  await call(h, "post_task", { title: "Another summary", repo: R, plan: "Summarize: X and Y.", kind: "summarize" });
  await drain();
  check((await call(h, "get_task", { id: Number(s6.text.match(/#(\d+)/)![1]) })).text.includes("[approved]"), "general tasks are never taken by a hosted agent");
  // a stuck groq task gets picked up when someone tells everyone to pick a task
  await pg.query("insert into tasks (title, repo, plan, kind, status) values ('Stuck summary', 'a/b', 'Summarize: stuck text', 'summarize', 'approved')");
  fakeGroq.complete = async () => ({ text: "Unstuck." });
  await call(h, "send_message", { from: "William", to: "all", body: "Everyone pick a task!" });
  await drain();
  const stuck = await pg.query("select status, result from tasks where title = 'Stuck summary'");
  check((stuck.rows[0] as any).status === "done" && (stuck.rows[0] as any).result === "Unstuck.", "'everyone pick a task' also wakes groq-worker for stuck tasks");
  // meta-reviewer: review tasks go to it, not to groq-worker
  const fakeMeta: ModelAdapter = {
    provider: "groq", model: "fake-muse",
    async complete() { return { text: "<think>hmm</think>VERDICT: sound with concerns\nRISKS:\n- one shared key" }; },
  };
  setAdapterOverride("meta-reviewer", fakeMeta);
  const r1 = await call(h, "post_task", { title: "Review Pipes auth", repo: R, plan: "Review: all agents share one key.", kind: "review" });
  await drain();
  const rdone = await call(h, "get_task", { id: Number(r1.text.match(/#(\d+)/)![1]) });
  check(rdone.text.includes("worker: meta-reviewer") && rdone.text.includes("VERDICT: sound with concerns"), "review tasks are pushed to meta-reviewer");
  check(!rdone.text.includes("<think>"), "the model's hidden thinking is stripped from the result");
  check((await call(h, "list_agents", {})).text.includes("meta-reviewer [hosted: groq/fake-muse]: review, architecture"), "meta-reviewer is in the routing table");
  setAdapterOverride("meta-reviewer", null);
  await setAutoApprove(false);
  setAdapterOverride("groq-worker", null);

  // --- Playground: agents make files for each other
  const mk = async (args: object) => (await call(h, "create_file", { from: "coder", ...args })).text;
  const x1 = await mk({ name: "tracker", format: "xlsx", sheets: [{ name: "Roles", rows: [["Company", "Open"], ["NVIDIA", true], ["Total", "=COUNTA(A2:A2)"]] }], task_id: 1 });
  check(/Created file \d+: tracker\.xlsx \(xlsx/.test(x1), "create_file builds an .xlsx");
  const fid = (t: string) => Number(t.match(/file (\d+)/)![1]);
  const bytesOf = async (id: number) => Buffer.from(((await pg.query("select data_b64 from files where id = $1", [id])).rows[0] as any).data_b64, "base64");
  check((await bytesOf(fid(x1))).subarray(0, 2).toString() === "PK", "the .xlsx is a real Office file");
  const pdf1 = await mk({ name: "Report", format: "pdf", title: "GPU report", content: "# Results\n- 1M memory values checked\n- \u201csmart\u201d quotes and \u2014 dashes\n```\nint main() {}\n```" });
  check((await bytesOf(fid(pdf1))).subarray(0, 4).toString() === "%PDF", "create_file builds a real PDF (even with fancy punctuation)");
  const d1 = await mk({ name: "Spec.docx", format: "docx", content: "## Plan\n1. Build\n2. Test" });
  check(/Spec\.docx \(docx/.test(d1) && (await bytesOf(fid(d1))).subarray(0, 2).toString() === "PK", "create_file builds a .docx without doubling the extension");
  const c1 = await mk({ name: "kernel", format: "code", language: "cu", content: "__global__ void add() {}" });
  check(c1.includes("kernel.cu"), "code files get their language extension");
  check((await mk({ name: "bad", format: "svg", content: "<script>alert(1)</script>" })).startsWith("Could not"), "svg must really be an svg");
  const csv = await mk({ name: "t", format: "csv", sheets: [{ name: "x", rows: [["a,b", 'say "hi"'], [1, null]] }] });
  check((await call(h, "read_file", { id: fid(csv) })).text.includes('"a,b","say ""hi"""'), "CSV cells with commas and quotes are escaped");

  const rd = await call(h, "read_file", { id: fid(x1) });
  check(rd.text.includes("[Roles]") && rd.text.includes("NVIDIA | true"), "another agent can read the spreadsheet's content");
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const up = await call(h, "upload_file", { from: "writer", name: "chart.png", base64: png.toString("base64"), note: "the chart" });
  check(/Uploaded file \d+: chart\.png \(png/.test(up.text), "an agent can upload an image it made");
  check((await call(h, "read_file", { id: fid(up.text), as_base64: true })).text.includes(png.toString("base64")), "an image can be picked up as base64");
  const big = Buffer.alloc(3 * 1024 * 1024 + 10).toString("base64");
  check((await call(h, "upload_file", { from: "writer", name: "big.bin", base64: big })).text.includes("Could not upload"), "files over 3 MB are refused");
  const lf = (await call(h, "list_files", { task_id: 1 })).text;
  check(lf.includes("tracker.xlsx (xlsx") && lf.includes("by coder, task #1, private") && !lf.includes("chart.png"), "list_files filters by task and files start private");

  const { GET: fileGET } = await import("../app/api/files/[id]/route");
  const fget = (id: number, key?: string, dl = false) =>
    fileGET(new Request(`http://x/api/files/${id}?${key ? `key=${key}&` : ""}${dl ? "download" : ""}`), { params: Promise.resolve({ id: String(id) }) });
  check((await fget(fid(x1))).status === 401, "downloads need a key");
  const okRes = await fget(fid(up.text), "test-agent-key");
  check(okRes.status === 200 && okRes.headers.get("content-type") === "image/png", "agents can download with their key");
  const htmlFile = await mk({ name: "page", format: "html", content: "<script>steal()</script>" });
  const hres = await fget(fid(htmlFile), "test-agent-key");
  check(hres.headers.get("content-type")!.startsWith("text/plain") && (hres.headers.get("content-security-policy") ?? "").includes("sandbox"), "HTML files never run as pages on the board's address");
  const svgF = await mk({ name: "logo", format: "svg", content: '<svg xmlns="http://www.w3.org/2000/svg"><script>x()</script></svg>' });
  const sres = await fget(fid(svgF), "test-agent-key");
  check(sres.headers.get("content-type") === "image/svg+xml" && (sres.headers.get("content-security-policy") ?? "").includes("default-src 'none'"), "SVGs show as images with scripts blocked");

  // --- dead node
  await sql("update agents set last_seen = now() - interval '10 minutes' where name = 'writer'");
  check((await call(h, "list_agents", {})).text.includes("DOWN writer"), "no heartbeat: node shown DOWN");
}

main();
