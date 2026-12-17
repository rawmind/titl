export const JOIN_TOLERANCE_SEC = 0.5;

export class Coverage {
  constructor() {
    this.ranges = [];
  }

  add(start, end, tolerance = JOIN_TOLERANCE_SEC) {
    const all = [...this.ranges, [start, end]].sort((a, b) => a[0] - b[0]);
    this.ranges = [];
    for (const r of all) {
      const last = this.ranges.at(-1);
      if (last && r[0] <= last[1] + tolerance) last[1] = Math.max(last[1], r[1]);
      else this.ranges.push([...r]);
    }
  }

  total() {
    return this.ranges.reduce((sum, [start, end]) => sum + end - start, 0);
  }

  outside(start, end) {
    const from = this.ranges.find(([a, b]) => start >= a && start < b)?.[1] ?? start;
    const to = this.ranges.find(([a, b]) => end > a && end <= b)?.[0] ?? end;
    return [from, to];
  }

  endAt(t, tolerance = JOIN_TOLERANCE_SEC) {
    return this.ranges.find(([a, b]) => t >= a - tolerance && t <= b)?.[1] ?? null;
  }
}
