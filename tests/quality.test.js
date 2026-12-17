import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { EVENT, WAIT_END } from '../src/events.js';
import { COUNT_MAX, DIAGNOSTICS_FLUSH_MS, FlushTimer, MINUTE_MS, PLAY_GAP_MAX_MS, QualityCounter, SPEED_WINDOW, WAIT_LONG_MS, WAIT_VERY_LONG_MS, speedParam, speedRatio } from '../src/quality.js';
import { BACKEND, ERROR_CODE, WATCH_CODES, changes, diagnosticParams, mergeDiagnostics } from '../src/diagnostics.js';
import { DEVICE_MEMORY_MARK, SHARED_MEMORY_MARK, GPU_BACKEND, GPU_VENDOR, answeredHardware, browserHardware, cpuParam, helperHardware, modelName, osMajor, pickHelperHardware } from '../src/hardware.js';
import { uninstallUrl } from '../src/site.js';
import { MODE } from '../src/settings.js';
import { DIAGNOSTIC_PARAMS } from '../src/diagnostic-params.js';

const T0 = 1_000_000;
const URL_LIMIT = 1023;
const URL_BUDGET = 900;

const step = (d, change) => mergeDiagnostics(d, typeof change === 'function' ? change(d) : change);
const flushed = (quality, now, d = {}) => step(d, changes.quality(quality.take(now)));

function report(quality, { events = [], waiting = false, at, playing = false, covered = false }) {
  quality.page({ events, sentAt: at, wait: { waiting } }, at, playing, covered);
}

function wait(quality, from, ms, why) {
  report(quality, { events: [{ at: from, type: EVENT.WAIT_START }], waiting: true, at: from });
  report(quality, { events: [{ at: from + ms, type: EVENT.WAIT_END, why }], at: from + ms });
}

test('waits are counted in all, over 10 s and over 30 s, and a play during a wait counts as giving up', () => {
  const quality = new QualityCounter(T0);
  wait(quality, T0, 2000, WAIT_END.LEAD);
  wait(quality, T0 + 10_000, WAIT_LONG_MS + 1, WAIT_END.USER);
  wait(quality, T0 + 30_000, WAIT_VERY_LONG_MS + 1, WAIT_END.LAST_PART);
  wait(quality, T0 + 90_000, WAIT_LONG_MS, WAIT_END.USER);
  const d = flushed(quality, T0 + 200_000);
  assert.deepEqual(d.waits, { total: 4, long: 2, veryLong: 1 });
  assert.deepEqual(d.gaveUp, { user: 2, stop: 0 });
  assert.equal(diagnosticParams(d).waits, '4.2.1');
  assert.equal(diagnosticParams(d).gaveup, '2.0');
});

test('page events move to the worker clock by the time since the report was sent', () => {
  const quality = new QualityCounter(T0);
  const pageClock = 5000;
  quality.page({ events: [{ at: pageClock - 12_000, type: EVENT.WAIT_START }, { at: pageClock - 500, type: EVENT.WAIT_END, why: WAIT_END.LEAD }], sentAt: pageClock, wait: { waiting: false } }, T0, false, false);
  assert.deepEqual(flushed(quality, T0).waits, { total: 1, long: 1, veryLong: 0 });
});

test('stopping Titl during a wait counts the wait and a stop; a wait the page lost track of still ends', () => {
  const quality = new QualityCounter(T0);
  quality.run(T0, T0);
  report(quality, { events: [{ at: T0, type: EVENT.WAIT_START }], waiting: true, at: T0 });
  quality.userStopped(T0 + WAIT_VERY_LONG_MS + 1);
  quality.stop(T0 + WAIT_VERY_LONG_MS + 1);
  let d = flushed(quality, T0 + WAIT_VERY_LONG_MS + 1);
  assert.deepEqual([d.waits, d.gaveUp], [{ total: 1, long: 1, veryLong: 1 }, { user: 0, stop: 1 }]);
  quality.userStopped(T0 + 100_000);
  report(quality, { events: [{ at: T0 + 100_000, type: EVENT.WAIT_START }], waiting: true, at: T0 + 100_000 });
  report(quality, { waiting: false, at: T0 + 101_000 });
  quality.userStopped(T0 + 102_000);
  d = flushed(quality, T0 + 102_000, d);
  assert.deepEqual([d.waits, d.gaveUp], [{ total: 2, long: 1, veryLong: 1 }, { user: 0, stop: 1 }]);
});

