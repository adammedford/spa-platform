import './rig.js';
import './style.css';
import './hot.css';
import smallUrl from './small.png';
import bigUrl from './big.png';
import { hotValue } from './hot.js';
import { runProbes, worker, finish } from './probes.js';

window.__rigLoadId = Math.random().toString(36).slice(2);
const renderHot = (value) => { document.querySelector('#hot').textContent = value; };
renderHot(hotValue);
if (import.meta.webpackHot) {
  import.meta.webpackHot.accept('./hot.js', () => renderHot(hotValue));
}

(async () => {
  const results = await runProbes({ smallUrl, bigUrl });
  results.fileWorker = await worker(() => new Worker(new URL('./worker.js', import.meta.url)));
  results.bundlerInlineWorker = 'not offered by stock webpack';
  try {
    const lazy = await import('./lazy.js');
    results.dynamicImport = lazy.lazyValue === 'lazy-loaded';
    await new Promise((resolve) => setTimeout(resolve, 300));
    results.dynamicImportCss = getComputedStyle(document.querySelector('#p-lazy')).color === 'rgb(16, 17, 18)';
  } catch (error) {
    results.dynamicImport = 'threw ' + error.name;
  }
  finish(results);
})();
