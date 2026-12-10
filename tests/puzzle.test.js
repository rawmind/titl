import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PUZZLE, puzzleIcon } from '../src/puzzle.js';

test('the puzzle icon matches the browser toolbar', () => {
  const chromium = (version) => ({ brand: 'Chromium', version });
  assert.equal(puzzleIcon([chromium('159'), { brand: 'Google Chrome', version: '159' }]), PUZZLE.CHROME);
  assert.equal(puzzleIcon([chromium('160'), { brand: 'Google Chrome', version: '160' }]), PUZZLE.CHROME_ROUNDED);
  assert.equal(puzzleIcon([chromium('160'), { brand: 'Microsoft Edge', version: '160' }]), PUZZLE.EDGE);
  assert.equal(puzzleIcon(undefined), PUZZLE.CHROME);
});