test('covered time is the share of playing time that had subtitles, ignoring long gaps between reports', () => {
  const quality = new QualityCounter(T0);
  report(quality, { at: T0, playing: true, covered: true });
  report(quality, { at: T0 + 3000, playing: true, covered: false });
  report(quality, { at: T0 + 4000, playing: false });
  report(quality, { at: T0 + 60_000, playing: true, covered: true });
  report(quality, { at: T0 + 600_000, playing: true, covered: true });
  const d = flushed(quality, T0 + 600_000);
  assert.equal(d.playedMs, 3000 + 1000 + PLAY_GAP_MAX_MS);
  assert.equal(d.coveredMs, 3000 + PLAY_GAP_MAX_MS);
  assert.equal(diagnosticParams(d).cover, '89');
  assert.equal(diagnosticParams({}).cover, undefined);
});

test('speed is the median of a fixed window of recent requests, in two significant digits', () => {
  const quality = new QualityCounter(T0);
  for (let i = 0; i < SPEED_WINDOW * 4; i++) quality.timing({ audioSec: 10, requestMs: i < SPEED_WINDOW * 3 ? 10_000 : 312 });
  assert.equal(quality.speeds.length, SPEED_WINDOW);
  quality.timing({ audioSec: 0, requestMs: 100 });
  quality.timing(null);
  const d = flushed(quality, T0);
  assert.equal(d.speed, 0.0312);
  assert.equal(diagnosticParams(d).speed, '0.031');
  assert.equal(speedParam(1.26), '1.3');
  assert.equal(speedParam(123), '99');
  assert.equal(speedParam(0.03), '0.03');
  assert.equal(speedRatio({ audioSec: 4, requestMs: 1000 }), 0.25);
  assert.equal(new QualityCounter(T0).take(T0), null);
});

test('watched minutes add up over sessions and the last session keeps its own length', () => {
  const quality = new QualityCounter(T0);
  quality.run(T0 - 5000, T0);
  let d = flushed(quality, T0 + DIAGNOSTICS_FLUSH_MS);
  assert.deepEqual([d.watchedMs, d.lastMs], [DIAGNOSTICS_FLUSH_MS, DIAGNOSTICS_FLUSH_MS + 5000]);
  quality.run(T0 - 5000, T0 + DIAGNOSTICS_FLUSH_MS);
  quality.stop(T0 + 3 * MINUTE_MS);
  d = flushed(quality, T0 + 3 * MINUTE_MS, d);
  assert.equal(d.watchedMs, 3 * MINUTE_MS);
  quality.run(T0 + 10 * MINUTE_MS, T0 + 10 * MINUTE_MS);
  quality.stop(T0 + 11.6 * MINUTE_MS);
  d = flushed(quality, T0 + 12 * MINUTE_MS, d);
  assert.deepEqual([diagnosticParams(d).watched, diagnosticParams(d).last], ['5', '2']);
});

test('watchdogs are counted by name, in a fixed order, without the prefix, and left out when none fired', () => {
  const quality = new QualityCounter(T0);
  quality.watch(ERROR_CODE.WATCH_SEEK_IGNORED);
  quality.watch(ERROR_CODE.WATCH_STUCK_WAIT);
  quality.watch(ERROR_CODE.WATCH_STUCK_WAIT);
  const d = flushed(quality, T0);
  assert.equal(diagnosticParams(d).watch, 'stuck-wait.2,seek-ignored.1');
  assert.equal(diagnosticParams({ watches: {} }).watch, undefined);
  assert.equal(diagnosticParams({ watches: 'broken' }).watch, undefined);
});

