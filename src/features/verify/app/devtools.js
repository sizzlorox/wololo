/**
 * A minimal DevTools-protocol client over the WebSocket Node ships.
 * @param {string} wsUrl
 * @param {number} [timeoutMs] Deadline for each handshake or command.
 */
export async function connect(wsUrl, timeoutMs = 30_000) {
  const ws = new WebSocket(wsUrl);
  let closed = false;
  const close = () => {
    if (!closed) {
      closed = true;
      ws.close();
    }
  };
  await new Promise((ok, fail) => {
    const timer = setTimeout(() => {
      fail(new Error('browser WebSocket handshake timed out'));
      close();
    }, timeoutMs);
    ws.onopen = () => { clearTimeout(timer); ok(undefined); };
    ws.onerror = ws.onclose = () => {
      clearTimeout(timer);
      fail(new Error(`cannot connect to the browser at ${wsUrl}`));
    };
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
    send: async (method, params = {}) => {
      if (gone) throw gone;
      const request = ++id;
      const timer = setTimeout(() => {
        end(`DevTools ${method} timed out after ${timeoutMs}ms`);
        close();
      }, timeoutMs);
      try {
        return await new Promise((ok, fail) => {
          pending.set(request, { ok, fail });
          ws.send(JSON.stringify({ id: request, method, params }));
        });
      } finally {
        clearTimeout(timer);
        pending.delete(request);
      }
    },
    /** @param {(method: string, params: any) => void} f */
    on: (f) => listeners.push(f),
    close,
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
