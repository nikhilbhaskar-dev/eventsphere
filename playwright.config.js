import { defineConfig } from '@playwright/test';

// Tests the production build, on different ports from the dev servers, so both can run at once.
const env = { API_PORT: '4100', WEB_PORT: '5273' };

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.spec.js',
  timeout: 30_000,
  fullyParallel: true,
  use: { baseURL: `http://localhost:${env.WEB_PORT}`, trace: 'retain-on-failure' },
  webServer: [
    { command: 'node e2e/start-api.js', url: `http://localhost:${env.API_PORT}/api/v1/health`, env },
    { command: 'npm run build && npm run preview -w @eventsphere/web', url: `http://localhost:${env.WEB_PORT}`, env },
  ],
});
