/**
 * A minimal DevTools-protocol client over the WebSocket Node ships.
 * @param {string} wsUrl
 */
export async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((ok, fail) => {
    ws.onopen = ok;
    ws.onerror = () => fail(new Error(`cannot connect to the browser at ${wsUrl}`));
  });
  let id = 0;
  /** @type {Map<number, { ok: (v: any) => void, fail: (e: Error) => void }>} */
  const pending = new Map();
  /** @type {((method: string, params: any) => void)[]} */
  const listeners = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(String(m.data));
    if (msg.id && pending.has(msg.id)) {
      const p = /** @type {{ ok: (v: any) => void, fail: (e: Error) => void }} */ (pending.get(msg.id));
      pending.delete(msg.id);
      if (msg.error) p.fail(new Error(msg.error.message));
      else p.ok(msg.result);
    } else if (msg.method) for (const l of listeners) l(msg.method, msg.params);
  };
  // a browser that dies (crashed, killed) closes the socket: fail what is waiting, and what comes after,
  // instead of waiting forever (a Mac: the browser crashed and the check never noticed)
  /** @type {Error | undefined} */
  let gone;
  /** @param {string} why */
  const end = (why) => {
    gone ??= new Error(why);
    for (const p of pending.values()) p.fail(gone);
    pending.clear();
  };
  ws.onclose = () => end('the browser closed the connection: it crashed or was killed');
  // a crashed page keeps its socket open but never answers again
  listeners.push((method) => method === 'Inspector.targetCrashed' && end('the page crashed (the browser killed its renderer)'));
  const client = {
    /** @param {string} method @param {Record<string, any>} [params] @returns {Promise<any>} */
    send: (method, params = {}) =>
      new Promise((ok, fail) => {
        if (gone) return fail(gone);
        pending.set(++id, { ok, fail });
        ws.send(JSON.stringify({ id, method, params }));
      }),
    /** @param {(method: string, params: any) => void} f */
    on: (f) => listeners.push(f),
    close: () => ws.close(),
  };
  // Subscribe before the first page command. The browser control socket has no Inspector domain.
  if (new URL(wsUrl).pathname.startsWith('/devtools/page/')) {
    try {
      await client.send('Inspector.enable');
    } catch (error) {
      client.close();
      throw error;
    }
  }
  return client;
}
