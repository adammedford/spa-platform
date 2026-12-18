// The React fixture: Vite with @vitejs/plugin-react at its defaults, to see what the plugin adds to
// the document in dev.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: process.env.RIG_ALLOWED ? { allowedHosts: [process.env.RIG_ALLOWED] } : {},
  build: process.env.RIG_OUT ? { outDir: process.env.RIG_OUT } : {},
});
