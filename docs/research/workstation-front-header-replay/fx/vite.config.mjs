// One Vite configuration. Every setting beyond the stock ones is switched on by an environment
// variable, so a run with none set is Vite at its defaults (the driver passes --host 127.0.0.1 and
// --port 5173 on the command line).
import { defineConfig } from 'vite';

const env = process.env;
const server = {};
if (env.RIG_ALLOWED) server.allowedHosts = [env.RIG_ALLOWED];

const build = {};
if (env.RIG_OUT) build.outDir = env.RIG_OUT;
if (env.RIG_OUT) build.emptyOutDir = true;

export default defineConfig({
  ...(env.RIG_BASE ? { base: env.RIG_BASE } : {}),
  server,
  build,
});
