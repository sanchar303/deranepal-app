import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
  root: 'www',
  base: './',
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022'
  },
  resolve: { alias: { '@': resolve(__dirname, 'www') } }
});
