import { defineConfig } from 'vite';

const localServer = { host: '127.0.0.1', port: 5174, strictPort: true };

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  server: localServer,
  preview: localServer,
});
