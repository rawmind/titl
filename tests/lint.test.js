import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const oxlint = join(root, 'node_modules', '.bin', 'oxlint');

function lint(source) {
  const dir = mkdtempSync(join(tmpdir(), 'titl-lint-'));
  const file = join(dir, 'sample.js');
  writeFileSync(file, source);
  const run = spawnSync(oxlint, ['-c', join(root, '.oxlintrc.json'), '-f', 'unix', file], { encoding: 'utf8' });
  rmSync(dir, { recursive: true, force: true });
  return run.stdout.split('\n').filter((line) => line.includes('titl(no-array-literals)'));
}

test('checking a value against an inline array of literals is reported', { skip: !existsSync(oxlint) && 'run npm ci first' }, () => {
  const found = lint("export const known = (engine) => ['chrome', 'llm'].includes(engine);\n");
  assert.equal(found.length, 2);
  assert.match(found[0], /'chrome'/);
});

test('named lists, sets and data arrays are allowed', { skip: !existsSync(oxlint) && 'run npm ci first' }, () => {
  const source = [
    "const ENGINES = ['chrome', 'llm'];",
    "const MODES = new Set(['lookahead', 'live']);",
    "export const ok = (engine, mode) => ENGINES.includes(engine) && MODES.has(mode);",
    "export const rows = (s) => [['mode', s.mode], ['language', s.language]];",
    '',
  ].join('\n');
  assert.deepEqual(lint(source), []);
});
