import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Dùng chung cách dựng CSDL với bài thử của API.
  test: { globalSetup: '../api/test/global-setup.ts', testTimeout: 30_000, hookTimeout: 60_000, include: ['test/**/*.test.ts'] },
});
