import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    testTimeout: 30_000,
    projects: [
      // Pure tests: no backend, no database.
      { test: { name: 'unit', include: ['src/**/*.test.ts'], exclude: ['src/**/*.int.test.ts', 'src/fabric/**'] } },
      // Integration: rayfin-local on :7171 + local SQL Server; the DB is wiped and re-migrated first.
      { test: { name: 'int', include: ['src/**/*.int.test.ts'], globalSetup: ['src/setup.ts'], fileParallelism: false, testTimeout: 30_000, hookTimeout: 30_000 } },
      // Deployed Fabric app (phase 5); skipped when no target is configured. Never part of the default run.
      { test: { name: 'fabric', include: ['src/fabric/**/*.fabric.test.ts'], fileParallelism: false, testTimeout: 120_000, hookTimeout: 120_000 } },
    ],
  },
});
