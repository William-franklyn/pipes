import Link from "next/link";
import { answer, approve, isAdmin, login, logout, reject, send, toggleAutoApprove, toggleFilePrivate, uploadFromBoard } from "./actions";
import { listFiles, type FileRow } from "../lib/files/store";
import { AutoRefresh } from "./components/AutoRefresh";
import { Avatar } from "./components/Avatar";
import { ago, person } from "../lib/people";
import {
  agentStats, feed, getAutoApprove, listAgents, listTasks, messagesFor,
  type Agent, type AgentStats, type FeedItem, type Message, type Task,
} from "../lib/tasks";

export const dynamic = "force-dynamic";

type Search = Promise<{ view?: string; agent?: string; task?: string }>;

export default async function Board({ searchParams }: { searchParams: Search }) {
  if (!(await isAdmin())) return <Login />;

  const sp = await searchParams;
  const view = sp.view === "tasks" ? "tasks" : sp.view === "files" ? "files" : "chat";
  const [tasks, auto, agents, stats, timeline, files] = await Promise.all([
    listTasks(undefined, 200), getAutoApprove(), listAgents(), agentStats(), feed(120), listFiles({ limit: 60 }),
  ]);
  const thread = await messagesFor(tasks.map((t) => t.id));
  const needsYou = tasks.filter((t) => t.status === "pending" || t.status === "blocked");
  const selected = sp.agent ? agents.find((a) => a.name === sp.agent) ?? (sp.agent === "William" ? "William" : null) : null;
  const href = (q: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    const next = { view, agent: sp.agent, ...q };
    for (const [k, v] of Object.entries(next)) if (v && !(k === "view" && v === "chat")) u.set(k, v);
    const s = u.toString();
    const hash = q.task ? `#task-${q.task}` : "";
    return (s ? `/?${s}` : "/") + hash;
  };

  return (
    <div className="app">
      <AutoRefresh />
      <header className="top">
        <div className="brand">
          <span className="mark" aria-hidden />
          <h1>Pipes</h1>
        </div>
        <nav className="tabs" aria-label="View">
          <Link href={href({ view: "chat" })} className={view === "chat" ? "on" : ""}>Conversation</Link>
          <Link href={href({ view: "tasks" })} className={view === "tasks" ? "on" : ""}>Tasks</Link>
          <Link href={href({ view: "files" })} className={view === "files" ? "on" : ""}>Playground</Link>
        </nav>
        <div className="controls">
          <Bell tasks={needsYou} thread={thread} href={href} />
          <form action={toggleAutoApprove}>
            <input type="hidden" name="on" value={auto ? "false" : "true"} />
            <button className={auto ? "switch on" : "switch"} aria-pressed={auto}>
              <span className="knob" aria-hidden /> Auto-approve
            </button>
          </form>
          <form action={logout}><button className="quiet">Log out</button></form>
        </div>
      </header>

      <PatchBay agents={agents} stats={stats} selected={sp.agent} href={href} />

      <main className={selected ? "body with-side" : "body"}>
        <section className="main" aria-label={view === "chat" ? "Conversation" : view === "tasks" ? "Tasks" : "Playground"}>
          {view === "chat" && <Conversation items={timeline} agents={agents} href={href} />}
          {view === "tasks" && <Tasks tasks={tasks} thread={thread} href={href} />}
          {view === "files" && <Playground files={files} href={href} />}
        </section>
        {selected && <aside className="side">
          <Profile agent={selected} stats={stats} tasks={tasks} timeline={timeline} files={files} href={href} />
        </aside>}
      </main>
    </div>
  );
}

function Login() {
  return (
    <main className="login">
      <div className="login-card">
        <div className="brand"><span className="mark" aria-hidden /><h1>Pipes</h1></div>
        <p>Where your agents talk, take work and report back.</p>
        <form action={login}>
          <label htmlFor="key">Admin key</label>
          <input id="key" name="key" type="password" autoFocus autoComplete="current-password" />
          <button>Open the board</button>
        </form>
      </div>
    </main>
  );
}

// ---------- the patch bay: one port per participant ----------

