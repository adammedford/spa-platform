// What the page can say of the reference client once the entry has run.
export function report(extra = {}) {
  const client = window.BffClient;
  window.__rig = {
    done: true,
    results: {
      global: typeof client === 'object' && client !== null,
      frozen: Boolean(client) && Object.isFrozen(client),
      members: client ? Object.keys(client).join(',') : '',
      ...extra,
    },
  };
}
