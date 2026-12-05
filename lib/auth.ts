import { timingSafeEqual } from "node:crypto";

// Compare secrets in constant time so the key can't be guessed by timing.
export function same(a: string | null | undefined, b: string | undefined) {
  if (!a || !b) return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// Agents (Claude chat, Claude Code) send the agent key as
// "Authorization: Bearer <key>" or as "?key=<key>" in the URL.
export function agentKeyOk(req: Request) {
  const header = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  const fromUrl = new URL(req.url).searchParams.get("key");
  const key = process.env.PIPES_AGENT_KEY;
  return same(header, key) || same(fromUrl, key);
}
