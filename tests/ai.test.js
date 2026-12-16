import test from 'node:test';
import assert from 'node:assert/strict';
import { aiReady, askAi, buildAiMessages, parseAiAnswer, resolveChatEndpoint } from '../src/ai.js';

const question = {
  type: 'single',
  typeText: 'single',
  title: '1 + 1 = ?',
  options: [
    { label: 'A', text: '1' },
    { label: 'B', text: '2' }
  ]
};

test('resolveChatEndpoint normalizes common API URLs', () => {
  assert.equal(resolveChatEndpoint('https://api.example/v1'), 'https://api.example/v1/chat/completions');
  assert.equal(resolveChatEndpoint('https://api.example/v1/'), 'https://api.example/v1/chat/completions');
  assert.equal(
    resolveChatEndpoint('https://api.example/v1/chat/completions'),
    'https://api.example/v1/chat/completions'
  );
  assert.equal(resolveChatEndpoint('https://api.example'), 'https://api.example/chat/completions');
  assert.equal(resolveChatEndpoint('not a url'), '');
  assert.equal(resolveChatEndpoint(''), '');
});

test('aiReady requires an endpoint and model', () => {
  assert.equal(aiReady({ ai: { endpoint: 'https://api.example/v1', model: 'm' } }), true);
  assert.equal(aiReady({ ai: { endpoint: 'https://api.example/v1', model: '' } }), false);
  assert.equal(aiReady(null), false);
});

test('parseAiAnswer handles objects, arrays, plain labels and rejection feedback', () => {
  const options = ['A', 'B', 'C'].map((label) => ({ label }));
  assert.deepEqual(parseAiAnswer('{"answer":["B"]}', options, 'single'), ['B']);
  assert.deepEqual(parseAiAnswer('```json\n{"answer":["A","C"]}\n```', options, 'multi'), ['A', 'C']);
  assert.deepEqual(parseAiAnswer('答案：C', options, 'single'), ['C']);
  assert.deepEqual(parseAiAnswer('["B"]', options, 'multi'), ['B']);
  assert.deepEqual(parseAiAnswer('A, B', options, 'multi'), ['A', 'B']);
  assert.deepEqual(parseAiAnswer('{"answer":["B","A"]}', options, 'single'), ['B']);
  assert.deepEqual(parseAiAnswer('I cannot answer that', options, 'single'), []);

  const messages = buildAiMessages(question, { feedback: { wrongAnswers: ['A'] } });
  const payload = JSON.parse(messages[1].content);
  assert.deepEqual(payload.previously_rejected, ['A']);
  assert.equal(payload.question.title, '1 + 1 = ?');
});

test('askAi sends an OpenAI-compatible request through GM_xmlhttpRequest', async (t) => {
  const original = globalThis.GM_xmlhttpRequest;
  t.after(() => {
    if (original === undefined) delete globalThis.GM_xmlhttpRequest;
    else globalThis.GM_xmlhttpRequest = original;
  });
  let captured;
  globalThis.GM_xmlhttpRequest = (details) => {
    captured = details;
    details.onload({
      status: 200,
      responseText: JSON.stringify({ choices: [{ message: { content: '{"answer":["B"]}' } }] })
    });
  };
  const config = { ai: { endpoint: 'https://api.example/v1', model: 'test-model', apiKey: 'secret' } };
  const result = await askAi(question, config, { wrongAnswers: ['A'] });
  assert.deepEqual(result.labels, ['B']);
  assert.equal(captured.url, 'https://api.example/v1/chat/completions');
  assert.equal(captured.headers.Authorization, 'Bearer secret');
  const request = JSON.parse(captured.data);
  assert.equal(request.model, 'test-model');
  assert.equal(request.stream, false);
  const payload = JSON.parse(request.messages[1].content);
  assert.deepEqual(payload.previously_rejected, ['A']);
});

test('askAi reports HTTP and response-shape failures', async (t) => {
  const original = globalThis.GM_xmlhttpRequest;
  t.after(() => {
    if (original === undefined) delete globalThis.GM_xmlhttpRequest;
    else globalThis.GM_xmlhttpRequest = original;
  });
  const config = { ai: { endpoint: 'https://api.example/v1', model: 'test-model' } };
  globalThis.GM_xmlhttpRequest = (details) => details.onload({ status: 500, responseText: 'server error' });
  await assert.rejects(() => askAi(question, config), /HTTP 500/);

  globalThis.GM_xmlhttpRequest = (details) => details.onload({ status: 200, responseText: '{}' });
  await assert.rejects(() => askAi(question, config), /没有答案内容/);

  globalThis.GM_xmlhttpRequest = (details) =>
    details.onload({ status: 200, responseText: JSON.stringify({ choices: [{ message: { content: 'no idea' } }] }) });
  await assert.rejects(() => askAi(question, config), /没有返回有效选项/);
});
