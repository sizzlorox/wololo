import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connect } from '../src/features/verify/app/devtools.js';

/** @param {import('node:test').TestContext} t @param {boolean} [open] */
function silentBrowser(t, open = true) {
  let closes = 0;
  t.mock.method(globalThis, 'WebSocket', function () {
    const socket = {
      onopen() {},
      send() {},
      close() { closes++; },
    };
    if (open) queueMicrotask(() => socket.onopen());
    return socket;
  });
  return () => closes;
}

test('an unanswered browser handshake closes the socket', { timeout: 2000 }, async t => {
  const closes = silentBrowser(t, false);
  await assert.rejects(connect('ws://localhost/devtools/browser/1', 20), /handshake timed out/);
  assert.equal(closes(), 1);
});

test('a browser socket can open without a renderer answering Inspector.enable', { timeout: 2000 }, async t => {
  const closes = silentBrowser(t);
  await assert.rejects(connect('ws://localhost/devtools/page/1', 20), /Inspector.enable.*timed out/);
  assert.equal(closes(), 1);
});

test('a stalled browser fails all outstanding calls and later requests with the original cause', { timeout: 2000 }, async t => {
  const closes = silentBrowser(t);
  const client = await connect('ws://localhost/devtools/browser/1', 20);
  const cause = /SystemInfo.getProcessInfo.*timed out/;
  await Promise.all([
    assert.rejects(client.send('SystemInfo.getProcessInfo'), cause),
    assert.rejects(client.send('Browser.close'), cause),
  ]);
  await assert.rejects(client.send('Browser.getVersion'), cause);
  assert.equal(closes(), 1);
});
