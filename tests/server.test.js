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
  assert.deepEqual(server, { url: 'http://127.0.0.1:12345/inference', model: '/m/ggml-small.bin', viaHelper: true });
  assert.deepEqual(sent, [{ cmd: 'start', host: '127.0.0.1', language: SERBIAN }]);
});

const probe = (reply, failure) => {
  const onMessage = listeners();
  const onDisconnect = listeners();
  let closed = 0;
  globalThis.chrome = {
    runtime: {
      lastError: failure && { message: failure },
      connectNative: () => ({
        onMessage,
        onDisconnect,
        disconnect: () => {
          closed += 1;
        },
        postMessage: () => {
          if (reply) queueMicrotask(() => onMessage.emit(reply));
          if (failure) queueMicrotask(() => onDisconnect.emit());
        },
      }),
    },
  };
  return () => closed;
};

test('the helper is connected, missing, broken or set up for another copy', async () => {
  const { HELPER, helperStatus } = await import('../src/helper.js');
  const cases = [
    [{ status: 'info', gpu: true }, undefined, { state: HELPER.CONNECTED, info: { status: 'info', gpu: true } }],
    [{ status: 'error', error: 'unknown command' }, undefined, { state: HELPER.CONNECTED, info: { status: 'error', error: 'unknown command' } }],
    [undefined, 'Specified native messaging host not found.', { state: HELPER.MISSING }],
    [undefined, 'Access to the specified native messaging host is forbidden.', { state: HELPER.FORBIDDEN }],
    [undefined, 'Native host has exited.', { state: HELPER.BROKEN, error: 'Native host has exited.' }],
  ];
  for (const [reply, failure, expected] of cases) {
    probe(reply, failure);
    assert.deepEqual(await helperStatus(), expected);
  }
});

test('a helper that never answers is disconnected after a timeout', async () => {
  const { HELPER, helperStatus } = await import('../src/helper.js');
  const closed = probe();
  assert.deepEqual(await helperStatus(10), { state: HELPER.SILENT });
  assert.equal(closed(), 1);
});

test('the popup offers the helper only while subtitles are off', async () => {
  const { needsHelper } = await import('../src/helper.js');
  assert.equal(needsHelper({ missing: true }), true);
  assert.equal(needsHelper({ missing: true, status: 'idle' }), true);
  assert.equal(needsHelper({ missing: true, status: 'starting' }), false);
  assert.equal(needsHelper({ missing: true, status: 'running' }), false);
  assert.equal(needsHelper({ missing: false }), false);
});

test('the command for another copy of the extension runs without titl on the Windows PATH', async () => {
  const { allowCommand } = await import('../src/helper.js');
  assert.equal(allowCommand('mac', 'abc'), 'titl install --extension-id abc');
  assert.equal(allowCommand('win', 'abc'), 'cmd /c "cd /d %LOCALAPPDATA%\\titl && titl.exe install --extension-id abc"');
});

test('the GPU question and a start take turns on the helper connection and never take each other\'s reply', async () => {
  const onMessage = listeners();
  const sent = [];
  globalThis.chrome = {
    runtime: {
      connectNative: () => ({
        onMessage,
        onDisconnect: listeners(),
        postMessage: (m) => {
          sent.push(m.cmd);
          if (m.cmd === 'start') queueMicrotask(() => onMessage.emit({ status: 'info', gpu: true }));
          queueMicrotask(() => onMessage.emit(m.cmd === 'info' ? { status: 'info', gpu: false } : { status: 'ready', port: 23456 }));
        },
      }),
    },
  };
  const { helperInfo, resolveServer } = await import('../src/server.js?turns');
  const first = await resolveServer({ autoStartServer: true, language: SERBIAN, serverUrl: 'http://127.0.0.1:8080/inference' });
  const [info, second] = await Promise.all([helperInfo(), resolveServer({ autoStartServer: true, language: SERBIAN, serverUrl: 'http://127.0.0.1:8080/inference' })]);
  assert.equal(first.url, 'http://127.0.0.1:23456/inference');
  assert.equal(info.status, 'info');
  assert.equal(second.url, 'http://127.0.0.1:23456/inference');
  assert.deepEqual(sent.slice(-2), ['info', 'start']);
});
