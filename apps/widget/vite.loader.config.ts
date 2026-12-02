import { defineConfig } from 'vite';

/**
 * Separate Vite config for the loader script.
 * Builds src/loader.ts as a standalone IIFE that customers embed on their site.
 */
export default defineConfig({
  build: {
    target: 'es2020',
    outDir: 'dist',
    emptyOutDir: false,
    minify: 'esbuild',
    lib: {
      entry: 'src/loader.ts',
      name: 'KivaWidget',
      fileName: () => 'loader.js',
      formats: ['iife'],
    },
  },
});
