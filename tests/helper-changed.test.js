import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = new URL('../scripts/helper-changed.sh', import.meta.url).pathname;

const cargoToml = (version, dependency = '1') => `[package]\nname = "titl"\nversion = "${version}"\n\n[dependencies]\nureq = "${dependency}"\n`;
const cargoLock = (version, dependency = '1.0.0') =>
  `[[package]]\nname = "titl"\nversion = "${version}"\n\n[[package]]\nname = "ureq"\nversion = "${dependency}"\n`;

const base = {
  'helper/Cargo.toml': cargoToml('0.1.0'),
  'helper/Cargo.lock': cargoLock('0.1.0'),
  'helper/src/main.rs': 'fn main() {}\n',
  'src/popup.js': 'one\n',
};
const bumped = { 'helper/Cargo.toml': cargoToml('0.1.1'), 'helper/Cargo.lock': cargoLock('0.1.1') };

function compare(changes) {
  const dir = mkdtempSync(join(tmpdir(), 'titl-helper-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: dir });
  const release = (files, tag) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    git('add', '-A');
    git('commit', '-q', '-m', tag);
    git('tag', tag);
  };
  try {
    git('init', '-q');
    release(base, 'v0.1.0');
    release(changes, 'v0.1.1');
    return execFileSync(script, ['v0.1.0', 'v0.1.1'], { cwd: dir, encoding: 'utf8' }).trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a release that only bumps the version or touches the extension leaves the helper unchanged', () => {
  assert.equal(compare(bumped), 'unchanged');
  assert.equal(compare({ ...bumped, 'src/popup.js': 'two\n' }), 'unchanged');
});

test('helper source, new files, dependencies and build settings count as a change', () => {
  assert.equal(compare({ ...bumped, 'helper/src/main.rs': 'fn main() { run() }\n' }), 'changed');
  assert.equal(compare({ ...bumped, 'helper/windows/titl.ico': 'icon' }), 'changed');
  assert.equal(compare({ ...bumped, 'helper/Cargo.toml': cargoToml('0.1.1', '2') }), 'changed');
  assert.equal(compare({ ...bumped, 'helper/Cargo.lock': cargoLock('0.1.1', '1.0.1') }), 'changed');
  assert.equal(compare({ ...bumped, '.cargo/config.toml': '[build]\n' }), 'changed');
});

test('an unknown release is an error, so the workflow submits', () => {
  assert.notEqual(spawnSync(script, ['v0.0.0-missing', 'HEAD'], { encoding: 'utf8' }).status, 0);
});
