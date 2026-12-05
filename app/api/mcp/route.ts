import { agentKeyOk } from "../../../lib/auth";
import { mcpHandler } from "../../../lib/mcp";

export const maxDuration = 30;

async function handle(req: Request) {
  if (!agentKeyOk(req)) return new Response("Unauthorized", { status: 401 });
  return mcpHandler(req);
}

export { handle as GET, handle as POST, handle as DELETE };
