import { defineConfig } from 'vite';

const localServer = {
  host: '127.0.0.1', port: 5174, strictPort: true,
  proxy: { '/api/publishing/v1': { target: `http://127.0.0.1:${process.env.DATASTREAM_PUBLISHING_PORT || '5175'}`, changeOrigin: true } },
};

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  server: localServer,
  preview: localServer,
});
