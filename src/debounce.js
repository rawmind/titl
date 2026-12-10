export function debouncedRunner(run, delayMs) {
  let timer = null;
  let running = false;
  let again = false;

  async function start() {
    timer = null;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        await run();
      } while (again);
    } finally {
      running = false;
    }
  }

  return {
    schedule() {
      clearTimeout(timer);
      timer = setTimeout(start, delayMs);
    },
    flush() {
      if (timer === null && !again) return;
      clearTimeout(timer);
      timer = null;
      again = false;
      run();
    },
  };
}
