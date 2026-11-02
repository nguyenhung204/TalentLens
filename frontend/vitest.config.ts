import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

// Snapshots of date text (candidate/invite/job-detail pages) were recorded in UTC+7.
// Pin the zone (no DST) so they pass on any machine/CI runner regardless of its local TZ.
process.env.TZ = 'Asia/Ho_Chi_Minh';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
    include: ['__tests__/**/*.{test,spec}.{ts,tsx}'],
    pool: 'forks',
    maxConcurrency: 2,
    fileParallelism: false,
    testTimeout: 30000,
  },
});
