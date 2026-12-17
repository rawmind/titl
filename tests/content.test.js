import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MODE } from '../src/settings.js';
import { HAVE_METADATA, openYouTube } from './fake-youtube.js';

const A = 'aaaaaaaaaaa';
const B = 'bbbbbbbbbbb';
const C = 'ccccccccccc';
const TICK_MS = 250;
const AUTOPLAY_DELAYS_SEC = [0, 0.5, 1.25, 2, 5];
const OPTIONS = { showEarlySec: 0, minLeadSec: 5, language: 'auto', translateTo: '', translationEngine: 'chrome', showOriginal: true, blurTranslation: false, subtitleSize: 100 };
const settle = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

function cues(page, videoId, coverage = [[0, 600]]) {
  page.send({ type: 'cues', videoId, cues: [{ start: 0, end: coverage[0][1] - 10, text: 'line' }], coverage });
}

async function watchingA(options = {}, mode = MODE.LOOKAHEAD) {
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
  const requests = page.sent.filter((m) => m.type === 'llm-translate');
  assert.ok(requests.length > 0);
  assert.ok(requests.every((m) => !('after' in m)));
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
  cues(page, A, [[0, 60]]);
  page.video.currentTime = 58;
  page.video.fire('waiting');
  page.video.fire('playing');
  page.tick();
  assert.equal(page.video.paused, false);
  assert.equal(page.waitingForSubtitles(), false);
});

test('when the ad ends without a new load, the next check holds the video', async () => {
  const page = await watchingA();
  page.player.classList.add('ad-showing');
  page.navigate(B);
  page.video.loadNext();
  page.tick();
  page.tick();
  assert.equal(page.video.paused, false);
  page.player.classList.remove('ad-showing');
  page.tick();
  assert.equal(page.video.paused, true);
  assert.ok(page.waitingForSubtitles());
});

test('a reload while held that plays after loading is held again, translations included', async () => {
  const page = await watchingA({ translateTo: 'en', translationEngine: 'llm' });
  page.navigate(B);
  page.video.loadNext();
  assert.equal(page.video.paused, true);
  page.video.reloadThenPlay();
  page.tick();
  assert.equal(page.video.paused, true);
  cues(page, B);
  page.tick();
  assert.equal(page.video.paused, true);
});

test('after a reload without autoplay you can still start the video yourself', async () => {
  const page = await watchingA();
  page.navigate(B);
  page.video.loadNext();
  page.video.loadNext({ autoplay: false });
  for (let press = 0; press < 2 && page.video.paused; press += 1) page.video.startPlaying();
  page.tick();
  assert.equal(page.video.paused, false);
  assert.equal(page.waitingForSubtitles(), false);
});

function wait(page, seconds) {
  for (let ms = 0; ms < seconds * 1000; ms += TICK_MS) {
    page.advance(TICK_MS);
    page.tick();
  }
}

async function waitingForB() {
  const page = await watchingA();
  page.navigate(B);
  page.video.loadNext();
  page.tick();
  assert.ok(page.waitingForSubtitles());
  return page;
}

async function autoplayAfterChange(delaySec, press = () => {}) {
  const page = await waitingForB();
  page.navigate(C);
  page.video.loadThenAutoplay(delaySec * 1000);
  wait(page, Math.max(0, delaySec - TICK_MS / 1000));
  press(page);
  wait(page, 1);
  return page;
}

for (const delay of AUTOPLAY_DELAYS_SEC) {
  test(`a play that YouTube starts ${delay} s after a video change waits for subtitles`, async () => {
    const page = await autoplayAfterChange(delay);
    assert.equal(page.video.paused, true);
    assert.ok(page.waitingForSubtitles());
    cues(page, C);
    assert.equal(page.video.paused, false);
    assert.equal(page.waitingForSubtitles(), false);
  });

  test(`a click on the video just before a play ${delay} s after a video change starts it for good`, async () => {
    const page = await autoplayAfterChange(delay, (p) => p.click(p.video));
    assert.equal(page.video.paused, false);
    assert.equal(page.badge(), '');
    wait(page, 3);
    assert.equal(page.video.paused, false);
  });
}

for (const key of ['k', ' ']) {
  test(`the key "${key}" just before a late play after a video change starts it for good`, async () => {
    const page = await autoplayAfterChange(2, (p) => p.key(key));
    assert.equal(page.video.paused, false);
    assert.equal(page.badge(), '');
  });
}

const LATE_AUTOPLAY_SEC = 3;
const NOT_A_PRESS = [
  ['a click on the Titl button', { press: (p) => p.click(p.toggle()) }],
  ['a click on the subtitles', { press: (p) => p.click(p.player.querySelector('.ct-primary')) }],
  ['the Titl key to hide subtitles', { press: (p) => p.key('h') }],
  ['a key that does not play', { press: (p) => p.key('ArrowRight') }],
  ['a click outside the player', { press: (p) => p.click(p.player.parentElement) }],
  ['a click long before the play', { press: (p) => p.click(p.video), at: 0 }],
  ['the click that opened the next video', { before: (p) => p.click(p.video) }],
];

