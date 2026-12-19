// The probes both bundlers' entries run. Each records an outcome the page can see for itself;
// which directive refused it comes from the securitypolicyviolation events the runner collects.
const q = (selector) => document.querySelector(selector);
const colour = (selector) => getComputedStyle(q(selector)).color;

function image(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img.naturalWidth > 0 ? 'loaded' : 'empty');
    img.onerror = () => resolve('error');
    img.src = url;
  });
}

export function worker(make) {
  return new Promise((resolve) => {
    let w;
    try {
      w = make();
    } catch (error) {
      resolve('threw ' + error.name);
      return;
    }
    const timer = setTimeout(() => resolve('no answer'), 3000);
    w.onmessage = (event) => { clearTimeout(timer); resolve(event.data === 'worker:ping' ? 'answered' : 'wrong answer'); };
    w.onerror = () => { clearTimeout(timer); resolve('error event'); };
    w.postMessage('ping');
  });
}

export async function runProbes({ smallUrl, bigUrl }) {
  const r = {};
  // A stylesheet the document links may still be loading when a module runs; wait for the load event
  // so that a probe reads the settled page.
  if (document.readyState !== 'complete') await new Promise((resolve) => window.addEventListener('load', resolve, { once: true }));
  r.cssImport = colour('#p-css') === 'rgb(1, 2, 3)';
  r.hotCssImport = colour('#p-hot-css') === 'rgb(20, 20, 20)';

  const style = document.createElement('style');
  style.textContent = '#p-style-el { color: rgb(4, 5, 6); }';
  document.head.appendChild(style);
  r.styleElementByScript = colour('#p-style-el') === 'rgb(4, 5, 6)';

  q('#p-style-attr').setAttribute('style', 'color: rgb(7, 8, 9)');
  r.styleAttributeByScript = colour('#p-style-attr') === 'rgb(7, 8, 9)';

  q('#p-cssom').style.color = 'rgb(10, 11, 12)';
  r.cssomProperty = colour('#p-cssom') === 'rgb(10, 11, 12)';

  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync('#p-adopted { color: rgb(13, 14, 15); }');
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    r.adoptedStyleSheet = colour('#p-adopted') === 'rgb(13, 14, 15)';
  } catch (error) {
    r.adoptedStyleSheet = 'threw ' + error.name;
  }

  try {
    r.newFunction = new Function('return 7')() === 7;
  } catch (error) {
    r.newFunction = 'threw ' + error.name;
  }

  try {
    await WebAssembly.instantiate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
    r.wasmInstantiate = true;
  } catch (error) {
    r.wasmInstantiate = 'threw ' + error.name;
  }

  r.smallImageUrlKind = smallUrl.startsWith('data:') ? 'data:' : smallUrl.replace(/[A-Za-z0-9_-]{8,}/, '<hash>');
  r.smallImage = await image(smallUrl);
  r.bigImageUrlKind = bigUrl.startsWith('data:') ? 'data:' : bigUrl.replace(/[A-Za-z0-9_-]{8,}/, '<hash>');
  r.bigImage = await image(bigUrl);

  r.blobWorker = await worker(() => new Worker(URL.createObjectURL(
    new Blob(["self.onmessage = (e) => self.postMessage('worker:' + e.data);"], { type: 'text/javascript' }))));

  r.nonAscii = Array.from('é✓').map((c) => c.codePointAt(0)).join(',') === '233,10003';
  r.bffClientGlobal = typeof window.BffClient === 'object' && window.BffClient !== null && Object.isFrozen(window.BffClient);
  return r;
}

export function finish(results) {
  window.__rig = { done: true, loadId: window.__rigLoadId, results };
  q('#out').textContent = JSON.stringify(results, null, 1);
}
