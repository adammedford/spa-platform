// The response headers the gateway sets on every response, as contracts/http-contract.md
// ("Response headers", "The baseline content security policy") states them and as
// src/Platform.Security/SecurityHeaders.cs applies them. The identity provider origin in
// form-action is a placeholder: no identity provider runs in this rig.
export const IDP_ORIGIN = 'https://idp.spa-rig.test';

const BASELINE = [
  ['default-src', ["'self'"]],
  ['script-src', ["'self'"]],
  ['style-src', ["'self'"]],
  ['img-src', ["'self'"]],
  ['font-src', ["'self'"]],
  ['connect-src', ["'self'"]],
  ['frame-ancestors', ["'none'"]],
  ['base-uri', ["'self'"]],
  ['object-src', ["'none'"]],
  ['form-action', ["'self'", IDP_ORIGIN]],
];

// additions: { 'style-src': ["'unsafe-inline'"] }, what a registry entry's csp would add.
export function policy(additions = {}) {
  return BASELINE.map(([directive, sources]) => {
    const all = [...sources];
    for (const s of additions[directive] ?? []) if (!all.includes(s)) all.push(s);
    return `${directive} ${all.join(' ')}`;
  }).join('; ');
}

// "dir=src,src;dir=src" -> additions
export function parseAdditions(text) {
  const out = {};
  for (const part of (text || '').split(';').map((p) => p.trim()).filter(Boolean)) {
    const at = part.indexOf('=');
    out[part.slice(0, at)] = part.slice(at + 1).split(',');
  }
  return out;
}

// mode: 'enforce' | 'report-only' | 'off'. Mutates a plain header object (lower-case names).
export function apply(headers, mode, additions = {}) {
  if (mode === 'off') return headers;
  for (const name of Object.keys(headers)) {
    if (name.toLowerCase().startsWith('access-control-')) delete headers[name];
  }
  delete headers['content-security-policy'];
  delete headers['content-security-policy-report-only'];
  headers[mode === 'report-only' ? 'content-security-policy-report-only' : 'content-security-policy'] = policy(additions);
  headers['x-content-type-options'] = 'nosniff';
  headers['referrer-policy'] = 'strict-origin-when-cross-origin';
  headers['cross-origin-opener-policy'] = 'same-origin';
  headers['cross-origin-resource-policy'] = 'same-origin';
  headers['strict-transport-security'] = 'max-age=31536000';
  return headers;
}

export function args(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i += 2) out[argv[i].replace(/^--/, '')] = argv[i + 1];
  return out;
}
