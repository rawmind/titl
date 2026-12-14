export const HOST_NAME = 'com.chrome_transcriber.host';
export const HELPER_MISSING = 'helper-missing';
export const HELPER_STOPPED_PREFIX = 'Auto-start helper stopped: ';
export const START_FAILURES = Object.freeze({ TIMED_OUT: 'whisper-server did not start in time', FAILED: 'whisper-server failed to start' });
const START_TIMEOUT_MS = 120_000;
const ASK_TIMEOUT_MS = 5_000;

let port = null;

export async function isServerUp(serverUrl) {
  try {
    await fetch(serverUrl, { method: 'POST', body: new FormData(), signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

const LEGACY_HELPER_PORT = 8080;

export async function resolveServer(config) {
  if (config.autoStartServer) {
    try {
      return { ...(await startWithHelper(config.language)), viaHelper: true };
    } catch (err) {
      if (await isServerUp(config.serverUrl)) return { url: config.serverUrl, model: null };
      throw err;
    }
  }
  if (await isServerUp(config.serverUrl)) return { url: config.serverUrl, model: null };
  throw new Error(`Cannot reach whisper-server at ${config.serverUrl}`);
}

const INFO = 'info';
const UNKNOWN_COMMAND = 'unknown command';
let requests = Promise.resolve();

function oneAtATime(request) {
  const run = requests.then(request, request);
  requests = run.catch(() => {});
  return run;
}

const isInfoReply = (msg) => msg?.status === INFO || msg?.error === UNKNOWN_COMMAND;

async function startWithHelper(language) {
  const reply = await oneAtATime(() => sendStart(language));
  if (reply.status !== 'ready') throw Object.assign(new Error(reply.error ?? START_FAILURES.FAILED), { helperReplied: true });
  return { url: serverUrlFor(reply.port ?? LEGACY_HELPER_PORT), model: reply.model ?? null };
}

function sendStart(language) {
  port ??= connect();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(reject, new Error(START_FAILURES.TIMED_OUT)), START_TIMEOUT_MS);
    const onMessage = (msg) => {
      if (!isInfoReply(msg)) done(resolve, msg);
    };
    const onDisconnect = () => done(reject, new Error(disconnectReason()));
    function done(fn, value) {
      clearTimeout(timer);
      port?.onMessage.removeListener(onMessage);
      port?.onDisconnect.removeListener(onDisconnect);
      fn(value);
    }
    port.onMessage.addListener(onMessage);
    port.onDisconnect.addListener(onDisconnect);
    port.postMessage({ cmd: 'start', host: '127.0.0.1', language });
  });
}

export function helperInfo(timeoutMs = ASK_TIMEOUT_MS) {
  return oneAtATime(() => askInfo(timeoutMs));
}

function askInfo(timeoutMs) {
  if (!port) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timer = setTimeout(() => done(null), timeoutMs);
    const onMessage = (msg) => {
      if (isInfoReply(msg)) done(msg);
    };
    function done(value) {
      clearTimeout(timer);
      port?.onMessage.removeListener(onMessage);
      resolve(value);
    }
    port.onMessage.addListener(onMessage);
    port.postMessage({ cmd: INFO });
  });
}

export function serverUrlFor(serverPort) {
  return `http://127.0.0.1:${serverPort}/inference`;
}

export function isHelperMissing(message) {
  return /not found/i.test(message);
}

function connect() {
  const p = chrome.runtime.connectNative(HOST_NAME);
  p.onDisconnect.addListener(() => {
    if (port === p) port = null;
  });
  return p;
}

function disconnectReason() {
  const err = chrome.runtime.lastError?.message ?? '';
  if (isHelperMissing(err)) return HELPER_MISSING;
  return `${HELPER_STOPPED_PREFIX}${err || 'unknown error'}`;
}
