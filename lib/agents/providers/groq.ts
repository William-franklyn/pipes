import type { ModelAdapter } from "../types";

// Groq speaks the OpenAI chat format. The key stays on the server (Vercel env var).
export function groqAdapter(apiKey: string, model = process.env.GROQ_MODEL || "openai/gpt-oss-20b"): ModelAdapter {
  return {
    provider: "groq",
    model,
    async complete({ system, user, maxTokens = 4096 }) {
      const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          temperature: 0.2,
          // gpt-oss models think before answering; keep that short for quick jobs.
          ...(model === "openai/gpt-oss-20b" ? { reasoning_effort: "low" } : {}),
          ...(model === "openai/gpt-oss-120b" ? { reasoning_effort: "medium" } : {}),
          // Other reasoning models (like Muse Spark): return the thinking separately, not in the answer.
          ...(model.startsWith("meta-models/") || model.startsWith("qwen/") ? { reasoning_format: "parsed" } : {}),
          messages: [{ role: "system", content: system }, { role: "user", content: user }],
        }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!res.ok) {
        // Never echo the key; only the status and Groq's short error text.
        const body = (await res.text()).slice(0, 300);
        throw new Error(`Groq ${res.status}: ${body}`);
      }
      const json = (await res.json()) as {
        choices: { message: { content: string } }[];
        usage?: { prompt_tokens: number; completion_tokens: number };
      };
      return {
        text: json.choices?.[0]?.message?.content ?? "",
        usage: json.usage ? { inputTokens: json.usage.prompt_tokens, outputTokens: json.usage.completion_tokens } : undefined,
      };
    },
  };
}
