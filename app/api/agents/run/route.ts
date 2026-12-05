import { agentKeyOk } from "../../../../lib/auth";
import { runHosted } from "../../../../lib/agents/runner";

// Safety net: start every hosted agent now (for example if a task waited while a key was missing).
export const maxDuration = 60;

export async function POST(req: Request) {
  if (!agentKeyOk(req)) return new Response("Unauthorized", { status: 401 });
  const handled = await runHosted();
  return Response.json({ handled });
}
