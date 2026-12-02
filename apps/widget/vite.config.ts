import { defineConfig } from 'vite';
import solidPlugin from 'vite-plugin-solid';

export default defineConfig({
  plugins: [solidPlugin()],
  build: {
    target: 'es2020',
    outDir: 'dist',
    minify: 'esbuild',
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        // Single file output for iframe app
        entryFileNames: 'widget.js',
        assetFileNames: 'widget.[ext]',
        // No chunk splitting — keep it as a single bundle
        manualChunks: undefined,
      },
    },
  },
  server: {
    port: 3003,
  },
});
