import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: {
    port: 5173,
    strictPort: false,
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/pixi.js') || id.includes('node_modules/@pixi')) {
            return 'vendor-pixi';
          }
          if (
            id.includes('node_modules/yuka') ||
            id.includes('node_modules/easystarjs') ||
            id.includes('node_modules/mistreevous')
          ) {
            return 'vendor-ai';
          }
          return undefined;
        },
      },
    },
  },
});
