import { approve, isAdmin, login, logout, reject, toggleAutoApprove } from "./actions";
import { getAutoApprove, listAgents, listTasks, type Agent, type Task } from "../lib/tasks";

export const dynamic = "force-dynamic";

const COLUMNS: { title: string; statuses: Task["status"][] }[] = [
  { title: "Waiting for you", statuses: ["pending"] },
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

      <Nodes agents={agents} />

      <section className="board">
        {COLUMNS.map((col) => {
          const items = tasks.filter((t) => col.statuses.includes(t.status));
          return (
            <div className="column" key={col.title}>
              <h2>{col.title} <span>{items.length}</span></h2>
              {items.map((t) => <Card key={t.id} t={t} />)}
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
            <span className="meta">{a.skills.join(" · ")}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function Card({ t }: { t: Task }) {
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