test('translation failures add up, and a flush with nothing new writes nothing', () => {
  const quality = new QualityCounter(T0);
  quality.translationFailed();
  quality.translationFailed();
  const d = flushed(quality, T0);
  assert.equal(diagnosticParams(d).trfail, '2');
  assert.equal(quality.take(T0 + 1), null);
});

test('stored counters that are missing or broken are treated as zero, never as a crash', () => {
  const quality = new QualityCounter(T0);
  quality.translationFailed();
  quality.watch(ERROR_CODE.WATCH_SEEK_STORM);
  const d = flushed(quality, T0, { trfail: 'x', watches: [1], waits: null, playedMs: -5 });
  assert.equal(d.trfail, 1);
  assert.deepEqual(d.watches, { [ERROR_CODE.WATCH_SEEK_STORM]: 1 });
  assert.deepEqual(d.waits, { total: 0, long: 0, veryLong: 0 });
  assert.equal(d.playedMs, 0);
});

test('diagnostics are flushed at most once a minute, and at once when asked', () => {
  const pending = [];
  const timers = { setTimeout: (fn, ms) => pending.push({ fn, ms }) && pending.length, clearTimeout: (id) => (pending[id - 1].fn = null) };
  let clock = T0;
  const quality = new QualityCounter(clock);
  const writes = [];
  const flusher = new FlushTimer(() => writes.push(quality.take(clock)), { delay: () => quality.flushDelay(clock), timers });
  quality.translationFailed();
  flusher.poke();
  flusher.poke();
  assert.deepEqual(pending.map(({ ms }) => ms), [DIAGNOSTICS_FLUSH_MS]);
  clock += 20_000;
  flusher.now();
  assert.equal(writes.length, 1);
  assert.equal(pending[0].fn, null);
  quality.translationFailed();
  clock += 1000;
  flusher.poke();
  assert.equal(pending[1].ms, DIAGNOSTICS_FLUSH_MS - 1000);
  clock += DIAGNOSTICS_FLUSH_MS - 1000;
  pending[1].fn();
  assert.equal(writes.length, 2);
  assert.equal(writes[1].trfail, 1);
});

test('hardware from a new helper is kept as fixed codes', () => {
  const info = { status: 'info', ram_gb: 16, cpu_arch: 'arm64', cpus: 14, gpu_backend: 'metal', gpu_vendor: 'apple', vram_gb: 29, vram_shared: true, arch: 'aarch64', threads: '4 / 14', backend: 'GPU (MTL0)', log: '/Users/ana/titl/server.log', model: '/Users/ana/m/ggml-small.bin' };
  assert.deepEqual(helperHardware(info), { cpu: 'arm64.14', ram: '16', gpu: GPU_BACKEND.METAL, gpuv: GPU_VENDOR.APPLE, vram: `29${SHARED_MEMORY_MARK}` });
  assert.deepEqual(pickHelperHardware(info), { ram_gb: 16, cpu_arch: 'arm64', cpus: 14, gpu_backend: 'metal', gpu_vendor: 'apple', vram_gb: 29, vram_shared: true, arch: 'aarch64', threads: '4 / 14', backend: 'GPU (MTL0)' });
  assert.deepEqual(helperHardware({ ...info, gpu_vendor: 'NVIDIA GeForce', ram_gb: 'lots', gpu_backend: 'opencl', vram_gb: '29 GB' }), { cpu: 'arm64.14', ram: null, gpu: GPU_BACKEND.METAL, gpuv: null, vram: null });
});

