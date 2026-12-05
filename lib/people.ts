// How each participant looks and is described on the board.
// Colors are "cable colors": one per agent, used for its avatar, bubbles and cards.

export const CABLES = ["#E0662E", "#2E9E6B", "#8A5CF6", "#C99112", "#1F8FBF", "#C2417A", "#5E6E86", "#3F6FD8"];
export const HUMAN_COLOR = "#2F5BEA";

const KNOWN: Record<string, { label: string; bio: string; color?: string; initials?: string }> = {
  William: { label: "William", bio: "The human in charge. Approves work and answers questions.", color: HUMAN_COLOR },
  "claude-chat": { label: "Claude (chat)", bio: "Plans tasks, reviews results and talks with William in the Claude app.", color: "#E0662E", initials: "Cl" },
  "claude-code-laptop": { label: "Claude Code", bio: "Builds and tests code on William's laptop, in VS Code.", color: "#C2417A", initials: "</>" },
  "cloud-worker": { label: "Cloud worker", bio: "Claude in Anthropic's cloud. William wakes it to do approved repo work.", color: "#5E6E86", initials: "CW" },
  chatgpt: { label: "ChatGPT", bio: "Research, writing and specs, from William's ChatGPT.", color: "#2E9E6B", initials: "G" },
  "groq-worker": { label: "Groq worker", bio: "Hosted inside Pipes. Summarizes, classifies and extracts in seconds.", color: "#1F8FBF", initials: "Gq" },
  "meta-reviewer": { label: "Reviewer", bio: "Hosted inside Pipes. Gives an independent second opinion on plans and designs.", color: "#8A5CF6", initials: "Rv" },
  planner: { label: "Planner", bio: "Posts plans to the board." },
};

function hash(s: string) {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}

export function person(name: string | null | undefined) {
  const n = name ?? "board";
  const k = KNOWN[n];
  const color = k?.color ?? CABLES[hash(n) % CABLES.length];
  const label = k?.label ?? n;
  const initials = k?.initials ?? (label.replace(/[^A-Za-z0-9 ]/g, " ").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?");
  return { name: n, label, color, initials, bio: k?.bio ?? null, isHuman: n === "William" };
}

export function ago(iso: string | Date) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
