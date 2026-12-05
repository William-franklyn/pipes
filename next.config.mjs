// Ship db/schema.sql with the server functions so the app can create its own tables.
export default {
  outputFileTracingIncludes: { "/**": ["./db/schema.sql"] },
};
