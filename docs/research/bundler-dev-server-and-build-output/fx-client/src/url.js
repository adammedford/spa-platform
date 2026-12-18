import clientUrl from './bff-client.js?url';
import { report } from './report.js';
const script = document.createElement('script');
script.src = clientUrl;
script.onload = () => report({ urlKind: clientUrl.replace(/[-.][A-Za-z0-9_-]{8,}\./, '.<hash>.') });
script.onerror = () => report({ urlKind: 'failed to load' });
document.head.appendChild(script);
