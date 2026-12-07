import { defineConfig } from 'vitest/config';
import unitConfig from './vitest.config.js';

export default defineConfig({
  ...unitConfig,
  test: {
    ...unitConfig.test,
    include: ['test/integration/*.integration.test.ts'],
    testTimeout: 15_000,
    coverage: {
      ...unitConfig.test?.coverage,
      reportsDirectory: './coverage/integration',
    },
  },
});
