(() => {
  if (window.__chromeTranscriberScout?.alive()) return;
  window.__chromeTranscriberScout = { alive: () => Boolean(chrome.runtime?.id) };

  const OUT_RATE = 16000;
  const BLOCK_SEC = 1;
  const STATE_MS = 500;
  const STALL_MS = 2000;
  const HAVE_FUTURE_DATA = 3;
  const PLAY_REFUSAL_NAMES = new Set(['NotAllowedError', 'NotSupportedError', 'AbortError']);
  const PLAY_REFUSAL_OTHER = 'other';

  let video = null;
  let stream = null;
  let reader = null;
  let readerTrack = null;
  let pendingRead = null;
  let run = null;
  let pending = [];
  let pendingFrames = 0;
  let pendingT0 = 0;
  let lastState = 0;
  let sendChain = Promise.resolve();
  let stateTimer = null;
  let orphaned = false;
  let playRefused = null;
  const capture = { reads: 0, blocks: 0, sent: 0, recaptures: 0, error: null, track: null };

  const sleep = (ms) =>
    new Promise((r) => {
      setTimeout(r, ms);
    });
  const findPlayer = () => document.querySelector('#movie_player') ?? document.querySelector('.html5-video-player');
  const SKIP_BUTTONS = '.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern';
  const isAd = () => {
    const player = findPlayer();
    return player !== null && player.classList.contains('ad-showing');
  };
  const videoId = () => new URL(location.href).searchParams.get('v');

  function shutDown() {
    orphaned = true;
    clearInterval(stateTimer);
    reader?.cancel().catch(() => {});
    video?.pause();
  }

  function send(msg) {
    if (!chrome.runtime?.id) {
      shutDown();
      return Promise.resolve();
    }
    try {
      return chrome.runtime.sendMessage({ target: 'background', ...msg }).catch(() => {});
    } catch {
      shutDown();
      return Promise.resolve();
    }
  }

  function reportState(force = false) {
    if (!force && Date.now() - lastState < STATE_MS) return;
    lastState = Date.now();
    const v = video ?? findPlayer()?.querySelector('video');
    send({
      type: 'scout-state',
      videoId: videoId(),
      time: v?.currentTime ?? 0,
      paused: v?.paused ?? true,
      ended: v?.ended ?? false,
      rate: v?.playbackRate ?? 1,
      ad: isAd(),
      skippable: isAd() && skipButton(),
      capture,
      playRefused,
    });
  }

  function attach(v) {
    video = v;
    stream = null;
    for (const ev of ['play', 'pause', 'seeked', 'ended', 'ratechange']) {
      v.addEventListener(ev, () => reportState(true));
    }
    const onSwap = () => {
      if (video === v) recapture();
    };
    for (const ev of ['loadedmetadata', 'emptied']) v.addEventListener(ev, onSwap);
    v.addEventListener('playing', () => {
      playRefused = null;
    });
  }

  function closeReader() {
    reader?.cancel().catch(() => {});
    pendingRead?.then(({ value }) => value?.close()).catch(() => {});
    reader = null;
    readerTrack = null;
    pendingRead = null;
  }

  function recapture() {
    closeReader();
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    if (run) flush(run.sampleRate);
    dropRun();
    capture.recaptures++;
  }

  function dropRun() {
    run = null;
    pending = [];
    pendingFrames = 0;
  }

  async function encode(chunks, frames, sampleRate) {
    const ctx = new OfflineAudioContext(1, Math.max(1, Math.round((frames * OUT_RATE) / sampleRate)), OUT_RATE);
    const buf = ctx.createBuffer(1, frames, sampleRate);
    const data = buf.getChannelData(0);
    let o = 0;
    for (const c of chunks) {
      data.set(c, o);
      o += c.length;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.start();
    const out = (await ctx.startRendering()).getChannelData(0);
    const pcm = Int16Array.from(out, (s) => Math.max(-32768, Math.min(32767, Math.round(s * 32768))));
    const bytes = new Uint8Array(pcm.buffer);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  function flush(sampleRate) {
    if (!pendingFrames) return;
    const chunks = pending;
    const frames = pendingFrames;
    const msg = { type: 'scout-audio', videoId: videoId(), t0: pendingT0, rate: run.rate };
    pending = [];
    pendingFrames = 0;
    pendingT0 = run.t0 + (run.frames / sampleRate) * run.rate;
    capture.blocks++;
    sendChain = sendChain
      .then(async () => send({ ...msg, data: await encode(chunks, frames, sampleRate) }))
      .then(
        () => {
          capture.sent++;
          capture.error = null;
        },
        (err) => {
          capture.error = String(err?.message ?? err);
        },
      );
  }

  function handle(audio) {
    const { sampleRate, numberOfFrames: frames, numberOfChannels: channels } = audio;
    capture.reads++;
    if (!video || video.seeking || isAd()) {
      audio.close();
      dropRun();
      return;
    }
    if (video.paused) {
      audio.close();
      return;
    }

    const mono = new Float32Array(frames);
    const plane = new Float32Array(frames);
    for (let ch = 0; ch < channels; ch++) {
      audio.copyTo(plane, { planeIndex: ch, format: 'f32-planar' });
      for (let i = 0; i < frames; i++) mono[i] += plane[i] / channels;
    }
    audio.close();

    const rate = video.playbackRate;
    const chunkT0 = video.currentTime - (frames / sampleRate) * rate;
    if (run) {
      const expected = run.t0 + (run.frames / sampleRate) * run.rate;
      if (Math.abs(chunkT0 - expected) > 0.5 || rate !== run.rate || sampleRate !== run.sampleRate) {
        flush(run.sampleRate);
        dropRun();
      }
    }
    if (!run) {
      run = { t0: chunkT0, frames: 0, rate, sampleRate };
      pendingT0 = chunkT0;
    }

    pending.push(mono);
    pendingFrames += frames;
    run.frames += frames;
    if (pendingFrames >= sampleRate * BLOCK_SEC) flush(sampleRate);
    reportState();
  }

  async function pump() {
    while (!orphaned) {
      const v = findPlayer()?.querySelector('video');
      if (!v) {
        await sleep(500);
        continue;
      }
      try {
        if (v !== video) {
          closeReader();
          attach(v);
        }
        stream ??= v.captureStream();
        const track = stream.getAudioTracks().findLast((t) => t.readyState === 'live');
        if (!track) {
          closeReader();
          stream = null;
          await sleep(300);
          continue;
        }
        capture.track = track.muted ? 'muted' : track.readyState;
        if (track !== readerTrack) {
          closeReader();
          reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
          readerTrack = track;
        }
        pendingRead ??= reader.read().catch(() => ({ done: true }));
        const result = await Promise.race([pendingRead, sleep(STALL_MS).then(() => null)]);
        if (!result) {
          const missed = run ? video.currentTime - (run.t0 + (run.frames / run.sampleRate) * run.rate) : Infinity;
          if (!video.paused && !video.seeking && video.readyState >= HAVE_FUTURE_DATA && !isAd() && missed > STALL_MS / 1000) recapture();
          continue;
        }
        pendingRead = null;
        if (result.done) {
          closeReader();
          dropRun();
          continue;
        }
        handle(result.value);
      } catch (err) {
        capture.error = String(err?.message ?? err);
        recapture();
        await sleep(500);
      }
    }
  }

  const refusalCode = (err) => (PLAY_REFUSAL_NAMES.has(err?.name) ? err.name : PLAY_REFUSAL_OTHER);

  function play(v) {
    v.play().then(
      () => {
        playRefused = null;
      },
      (err) => {
        playRefused = refusalCode(err);
      },
    );
  }

  const visible = (el) => el.checkVisibility?.() ?? el.offsetParent !== null;
  const skipButton = () => [...document.querySelectorAll(SKIP_BUTTONS)].some(visible);

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type !== 'scout-cmd' || !video || orphaned) return;
    if (msg.rate) video.playbackRate = msg.rate;
    if (msg.seek != null) {
      dropRun();
      video.currentTime = msg.seek;
    }
    if (msg.pause) video.pause();
    if (msg.play) play(video);
  });

  stateTimer = setInterval(() => reportState(), STATE_MS);

  pump();
})();
