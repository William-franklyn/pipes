// Public, harmless: shows which build is live, so you can tell if a deploy took.
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({
    app: "pipes",
    version: "0.6.0",
    commit: (process.env.VERCEL_GIT_COMMIT_SHA ?? "local").slice(0, 7),
    project: process.env.VERCEL_PROJECT_PRODUCTION_URL ?? null,
    tools: 12,
    hostedAgents: Boolean(process.env.GROQ_API_KEY) ? ["groq-worker", "meta-reviewer"] : [],
  });
}
