// One Vite configuration; every setting beyond the stock ones is switched on by an environment
// variable, so a run with none set is Vite at its defaults.
import { defineConfig } from 'vite';

const env = process.env;
const server = {};
if (env.RIG_ALLOWED) server.allowedHosts = [env.RIG_ALLOWED];
if (env.RIG_HMR_DIRECT) server.hmr = { protocol: 'ws', host: 'localhost', clientPort: Number(env.RIG_HMR_DIRECT) };
if (env.RIG_PROXY) {
  server.proxy = env.RIG_PROXY_REWRITE
    ? { '/api': { target: env.RIG_PROXY, rewrite: (path) => path.replace(/^\/api\/echo/, '') } }
    : { '/api': env.RIG_PROXY };
}

const build = {};
if (env.RIG_OUT) build.outDir = env.RIG_OUT;
if (env.RIG_SOURCEMAP) build.sourcemap = env.RIG_SOURCEMAP === 'true' ? true : env.RIG_SOURCEMAP;

const plugins = [];
if (env.RIG_LEGACY) {
  const { default: legacy } = await import('@vitejs/plugin-legacy');
  plugins.push(legacy({ targets: ['defaults'] }));
}

export default defineConfig({
  ...(env.RIG_BASE ? { base: env.RIG_BASE } : {}),
  server,
  build,
  plugins,
});