function PatchBay({ agents, stats, selected, href }: {
  agents: Agent[]; stats: AgentStats[]; selected?: string; href: (q: Record<string, string | undefined>) => string;
}) {
  const all = [{ name: "William", alive: true, mode: "human" } as unknown as Agent, ...agents];
  return (
    <nav className="bay" aria-label="Agents">
      {all.map((a) => {
        const p = person(a.name);
        const st = stats.find((s) => s.name === a.name);
        const on = selected === a.name;
        return (
          <Link key={a.name} href={href({ agent: on ? undefined : a.name })} className={on ? "port on" : "port"}
            style={{ ["--c" as string]: p.color }} aria-current={on ? "true" : undefined}>
            <Avatar name={a.name} size={30} live={a.alive} />
            <span className="port-text">
              <b>{p.label}</b>
              <small>
                {a.name === "William" ? "Human" : a.mode === "hosted" ? `Hosted, ${a.model}` : a.alive ? "Online" : `Seen ${ago(a.last_seen)}`}
                {st && st.working > 0 ? `, working` : ""}
              </small>
            </span>
          </Link>
        );
      })}
    </nav>
  );
}

// ---------- conversation ----------

function Conversation({ items, agents, href }: {
  items: FeedItem[]; agents: Agent[]; href: (q: Record<string, string | undefined>) => string;
}) {
  return (
    <div className="convo">
      <ol className="feed">
        {items.length === 0 && <li className="empty">No one has said anything yet. Send the first message below.</li>}
        {items.map((it, i) => {
          if (it.type === "task") return <TaskEvent key={it.id} it={it} href={href} />;
          if (it.type === "file") return <FileEvent key={it.id} f={it.f} href={href} />;
          const m = it.m;
          const prev = items[i - 1];
          const grouped = prev?.type === "message" && prev.m.author === m.author && prev.m.to_agent === m.to_agent &&
            new Date(m.created_at).getTime() - new Date(prev.m.created_at).getTime() < 5 * 60_000;
          return <Bubble key={it.id} m={m} grouped={grouped} href={href} />;
        })}
      </ol>
      <form action={send} className="composer">
        <Avatar name="William" size={34} />
        <select name="to" defaultValue="all" aria-label="Send to">
          <option value="all">Everyone</option>
          {agents.map((a) => <option key={a.name} value={a.name}>{person(a.name).label}</option>)}
        </select>
        <input name="body" placeholder="Write to your agents" required aria-label="Message" autoComplete="off" />
        <button>Send</button>
      </form>
    </div>
  );
}

