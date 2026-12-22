import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Only run source tests — dist/ holds stale compiled copies of the same
    // suites and double-runs (or worse, runs old assertions against new code).
    include: ['src/**/*.test.ts'],
    // Keep test output out of the app's own ~/.meeting-copilot/server.log.
    env: { COPILOT_LOG_FILE: join(tmpdir(), 'meeting-copilot-test.log') },
  },
});
