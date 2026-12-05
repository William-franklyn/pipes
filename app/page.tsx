import { approve, isAdmin, login, logout, reject, toggleAutoApprove } from "./actions";
import { getAutoApprove, listTasks, type Task } from "../lib/tasks";

export const dynamic = "force-dynamic";

const COLUMNS: { title: string; statuses: Task["status"][] }[] = [
  { title: "Waiting for you", statuses: ["pending"] },
  { title: "Approved", statuses: ["approved"] },
  { title: "Working", statuses: ["working"] },
  { title: "Finished", statuses: ["done", "failed", "rejected"] },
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

  const [tasks, auto] = await Promise.all([listTasks(undefined, 200), getAutoApprove()]);

  return (
    <main>
      <header>
        <h1>Pipes</h1>
        <p>Plans come in from Claude. You approve. Claude Code does the work and reports back.</p>
        <form action={toggleAutoApprove}>
          <input type="hidden" name="on" value={auto ? "false" : "true"} />
          <button className={auto ? "auto on" : "auto ghost"}>
            Auto-approve: {auto ? "ON" : "OFF"}
          </button>
        </form>
        <form action={logout}><button className="ghost">Log out</button></form>
      </header>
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

function Card({ t }: { t: Task }) {
  return (
    <article className={`card ${t.status}`}>
      <div className="meta">#{t.id} · {t.repo} · <b>{t.status}</b></div>
      <h3>{t.title}</h3>
      <details open={t.status === "pending"}>
        <summary>Plan</summary>
        <pre>{t.plan}</pre>
      </details>
      {t.result && (
        <details open>
          <summary>Result{t.worker ? ` from ${t.worker}` : ""}</summary>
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
