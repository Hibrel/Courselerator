import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore, DEFAULT_CONFIG, sanitizeConfig, STORAGE_KEYS } from '../src/store.js';

test('sanitizeConfig fills defaults and constrains values', () => {
  const config = sanitizeConfig({
    playback: { speed: 99, muted: false },
    quiz: { enabled: false, strategy: 'bogus', maxAttempts: 99 },
    ai: { endpoint: ' https://api.example/v1 ', model: ' m ', apiKey: ' k ' },
    limit: { minutes: 9999 },
    ui: { hideLog: true, accent: 'pink' }
  });
  assert.equal(config.playback.speed, 2);
  assert.equal(config.playback.muted, false);
  assert.equal('autoStart' in config.playback, false);
  assert.equal(config.quiz.enabled, false);
  assert.equal(config.quiz.strategy, 'smart');
  assert.equal(config.quiz.maxAttempts, 15);
  assert.equal('autoContinue' in config.quiz, false);
  assert.deepEqual(config.limit, { enabled: true, minutes: 1440 });
  assert.equal(sanitizeConfig({ limit: { minutes: '' } }).limit.minutes, 120);
  assert.deepEqual(sanitizeConfig({ limit: { enabled: false, minutes: 0 } }).limit, {
    enabled: false,
    minutes: 1
  });
  assert.equal(config.ui.hideLog, true);
  assert.equal(config.ui.accent, 'blue');
  assert.equal(sanitizeConfig({ ui: { accent: 'red' } }).ui.accent, 'red');
  assert.deepEqual(config.ai, {
    endpoint: 'https://api.example/v1',
    model: 'm',
    apiKey: 'k'
  });
  assert.equal(sanitizeConfig(null).playback.speed, DEFAULT_CONFIG.playback.speed);
});

test('store persists sanitized config and running state', () => {
  const memory = new Map();
  const store = createStore(
    (key, fallback) => (memory.has(key) ? memory.get(key) : fallback),
    (key, value) => memory.set(key, value)
  );
  assert.equal(store.loadConfig().quiz.maxAttempts, DEFAULT_CONFIG.quiz.maxAttempts);

  const saved = store.saveConfig({ playback: { speed: 3, muted: false }, quiz: { maxAttempts: 5 } });
  assert.equal(saved.playback.speed, 2);
  assert.equal(saved.playback.muted, false);
  assert.equal(memory.get(STORAGE_KEYS.config).quiz.maxAttempts, 5);
  assert.equal(store.loadConfig().playback.speed, 2);
  assert.equal(store.saveConfig({ ui: { hideLog: true, accent: 'green' } }).ui.hideLog, true);
  assert.equal(store.loadConfig().ui.hideLog, true);
  assert.equal(store.loadConfig().ui.accent, 'green');
  assert.equal('autoStart' in store.saveConfig({}).playback, false);
  assert.equal(store.saveConfig({ limit: { minutes: 90 } }).limit.minutes, 90);
  assert.equal(store.loadConfig().limit.minutes, 90);

  store.setRunning(true);
  assert.equal(store.loadRunning(), true);
  store.setRunning(false);
  assert.equal(store.loadRunning(), false);
  store.setStartedAt(1700000000000);
  assert.equal(store.loadStartedAt(), 1700000000000);
  assert.equal(memory.get(STORAGE_KEYS.startedAt), 1700000000000);
  store.setStartedAt(null);
  assert.equal(store.loadStartedAt(), null);
});

test('store survives malformed stored values', () => {
  const memory = new Map([
    [STORAGE_KEYS.config, '{oops'],
    [STORAGE_KEYS.running, 'not-a-bool'],
    [STORAGE_KEYS.startedAt, 'not-a-number']
  ]);
  const store = createStore(
    (key, fallback) => (memory.has(key) ? memory.get(key) : fallback),
    (key, value) => memory.set(key, value)
  );
  assert.equal(store.loadConfig().playback.speed, DEFAULT_CONFIG.playback.speed);
  assert.equal(store.loadRunning(), false);
  assert.equal(store.loadStartedAt(), null);
});
