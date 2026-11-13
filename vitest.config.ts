import { defineConfig } from 'vitest/config';

// Separate from vite.config.ts, whose root is client/ and would hide the server tests.
export default defineConfig({
  test: { include: ['server/**/*.test.ts'] },
});
