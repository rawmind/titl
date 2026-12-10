import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SERBIAN } from '../src/settings.js';

function listeners() {
  const list = new Set();
  return { addListener: (f) => list.add(f), removeListener: (f) => list.delete(f), emit: (m) => [...list].forEach((f) => f(m)) };
}

test('starting the helper sends the spoken language', async () => {
  const sent = [];
  const onMessage = listeners();
  globalThis.chrome = {
    runtime: {
      connectNative: () => ({
        onMessage,
        onDisconnect: listeners(),
        postMessage: (m) => {
          sent.push(m);
          queueMicrotask(() => onMessage.emit({ status: 'ready', port: 12345, model: '/m/ggml-small.bin' }));
        },
      }),
    },
  };
  const { resolveServer } = await import('../src/server.js');
  const server = await resolveServer({ autoStartServer: true, language: SERBIAN, serverUrl: 'http://127.0.0.1:8080/inference' });
  assert.deepEqual(server, { url: 'http://127.0.0.1:12345/inference', model: '/m/ggml-small.bin' });
  assert.deepEqual(sent, [{ cmd: 'start', host: '127.0.0.1', language: SERBIAN }]);
});

test('the helper is missing, broken or connected', async () => {
  const { HELPER, helperStatus } = await import('../src/server.js');
  const fails = (message) => async () => {
    throw new Error(message);
  };
  const cases = [
    [async () => ({ status: 'info' }), { state: HELPER.CONNECTED }],
    [fails('Specified native messaging host not found.'), { state: HELPER.MISSING }],
    [fails('Native host has exited.'), { state: HELPER.BROKEN, error: 'Native host has exited.' }],
  ];
  for (const [sendNativeMessage, expected] of cases) {
    globalThis.chrome = { runtime: { sendNativeMessage } };
    assert.deepEqual(await helperStatus(), expected);
  }
});