test('an older helper without the new fields still gives the architecture, threads and backend kind', () => {
  assert.deepEqual(helperHardware({ status: 'info', arch: 'x86_64', threads: '4 / 16', backend: 'GPU (CUDA0)', gpu: true }), { cpu: 'x64.16', ram: null, gpu: GPU_BACKEND.CUDA, gpuv: null, vram: null });
  assert.deepEqual(helperHardware({ status: 'info', arch: 'aarch64', backend: 'CPU' }), { cpu: 'arm64', ram: null, gpu: GPU_BACKEND.NONE, gpuv: GPU_VENDOR.NONE, vram: null });
  assert.deepEqual(helperHardware({ status: 'info', backend: 'GPU (Vulkan0)' }).gpu, GPU_BACKEND.VULKAN);
  assert.deepEqual(helperHardware({ status: 'info', backend: 'GPU (SYCL0)' }).gpu, GPU_BACKEND.OTHER);
  assert.deepEqual(helperHardware({ error: 'unknown command' }), { cpu: null, ram: null, gpu: null, gpuv: null, vram: null });
  assert.deepEqual(helperHardware(null), {});
});

test('GPU memory is whole gigabytes, marked when shared, and left out on the CPU or when unknown', () => {
  const vram = (fields) => helperHardware({ status: 'info', gpu_backend: GPU_BACKEND.CUDA, ...fields }).vram;
  assert.equal(vram({ vram_gb: 12, vram_shared: false }), '12');
  assert.equal(vram({ vram_gb: 28, vram_shared: true }), `28${SHARED_MEMORY_MARK}`);
  assert.equal(vram({ vram_gb: 24 }), '24');
  assert.equal(vram({ vram_gb: null, vram_shared: true }), null);
  assert.equal(vram({ vram_gb: 0, vram_shared: false }), null);
  assert.equal(vram({ vram_gb: 11.5 }), null);
  assert.equal(vram({ vram_gb: 1e9 }), null);
  assert.equal(vram({ vram_gb: 12, vram_shared: 'yes' }), '12');
  assert.equal(vram({ gpu_backend: GPU_BACKEND.NONE, vram_gb: 12 }), null);
  assert.equal(vram({}), null);
  assert.equal(diagnosticParams(step({}, changes.helperHardware(helperHardware({ gpu_backend: GPU_BACKEND.METAL, vram_gb: 28, vram_shared: true })))).vram, `28${SHARED_MEMORY_MARK}`);
  assert.equal(diagnosticParams(step({ vram: '12' }, changes.helperHardware(helperHardware({ gpu_backend: GPU_BACKEND.NONE, vram_gb: 12 })))).vram, undefined);
  assert.equal(diagnosticParams({ vram: '12 GB' }).vram, undefined);
});

test('without the helper, the browser fills in architecture, threads and capped memory, and never replaces the helper\'s answer', () => {
  const browser = browserHardware({ arch: 'x86-64', threads: 8, deviceMemory: 8, platformVersion: '15.0.0' });
  assert.deepEqual(browser, { cpu: 'x64.8', ram: `8${DEVICE_MEMORY_MARK}`, osv: '15' });
  let d = step({}, changes.browserHardware(browser));
  assert.deepEqual(diagnosticParams(d), { start: 'none', error: 'none', cpu: 'x64.8', ram: '8b', osv: '15' });
  d = step(d, changes.helperHardware(helperHardware({ ram_gb: 32, cpu_arch: 'x64', cpus: 16 })));
  d = step(d, changes.browserHardware(browserHardware({ arch: 'x86-64', threads: 8, deviceMemory: 8, platformVersion: '16.0.0' })));
  assert.deepEqual([d.cpu, d.ram, d.osv], ['x64.16', '32', '16']);
  assert.equal(cpuParam('mips64el', 2), 'other.2');
  assert.equal(cpuParam(undefined, 2), null);
});

