import { defineConfig } from 'vite';
import { VARIANTS } from './variants.mjs';

const variant = VARIANTS[process.env.RIG_VARIANT];
export default defineConfig({
  server: process.env.RIG_ALLOWED ? { allowedHosts: [process.env.RIG_ALLOWED] } : {},
  build: { outDir: 'dist', emptyOutDir: true },
  plugins: [{
    name: 'rig-variant',
    transformIndexHtml: { order: 'pre', handler: (html) => html.replace('<!--CLIENT-TAG-->', variant.tag).replace('<!--ENTRY-TAG-->', `<script type="module" src="/src/${variant.entry}.js"></script>`) },
  }],
});
