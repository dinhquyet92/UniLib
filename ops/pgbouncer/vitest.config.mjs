import { fileURLToPath } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));

// Không import 'vitest/config': thư mục ops/ không thuộc workspace nên gói được lấy nhờ từ apps/api.
export default {
  root: here('../../'),
  resolve: {
    alias: [
      { find: /^vitest$/, replacement: here('../../apps/api/node_modules/vitest/dist/index.js') },
      { find: /^pg$/, replacement: here('../../apps/api/node_modules/pg/esm/index.mjs') },
    ],
  },
  test: {
    globalSetup: here('./global-setup.ts'),
    include: ['apps/api/test/cross-tenant.test.ts', 'ops/pgbouncer/*.test.ts'],
    fileParallelism: false,
    testTimeout: 40_000,
  },
};
