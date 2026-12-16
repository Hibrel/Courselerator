import test from 'node:test';
import assert from 'node:assert/strict';
import { StudyEngine } from '../src/engine.js';
import { sanitizeConfig } from '../src/store.js';
import { createDom } from './helpers.js';

function makePlatform(docs) {
  const calls = {
    stop: 0,
    resume: 0,
    reset: 0,
    run: 0,
    updateConfig: 0,
    stopAfterCurrent: 0,
    cancelStopAfterCurrent: 0
  };
  return {
    calls,
    run() {
      calls.run++;
      return new Promise(() => {});
    },
    stop() {
      calls.stop++;
    },
    resetSession() {
      calls.reset++;
    },
    updateConfig() {
      calls.updateConfig++;
    },
    requestStopAfterCurrent() {
      calls.stopAfterCurrent++;
    },
    cancelStopAfterCurrent() {
      calls.cancelStopAfterCurrent++;
    },
    getCurrentTask() {
      return null;
    },
    getQuizDocuments() {
      return docs;
    },
    isAllowedQuiz() {
      return true;
    },
    resumeMedia() {
      calls.resume++;
    }
  };
}

function buildInteractiveQuiz(document, correct = 'B') {
  const box = document.createElement('div');
  box.className = 'ans-videoquiz';
  box.innerHTML = `
    <div class="tkTopic_title">【单选题】1 + 1 = ?</div>
    <ul class="ans-videoquiz-options">
      <li class="ans-videoquiz-opt"><label><input type="radio" name="q1" value="A"> A. 1</label></li>
      <li class="ans-videoquiz-opt"><label><input type="radio" name="q1" value="B"> B. 2</label></li>
    </ul>
    <button id="videoquiz-submit">提交</button>
    <span id="spanHas" style="display:none"></span>
    <span id="spanNot" style="display:none"></span>
  `;
  document.body.appendChild(box);
  const inputs = Array.from(box.querySelectorAll('input'));
  const submit = box.querySelector('#videoquiz-submit');
  const right = box.querySelector('#spanHas');
  const wrong = box.querySelector('#spanNot');
  const state = { submits: 0 };

  inputs.forEach((input) =>
    input.addEventListener('change', () => {
      right.style.display = 'none';
      wrong.style.display = 'none';
      right.textContent = '';
      wrong.textContent = '';
    })
  );
  submit.addEventListener('click', () => {
    state.submits++;
    const picked = inputs
      .filter((input) => input.checked)
      .map((input) => input.value)
      .sort()
      .join('');
    if (picked === correct) {
      right.textContent = '回答正确';
      right.style.display = 'block';
    } else {
      wrong.textContent = '回答错误';
      wrong.style.display = 'block';
    }
  });
  return { box, state, inputs, submit };
}

test('engine start and stop manage platform lifecycle', () => {
  const { document } = createDom();
  const platform = makePlatform([document]);
  const runningChanges = [];
  const engine = new StudyEngine({
    platform,
    config: sanitizeConfig(null),
    onRunningChange: (running) => runningChanges.push(running)
  });
  assert.equal(engine.start(), true);
  assert.equal(engine.start(), false);
  assert.equal(engine.running, true);
  assert.equal(platform.calls.reset, 1);
  assert.equal(platform.calls.updateConfig, 1);
  engine.stop();
  assert.equal(engine.running, false);
  assert.equal(platform.calls.stop, 1);
  assert.deepEqual(runningChanges, [true, false]);
});

test('engine requests stop after the current task when the continuous limit is reached', async () => {
  const { document } = createDom();
  const platform = makePlatform([document]);
  platform.getCurrentTask = () => ({ key: 'job1', kind: 'video' });
  let releaseRun;
  platform.run = () => new Promise((resolve) => {
    releaseRun = resolve;
  });
  const logs = [];
  const statuses = [];
  const runningChanges = [];
  const engine = new StudyEngine({
    platform,
    config: sanitizeConfig({ limit: { enabled: true, minutes: 1 } }),
    log: (message, level) => logs.push([message, level]),
    onStatus: (status) => statuses.push(status),
    onRunningChange: (running) => runningChanges.push(running)
  });

  assert.equal(engine.start({ startedAt: Date.now() - 61000 }), true);
  assert.equal(platform.calls.stopAfterCurrent, 1);
  assert.ok(logs.some(([message]) => message.includes('当前任务播放完成后将自动停止')));

  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(typeof releaseRun, 'function');
  releaseRun();
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(engine.running, false);
  assert.ok(logs.some(([message]) => message.includes('自动刷课已停止')));
  assert.equal(statuses.at(-1).detail, '已达到连续刷课时长限制，已停止');
  assert.deepEqual(runningChanges, [true, false]);
});

