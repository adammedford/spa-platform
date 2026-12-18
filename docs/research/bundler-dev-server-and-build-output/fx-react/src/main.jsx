import { createRoot } from 'react-dom/client';
import { App } from './App.jsx';

window.__rigLoadId = Math.random().toString(36).slice(2);
createRoot(document.querySelector('#root')).render(<App />);
setTimeout(() => {
  window.__rig = { done: true, loadId: window.__rigLoadId, results: { rendered: document.querySelector('#hot')?.textContent ?? null } };
}, 500);