test('a newer helper answer replaces the stored GPU fields as a set, so a Vulkan run after a CUDA run drops the old memory and vendor', () => {
  let d = step({}, changes.helperHardware(helperHardware({ ram_gb: 32, cpu_arch: 'x64', cpus: 16, gpu_backend: GPU_BACKEND.CUDA, gpu_vendor: GPU_VENDOR.NVIDIA, vram_gb: 12 })));
  assert.deepEqual([d.gpu, d.gpuv, d.vram], [GPU_BACKEND.CUDA, GPU_VENDOR.NVIDIA, '12']);
  d = step(d, changes.helperHardware(helperHardware({ ram_gb: 32, cpu_arch: 'x64', cpus: 16, gpu_backend: GPU_BACKEND.VULKAN, vram_gb: null })));
  assert.deepEqual(diagnosticParams(d), { start: 'none', error: 'none', cpu: 'x64.16', ram: '32', gpu: GPU_BACKEND.VULKAN });
  assert.equal('vram' in d, false);
  assert.equal('gpuv' in d, false);
  d = step(d, changes.helperHardware(helperHardware({ cpu_arch: 'x64', cpus: 16, gpu_backend: GPU_BACKEND.VULKAN })));
  assert.equal('ram' in d, false);
});

test('an older helper without memory keeps the browser\'s memory guess, and only a real answer replaces it', () => {
  const oldHelper = { status: 'info', arch: 'x86_64', threads: '4 / 16', backend: 'GPU (CUDA0)' };
  let d = step({}, changes.browserHardware(browserHardware({ arch: 'x86-64', threads: 8, deviceMemory: 8, platformVersion: '15.0.0' })));
  d = step(d, changes.helperHardware(helperHardware(oldHelper)));
  assert.deepEqual([d.cpu, d.ram, d.gpu, d.osv], ['x64.16', `8${DEVICE_MEMORY_MARK}`, GPU_BACKEND.CUDA, '15']);
  assert.equal(step({ ram: '32' }, changes.helperHardware(helperHardware(oldHelper), { ram: `8${DEVICE_MEMORY_MARK}` })).ram, `8${DEVICE_MEMORY_MARK}`);
  assert.equal(step({ ram: '32' }, changes.helperHardware(helperHardware(oldHelper))).ram, undefined);
  d = step(d, changes.helperHardware(helperHardware({ ...oldHelper, ram_gb: 32 })));
  assert.equal(d.ram, '32');
  assert.equal(step({ cpu: 'x64.8' }, changes.helperHardware(helperHardware({ status: 'info', backend: 'CPU' }), { cpu: 'x64.8' })).cpu, 'x64.8');
});

test('a helper that gives the architecture without threads keeps the browser\'s thread count for the same architecture', () => {
  const oldHelper = { status: 'info', arch: 'aarch64', backend: 'GPU (MTL0)' };
  assert.equal(helperHardware(oldHelper).cpu, 'arm64');
  assert.equal(step({}, changes.helperHardware(helperHardware(oldHelper), { cpu: 'arm64.14' })).cpu, 'arm64.14');
  assert.equal(step({ cpu: 'arm64.14' }, changes.helperHardware(helperHardware(oldHelper))).cpu, 'arm64.14');
  assert.equal(step({}, changes.helperHardware(helperHardware(oldHelper), { cpu: 'x64.8' })).cpu, 'arm64');
  assert.equal(step({}, changes.helperHardware(helperHardware({ ...oldHelper, threads: '4 / 10' }), { cpu: 'arm64.14' })).cpu, 'arm64.10');
  assert.equal(step({ cpu: 'arm64.14' }, changes.helperHardware(helperHardware({ status: 'info', backend: 'CPU' }))).cpu, undefined);
});

test('a helper that cannot tell any hardware is not a hardware answer and leaves what is stored', () => {
  assert.equal(answeredHardware(helperHardware(null)), false);
  assert.equal(answeredHardware(helperHardware({ error: 'unknown command' })), false);
  assert.equal(answeredHardware(helperHardware({ status: 'info', backend: 'CPU' })), true);
});

test('the model is set by a start through the helper and removed by a start without it', () => {
  let d = step({}, changes.model(modelName('/m/ggml-small.bin')));
  assert.equal(diagnosticParams(d).model, 'small');
  d = step(d, changes.model(null));
  assert.equal('model' in d, false);
  assert.equal(diagnosticParams(d).model, undefined);
});