for (const [name, { press = () => {}, before = () => {}, at = LATE_AUTOPLAY_SEC - TICK_MS / 1000 }] of NOT_A_PRESS) {
  test(`${name} is not taken for a press on play after a video change`, async () => {
    const page = await waitingForB();
    before(page);
    page.navigate(C);
    page.video.loadThenAutoplay(LATE_AUTOPLAY_SEC * 1000);
    wait(page, at);
    press(page);
    wait(page, LATE_AUTOPLAY_SEC + 1 - at);
    assert.equal(page.video.paused, true);
    assert.ok(page.waitingForSubtitles());
  });
}

test('live mode never pauses the video', async () => {
  const page = await watchingA({}, MODE.LIVE);
  page.navigate(B);
  page.video.loadNext();
  page.tick();
  assert.equal(page.video.paused, false);
});

test('while the next video waits, an ad in the Titl tab is named as the reason', async () => {
  const page = await watchingA();
  page.navigate(B);
  page.video.loadNext();
  page.send({ type: 'scout-ad', ad: true, skippable: false });
  assert.equal(page.badge(), 'preparingDuringAd');
  page.send({ type: 'scout-ad', ad: false, skippable: false });
  assert.equal(page.badge(), 'preparingSubtitles');
});

test('during playback, an ad in the Titl tab is noted only when subtitles are about to run out', async () => {
  const page = await watchingA();
  cues(page, A, [[0, 20]]);
  page.video.currentTime = 10;
  page.send({ type: 'scout-ad', ad: true, skippable: false });
  page.tick();
  assert.equal(page.badge(), 'scoutAdLate');
  assert.equal(page.badgeVisible(), true);
  assert.equal(page.overlayRaised(), false);
  cues(page, A, [[0, 600]]);
  page.tick();
  assert.equal(page.badge(), '');
  assert.equal(page.badgeVisible(), false);
  assert.equal(page.overlayRaised(), false);
  cues(page, A, [[0, 20]]);
  page.tick();
  assert.equal(page.badge(), 'scoutAdLate');
  page.send({ type: 'scout-ad', ad: false, skippable: false });
  page.tick();
  assert.equal(page.badge(), '');
});

test('no note while the main tab is showing its own ad', async () => {
  const page = await watchingA();
  cues(page, A, [[0, 20]]);
  page.video.currentTime = 10;
  page.player.classList.add('ad-showing');
  page.send({ type: 'scout-ad', ad: true, skippable: false });
  page.tick();
  assert.equal(page.badge(), '');
});

test('stopping and starting again forgets the ad', async () => {
  const page = await watchingA();
  cues(page, A, [[0, 20]]);
  page.video.currentTime = 10;
  page.send({ type: 'scout-ad', ad: true, skippable: false });
  page.send({ type: 'overlay-stop' });
  page.send({ type: 'overlay-start', mode: MODE.LOOKAHEAD, options: OPTIONS });
  await settle();
  cues(page, A, [[0, 20]]);
  page.tick();
  assert.notEqual(page.badge(), 'scoutAdLate');
});

test('no note when the subtitles already reach the end of the video', async () => {
  const page = await watchingA();
  page.video.currentTime = 590;
  page.send({ type: 'scout-ad', ad: true, skippable: false });
  page.tick();
  assert.equal(page.badge(), '');
});

test('slow translation is not blamed on the ad', async () => {
  const page = await watchingA({ translateTo: 'en', translationEngine: 'llm', minLeadSec: 0 });
  page.send({ type: 'cues', videoId: A, cues: [{ start: 12, end: 14, text: 'later' }], coverage: [[0, 600]] });
  page.video.currentTime = 10;
  page.send({ type: 'scout-ad', ad: true, skippable: false });
  page.tick();
  assert.equal(page.badge(), '');
});

test('an error message takes priority over the ad note', async () => {
  const page = await watchingA();
  cues(page, A, [[0, 20]]);
  page.video.currentTime = 10;
  page.send({ type: 'scout-ad', ad: true, skippable: false });
  page.send({ type: 'status', error: 'whisper-server stopped' });
  page.tick();
  assert.equal(page.badge(), '⚠ whisper-server stopped');
});

test('the note disappears if the Titl tab stops reporting the ad', async () => {
  const page = await watchingA();
  cues(page, A, [[0, 20]]);
  page.video.currentTime = 10;
  page.send({ type: 'scout-ad', ad: true, skippable: false });
  page.tick();
  assert.equal(page.badge(), 'scoutAdLate');
  page.advance(6000);
  page.send({ type: 'scout-ad', ad: true, skippable: false });
  page.advance(8000);
  page.tick();
  assert.equal(page.badge(), 'scoutAdLate');
  page.advance(5000);
  page.tick();
  assert.equal(page.badge(), '');
});

