import { readFileSync } from "node:fs";
import { join } from "node:path";
import { neon } from "@neondatabase/serverless";

// One tiny function the rest of the app uses: run SQL, get rows back.
export type Query = (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

let query: Query | null = null;
let ready: Promise<void> | null = null;

export function setQuery(q: Query) {
  // Used by the local test to swap in an in-memory Postgres.
  query = q;
  ready = Promise.resolve();
}

// Split db/schema.sql into single statements (Neon's HTTP driver runs one at a time).
function statements() {
  const file = readFileSync(join(process.cwd(), "db/schema.sql"), "utf8");
  return file
    .split("\n").map((l) => l.replace(/--.*$/, "")).join("\n")   // drop comments
    .split(";").map((s) => s.trim()).filter(Boolean);
}

export function db(): Query {
  if (!query) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    if (url.startsWith("pglite:")) return localDb(url.slice(7)); // local preview only
    const sql = neon(url);
    const raw: Query = (text, params = []) => sql.query(text, params) as Promise<Record<string, unknown>[]>;
    // First use on a fresh database: create the tables. Every statement is
    // "if not exists", so running it again later changes nothing.
    ready = (async () => { for (const s of statements()) await raw(s); })();
    query = async (text, params) => { await ready; return raw(text, params); };
  }
  return query;
}

// Local preview: an on-disk PGlite database (DATABASE_URL=pglite:./.pglite). Never used on Vercel.
function localDb(dir: string): Query {
  const raw = (async () => {
    const mod = "@electric-sql/pglite";
    const { PGlite } = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ mod);
    return new PGlite(dir);
  })();
  ready = (async () => { const pg = await raw; for (const s of statements()) await pg.query(s); })();
  query = async (text, params = []) => {
    await ready;
    const pg = await raw;
    return (await pg.query(text, params as unknown[])).rows as Record<string, unknown>[];
  };
  return query;
}
