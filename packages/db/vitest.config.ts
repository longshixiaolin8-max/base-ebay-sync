import { defineConfig } from "vitest/config";

// With a real Postgres the test files share its global tables (jobs.test.ts empties the whole
// queue, the AI counters belong to no shop), so files running at once failed now and then.
export default defineConfig({ test: { fileParallelism: !process.env.DATABASE_URL } });
