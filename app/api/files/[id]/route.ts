import { cookies } from "next/headers";
import { agentKeyOk, same } from "../../../../lib/auth";
import { getFile } from "../../../../lib/files/store";

export const dynamic = "force-dynamic";

// Safe to show inside the browser. Everything else downloads.
const INLINE = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml", "application/pdf"]);

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  let admin = false;
  try { admin = same((await cookies()).get("pipes_admin")?.value, process.env.PIPES_ADMIN_KEY); } catch { /* no request scope (tests) */ }
  if (!admin && !agentKeyOk(req)) return new Response("Unauthorized", { status: 401 });

  const { id } = await params;
  const f = await getFile(Number(id), true);
  if (!f) return new Response("Not found", { status: 404 });

  const bytes = Buffer.from(f.data_b64 ?? "", "base64");
  const download = new URL(req.url).searchParams.has("download");
  // Text-like files (including HTML) are never rendered as pages here: a file an agent
  // wrote must not be able to run script on the board's own address. SVG is shown as an
  // image, and the sandbox policy below blocks any script inside it.
  const textual = f.mime.startsWith("text/");
  const type = textual && !download ? "text/plain; charset=utf-8" : f.mime;
  const inline = !download && (INLINE.has(f.mime) || textual);
  return new Response(bytes, {
    headers: {
      "content-type": type,
      "content-length": String(bytes.length),
      "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
      "cache-control": "private, max-age=300",
    },
  });
}
