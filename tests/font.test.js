import test from 'node:test';
import assert from 'node:assert/strict';
import { candidateChars, matchGlyphs, decodeSecretFonts } from '../src/font.js';
import { createDom } from './helpers.js';

test('candidateChars returns a deduplicated common-character set', () => {
  const chars = candidateChars();
  assert.ok(chars.length > 3000);
  assert.ok(chars.includes('中'));
  assert.ok(chars.includes('答'));
  assert.ok(chars.includes('A'));
  assert.ok(chars.includes('。'));
  assert.equal(new Set(chars).size, chars.length);
  assert.ok(chars.every((ch) => ch.length === 1 && !/\s/.test(ch)));
});

test('matchGlyphs maps matching bitmaps and never maps a character to itself', async () => {
  const bitmaps = new Map([
    ['密', '001'],
    ['答', '010'],
    ['x', '001']
  ]);
  const render = (ch) => bitmaps.get(ch) || `plain:${ch}`;
  const result = await matchGlyphs(['密', '答'], ['密', '答', 'x'], render, {
    yieldEvery: 1000,
    timeoutMs: 100000
  });
  assert.equal(result.total, 2);
  assert.equal(result.mapping.get('密'), 'x');
  assert.equal(result.mapping.has('答'), false);
  assert.deepEqual(result.unresolved, ['答']);
  assert.equal(result.timedOut, false);
});

test('matchGlyphs stops scanning mid-list when the time budget is spent', async () => {
  let clock = 0;
  const render = (ch) => {
    clock++;
    return ch === '密' ? 'target' : `plain:${ch}`;
  };
  const candidates = Array.from({ length: 12 }, (_, index) => `c${index}`);
  const result = await matchGlyphs(['密'], candidates, render, {
    now: () => clock,
    timeoutMs: 3,
    yieldEvery: 2
  });
  assert.equal(result.timedOut, true);
  assert.ok(result.examined < candidates.length);
  assert.equal(result.mapping.has('密'), false);
});

test('decodeSecretFonts leaves DOM untouched when canvas/font loading is unavailable', async () => {
  const { window, document } = createDom(
    '<!doctype html><html><body><div class="ans-videoquiz"><div class="font-cxsecret">密答</div></div></body></html>'
  );
  window.HTMLCanvasElement.prototype.getContext = () => null;
  const box = document.querySelector('.ans-videoquiz');
  const result = await decodeSecretFonts(box);
  assert.deepEqual(result, { mapped: 0, total: 0, decoded: false, timedOut: false });
  assert.equal(box.querySelector('.font-cxsecret').textContent, '密答');
});
