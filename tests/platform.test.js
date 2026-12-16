import test from 'node:test';
import assert from 'node:assert/strict';
import { createChaoxingPlatform, isChaoxingStudyPage } from '../src/platform/chaoxing.js';
import { sanitizeConfig } from '../src/store.js';
import { createDom } from './helpers.js';

function ensureModuleBody(moduleDoc) {
  let root = moduleDoc.documentElement;
  if (!root) {
    root = moduleDoc.createElement('html');
    moduleDoc.appendChild(root);
  }
  let body = moduleDoc.body;
  if (!body) {
    body = moduleDoc.createElement('body');
    root.appendChild(body);
  }
  return body;
}

function appendVideoTask(container, jobid, options = {}) {
  const doc = container.ownerDocument;
  const wrapper = doc.createElement('div');
  wrapper.className = `ans-attach-ct${options.finished ? ' ans-job-finished' : ''}`;
  wrapper.setAttribute('jobid', jobid);
  wrapper.innerHTML = `
    <span class="ans-job-icon" jobid="${jobid}" aria-label="${options.aria || '任务点未完成'}"></span>
    <iframe src="/ananas/modules/video/index.html"></iframe>
  `;
  container.appendChild(wrapper);
  const icon = wrapper.querySelector('.ans-job-icon');
  const iframe = wrapper.querySelector('iframe');
  const body = ensureModuleBody(iframe.contentDocument);
  body.innerHTML = '<video></video>';
  const video = body.querySelector('video');
  let playCalls = 0;
  const task = {
    wrapper,
    icon,
    iframe,
    video,
    get playCalls() {
      return playCalls;
    }
  };
  video.play = () => {
    playCalls++;
    if (options.onPlay) options.onPlay(task);
    else if (options.markDone !== false) {
      setTimeout(() => icon.setAttribute('aria-label', '任务点已完成'), 20);
    }
    return Promise.resolve();
  };
  video.pause = () => {};
  if (options.isUnFinishJob) iframe.contentWindow.isUnFinishJob = options.isUnFinishJob;
  return task;
}

