import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const CONTENT = readFileSync(new URL('../src/content.js', import.meta.url), 'utf8');
export const HAVE_METADATA = 1;
export const HAVE_ENOUGH_DATA = 4;
export const PRESS = Object.freeze({ POINTER: 'pointerdown', KEY: 'keydown' });

class PressEvent extends Event {
  constructor(type, origin, key) {
    super(type);
    this.origin = origin;
    this.key = key;
  }

  get target() {
    return this.origin;
  }
}

class FakeElement extends EventTarget {
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentElement = null;
    this.classes = new Set();
    this.attributes = {};
    this.style = { setProperty() {} };
    this.textContent = '';
    this.title = '';
    this.clientHeight = 720;
    this.id = '';
    this.focused = false;
  }

  focus() {
    this.focused = true;
  }

  blur() {
    this.focused = false;
  }

  get className() {
    return [...this.classes].join(' ');
  }

  set className(value) {
    this.classes = new Set(value.split(/\s+/).filter(Boolean));
  }

  get classList() {
    const { classes } = this;
    return {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      contains: (name) => classes.has(name),
      toggle: (name, force = !classes.has(name)) => (force ? classes.add(name) : classes.delete(name), force),
    };
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  append(...nodes) {
    for (const node of nodes) {
      node.remove();
      node.parentElement = this;
      this.children.push(node);
    }
  }

  prepend(...nodes) {
    for (const node of nodes.toReversed()) {
      node.remove();
      node.parentElement = this;
      this.children.unshift(node);
    }
  }

  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement = null;
  }

  contains(node) {
    for (let at = node; at; at = at.parentElement) {
      if (at === this) return true;
    }
    return false;
  }

  matches(selector) {
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    if (selector.startsWith('.')) return this.classes.has(selector.slice(1));
    return this.tagName === selector.toUpperCase();
  }

  querySelector(selector) {
    for (const child of this.children) {
      if (child.matches(selector)) return child;
      const found = child.querySelector(selector);
      if (found) return found;
    }
    return null;
  }
}

export class FakeVideo extends FakeElement {
  constructor({ schedule = () => {}, press = () => {} } = {}) {
    super('video');
    this.schedule = schedule;
    this.press = press;
    this.seeking = false;
    this.paused = true;
    this.currentTime = 0;
    this.duration = 600;
    this.playbackRate = 1;
    this.readyState = HAVE_ENOUGH_DATA;
    this.rejectsPlay = false;
  }

  fire(type) {
    this.dispatchEvent(new Event(type));
  }

  play() {
    if (this.rejectsPlay) return Promise.reject(new Error('NotAllowedError'));
    if (this.paused) {
      this.paused = false;
      this.fire('play');
    }
    return Promise.resolve();
  }

  pause() {
    if (!this.paused) {
      this.paused = true;
      this.fire('pause');
    }
  }

  startPlaying() {
    this.press(PRESS.POINTER, this);
    this.play();
    this.readyState = HAVE_ENOUGH_DATA;
    this.fire('playing');
  }

  reloadThenPlay() {
    this.fire('emptied');
    this.readyState = 0;
    this.currentTime = 0;
    this.fire('loadstart');
    this.play();
    this.readyState = HAVE_ENOUGH_DATA;
    this.fire('playing');
  }

  seekTo(time, takesMs = 0) {
    this.seeking = true;
    this.currentTime = time;
    this.fire('seeking');
    const done = () => {
      if (this.currentTime !== time || !this.seeking) return;
      this.seeking = false;
      this.fire('seeked');
    };
    if (takesMs > 0) this.schedule(takesMs, done);
    else done();
  }

  loadThenAutoplay(afterMs) {
    this.fire('emptied');
    this.readyState = 0;
    this.currentTime = 0;
    this.fire('loadstart');
    this.schedule(afterMs, () => {
      this.play();
      this.readyState = HAVE_ENOUGH_DATA;
      this.fire('playing');
    });
  }

  loadNext({ autoplay = true } = {}) {
    this.fire('emptied');
    if (autoplay) this.play();
    this.readyState = 0;
    this.currentTime = 0;
    this.fire('loadstart');
    if (!autoplay) return;
    this.readyState = HAVE_ENOUGH_DATA;
    this.fire('playing');
  }
}

export function openYouTube(videoId, { translate = () => new Promise(() => {}) } = {}) {
  const body = new FakeElement('body');
  const player = new FakeElement('div');
  player.id = 'movie_player';
  const controls = new FakeElement('div');
  controls.className = 'ytp-right-controls';
  const window = new EventTarget();
  const clock = { now: Date.now() };
  const due = [];
  const hooks = {
    schedule: (ms, fn) => due.push({ at: clock.now + ms, fn }),
    press: (type, target, key) => window.dispatchEvent(new PressEvent(type, target, key)),
  };
  const video = new FakeVideo(hooks);
  player.append(controls, video);
  body.append(player);

  let listener = null;
  const ticks = [];
  const sent = [];
  const location = { href: `https://www.youtube.com/watch?v=${videoId}` };
  const page = { hidden: false };
  const context = vm.createContext({
    window,
    self: window,
    location,
    URL,
    Date: new Proxy(Date, { get: (target, prop) => (prop === 'now' ? () => clock.now : Reflect.get(target, prop)) }),
    Promise,
    setTimeout,
    clearTimeout,
    setInterval: (fn) => ticks.push(fn),
    clearInterval: () => ticks.splice(0),
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    HTMLMediaElement: { HAVE_FUTURE_DATA: 3 },
    document: {
      get hidden() {
        return page.hidden;
      },
      createElement: (tag) => new FakeElement(tag),
      createElementNS: (_ns, tag) => new FakeElement(tag),
      querySelector: (selector) => body.querySelector(selector),
    },
    chrome: {
      runtime: {
        id: 'titl',
        onMessage: { addListener: (fn) => (listener = fn) },
        sendMessage: (msg) => {
          sent.push(msg);
          return msg.type === 'llm-translate' ? translate(msg) : Promise.resolve({ ok: true });
        },
      },
    },
  });
  vm.runInContext(CONTENT, context);

  Object.assign(page, {
    player,
    video,
    sent,
    send: (msg) => listener(msg, {}, () => {}),
    tick: () => ticks.forEach((fn) => fn()),
    advance: (ms) => {
      clock.now += ms;
      for (let next = due.findIndex(({ at }) => at <= clock.now); next >= 0; next = due.findIndex(({ at }) => at <= clock.now)) {
        due.splice(next, 1)[0].fn();
      }
    },
    click: (target) => hooks.press(PRESS.POINTER, target),
    key: (key, target = body) => hooks.press(PRESS.KEY, target, key),
    toggle: () => controls.querySelector('.ct-toggle'),
    badge: () => player.querySelector('.ct-badge-text')?.textContent ?? '',
    skipLink: () => player.querySelector('.ct-badge-link'),
    badgeVisible: () => player.querySelector('.ct-badge').classList.contains('ct-visible'),
    overlayRaised: () => player.querySelector('.ct-overlay').classList.contains('ct-skip-shown'),
    waitingForSubtitles: () => page.badge() === 'preparingSubtitles',
    navigate(id) {
      location.href = `https://www.youtube.com/watch?v=${id}`;
      page.tick();
    },
    replaceVideo() {
      const next = new FakeVideo(hooks);
      video.remove();
      player.append(next);
      page.video = next;
      page.tick();
      return next;
    },
  });
  return page;
}
