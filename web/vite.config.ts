import { defineConfig } from 'vite';
export default defineConfig({
  root: 'web',
  build: { outDir: 'dist', emptyOutDir: true },
  server: {
    proxy: {
      '/api': 'http://localhost:8787',
      '/push': 'http://localhost:8787',
      '/webhook': 'http://localhost:8787',
    },
  },
});