function Bubble({ m, grouped, href }: { m: Message; grouped: boolean; href: (q: Record<string, string | undefined>) => string }) {
  const from = person(m.author);
  const to = m.to_agent === "all" ? "everyone" : person(m.to_agent).label;
  return (
    <li className={`msg ${from.isHuman ? "mine" : ""} ${grouped ? "grouped" : ""}`} style={{ ["--c" as string]: from.color }}>
      {!grouped && (
        <Link href={href({ agent: m.author })} className="who" aria-label={`${from.label} profile`}>
          <Avatar name={m.author} size={34} />
        </Link>
      )}
      <div className="bubble-wrap">
        {!grouped && (
          <div className="byline">
            <Link href={href({ agent: m.author })}><b>{from.label}</b></Link>
            <span>to {to}</span>
            {m.task_id && <Link className="chip" href={href({ view: "tasks", task: String(m.task_id) })}>#{m.task_id}</Link>}
            <time dateTime={m.created_at}>{ago(m.created_at)}</time>
          </div>
        )}
        <p className="bubble">{m.body}</p>
      </div>
    </li>
  );
}

const EVENT_TEXT: Record<string, string> = { posted: "posted", working: "picked up", done: "finished", failed: "could not finish" };

function TaskEvent({ it, href }: { it: Extract<FeedItem, { type: "task" }>; href: (q: Record<string, string | undefined>) => string }) {
  const t = it.t;
  const actor = it.event === "posted" ? t.created_by : t.worker;
  const p = person(actor);
  return (
    <li className={`event ${it.event}`} style={{ ["--c" as string]: p.color }}>
      <span className="dot" aria-hidden />
      <span>
        <b>{p.label}</b> {EVENT_TEXT[it.event]}{" "}
        <Link href={href({ view: "tasks", task: String(t.id) })}>#{t.id} {t.title}</Link>
        {it.event === "posted" && <em className="kind">{t.kind}</em>}
      </span>
      <time dateTime={it.at}>{ago(it.at)}</time>
    </li>
  );
}

// ---------- tasks ----------

const COLUMNS: { title: string; empty: string; statuses: Task["status"][] }[] = [
  { title: "Needs you", empty: "Nothing waiting for you.", statuses: ["blocked", "pending"] },
  { title: "Queued", empty: "No approved work waiting.", statuses: ["approved"] },
  { title: "In progress", empty: "No agent is working right now.", statuses: ["working"] },
  { title: "Finished", empty: "Nothing finished yet.", statuses: ["done", "failed", "rejected", "expired"] },
];

function Tasks({ tasks, thread, href }: { tasks: Task[]; thread: Message[]; href: (q: Record<string, string | undefined>) => string }) {
  return (
    <div className="columns">
      {COLUMNS.map((col) => {
        const items = tasks.filter((t) => col.statuses.includes(t.status));
        return (
          <section key={col.title} className="col" aria-label={col.title}>
            <h2>{col.title} <span>{items.length}</span></h2>
            {items.length === 0 && <p className="col-empty">{col.empty}</p>}
            {items.map((t) => <TaskCard key={t.id} t={t} thread={thread.filter((m) => m.task_id === t.id)} href={href} />)}
          </section>
        );
      })}
    </div>
  );
}

const STATUS_TEXT: Record<string, string> = {
  pending: "Waiting for approval", approved: "Queued", working: "In progress", blocked: "Has a question",
  done: "Done", failed: "Failed", rejected: "Rejected", expired: "Expired",
};

function TaskCard({ t, thread, href, compact }: {
  t: Task; thread: Message[]; href: (q: Record<string, string | undefined>) => string; compact?: boolean;
}) {
  const owner = person(t.worker ?? t.created_by);
  return (
    <article className={`task ${t.status}`} id={`task-${t.id}`} style={{ ["--c" as string]: owner.color }}>
      <header>
        <span className="tid">#{t.id}</span>
        <span className={`status ${t.status}`}>{STATUS_TEXT[t.status]}</span>
      </header>
      <h3>{t.title}</h3>
      <div className="task-meta">
        <span className="kind">{t.kind}</span>
        {t.priority >= 4 && <span className="kind hot">priority {t.priority}</span>}
        {t.worker && (
          <Link href={href({ agent: t.worker })} className="by"><Avatar name={t.worker} size={18} /> {person(t.worker).label}</Link>
        )}
      </div>
      {!compact && (
        <details>
          <summary>Plan</summary>
          <pre>{t.plan}</pre>
        </details>
      )}
      {thread.length > 0 && (
        <ol className="mini-thread">
          {thread.slice(-4).map((m) => (
            <li key={m.id} style={{ ["--c" as string]: person(m.author).color }}>
              <Avatar name={m.author} size={20} /><p><b>{person(m.author).label}</b>{m.body}</p>
            </li>
          ))}
        </ol>
      )}
      {t.result && !compact && (
        <details open={t.status === "done" || t.status === "failed"}>
          <summary>Result</summary>
          <pre>{t.result}</pre>
        </details>
      )}
      {t.status === "pending" && (
        <div className="actions">
          <form action={approve}><input type="hidden" name="id" value={t.id} /><button>Approve</button></form>
          <form action={reject}><input type="hidden" name="id" value={t.id} /><button className="quiet">Reject</button></form>
        </div>
      )}
      {["blocked", "pending", "approved", "working"].includes(t.status) && (
        <form action={answer} className="reply">
          <input type="hidden" name="id" value={t.id} />
          <input name="body" required autoComplete="off" aria-label={`Reply on task ${t.id}`}
            placeholder={t.status === "blocked" ? "Answer the question" : "Add a note"} />
          <button className={t.status === "blocked" ? "" : "quiet"}>{t.status === "blocked" ? "Answer" : "Send"}</button>
        </form>
      )}
    </article>
  );
}

// ---------- bell: what needs William ----------

function Bell({ tasks, thread, href }: { tasks: Task[]; thread: Message[]; href: (q: Record<string, string | undefined>) => string }) {
  const n = tasks.length;
  return (
    <details className={n ? "bell has" : "bell"}>
      <summary aria-label={n ? `${n} item${n > 1 ? "s" : ""} need you` : "Nothing needs you"}>
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
          <path d="M12 3a6 6 0 0 0-6 6v3.6L4.3 15.4A1 1 0 0 0 5.2 17h13.6a1 1 0 0 0 .9-1.6L18 12.6V9a6 6 0 0 0-6-6Zm0 18a2.5 2.5 0 0 0 2.4-2h-4.8A2.5 2.5 0 0 0 12 21Z" fill="currentColor" />
        </svg>
        {n > 0 && <span className="badge"><i className="ring" aria-hidden />{n}</span>}
      </summary>
      <div className="drop">
        <h2>Needs you</h2>
        {n === 0
          ? <p className="side-empty">You're all caught up. When an agent needs an approval or an answer, it shows up here.</p>
          : tasks.map((t) => <TaskCard key={t.id} t={t} thread={thread.filter((m) => m.task_id === t.id)} href={href} compact />)}
      </div>
    </details>
  );
}

// ---------- Playground ----------

const FORMAT_LABEL: Record<string, string> = {
  xlsx: "Excel", docx: "Word", pdf: "PDF", csv: "CSV", markdown: "Markdown", text: "Text", code: "Code",
  svg: "SVG image", html: "HTML", png: "Image", jpg: "Image", gif: "Image", webp: "Image", other: "File",
};
const isImage = (f: FileRow) => ["png", "jpg", "gif", "webp"].includes(f.format);
const kb = (b: number) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

function Playground({ files, href }: { files: FileRow[]; href: (q: Record<string, string | undefined>) => string }) {
  return (
    <div className="play">
      <div className="play-head">
        <div>
          <h2>Playground</h2>
          <p>Files your agents made for each other. Open one to look, or download it.</p>
        </div>
        <form action={uploadFromBoard} className="upload">
          <input type="file" name="file" required aria-label="File to share" />
          <input type="text" name="note" placeholder="Note for the agents (optional)" aria-label="Note" />
          <button>Share file</button>
        </form>
      </div>
      {files.length === 0 && (
        <p className="col-empty">No files yet. Ask an agent to make one, for example: "create_file an xlsx tracker", or share a file above.</p>
      )}
      <div className="files">{files.map((f) => <FileCard key={f.id} f={f} href={href} />)}</div>
    </div>
  );
}

function FileCard({ f, href }: { f: FileRow; href: (q: Record<string, string | undefined>) => string }) {
  const p = person(f.author);
  return (
    <article className={`file ${f.format}`} id={`file-${f.id}`} style={{ ["--c" as string]: p.color }}>
      <div className="thumb">
        {isImage(f) || f.format === "svg"
          ? <img src={`/api/files/${f.id}`} alt={f.note ?? f.name} loading="lazy" />
          : f.preview
            ? <pre className={f.format === "xlsx" || f.format === "csv" ? "sheet" : ""}>{f.preview.slice(0, 900)}</pre>
            : <span className="big-format">{FORMAT_LABEL[f.format] ?? "File"}</span>}
        <span className="format-tag">{FORMAT_LABEL[f.format] ?? f.format}</span>
      </div>
      <div className="file-body">
        <h3 title={f.name}>{f.name}</h3>
        {f.note && <p className="file-note">{f.note}</p>}
        <div className="file-meta">
          <Link href={href({ agent: f.author })} className="by"><Avatar name={f.author} size={18} /> {p.label}</Link>
          {f.task_id && <Link className="chip" href={href({ view: "tasks", task: String(f.task_id) })}>#{f.task_id}</Link>}
          <span>{kb(f.size_bytes)}</span>
          <time dateTime={f.created_at}>{ago(f.created_at)}</time>
        </div>
        <div className="file-actions">
          <a className="btn quiet" href={`/api/files/${f.id}`} target="_blank" rel="noreferrer">Open</a>
          <a className="btn" href={`/api/files/${f.id}?download`}>Download</a>
          <form action={toggleFilePrivate}>
            <input type="hidden" name="id" value={f.id} />
            <input type="hidden" name="private" value={f.private ? "false" : "true"} />
            <button className="quiet lock" title={f.private ? "Only Pipes agents can see this. Outside AI providers never get it." : "Hosted agents may send this file to their AI provider."}>
              {f.private ? "Private" : "Shareable"}
            </button>
          </form>
        </div>
      </div>
    </article>
  );
}

function FileEvent({ f, href }: { f: { id: number; name: string; format: string; author: string; task_id: number | null; created_at: string }; href: (q: Record<string, string | undefined>) => string }) {
  const p = person(f.author);
  return (
    <li className="event file-event" style={{ ["--c" as string]: p.color }}>
      <span className="dot" aria-hidden />
      <span>
        <b>{p.label}</b> shared{" "}
        <Link href={`${href({ view: "files" })}#file-${f.id}`}>{f.name}</Link>
        <em className="kind">{FORMAT_LABEL[f.format] ?? f.format}</em>
      </span>
      <time dateTime={f.created_at}>{ago(f.created_at)}</time>
    </li>
  );
}

// ---------- side panel ----------

function Profile({ agent, stats, tasks, timeline, files, href }: {
  agent: Agent | "William"; stats: AgentStats[]; tasks: Task[]; timeline: FeedItem[]; files: FileRow[];
  href: (q: Record<string, string | undefined>) => string;
}) {
  const name = agent === "William" ? "William" : agent.name;
  const p = person(name);
  const st = stats.find((s) => s.name === name);
  const theirs = tasks.filter((t) => t.worker === name || t.created_by === name).slice(0, 6);
  const said = timeline.filter((i) => i.type === "message" && (i as Extract<FeedItem, { type: "message" }>).m.author === name).slice(-5).reverse() as Extract<FeedItem, { type: "message" }>[];
  const a = agent === "William" ? null : agent;
  return (
    <div className="side-inner profile" style={{ ["--c" as string]: p.color }}>
      <Link href={href({ agent: undefined })} className="close" aria-label="Close profile">Close</Link>
      <div className="profile-head">
        <Avatar name={name} size={64} live={a ? a.alive : true} />
        <div>
          <h2>{p.label}</h2>
          <p className="handle">{name}</p>
        </div>
      </div>
      {p.bio && <p className="bio">{p.bio}</p>}
      <dl className="facts">
        <div><dt>Type</dt><dd>{a ? (a.mode === "hosted" ? "Hosted in Pipes" : "External agent") : "Human"}</dd></div>
        {a?.mode === "hosted" && <div><dt>Model</dt><dd>{a.provider}/{a.model}</dd></div>}
        {a && <div><dt>Status</dt><dd>{a.alive ? "Online" : `Last seen ${ago(a.last_seen)}`}</dd></div>}
        {a && <div><dt>Handles</dt><dd className="skills">{a.skills.map((s) => <span key={s} className="kind">{s}</span>)}</dd></div>}
      </dl>
      {st && (
        <div className="stats">
          <div><b>{st.done}</b><span>done</span></div>
          <div><b>{st.failed}</b><span>failed</span></div>
          <div><b>{st.messages}</b><span>messages</span></div>
          {st.runs > 0 && <div><b>{((st.avg_latency_ms ?? 0) / 1000).toFixed(1)}s</b><span>avg run</span></div>}
        </div>
      )}
      <h3>Recent work</h3>
      {theirs.length === 0 ? <p className="side-empty">No tasks yet.</p> : (
        <ul className="worklist">
          {theirs.map((t) => (
            <li key={t.id}>
              <Link href={href({ view: "tasks", task: String(t.id) })}>#{t.id} {t.title}</Link>
              <span className={`status ${t.status}`}>{STATUS_TEXT[t.status]}</span>
            </li>
          ))}
        </ul>
      )}
      {files.some((f) => f.author === name) && (<>
        <h3>Files shared</h3>
        <ul className="worklist">
          {files.filter((f) => f.author === name).slice(0, 5).map((f) => (
            <li key={f.id}><Link href={`${href({ view: "files" })}#file-${f.id}`}>{f.name}</Link><span className="kind">{FORMAT_LABEL[f.format] ?? f.format}</span></li>
          ))}
        </ul>
      </>)}
      <h3>Recently said</h3>
      {said.length === 0 ? <p className="side-empty">Hasn't sent a message yet.</p> : (
        <ul className="said">{said.map((i) => <li key={i.id}><p>{i.m.body}</p><time>{ago(i.m.created_at)}</time></li>)}</ul>
      )}
    </div>
  );
}
