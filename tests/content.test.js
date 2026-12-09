import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HAVE_METADATA, openYouTube } from './fake-youtube.js';

const A = 'aaaaaaaaaaa';
const B = 'bbbbbbbbbbb';
const OPTIONS = { showEarlySec: 0, minLeadSec: 5, language: 'auto', translateTo: '', translationEngine: 'chrome', showOriginal: true, blurTranslation: false, subtitleSize: 100 };
const LOOKAHEAD = 'lookahead';
const LIVE = 'live';
const settle = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

function cues(page, videoId) {
  page.send({ type: 'cues', videoId, cues: [{ start: 0, end: 590, text: 'line' }], coverage: [[0, 600]] });
}

async function watchingA(options = {}, mode = LOOKAHEAD) {
  const page = openYouTube(A);
  page.send({ type: 'overlay-start', mode, options: { ...OPTIONS, ...options } });
  await settle();
  cues(page, A);
  page.video.startPlaying();
  page.tick();
  return page;
}

test('switching to another video holds it until its subtitles are ready', async () => {
  const page = await watchingA();
  assert.equal(page.video.paused, false);
  page.navigate(B);
  page.video.loadNext();
  page.tick();
  assert.equal(page.video.paused, true);
  assert.ok(page.waitingForSubtitles());
  cues(page, B);
  assert.equal(page.video.paused, false);
  assert.equal(page.waitingForSubtitles(), false);
});

test('with translation on, the next video also waits for its translations', async () => {
  const page = await watchingA({ translateTo: 'en', translationEngine: 'llm' });
  page.navigate(B);
  page.video.loadNext();
  page.tick();
  assert.equal(page.video.paused, true);
  cues(page, B);
  page.tick();
  assert.equal(page.video.paused, true);
  assert.ok(page.sent.some((m) => m.type === 'llm-translate'));
});

test('a check while the next video is still loading does not use up the wait', async () => {
  const page = await watchingA();
  page.navigate(B);
  page.video.fire('emptied');
  page.video.play();
  page.video.readyState = HAVE_METADATA;
  page.video.fire('loadstart');
  page.tick();
  page.video.play();
  page.tick();
  assert.equal(page.video.paused, false);
  page.video.readyState = 4;
  page.video.fire('playing');
  assert.equal(page.video.paused, true);
  assert.ok(page.waitingForSubtitles());
});

test('a pre-roll ad plays untouched and the video after it is held', async () => {
  const page = await watchingA();
  page.player.classList.add('ad-showing');
  page.navigate(B);
  page.video.loadNext();
  page.tick();
  assert.equal(page.video.paused, false);
  page.player.classList.remove('ad-showing');
  page.video.loadNext();
  page.tick();
  assert.equal(page.video.paused, true);
  assert.ok(page.waitingForSubtitles());
});

test('a reload while held without autoplay keeps the wait and resumes when subtitles arrive', async () => {
  const page = await watchingA();
  page.navigate(B);
  page.video.loadNext();
  assert.equal(page.video.paused, true);
  page.video.loadNext({ autoplay: false });
  assert.ok(page.waitingForSubtitles());
  cues(page, B);
  assert.equal(page.video.paused, false);
});

test('a reload while held that autoplays is held again, not taken as skipping', async () => {
  const page = await watchingA();
  page.navigate(B);
  page.video.loadNext();
  page.video.loadNext();
  page.tick();
  assert.equal(page.video.paused, true);
  assert.ok(page.waitingForSubtitles());
});

test('events from a replaced video element do not touch the current one', async () => {
  const page = await watchingA();
  const old = page.video;
  page.replaceVideo();
  page.navigate(B);
  page.video.startPlaying();
  page.tick();
  assert.equal(page.video.paused, true);
  old.loadNext({ autoplay: false });
  page.tick();
  assert.equal(page.video.paused, true);
  assert.ok(page.waitingForSubtitles());
  cues(page, B);
  assert.equal(page.video.paused, false);
});

test('pressing play during the wait skips it and is not undone', async () => {
  const page = await watchingA();
  page.navigate(B);
  page.video.loadNext();
  assert.equal(page.video.paused, true);
  page.video.startPlaying();
  page.tick();
  assert.equal(page.video.paused, false);
  assert.equal(page.waitingForSubtitles(), false);
});

test('a quality switch without a new source changes nothing', async () => {
  const page = await watchingA();
  page.video.currentTime = 120;
  page.video.fire('playing');
  page.tick();
  assert.equal(page.video.paused, false);
});

test('live mode never pauses the video', async () => {
  const page = await watchingA({}, LIVE);
  page.navigate(B);
  page.video.loadNext();
  page.tick();
  assert.equal(page.video.paused, false);
});