test('the OS version is left out when the browser does not give it', () => {
  assert.equal(osMajor(undefined), null);
  assert.equal(osMajor(''), null);
  assert.equal(osMajor('14.6.1'), '14');
  assert.equal(browserHardware({}).osv, null);
  const d = step({ osv: '14' }, changes.browserHardware(browserHardware({})));
  assert.equal(d.osv, '14');
  assert.equal(diagnosticParams({}).osv, undefined);
});

test('the Whisper model is a short name, never a path', () => {
  const cases = [
    ['/Users/ana/Library/Application Support/titl/models/ggml-large-v3-turbo-q5_0.bin', 'large-v3-turbo'],
    ['C:\\Users\\Ana\\titl\\models\\ggml-small.bin', 'small'],
    ['/m/ggml-small-sr-distill-v3-q8_0.bin', 'small-sr'],
    ['/m/ggml-base.en.bin', 'base.en'],
    ['/m/ggml-large-v3.bin', 'large-v3'],
    ['/m/ggml-medium-q5_0.bin', 'medium'],
    ['/m/my-own-model.bin', 'other'],
  ];
  for (const [path, name] of cases) assert.equal(modelName(path), name, path);
  assert.equal(modelName(null), null);
});

test('the worst-case uninstall address stays well under Chrome\'s limit', () => {
  const longest = (values) => values.reduce((a, b) => (String(b).length > String(a).length ? b : a));
  const big = Number.MAX_SAFE_INTEGER;
  const hardware = 'x'.repeat(24);
  const worst = {
    since: '999.999.999.999',
    helper: 'yes',
    starts: big,
    shown: big,
    startError: longest(Object.values(ERROR_CODE)),
    error: longest(Object.values(ERROR_CODE)),
    translationError: longest(Object.values(ERROR_CODE)),
    exit: '-2147483648',
    backend: longest(Object.values(BACKEND)),
    mode: longest(Object.values(MODE)),
    watches: Object.fromEntries(WATCH_CODES.map((code) => [code, big])),
    waits: { total: big, long: big, veryLong: big },
    gaveUp: { user: big, stop: big },
    playedMs: big,
    coveredMs: big,
    speed: 0.0015,
    watchedMs: big,
    lastMs: big,
    trfail: big,
    cpu: hardware,
    ram: hardware,
    gpu: hardware,
    gpuv: hardware,
    vram: hardware,
    model: hardware,
    osv: hardware,
  };
  const params = diagnosticParams(worst, 'chromium-9999');
  assert.equal(params.trfail, String(COUNT_MAX));
  assert.equal(params.speed, '0.0015');
  const { homepage_url: homepage, version } = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  const url = uninstallUrl(homepage, 'es-419', { version: `${version}.9999`, os: 'openbsd', ...params });
  assert.ok(url.length < URL_BUDGET, `${url.length}: ${url}`);
  assert.ok(url.length < URL_LIMIT);
});

test('the uninstall page shows and sends every new detail whole, commas included', () => {
  const page = readFileSync(new URL('../site/uninstalled.html', import.meta.url), 'utf8');
  const clean = vm.runInNewContext(page.match(/const clean = (.+);\n/)[1]);
  const worst = diagnosticParams({ watches: Object.fromEntries(WATCH_CODES.map((code) => [code, Number.MAX_SAFE_INTEGER])) }).watch;
  assert.equal(clean(worst), worst);
  assert.equal(clean('stuck-wait.2,seek-ignored.1'), 'stuck-wait.2,seek-ignored.1');
  assert.equal(clean('0.5b'), '0.5b');
  assert.equal(clean('28u'), '28u');
  for (const key of ['watch', 'waits', 'gaveup', 'cover', 'speed', 'watched', 'last', 'trfail', 'cpu', 'ram', 'gpu', 'gpuv', 'vram', 'model', 'osv']) assert.ok(DIAGNOSTIC_PARAMS.includes(key), key);
});
