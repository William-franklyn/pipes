import { db } from "../db";
import { build, sniff, type Format, type Sheet } from "./generate";

export const MAX_BYTES = 3 * 1024 * 1024; // Vercel requests max out near 4.5 MB, and base64 adds a third.

export type FileRow = {
  id: number; name: string; mime: string; format: string; size_bytes: number; preview: string | null;
  author: string; task_id: number | null; note: string | null; private: boolean; created_at: string;
};
const COLS = "id, name, mime, format, size_bytes, preview, author, task_id, note, private, created_at";

function cleanName(name: string, ext?: string) {
  let n = name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").trim().slice(0, 120) || "file";
  if (ext && !n.toLowerCase().endsWith(`.${ext}`)) n += `.${ext}`;
  return n;
}

async function insert(f: {
  name: string; mime: string; format: string; bytes: Buffer; preview: string; author: string;
  taskId?: number; note?: string; private?: boolean;
}) {
  if (f.bytes.length > MAX_BYTES) throw new Error(`File is ${(f.bytes.length / 1048576).toFixed(1)} MB; the limit is 3 MB.`);
  const rows = await db()(
    `insert into files (name, mime, format, size_bytes, data_b64, preview, author, task_id, note, private)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning ${COLS}`,
    [f.name, f.mime, f.format, f.bytes.length, f.bytes.toString("base64"), f.preview || null, f.author,
     f.taskId ?? null, f.note ?? null, f.private ?? true],
  );
  return rows[0] as unknown as FileRow;
}

// Pipes builds the file from content, so an agent doesn't need its own file tools.
export async function createFile(input: {
  author: string; name: string; format: Format; content?: string; sheets?: Sheet[]; title?: string;
  taskId?: number; note?: string; private?: boolean; language?: string;
}) {
  const b = await build(input.format, input);
  const ext = input.format === "code" ? (input.language?.replace(/[^a-z0-9]/gi, "").slice(0, 8) || "txt") : b.ext;
  return insert({ name: cleanName(input.name, ext), mime: b.mime, format: input.format, bytes: b.bytes, preview: b.preview,
    author: input.author, taskId: input.taskId, note: input.note, private: input.private });
}

// An agent (or William) uploads a file it made itself.
export async function uploadFile(input: { author: string; name: string; bytes: Buffer; taskId?: number; note?: string; private?: boolean }) {
  const s = sniff(input.name, input.bytes);
  const textual = ["markdown", "csv", "text", "code", "html"].includes(s.format);
  const preview = textual ? input.bytes.subarray(0, 4000).toString("utf8") : "";
  return insert({ name: cleanName(input.name), mime: s.mime, format: s.format, bytes: input.bytes, preview,
    author: input.author, taskId: input.taskId, note: input.note, private: input.private });
}

export async function listFiles(opts: { taskId?: number; author?: string; limit?: number } = {}) {
  const rows = await db()(
    `select ${COLS} from files
     where ($1::int is null or task_id = $1) and ($2::text is null or author = $2)
     order by id desc limit $3`,
    [opts.taskId ?? null, opts.author ?? null, opts.limit ?? 60],
  );
  return rows as unknown as FileRow[];
}

export async function getFile(id: number, withData = false) {
  const rows = await db()(`select ${COLS}${withData ? ", data_b64" : ""} from files where id = $1`, [id]);
  return (rows[0] as unknown as (FileRow & { data_b64?: string })) ?? null;
}

export async function setPrivate(id: number, on: boolean) {
  await db()("update files set private = $2 where id = $1", [id, on]);
}
