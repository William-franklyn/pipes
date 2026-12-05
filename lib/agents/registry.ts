import { db } from "../db";
import { groqAdapter } from "./providers/groq";
import { makeGroqWorker } from "./groqWorker";
import { makeMetaReviewer } from "./metaReviewer";
import type { ModelAdapter, PipesAgent } from "./types";

// Tests swap in a mock adapter here, so they never call a real provider.
const overrides = new Map<string, ModelAdapter>();
export function setAdapterOverride(agent: string, adapter: ModelAdapter | null) {
  if (adapter) overrides.set(agent, adapter);
  else overrides.delete(agent);
}

// Which hosted agents are switched on: only those whose provider key is set.
export function hostedAgents(): PipesAgent[] {
  const list: PipesAgent[] = [];
  const groq = overrides.get("groq-worker") ?? (process.env.GROQ_API_KEY ? groqAdapter(process.env.GROQ_API_KEY) : null);
  if (groq) list.push(makeGroqWorker(groq));
  // meta-reviewer: Meta's Muse Spark, served by Groq, so it uses the same key.
  const meta = overrides.get("meta-reviewer") ?? (process.env.GROQ_API_KEY
    ? groqAdapter(process.env.GROQ_API_KEY, process.env.META_REVIEWER_MODEL || "meta-models/muse-spark-open")
    : null);
  if (meta) list.push(makeMetaReviewer(meta));
  return list;
}

// Make sure each hosted agent has a row in the routing table, so routing finds it.
// Hosted agents get ONLY their own capabilities, never "general": a general task
// may be a question for William or need a full agent, so a narrow model must not take it.
export async function ensureHostedAgents(agents = hostedAgents()) {
  for (const a of agents) {
    await db()(
      `insert into agents (name, skills, mode, provider, model, last_seen)
       values ($1, $2, 'hosted', $3, $4, now())
       on conflict (name) do update set skills = $2, mode = 'hosted', provider = $3, model = $4`,
      [a.name, a.capabilities, a.adapter.provider, a.adapter.model],
    );
  }
  return agents;
}
