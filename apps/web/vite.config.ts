import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  // No data: URIs: the CSP only allows 'self'.
  build: { assetsInlineLimit: 0 },
  server: {
    // changeOrigin stays false so the API's Origin/Host check passes in development.
    proxy: { '/api': { target: 'http://127.0.0.1:8080', changeOrigin: false } },
  },
});
