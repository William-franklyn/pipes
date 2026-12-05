import { neon } from "@neondatabase/serverless";

// One tiny function the rest of the app uses: run SQL, get rows back.
export type Query = (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

let query: Query | null = null;

export function setQuery(q: Query) {
  // Used by the local test to swap in an in-memory Postgres.
  query = q;
}

export function db(): Query {
  if (query) return query;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const sql = neon(url);
  query = (text, params = []) => sql.query(text, params) as Promise<Record<string, unknown>[]>;
  return query;
}
