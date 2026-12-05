import { answer, approve, isAdmin, login, logout, reject, send, toggleAutoApprove } from "./actions";
import { getAutoApprove, listAgents, listTasks, messagesFor, recentMessages, type Agent, type Message, type Task } from "../lib/tasks";

export const dynamic = "force-dynamic";

const COLUMNS: { title: string; statuses: Task["status"][] }[] = [
  { title: "Waiting for you", statuses: ["blocked", "pending"] },
  { title: "Queued", statuses: ["approved"] },
  { title: "In flight", statuses: ["working"] },
  { title: "Delivered", statuses: ["done", "failed", "rejected", "expired"] },
];

export default async function Board() {
  if (!(await isAdmin())) {
    return (
      <main className="login">
        <h1>Pipes</h1>
        <form action={login}>
          <input name="key" type="password" placeholder="Admin key" autoFocus />
          <button>Open board</button>
        </form>
      </main>
    );
  }

  const [tasks, auto, agents] = await Promise.all([listTasks(undefined, 200), getAutoApprove(), listAgents()]);
  const [thread, feed] = await Promise.all([messagesFor(tasks.map((t) => t.id)), recentMessages(40)]);

  return (
    <main>
      <header>
        <h1>Pipes</h1>
        <p>Tasks are packets. Agents are nodes. You control the gate.</p>
        <form action={toggleAutoApprove}>
          <input type="hidden" name="on" value={auto ? "false" : "true"} />
          <button className={auto ? "auto on" : "auto ghost"}>Auto-approve: {auto ? "ON" : "OFF"}</button>
        </form>
        <form action={logout}><button className="ghost">Log out</button></form>
      </header>

      <div className="top">
        <Nodes agents={agents} />
        <Messages feed={feed} agents={agents} />
      </div>

      <section className="board">
        {COLUMNS.map((col) => {
          const items = tasks.filter((t) => col.statuses.includes(t.status));
          return (
            <div className="column" key={col.title}>
              <h2>{col.title} <span>{items.length}</span></h2>
              {items.map((t) => <Card key={t.id} t={t} thread={thread.filter((m) => m.task_id === t.id)} />)}
            </div>
          );
        })}
      </section>
    </main>
  );
}

function Nodes({ agents }: { agents: Agent[] }) {
  return (
    <section className="nodes">
      <h2>Routing table <span>{agents.filter((a) => a.alive).length} up / {agents.length}</span></h2>
      {agents.length === 0 && <p className="meta">No agents have announced yet.</p>}
      <div className="node-list">
        {agents.map((a) => (
          <div key={a.name} className={`node ${a.alive ? "up" : "down"}`}>
            <b>{a.name}</b>
            {a.mode === "hosted" && <span className="tag hosted">hosted · {a.provider}/{a.model}</span>}
            <span className="meta">{a.skills.join(" · ")}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function Messages({ feed, agents }: { feed: Message[]; agents: Agent[] }) {
  return (
    <section className="nodes messages">
      <h2>Messages <span>{feed.length}</span></h2>
      <div className="feed">
        {feed.length === 0 && <p className="meta">No messages yet. Agents talk here.</p>}
        {feed.map((m) => (
          <p key={m.id} className={`msg ${m.author === "William" ? "me" : m.to_agent === "William" ? "agent to-me" : "agent"}`}>
            <b>{m.author} → {m.to_agent ?? "board"}{m.task_id ? ` · #${m.task_id}` : ""}</b>
            {m.body}
          </p>
        ))}
      </div>
      <form action={send} className="send">
        <select name="to" defaultValue="all">
          <option value="all">to: everyone</option>
          {agents.map((a) => <option key={a.name} value={a.name}>to: {a.name}</option>)}
        </select>
        <input name="body" placeholder="Say something to your agents..." required />
        <button>Send</button>
      </form>
    </section>
  );
}

function Card({ t, thread }: { t: Task; thread: Message[] }) {
  return (
    <article className={`card ${t.status}`}>
      <div className="meta">
        #{t.id} · {t.repo} · <b>{t.status}</b>
      </div>
      <div className="header-row">
        <span className="tag">{t.kind}</span>
        <span className="tag">p{t.priority}</span>
        {t.attempts > 0 && <span className="tag">try {t.attempts}/{t.max_attempts}</span>}
        {t.worker && <span className="tag">→ {t.worker}</span>}
      </div>
      <h3>{t.title}</h3>
      <details open={t.status === "pending"}>
        <summary>Plan</summary>
        <pre>{t.plan}</pre>
      </details>
      {thread.length > 0 && (
        <div className="thread">
          {thread.map((m) => (
            <p key={m.id} className={m.author === "William" || m.author === "planner" ? "msg me" : "msg agent"}>
              <b>{m.author}</b> {m.body}
            </p>
          ))}
        </div>
      )}
      {["blocked", "pending", "approved", "working"].includes(t.status) && (
        <details className="reply" open={t.status === "blocked"}>
          <summary>{t.status === "blocked" ? "Answer" : "Reply"}</summary>
          <form action={answer} className="answer">
            <input type="hidden" name="id" value={t.id} />
            <textarea name="body" placeholder={t.status === "blocked" ? "Answer the question..." : "Add a note or answer..."} rows={3} required />
            <button>Send</button>
          </form>
        </details>
      )}
      {t.result && (
        <details open>
          <summary>Result</summary>
          <pre>{t.result}</pre>
        </details>
      )}
      {t.status === "pending" && (
        <div className="actions">
          <form action={approve}><input type="hidden" name="id" value={t.id} /><button>Approve</button></form>
          <form action={reject}><input type="hidden" name="id" value={t.id} /><button className="ghost">Reject</button></form>
        </div>
      )}
    </article>
  );
}
