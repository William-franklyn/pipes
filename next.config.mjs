// Ship db/schema.sql with the server functions so the app can create its own tables.
export default {
  outputFileTracingIncludes: { "/**": ["./db/schema.sql"] },
  // Playground uploads from the board go through a server action (3 MB file limit).
  experimental: { serverActions: { bodySizeLimit: "4mb" } },
  // File builders are plain Node libraries: load them from node_modules instead of bundling.
  serverExternalPackages: ["exceljs", "docx", "pdf-lib"],
};
