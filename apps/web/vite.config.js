import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const server = {
  port: Number(process.env.WEB_PORT ?? 5173),
  strictPort: true, // the API only accepts changes from this exact address
  proxy: { '/api': `http://localhost:${process.env.API_PORT ?? 4000}` }, // same shape as production, where Vercel forwards /api
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server,
  preview: server,
});