test('a skippable ad in the Titl tab gets a link that opens that tab', async () => {
  const page = await watchingA();
  cues(page, A, [[0, 20]]);
  page.video.currentTime = 10;
  page.send({ type: 'scout-ad', ad: true, skippable: true });
  page.tick();
  assert.equal(page.badge(), 'scoutAdLate');
  assert.equal(page.skipLink().hidden, false);
  assert.equal(page.overlayRaised(), true);
  page.skipLink().focus();
  page.skipLink().dispatchEvent(new Event('click'));
  assert.ok(page.sent.some((m) => m.type === 'show-scout'));
  assert.equal(page.skipLink().focused, false);
  page.send({ type: 'scout-ad', ad: false, skippable: false });
  page.tick();
  assert.equal(page.skipLink().hidden, true);
  assert.equal(page.overlayRaised(), false);
});

test('the next video waiting on an ad also offers the link', async () => {
  const page = await watchingA();
  page.navigate(B);
  page.video.loadNext();
  page.send({ type: 'scout-ad', ad: true, skippable: true });
  assert.equal(page.badge(), 'preparingDuringAd');
  assert.equal(page.skipLink().hidden, false);
  assert.equal(page.overlayRaised(), true);
});

test('an ad ending while the player is briefly gone still clears the link on the next tick', async () => {
  const page = await watchingA();
  cues(page, A, [[0, 20]]);
  page.video.currentTime = 10;
  page.send({ type: 'scout-ad', ad: true, skippable: true });
  page.tick();
  assert.equal(page.skipLink().hidden, false);
  const body = page.player.parentElement;
  page.player.remove();
  page.send({ type: 'scout-ad', ad: false, skippable: false });
  body.append(page.player);
  page.tick();
  assert.equal(page.badge(), '');
  assert.equal(page.skipLink().hidden, true);
  assert.equal(page.overlayRaised(), false);
});

test('no link before YouTube offers skipping', async () => {
  const page = await watchingA();
  cues(page, A, [[0, 20]]);
  page.video.currentTime = 10;
  page.send({ type: 'scout-ad', ad: true, skippable: false });
  page.tick();
  assert.equal(page.badge(), 'scoutAdLate');
  assert.equal(page.skipLink().hidden, true);
});

test('no link next to an error message', async () => {
  const page = await watchingA();
  cues(page, A, [[0, 20]]);
  page.video.currentTime = 10;
  page.send({ type: 'scout-ad', ad: true, skippable: true });
  page.send({ type: 'status', error: 'whisper-server stopped' });
  page.tick();
  assert.equal(page.skipLink().hidden, true);
});

test('keys pressed on the link do not reach YouTube', async () => {
  const page = await watchingA();
  page.send({ type: 'scout-ad', ad: true, skippable: true });
  for (const type of ['keydown', 'keyup']) {
    const event = new Event(type, { bubbles: true });
    page.skipLink().dispatchEvent(event);
    assert.equal(event.cancelBubble, true, type);
  }
});

async function waitingOnB() {
  const page = await watchingA();
  page.navigate(B);
  page.video.loadNext();
  assert.ok(page.waitingForSubtitles());
  return page;
}

test('while waiting, an error is shown instead of the preparing text', async () => {
  const page = await waitingOnB();
  page.send({ type: 'status', error: 'whisper-server stopped' });
  assert.equal(page.badge(), '⚠ whisper-server stopped');
  page.send({ type: 'status', error: null });
  assert.ok(page.waitingForSubtitles());
});

test('while waiting, a notice is shown, survives a status without an error and goes away when removed', async () => {
  const page = await waitingOnB();
  page.send({ type: 'notice', notice: 'noSpeechYet' });
  page.send({ type: 'status', error: null });
  page.tick();
  assert.equal(page.badge(), 'noSpeechYet');
  page.send({ type: 'notice', notice: null });
  assert.ok(page.waitingForSubtitles());
});

test('while waiting, an ad in the Titl tab keeps its text and link over an error or a notice', async () => {
  const page = await waitingOnB();
  page.send({ type: 'status', error: 'whisper-server stopped' });
  page.send({ type: 'notice', notice: 'scoutNotPlaying' });
  page.send({ type: 'scout-ad', ad: true, skippable: true });
  assert.equal(page.badge(), 'preparingDuringAd');
  assert.equal(page.skipLink().hidden, false);
});

test('during playback a notice is shown, but not over the ad note', async () => {
  const page = await watchingA();
  cues(page, A, [[0, 20]]);
  page.video.currentTime = 10;
  page.send({ type: 'notice', notice: 'noSpeechYet' });
  assert.equal(page.badge(), 'noSpeechYet');
  assert.equal(page.skipLink().hidden, true);
  page.send({ type: 'scout-ad', ad: true, skippable: true });
  assert.equal(page.badge(), 'scoutAdLate');
  assert.equal(page.skipLink().hidden, false);
});

test('stopping forgets the notice', async () => {
  const page = await waitingOnB();
  page.send({ type: 'notice', notice: 'scoutNoSound' });
  page.send({ type: 'overlay-stop' });
  page.send({ type: 'overlay-start', mode: MODE.LOOKAHEAD, options: OPTIONS });
  await settle();
  page.tick();
  assert.notEqual(page.badge(), 'scoutNoSound');
});
