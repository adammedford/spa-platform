import './rig.js';
import './style.css';
import './hot.css';
import smallUrl from './small.png';
import bigUrl from './big.png';
import InlineWorker from './worker.js?worker&inline';
import { hotValue } from './hot.js';
import { runProbes, worker, finish } from './probes.js';

window.__rigLoadId = Math.random().toString(36).slice(2);
const renderHot = (value) => { document.querySelector('#hot').textContent = value; };
renderHot(hotValue);
if (import.meta.hot) {
  import.meta.hot.accept('./hot.js', (next) => next && renderHot(next.hotValue));
}

const results = await runProbes({ smallUrl, bigUrl });
results.fileWorker = await worker(() => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }));
results.bundlerInlineWorker = await worker(() => new InlineWorker());
try {
  const lazy = await import('./lazy.js');
  results.dynamicImport = lazy.lazyValue === 'lazy-loaded';
  await new Promise((resolve) => setTimeout(resolve, 300));
  results.dynamicImportCss = getComputedStyle(document.querySelector('#p-lazy')).color === 'rgb(16, 17, 18)';
} catch (error) {
  results.dynamicImport = 'threw ' + error.name;
}
finish(results);
