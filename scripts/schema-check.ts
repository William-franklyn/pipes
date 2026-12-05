// Runs the same statement split the app uses, against an in-memory Postgres.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
const st = readFileSync("db/schema.sql", "utf8").split("\n").map((l) => l.replace(/--.*$/, "")).join("\n")
  .split(";").map((s) => s.trim()).filter(Boolean);
(async () => {
  const pg = new PGlite();
  for (let i = 0; i < 2; i++) for (const s of st) await pg.query(s); // twice: must be safe to rerun
  const t = await pg.query("select table_name from information_schema.tables where table_schema='public' order by 1");
  console.log(st.length, "statements ok, tables:", t.rows.map((r: any) => r.table_name).join(", "));
})();
