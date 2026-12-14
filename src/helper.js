import { HOST_NAME, isHelperMissing } from './server.js';
import { WINDOWS } from './site.js';

export const HELPER = { CONNECTED: 'connected', MISSING: 'missing', BROKEN: 'broken', FORBIDDEN: 'forbidden', SILENT: 'silent' };
const IDLE = 'idle';
const STATUS_TIMEOUT_MS = 15_000;

export function needsHelper({ missing, status = IDLE }) {
  return missing && status === IDLE;
}

export function allowCommand(os, extensionId) {
  const install = `install --extension-id ${extensionId}`;
  return os === WINDOWS ? `cmd /c "cd /d %LOCALAPPDATA%\\titl && titl.exe ${install}"` : `titl ${install}`;
}

function helperFailure(message) {
  if (isHelperMissing(message)) return { state: HELPER.MISSING };
  if (/forbidden/i.test(message)) return { state: HELPER.FORBIDDEN };
  return { state: HELPER.BROKEN, error: message };
}

export function helperStatus(timeoutMs = STATUS_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const port = chrome.runtime.connectNative(HOST_NAME);
    const timer = setTimeout(() => finish({ state: HELPER.SILENT }), timeoutMs);
    function finish(status) {
      clearTimeout(timer);
      port.disconnect();
      resolve(status);
    }
    port.onMessage.addListener((info) => finish({ state: HELPER.CONNECTED, info }));
    port.onDisconnect.addListener(() => finish(helperFailure(chrome.runtime.lastError?.message ?? '')));
    port.postMessage({ cmd: 'info' });
  });
}
