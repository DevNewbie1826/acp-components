import { defineConfig } from 'vite';
import { resolve } from 'path';

export default defineConfig({
  root: '.',
  resolve: {
    alias: {
      '@acp-components/core': resolve(__dirname, '../../packages/core/src/index.ts'),
      '@acp-components/react': resolve(__dirname, '../../packages/react/src/index.ts'),
    },
  },
  css: {
    modules: {
      localsConvention: 'camelCaseOnly',
    },
  },
  server: {
    allowedHosts: ['au-m1.system24.net'],
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:25005',
        changeOrigin: true,
      },
      '/acp': {
        target: 'ws://127.0.0.1:25005',
        ws: true,
        changeOrigin: true,
      },
    },
  },
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    exclude: ['monaco-editor'],
  },
});
