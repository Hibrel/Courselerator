import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clamp,
  formatDuration,
  normalizeText,
  parseDataJson,
  parseInlineCall,
  splitArgs,
  triggerInlineEvent,
  waitFor
} from '../src/util.js';
import { createDom } from './helpers.js';

test('clamp handles invalid and out-of-range values', () => {
  assert.equal(clamp('3', 0.5, 16, 1.5), 3);
  assert.equal(clamp('nope', 0.5, 16, 1.5), 1.5);
  assert.equal(clamp(99, 0.5, 16, 1.5), 16);
  assert.equal(clamp(undefined, 1, 15, 10), 10);
});

test('normalizeText collapses whitespace', () => {
  assert.equal(normalizeText(' \u00a0a\t\r\n  b  '), 'a b');
  assert.equal(normalizeText(null), '');
});

test('inline argument parsing handles quotes and nested values', () => {
  assert.deepEqual(splitArgs("0, 3, '123', 456, 'a,b', {x: 1}"), [0, 3, '123', 456, 'a,b', '{x: 1}']);
  assert.deepEqual(parseInlineCall("changeDisplayContent(1, 2, '3', 4, '', true);"), {
    name: 'changeDisplayContent',
    args: [1, 2, '3', 4, '', true]
  });
  assert.equal(parseInlineCall(''), null);
});

test('triggerInlineEvent calls an inline page function and falls back to click', () => {
  const { window, document } = createDom();
  const received = [];
  window.handler = (...args) => received.push(args);
  const el = document.createElement('a');
  el.setAttribute('onclick', "handler(1, 'x')");
  assert.equal(triggerInlineEvent(el, window), true);
  assert.deepEqual(received, [[1, 'x']]);

  let clicked = 0;
  const fallback = document.createElement('a');
  fallback.addEventListener('click', () => {
    clicked++;
  });
  assert.equal(triggerInlineEvent(fallback, window), true);
  assert.equal(clicked, 1);
});

test('parseDataJson decodes HTML-escaped JSON and tolerates invalid input', () => {
  assert.deepEqual(parseDataJson('{&quot;a&quot;:1,&quot;b&quot;:&quot;x&quot;}'), { a: 1, b: 'x' });
  assert.deepEqual(parseDataJson('not json'), {});
  assert.deepEqual(parseDataJson(''), {});
});

test('formatDuration formats short and long durations', () => {
  assert.equal(formatDuration(0), '0:00');
  assert.equal(formatDuration(61), '1:01');
  assert.equal(formatDuration(3661), '1:01:01');
});

test('waitFor polls until a truthy value or timeout', async () => {
  let count = 0;
  const result = await waitFor(
    () => {
      count++;
      return count >= 3 ? 'ready' : null;
    },
    { timeout: 500, interval: 5 }
  );
  assert.equal(result, 'ready');
  const stopped = await waitFor(() => true, { timeout: 100, interval: 5, shouldStop: () => true });
  assert.equal(stopped, null);
});