test('engine skips a disabled continuous limit and cancels a raised limit', () => {
  const { document } = createDom();
  const platform = makePlatform([document]);
  const engine = new StudyEngine({
    platform,
    config: sanitizeConfig({ limit: { enabled: true, minutes: 1 } })
  });
  assert.equal(engine.start({ startedAt: Date.now() - 61000 }), true);
  assert.equal(platform.calls.stopAfterCurrent, 1);

  engine.setConfig(sanitizeConfig({ limit: { enabled: true, minutes: 120 } }));
  assert.equal(platform.calls.cancelStopAfterCurrent, 1);
  assert.equal(engine.limitRequested, false);
  engine.stop();

  const disabledPlatform = makePlatform([document]);
  const disabledEngine = new StudyEngine({
    platform: disabledPlatform,
    config: sanitizeConfig({ limit: { enabled: false, minutes: 1 } })
  });
  assert.equal(disabledEngine.start({ startedAt: Date.now() - 61000 }), true);
  assert.equal(disabledPlatform.calls.stopAfterCurrent, 0);
  disabledEngine.stop();
});

test('engine solves a single-choice popup quiz with the AI strategy', async (t) => {
  const original = globalThis.GM_xmlhttpRequest;
  t.after(() => {
    if (original === undefined) delete globalThis.GM_xmlhttpRequest;
    else globalThis.GM_xmlhttpRequest = original;
  });
  let requests = 0;
  globalThis.GM_xmlhttpRequest = (details) => {
    requests++;
    details.onload({
      status: 200,
      responseText: JSON.stringify({ choices: [{ message: { content: '{"answer":["B"]}' } }] })
    });
  };

  const { document } = createDom();
  const quiz = buildInteractiveQuiz(document);
  const platform = makePlatform([document]);
  const logs = [];
  const statuses = [];
  const config = sanitizeConfig({
    quiz: { strategy: 'smart', maxAttempts: 5 },
    ai: { endpoint: 'https://api.example/v1', model: 'test-model' }
  });
  const engine = new StudyEngine({
    platform,
    config,
    log: (message, level) => logs.push([message, level]),
    onStatus: (status) => statuses.push(status)
  });

  engine.running = true;
  engine.generation = 1;
  await engine.tickQuiz(1);
  assert.equal(requests, 1);
  assert.equal(quiz.state.submits, 1);
  assert.equal(quiz.inputs[0].checked, false);
  assert.equal(quiz.inputs[1].checked, true);
  assert.ok(logs.some(([message]) => message.includes('弹题回答正确')));
  assert.ok(statuses.some((status) => status.phase === 'quiz'));
  assert.equal(platform.calls.resume, 1);
  engine.stop();
});

test('engine tries alternate answers after a wrong sequence answer', async () => {
  const { document } = createDom();
  const quiz = buildInteractiveQuiz(document);
  const platform = makePlatform([document]);
  const logs = [];
  const config = sanitizeConfig({ quiz: { strategy: 'sequence', maxAttempts: 5 } });
  const engine = new StudyEngine({ platform, config, log: (message) => logs.push(message) });

  engine.running = true;
  engine.generation = 1;
  await engine.tickQuiz(1);
  assert.ok(quiz.state.submits >= 2);
  assert.equal(quiz.inputs[1].checked, true);
  assert.ok(logs.some((message) => message.includes('回答错误')));
  assert.ok(logs.some((message) => message.includes('弹题回答正确')));
  assert.equal(platform.calls.resume, 1);
  engine.stop();
});

test('engine halts on a quiz with no selectable options, with a manual-action notice', async () => {
  const { document } = createDom();
  const box = document.createElement('div');
  box.className = 'ans-videoquiz';
  box.innerHTML = '<button id="videoquiz-submit">提交</button>';
  document.body.appendChild(box);
  const platform = makePlatform([document]);
  const logs = [];
  const engine = new StudyEngine({
    platform,
    config: sanitizeConfig({ quiz: { strategy: 'sequence' } }),
    log: (message) => logs.push(message)
  });
  engine.running = true;
  engine.generation = 1;
  await engine.tickQuiz(1);
  assert.ok(logs.some((message) => message.includes('没有可自动选择的选项')));
  assert.equal(engine.running, false);
  assert.equal(platform.calls.stop, 1);
  engine.stop();
});

test('AI-only strategy halts instead of falling back to enumeration', async (t) => {
  const original = globalThis.GM_xmlhttpRequest;
  t.after(() => {
    if (original === undefined) delete globalThis.GM_xmlhttpRequest;
    else globalThis.GM_xmlhttpRequest = original;
  });
  let requests = 0;
  globalThis.GM_xmlhttpRequest = (details) => {
    requests++;
    details.onload({
      status: 200,
      responseText: JSON.stringify({ choices: [{ message: { content: '{"answer":["Z"]}' } }] })
    });
  };

  const { document } = createDom();
  const quiz = buildInteractiveQuiz(document);
  const platform = makePlatform([document]);
  const logs = [];
  const config = sanitizeConfig({
    quiz: { strategy: 'ai', maxAttempts: 5 },
    ai: { endpoint: 'https://api.example/v1', model: 'test-model' }
  });
  const engine = new StudyEngine({
    platform,
    config,
    log: (message) => logs.push(message)
  });

  engine.running = true;
  engine.generation = 1;
  await engine.tickQuiz(1);
  assert.equal(requests, 1);
  assert.equal(quiz.state.submits, 0);
  assert.equal(engine.running, false);
  assert.equal(platform.calls.stop, 1);
  assert.ok(logs.some((message) => message.includes('AI 没有返回有效选项')));
  engine.stop();
});
