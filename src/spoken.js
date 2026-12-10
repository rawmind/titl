import { AUTO } from './settings.js';

export function spokenView(language, state) {
  const auto = language === AUTO;
  const detecting = auto && state?.status === 'running' && state.serverLanguage === AUTO;
  return { auto, detected: detecting ? state.language ?? null : null };
}
