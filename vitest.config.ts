import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['*/test/**/*.test.ts'],
    coverage: {
      include: ['shared/src/**', 'api/src/**', 'extension/src/**', 'task/src/**', 'eval/src/**'],
      // Entry points only wire the platform SDKs together; they are checked by building and by the live test.
      exclude: ['api/src/index.ts', 'extension/src/main.ts', 'extension/src/settings.ts', 'extension/src/project.ts', 'extension/src/pullRequest.ts', 'extension/src/startPage.ts', 'task/src/index.ts', 'eval/src/evaluate.ts', 'eval/src/reviewStats.ts', 'eval/src/reviewLocal.ts'],
      thresholds: { lines: 80, functions: 80, branches: 80, statements: 80 },
    },
  },
});
