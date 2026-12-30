import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'shared', include: ['packages/shared/test/**/*.test.js'] } },
      {
        test: {
          name: 'api',
          include: ['apps/{api,worker}/test/**/*.test.js'],
          globalSetup: 'apps/api/test/reset-database.js',
          testTimeout: 15_000,
        },
      },
    ],
  },
});
