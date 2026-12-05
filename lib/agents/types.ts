// The contract every hosted agent follows. See docs/MULTI_AGENT_NETWORK_README.md.

export type Capability =
  | "summarize" | "classify" | "extract" | "structured"   // groq-worker
  | "vision" | "pdf"                                       // gemini-agent (Phase 3)
  | "review" | "architecture"                              // meta-reviewer (Phase 4)
  | "qa";                                                  // qa-critic (Phase 5)

export type Usage = { inputTokens: number; outputTokens: number };

export interface AgentTask {
  taskId: number;
  title: string;
  kind: string;
  plan: string;
  conversation: { author: string; body: string }[];
}

export interface AgentResult {
  ok: boolean;
  output: string;        // goes to tasks.result
  needsHuman?: string;   // if set, the task is paused with this question
  usage?: Usage;
}

// One per AI provider. Tests use a mock one, so no real key is ever needed.
export interface ModelAdapter {
  provider: string;
  model: string;
  complete(input: { system: string; user: string; maxTokens?: number }): Promise<{ text: string; usage?: Usage }>;
}

export interface PipesAgent {
  name: string;
  capabilities: Capability[];
  adapter: ModelAdapter;
  execute(task: AgentTask): Promise<AgentResult>;
}