test('isChaoxingStudyPage recognizes only top-level Chaoxing study pages', () => {
  const yes = createDom('<div id="prev_tab"></div>', 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1');
  assert.equal(isChaoxingStudyPage(yes.window), true);

  const otherHost = createDom('<div id="prev_tab"></div>', 'https://example.com/mycourse/studentstudy?chapterId=1');
  assert.equal(isChaoxingStudyPage(otherHost.window), false);

  const otherPath = createDom('<div id="prev_tab"></div>', 'https://mooc1.chaoxing.com/other');
  assert.equal(isChaoxingStudyPage(otherPath.window), false);

  const noMarker = createDom('<div></div>', 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1');
  assert.equal(isChaoxingStudyPage(noMarker.window), false);
});

test('platform plays a video task at the configured rate and waits for completion', async () => {
  const { window, document } = createDom(`
    <div id="prev_tab"></div>
    <div class="ans-attach-ct" jobid="job1">
      <span class="ans-job-icon" jobid="job1" aria-label="任务点未完成"></span>
      <iframe src="/ananas/modules/video/index.html"></iframe>
    </div>
  `);
  const iframe = document.querySelector('iframe');
  const moduleDoc = iframe.contentDocument;
  assert.ok(moduleDoc, 'iframe should expose an about:blank document');
  let moduleRoot = moduleDoc.documentElement;
  if (!moduleRoot) {
    moduleRoot = moduleDoc.createElement('html');
    moduleDoc.appendChild(moduleRoot);
  }
  let moduleBody = moduleDoc.body;
  if (!moduleBody) {
    moduleBody = moduleDoc.createElement('body');
    moduleRoot.appendChild(moduleBody);
  }
  moduleBody.innerHTML = '<video></video>';
  const video = moduleDoc.querySelector('video');
  const icon = document.querySelector('.ans-job-icon');
  let playCalls = 0;
  video.play = () => {
    playCalls++;
    setTimeout(() => icon.setAttribute('aria-label', '任务点已完成'), 30);
    return Promise.resolve();
  };
  video.pause = () => {};

  const logs = [];
  const statuses = [];
  const platform = createChaoxingPlatform({
    config: sanitizeConfig({ playback: { speed: 2, muted: true } }),
    win: window,
    log: (message, level) => logs.push([message, level]),
    onStatus: (status) => statuses.push(status)
  });
  await platform.run();
  assert.ok(playCalls >= 1);
  assert.equal(video.playbackRate, 2);
  assert.equal(video.muted, true);
  assert.ok(logs.some(([message]) => message.includes('开始播放视频任务')));
  assert.ok(statuses.some((status) => status.phase === 'done'));
});

test('platform resetSession allows a stopped session to run again', async () => {
  const { window, document } = createDom('<div id="prev_tab"></div>');
  const platform = createChaoxingPlatform({
    config: sanitizeConfig(null),
    win: window
  });
  platform.stop();
  platform.resetSession();
  await platform.run();
  assert.ok(document.querySelector('#prev_tab'));
});

test('platform finishes the current task after stopAfterCurrent is requested', async () => {
  const { window, document } = createDom(`
    <div id="prev_tab"></div>
    <div class="ans-attach-ct" jobid="job1">
      <span class="ans-job-icon" jobid="job1" aria-label="任务点未完成"></span>
      <iframe src="/ananas/modules/video/index.html"></iframe>
    </div>
    <div class="ans-attach-ct" jobid="job2">
      <span class="ans-job-icon" jobid="job2" aria-label="任务点未完成"></span>
      <iframe src="/ananas/modules/video/index.html"></iframe>
    </div>
  `);
  const videos = Array.from(document.querySelectorAll('iframe')).map((iframe) => {
    const moduleDoc = iframe.contentDocument;
    let moduleRoot = moduleDoc.documentElement;
    if (!moduleRoot) {
      moduleRoot = moduleDoc.createElement('html');
      moduleDoc.appendChild(moduleRoot);
    }
    let moduleBody = moduleDoc.body;
    if (!moduleBody) {
      moduleBody = moduleDoc.createElement('body');
      moduleRoot.appendChild(moduleBody);
    }
    moduleBody.innerHTML = '<video></video>';
    return moduleDoc.querySelector('video');
  });
  const icons = Array.from(document.querySelectorAll('.ans-job-icon'));
  let platform;
  let firstPlayCalls = 0;
  let secondPlayCalls = 0;
  videos[0].play = () => {
    firstPlayCalls++;
    if (firstPlayCalls === 1) platform.requestStopAfterCurrent();
    setTimeout(() => icons[0].setAttribute('aria-label', '任务点已完成'), 20);
    return Promise.resolve();
  };
  videos[1].play = () => {
    secondPlayCalls++;
    setTimeout(() => icons[1].setAttribute('aria-label', '任务点已完成'), 20);
    return Promise.resolve();
  };
  videos.forEach((video) => {
    video.pause = () => {};
  });

  const logs = [];
  platform = createChaoxingPlatform({
    config: sanitizeConfig(null),
    win: window,
    log: (message) => logs.push(message)
  });
  await platform.run();

  assert.ok(firstPlayCalls >= 1);
  assert.equal(secondPlayCalls, 0);
  assert.ok(logs.some((message) => message.includes('视频任务已完成')));
});

test('content tabs are switched by click and a failed switch never skips to the next chapter', async () => {
  const { window, document } = createDom(`
    <div id="prev_tab">
      <ul><li id="tab2" cardid="2" onclick="changeDisplayContent('broken', 2)">内容二</li></ul>
    </div>
    <div id="cardId">1</div>
    <div class="posCatalog_select">
      <a class="posCatalog_name" id="toc2" onclick="getTeacherAjax('1', '2', '2')">第二章</a>
    </div>
  `);
  const tab = document.querySelector('#tab2');
  tab.click = () => {};
  let directCalls = 0;
  window.changeDisplayContent = () => {
    directCalls++;
  };
  let nextChapterCalls = 0;
  window.getTeacherAjax = () => {
    nextChapterCalls++;
  };
  const logs = [];
  const platform = createChaoxingPlatform({
    config: sanitizeConfig(null),
    win: window,
    log: (message) => logs.push(message),
    timings: { tabSwitch: 20, tabSettle: 0, chapterSettle: 0 }
  });
  await assert.rejects(() => platform.run(), /当前章节还有未完成或无法确认的任务点/);
  assert.equal(directCalls, 0);
  assert.equal(nextChapterCalls, 0);
  assert.ok(logs.some((message) => message.includes('页面切换没有确认成功')));
});

test('directory navigation falls back to the page-world handler when a click is blocked', async () => {
  const { window, document } = createDom(`
    <div class="posCatalog_select">
      <a class="posCatalog_name" id="toc1" onclick="getTeacherAjax('1', '2', '1')">第一章</a>
    </div>
    <div class="posCatalog_select">
      <a class="posCatalog_name" id="toc2" onclick="getTeacherAjax('1', '2', '2')">第二章</a>
    </div>
  `);
  const toc2 = document.querySelector('#toc2');
  toc2.click = () => {};
  const calls = [];
  window.getTeacherAjax = (...args) => {
    calls.push(args);
    window.history.replaceState({}, '', '?chapterId=2');
  };
  const platform = createChaoxingPlatform({
    config: sanitizeConfig(null),
    win: window,
    timings: { tocSwitch: 20, tocRetry: 100, chapterSettle: 0 }
  });
  await platform.run();
  assert.deepEqual(calls, [['1', '2', '2']]);
});

test('platform plays every unfinished media task on a page and skips wrapper-finished tasks', async () => {
  const { window, document } = createDom('<div id="prev_tab"></div><div id="tasks"></div>');
  const container = document.querySelector('#tasks');
  const played = [];
  const markDone = (task) => task.icon.setAttribute('aria-label', '任务点已完成');
  appendVideoTask(container, 'inline1', {
    onPlay: (task) => {
      played.push('inline1');
      markDone(task);
    }
  });
  const skipped = appendVideoTask(container, 'inline2', {
    finished: true,
    onPlay: () => played.push('inline2')
  });
  appendVideoTask(container, 'inline3', {
    onPlay: (task) => {
      played.push('inline3');
      markDone(task);
    }
  });
  const logs = [];
  const platform = createChaoxingPlatform({
    config: sanitizeConfig(null),
    win: window,
    log: (message) => logs.push(message)
  });
  await platform.run();
  assert.deepEqual(played, ['inline1', 'inline3']);
  assert.equal(skipped.playCalls, 0);
  assert.ok(logs.some((message) => message.includes('视频任务已完成')));
});

test('platform trusts the module completion check for early-finished media', async () => {
  const { window, document } = createDom('<div id="prev_tab"></div><div id="tasks"></div>');
  const container = document.querySelector('#tasks');
  const early = appendVideoTask(container, 'early', {
    markDone: false,
    isUnFinishJob: () => false
  });
  const next = appendVideoTask(container, 'next', {
    onPlay: (task) => task.icon.setAttribute('aria-label', '任务点已完成')
  });
  const platform = createChaoxingPlatform({
    config: sanitizeConfig(null),
    win: window
  });
  await platform.run();
  assert.equal(early.playCalls, 1);
  assert.equal(next.playCalls, 1);
  assert.equal(early.icon.getAttribute('aria-label'), '任务点未完成');
});

test('platform scans a chapter from its first content tab and plays unfinished tasks in order', async () => {
  const { window, document } = createDom(`
    <div id="prev_tab">
      <ul>
        <li id="tab1" cardid="1">第一页</li>
        <li id="tab2" cardid="2" class="active">第二页</li>
      </ul>
    </div>
    <div id="cardId">2</div>
    <div id="tasks"></div>
  `);
  const tasks = document.querySelector('#tasks');
  const card = document.querySelector('#cardId');
  const played = [];
  const mount = (name) => {
    tasks.innerHTML = '';
    appendVideoTask(tasks, name, {
      onPlay: (task) => {
        played.push(name);
        task.icon.setAttribute('aria-label', '任务点已完成');
      }
    });
  };
  document.querySelector('#tab1').addEventListener('click', () => {
    card.textContent = '1';
    mount('tab1-video');
  });
  document.querySelector('#tab2').addEventListener('click', () => {
    card.textContent = '2';
    mount('tab2-video');
  });
  mount('tab2-video');
  const platform = createChaoxingPlatform({
    config: sanitizeConfig(null),
    win: window,
    timings: { tabSwitch: 60, tabSettle: 0, chapterSettle: 0 }
  });
  await platform.run();
  assert.deepEqual(played, ['tab1-video', 'tab2-video']);
});
