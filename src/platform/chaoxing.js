import { clamp, isVisible, normalizeText, oneLine, sleep, triggerInlineEvent, waitFor } from '../util.js';
import { findQuizBoxes } from '../quiz.js';

const MEDIA_KINDS = [
  { kind: 'video', re: /\/ananas\/modules\/video\//i },
  { kind: 'audio', re: /\/ananas\/modules\/audio\//i }
];

const MEDIA_LOAD_TIMEOUT = 18000;
const STALL_TIMEOUT = 65000;
const END_SETTLE_TIMEOUT = 60000;
const fallbackTaskKeys = new WeakMap();
let fallbackTaskSeq = 0;

export class BlockedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BlockedError';
  }
}

function safe(fn, fallback = null) {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

function pageWindowOf(win) {
  if (!win) return null;
  return safe(() => win.unsafeWindow, null) || win;
}

export function isChaoxingStudyPage(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return false;
  const top = safe(() => win.top, win);
  if (top !== win) return false;
  const host = safe(() => win.location.hostname, '');
  if (!/(^|\.)chaoxing\.com$/i.test(host)) return false;
  const path = safe(() => win.location.pathname, '');
  if (!/\/mycourse\/studentstudy\b|\/studentstudy\b/.test(path)) return false;
  const doc = safe(() => win.document);
  if (!doc) return false;
  return !!safe(() => doc.querySelector('#prev_tab, .prev_list, .posCatalog_name, .chapter_item, #chapterList'), null);
}

function collectFrames(win, out, seen, depth = 0) {
  if (!win || depth > 10) return;
  let doc;
  try {
    doc = win.document;
  } catch {
    return;
  }
  if (!doc) return;
  if (!seen.has(doc)) {
    seen.add(doc);
    let url = '';
    try {
      url = win.location.href;
    } catch {
      url = '';
    }
    out.push({ win, doc, url });
  }
  let frames;
  try {
    frames = win.frames;
  } catch {
    return;
  }
  for (let i = 0; i < (frames ? frames.length : 0); i++) {
    let child;
    try {
      child = frames[i];
    } catch {
      continue;
    }
    if (child) collectFrames(child, out, seen, depth + 1);
  }
}

function framesOf(win) {
  const out = [];
  collectFrames(win, out, new Set());
  return out;
}

function textOfNode(el) {
  if (!el) return '';
  return normalizeText(el.innerText || el.textContent || el.value || '');
}

function dataTaskId(el) {
  const data = safe(() => el.getAttribute('data'), '');
  if (!data) return '';
  try {
    const parsed = JSON.parse(data);
    if (!parsed || typeof parsed !== 'object') return '';
    const id = parsed.jobid ?? parsed.objectid ?? parsed.objectId ?? parsed.id;
    return id ? String(id) : '';
  } catch {
    return '';
  }
}

function taskKeyOf(icon, wrapper, iframe) {
  const elements = [icon, wrapper, iframe].filter(Boolean);
  for (const el of elements) {
    const jobid = safe(() => el.getAttribute('jobid'), '')
      || safe(() => el.getAttribute('data-jobid'), '')
      || safe(() => el.getAttribute('data-objectid'), '');
    if (jobid) return `job:${jobid}`;
  }
  for (const el of elements) {
    const id = dataTaskId(el);
    if (id) return `job:${id}`;
  }
  // DOM ids can be duplicated across wrappers/frames, so never use them as identity.
  let key = fallbackTaskKeys.get(icon);
  if (!key) {
    fallbackTaskSeq++;
    key = `dom:${fallbackTaskSeq}`;
    fallbackTaskKeys.set(icon, key);
  }
  return key;
}

function uniqueTaskKey(key, usedKeys) {
  const count = usedKeys.get(key) || 0;
  usedKeys.set(key, count + 1);
  return count === 0 ? key : `${key}#${count + 1}`;
}

function moduleKind(iframe, wrapper) {
  const src = safe(() => iframe.getAttribute('src'), '') || safe(() => iframe.src, '');
  for (const item of MEDIA_KINDS) {
    if (item.re.test(src)) return item.kind;
  }
  // Some old cards wrap the media element directly and keep the module type in a class.
  const cls = safe(() => `${wrapper.className || ''} ${(wrapper.querySelector('iframe')?.className || '')}`, '');
  if (/(^|\s)[^\s]*ans-insertvideo-online/.test(cls) || /module-video/.test(cls)) return 'video';
  if (/module-audio/.test(cls)) return 'audio';
  return '';
}

function readTaskState(icon, wrapper) {
  // Both markers are reliable "done" signals. The wrapper class can already be
  // finished while an old aria-label still says unfinished; trusting the class
  // first avoids replaying a completed task.
  const wrapperClass = safe(() => String(wrapper.className || ''), '');
  if (/(?:^|\s)ans-job-finished(?:\s|$)/.test(wrapperClass)) return 'done';
  const aria = safe(() => String(icon.getAttribute('aria-label') || '').trim(), '');
  if (aria) {
    if (/已完成/.test(aria)) return 'done';
    if (/未完成/.test(aria)) return 'todo';
  }
  return 'todo';
}

function parseTocChapterId(el) {
  const onclick = safe(() => String(el.getAttribute('onclick') || ''), '');
  const nums = (onclick.match(/['"](\d+)['"]/g) || []).map((s) => s.replace(/['"]/g, ''));
  if (nums.length >= 3) return nums[2];
  const row = safe(() => el.closest('.posCatalog_select, .posCatalog_level, li'), null);
  const id = safe(() => String((row && row.id) || ''), '');
  const m = id.match(/^cur(\d{3,})/);
  if (m) return m[1];
  const attr = safe(() => el.getAttribute('knowledgeid') || el.getAttribute('chapterid') || el.getAttribute('data-id') || '', '');
  return attr ? String(attr) : '';
}

function tocRowState(nameEl) {
  const row = safe(() => nameEl.closest('.posCatalog_select, .posCatalog_level, li'), null);
  if (!row) return 'unknown';
  if (safe(() => row.querySelector('.catalog_points_sa'), null)) return 'locked';
  if (safe(() => row.querySelector('.icon_Completed'), null)) return 'done';
  if (safe(() => row.querySelector('.catalog_points_yi'), null)) return 'todo';
  const unf = safe(() => row.querySelector('.jobUnfinishCount'), null);
  if (unf && String(unf.value || '') !== '0') return 'todo';
  const hint = safe(() => {
    let out = '';
    for (const child of row.children) {
      if (child === nameEl || child.classList.contains('posCatalog_name')) continue;
      out += ` ${child.textContent || ''} ${child.getAttribute('title') || ''}`;
    }
    return out;
  }, '');
  if (/需完成之前|闯关任务点|未解锁|解锁后|未开放/.test(hint)) return 'locked';
  if (/已完成|已学完/.test(hint)) return 'done';
  if (/待完成|未完成|进行中/.test(hint)) return 'todo';
  return 'unknown';
}

function pageWindowForCall(frameWin) {
  return pageWindowOf(frameWin);
}

export function createChaoxingPlatform({
  config: initialConfig,
  log = () => {},
  onStatus = () => {},
  win = typeof window !== 'undefined' ? window : null,
  timings = {}
}) {
  const timing = (name, fallback) => {
    const value = timings && timings[name];
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
  };
  const tabSwitchTimeout = timing('tabSwitch', 4500);
  const tabSettle = timing('tabSettle', 700);
  const tocSwitchTimeout = timing('tocSwitch', 2500);
  const tocRetryTimeout = timing('tocRetry', 7000);
  const chapterSettle = timing('chapterSettle', 1000);
  let config = initialConfig;
  let stopping = false;
  let stopAfterCurrent = false;
  let activeMedia = null;
  let activeTask = null;
  let failedToc = new Set();
  let failedTasksThisChapter = new Set();
  let completedTasksThisChapter = new Set();

  function say(message, level = 'info') {
    log(message, level);
  }

  function delay(ms) {
    const end = Date.now() + ms;
    return new Promise((resolve) => {
      const tick = () => {
        if (stopping || Date.now() >= end) {
          resolve();
          return;
        }
        setTimeout(tick, Math.min(250, Math.max(1, end - Date.now())));
      };
      tick();
    });
  }

  function allFrames() {
    return framesOf(win);
  }

  function getQuizDocuments() {
    return allFrames().map((frame) => frame.doc);
  }

  function isAllowedQuiz(box) {
    if (!box) return false;
    const root = safe(() => box.closest('.ans-videoquiz, #videoquiz, .ans-videoquiz-wrap, .videoquiz-box, .ans-videoquiz-container, .ans-job-video-quiz'), null);
    if (root) return true;
    // Some skins put the popup in a generic wrapper and leave the video quiz controls inside it.
    if (safe(() => !!box.querySelector('.ans-videoquiz-opt, .ans-videoquiz-btn, .ans-videoquiz-continue, #videoquiz-submit'), false)) return true;
    const url = safe(() => box.ownerDocument.defaultView.location.href, '');
    return /\/ananas\/modules\/(video|audio)\//i.test(url);
  }

  function anyQuizOpen() {
    const docs = getQuizDocuments();
    return findQuizBoxes(docs).some(isAllowedQuiz);
  }

  function currentChapterId() {
    let text = '';
    text += ` ${safe(() => win.location.search, '')}`;
    const cards = allFrames().find((frame) => /\/knowledge\/cards\b/i.test(frame.url) || safe(() => !!frame.doc.querySelector('#cardId'), false));
    if (cards) text += ` ${safe(() => cards.url, '')}`;
    const m = text.match(/(?:chapterId|knowledgeid|knowledgeId)=(\d+)/i);
    if (m) return m[1];
    const html = safe(() => win.document.documentElement?.innerHTML || '', '');
    const mm = html.match(/stu_knowledgeId\s*=\s*"?(\d+)/);
    return mm ? mm[1] : '';
  }

  function cardsFrame() {
    return allFrames().find((frame) => /\/knowledge\/cards\b/i.test(frame.url) || safe(() => !!frame.doc.querySelector('#cardId'), false)) || null;
  }

  function readCardsCardId() {
    const frame = cardsFrame();
    if (!frame) return '';
    const el = safe(() => frame.doc.querySelector('#cardId'), null);
    if (!el) return '';
    return oneLine(String(el.value || el.innerText || el.textContent || ''));
  }

  function listTabs() {
    const doc = win.document;
    if (!doc) return [];
    const sections = [];
    const seen = new Set();
    const push = (el) => {
      if (seen.has(el)) return;
      seen.add(el);
      const onclick = safe(() => String(el.getAttribute('onclick') || ''), '');
      const cardid = safe(() => String(el.getAttribute('cardid') || el.getAttribute('data-cardid') || ''), '');
      if (!cardid && !/changeDisplayContent\s*\(/.test(onclick)) return;
      const text = oneLine(textOfNode(el)).slice(0, 40);
      sections.push({ el, cardid, text, onclick, index: sections.length });
    };
    for (const el of doc.querySelectorAll('#prev_tab li, .prev_list li')) push(el);
    if (!sections.length) {
      for (const el of doc.querySelectorAll('[onclick*="changeDisplayContent"]')) {
        if (el.closest('#prev_tab, .prev_list')) push(el);
      }
    }
    return sections;
  }

  function markTabActive() {
    const doc = win.document;
    if (!doc) return;
    for (const el of doc.querySelectorAll('#prev_tab li, .prev_list li')) {
      const active = safe(() => el.classList.contains('active') || el.classList.contains('cur') || safe(() => String(el.className).includes('on')), false);
      if (active) el.setAttribute('data-course-autopilot-active', '1');
    }
  }

  function moduleIframe(wrapper) {
    const iframes = safe(() => Array.from(wrapper.querySelectorAll('iframe')), []) || [];
    if (!iframes.length) return null;
    const media = iframes.find((iframe) => {
      const src = safe(() => iframe.getAttribute('src'), '') || safe(() => iframe.src, '');
      return MEDIA_KINDS.some((item) => item.re.test(src));
    });
    if (media) return media;
    const module = iframes.find((iframe) => /\/ananas\/modules\//i.test(safe(() => iframe.getAttribute('src'), '') || safe(() => iframe.src, '')));
    return module || iframes[0];
  }

  function inventoryMediaTasks() {
    const tasks = [];
    let taskIndex = 0;
    const seenIcons = new Set();
    const usedKeys = new Map();
    for (const frame of allFrames()) {
      const icons = safe(() => frame.doc.querySelectorAll('.ans-job-icon'), []) || [];
      for (const icon of icons) {
        if (seenIcons.has(icon)) continue;
        seenIcons.add(icon);
        const wrapper = safe(() => icon.closest('.ans-attach-ct') || icon.closest('[jobid]') || icon.parentElement, null);
        if (!wrapper) continue;
        const iframe = moduleIframe(wrapper) || moduleIframe(icon.parentElement);
        if (!iframe) continue;
        const kind = moduleKind(iframe, wrapper);
        if (!kind) continue;
        const key = uniqueTaskKey(taskKeyOf(icon, wrapper, iframe), usedKeys);
        taskIndex++;
        tasks.push({
          key,
          index: taskIndex,
          kind,
          icon,
          wrapper,
          iframe,
          frame,
          get state() {
            if (completedTasksThisChapter.has(key)) return 'done';
            return readTaskState(icon, wrapper);
          }
        });
      }
    }
    return tasks;
  }

  function findTask(key) {
    return inventoryMediaTasks().find((task) => task.key === key) || null;
  }

  function taskState(task) {
    if (completedTasksThisChapter.has(task.key)) return 'done';
    const fresh = findTask(task.key);
    if (fresh) return fresh.state;
    if (!task.icon || !safe(() => task.icon.isConnected, false)) return 'unknown';
    return readTaskState(task.icon, task.wrapper);
  }

  function refreshTask(task) {
    const fresh = findTask(task.key);
    if (!fresh) return task;
    task.iframe = fresh.iframe;
    task.wrapper = fresh.wrapper;
    task.icon = fresh.icon;
    task.frame = fresh.frame;
    return task;
  }

  function detectBlock() {
    const docs = allFrames().map((frame) => frame.doc);
    const host = safe(() => win.location.hostname, '');
    const path = safe(() => win.location.pathname, '');
    if (/passport\d*\.chaoxing\.com$/i.test(host) || /\/login\b/i.test(path)) {
      return '登录状态已失效，请先登录学习通后再启动。';
    }
    for (const doc of docs) {
      const loginVisible = safe(() => {
        const phone = doc.querySelector('#phone, input[name="uname"]');
        const pwd = doc.querySelector('#pwd, input[type="password"]');
        return !!phone && !!pwd && isVisible(phone) && isVisible(pwd);
      }, false);
      if (loginVisible) return '登录状态已失效，请先登录学习通后再启动。';
      const text = safe(() => normalizeText(doc.body?.innerText || ''), '');
      if (!text) continue;
      if (/为保障您的账号安全[，,]?\s*请输入验证码/.test(text)) return '页面出现了图形验证码，请手动完成验证后再继续。';
      if (/本次学习时长已达上限|请休息\s*\d+\s*分钟/.test(text)) return '本次学习时长已达上限，请稍后再继续。';
      if (/今日视频任务点完成数已达上限/.test(text)) return '今日视频任务点完成数已达上限，请明天再继续。';
      if (/请完成人脸识别|请进行人脸识别|需要人脸识别/.test(text)) return '页面要求人脸识别或抓拍，请手动处理后继续。';
      if (/请拖动滑块|拖动滑块完成拼图|请完成安全验证/.test(text)) return '页面要求完成安全验证，请手动处理后继续。';
    }
    return '';
  }

  function isTabSwitchTarget(tab, cardId) {
    if (!tab) return false;
    if (tab.cardid && cardId) return String(tab.cardid) === String(cardId);
    if (!tab.cardid && tab.el) {
      return safe(() => tab.el.classList.contains('active') || tab.el.classList.contains('cur') || tab.el.getAttribute('data-course-autopilot-active') === '1', false);
    }
    return false;
  }

  async function switchTab(tab) {
    const currentCard = readCardsCardId();
    if (tab.cardid && currentCard && String(tab.cardid) === String(currentCard)) return true;
    if (isTabSwitchTarget(tab, currentCard)) return true;
    say(`切换页面：${tab.text || tab.cardid || '内容页'}`);
    const beforeCard = currentCard;
    const beforeUrl = safe(() => win.location.href, '');
    try {
      tab.el.click();
    } catch {
      // fall through to the inline handler below
    }
    const ok = await waitFor(() => {
      if (stopping) return false;
      const nowCard = readCardsCardId();
      if (tab.cardid && nowCard && String(nowCard) === String(tab.cardid)) return true;
      if (!tab.cardid && nowCard && nowCard !== beforeCard) return true;
      if (!tab.cardid && safe(() => win.location.href, '') !== beforeUrl) return true;
      return false;
    }, { timeout: tabSwitchTimeout, interval: Math.min(250, Math.max(20, tabSwitchTimeout)), shouldStop: () => stopping });
    if (ok) {
      await delay(tabSettle);
      return true;
    }
    // Never call changeDisplayContent ourselves: without the site's crossId it
    // builds a broken URL. Content tabs are switched by a real click; some
    // skins bind that click through event delegation instead of inline JS.
    say(`页面切换没有确认成功：${tab.text || tab.cardid || '未知页面'}`, 'warn');
    return false;
  }

  function findMedia(task) {
    const moduleDoc = safe(() => task.iframe.contentDocument, null);
    if (moduleDoc) {
      const direct = safe(() => moduleDoc.querySelector('video, audio'), null);
      if (direct) return direct;
      const nested = allFrames().find((frame) => frame.win === safe(() => task.iframe.contentWindow, null));
      if (nested) {
        const found = safe(() => nested.doc.querySelector('video, audio'), null);
        if (found) return found;
      }
    }
    const moduleWindow = safe(() => task.iframe.contentWindow, null);
    if (moduleWindow) {
      for (const frame of framesOf(moduleWindow)) {
        const found = safe(() => frame.doc.querySelector('video, audio'), null);
        if (found) return found;
      }
    }
    return null;
  }

  function taskReportedDone(task) {
    const iframeWin = safe(() => task.iframe && task.iframe.contentWindow, null);
    if (!iframeWin) return false;
    for (const candidate of [iframeWin, pageWindowOf(iframeWin)]) {
      if (!candidate) continue;
      const isUnFinishJob = safe(() => candidate.isUnFinishJob, null);
      if (typeof isUnFinishJob !== 'function') continue;
      return safe(() => isUnFinishJob.call(candidate), null) === false;
    }
    return false;
  }

  function setupMedia(media) {
    const playback = config && config.playback ? config.playback : {};
    const targetRate = clamp(Number(playback.speed) || 1, 0.5, 2);
    safe(() => {
      media.muted = !!playback.muted;
      media.defaultMuted = !!playback.muted;
    });
    safe(() => {
      if (Math.abs((media.playbackRate || 1) - targetRate) > 0.01) media.playbackRate = targetRate;
    });
    if (!media.dataset || !media.dataset.courseAutopilotHooked) {
      try {
        media.dataset.courseAutopilotHooked = '1';
        media.addEventListener('ratechange', () => {
          if (stopping) return;
          const latest = config && config.playback ? config.playback : {};
          const rate = clamp(Number(latest.speed) || 1, 0.5, 2);
          if (Math.abs((media.playbackRate || 1) - rate) > 0.01) {
            try {
              media.playbackRate = rate;
            } catch {
              // ignore
            }
          }
        });
      } catch {
        // jsdom / unusual media element
      }
    }
  }

  function tryPlay(media) {
    const playback = config && config.playback ? config.playback : {};
    safe(() => {
      media.muted = !!playback.muted;
    });
    try {
      const promise = media.play();
      if (promise && typeof promise.catch === 'function') {
        promise.then(() => {
          if (activeMedia === media) setupMedia(media);
        }).catch(() => {
          // A quiz dialog may be holding playback; the loop retries later.
        });
      }
    } catch {
      // ignore
    }
  }

  async function waitForMedia(task) {
    let media = null;
    await waitFor(() => {
      if (stopping) return true;
      refreshTask(task);
      media = findMedia(task);
      return !!media;
    }, { timeout: MEDIA_LOAD_TIMEOUT, interval: 400, shouldStop: () => stopping });
    return media;
  }

  async function playTask(task) {
    if (failedTasksThisChapter.has(task.key)) return false;
    let media = await waitForMedia(task);
    if (!media) {
      say(`${task.kind === 'video' ? '视频' : '音频'}任务加载超时，暂时跳过。`, 'warn');
      failedTasksThisChapter.add(task.key);
      return false;
    }
    activeTask = task;
    activeMedia = media;
    setupMedia(media);
    tryPlay(media);
    const label = task.kind === 'video' ? '视频' : '音频';
    onStatus({ phase: 'playing', task: `${label}任务`, detail: '正在播放，遇到弹题会自动处理' });
    say(`开始播放${label}任务${task.key ? `（${task.key}）` : ''}`);

    let lastTime = Number(media.currentTime) || 0;
    let stalledSince = Date.now();
    let endedSince = 0;
    let lastStatusAt = 0;
    let stallRetries = 0;
    let playbackRetries = 0;

    while (!stopping) {
      const block = detectBlock();
      if (block) throw new BlockedError(block);
      const state = taskState(task);
      if (state === 'done') {
        completedTasksThisChapter.add(task.key);
        say(`${label}任务已完成`);
        activeTask = null;
        activeMedia = null;
        return true;
      }
      // Some video modules consider a task finished at 80%/90% before the
      // task-point DOM marker updates. Trust the module's own completion check.
      if (taskReportedDone(task)) {
        completedTasksThisChapter.add(task.key);
        say(`${label}任务已完成`);
        activeTask = null;
        activeMedia = null;
        return true;
      }

      let current = media;
      if (!current || !safe(() => current.isConnected, false)) {
        refreshTask(task);
        const replacement = findMedia(task);
        if (!replacement) {
          await delay(1200);
          continue;
        }
        media = replacement;
        current = replacement;
        activeMedia = replacement;
        setupMedia(current);
      }

      const quizOpen = anyQuizOpen();
      if (!quizOpen) {
        if (current.ended) {
          if (!endedSince) endedSince = Date.now();
          if (Date.now() - endedSince > END_SETTLE_TIMEOUT) {
            say(`${label}播放结束但任务点还没有变成已完成，暂时跳过。`, 'warn');
            failedTasksThisChapter.add(task.key);
            activeTask = null;
            activeMedia = null;
            return false;
          }
        } else {
          endedSince = 0;
          if (current.paused) {
            tryPlay(current);
            playbackRetries++;
          }
          const playback = config && config.playback ? config.playback : {};
          const rate = clamp(Number(playback.speed) || 1, 0.5, 2);
          if (current.playbackRate && Math.abs(current.playbackRate - rate) > 0.01) {
            safe(() => {
              current.playbackRate = rate;
            });
          }
          if (current.readyState >= 3 && current.duration > 0) {
            const now = Number(current.currentTime) || 0;
            if (now > lastTime + 0.15) {
              lastTime = now;
              stalledSince = Date.now();
              stallRetries = 0;
              playbackRetries = 0;
            } else if (Date.now() - stalledSince > STALL_TIMEOUT) {
              stallRetries++;
              if (stallRetries > 2) {
                say(`${label}任务播放停滞，暂时跳过（可以稍后手动检查网络或页面）。`, 'warn');
                failedTasksThisChapter.add(task.key);
                activeTask = null;
                activeMedia = null;
                return false;
              }
              stalledSince = Date.now();
              tryPlay(current);
            }
          }
        }
      }

      const now = Date.now();
      if (now - lastStatusAt > 3000) {
        lastStatusAt = now;
        const duration = Number(current.duration) || 0;
        const time = Number(current.currentTime) || 0;
        const progress = duration > 0 ? ` ${Math.min(100, Math.floor((time / duration) * 100))}%` : '';
        onStatus({
          phase: 'playing',
          task: `${label}任务`,
          detail: current.ended ? '等待任务点完成确认' : `已播放${progress}${current.paused ? '（已暂停）' : ''}`
        });
      }
      await delay(1200);
    }
    return false;
  }

  async function processCurrentPage() {
    while (!stopping && !stopAfterCurrent) {
      const block = detectBlock();
      if (block) throw new BlockedError(block);
      const tasks = inventoryMediaTasks();
      const task = tasks.find((item) => item.state !== 'done' && !failedTasksThisChapter.has(item.key));
      if (!task) return tasks.every((item) => item.state === 'done');
      await playTask(task);
      if (stopping || stopAfterCurrent) return false;
      await delay(800);
    }
    return false;
  }

  function tabKeyOf(tab, index) {
    if (tab.cardid) return `card:${tab.cardid}`;
    if (tab.onclick) return `click:${tab.onclick}`;
    return `text:${tab.text}:${index}`;
  }

  function findTabByKey(key) {
    const tabs = listTabs();
    for (let index = 0; index < tabs.length; index++) {
      if (tabKeyOf(tabs[index], index) === key) return tabs[index];
    }
    return null;
  }

  async function processChapter() {
    failedTasksThisChapter = new Set();
    completedTasksThisChapter = new Set();
    const tabs = listTabs();
    if (!tabs.length) {
      const block = detectBlock();
      if (block) throw new BlockedError(block);
      return processCurrentPage();
    }
    const seen = new Set();
    let complete = true;
    // Start from the first content tab (not the currently selected one), and
    // re-read the tab list between steps because Chaoxing may rebuild it after
    // switching. Multiple passes also catch tabs injected lazily by the page.
    for (let pass = 0; pass < 4; pass++) {
      if (stopping || stopAfterCurrent) return false;
      const currentTabs = listTabs();
      const pending = currentTabs
        .map((tab, index) => ({ key: tabKeyOf(tab, index), tab }))
        .filter((item) => !seen.has(item.key));
      if (!pending.length) break;
      for (const { key } of pending) {
        if (seen.has(key)) continue;
        seen.add(key);
        if (stopping || stopAfterCurrent) return false;
        let tab = findTabByKey(key);
        if (!tab) {
          complete = false;
          say(`内容页已消失，无法确认任务点：${key}`, 'warn');
          continue;
        }
        const tabLabel = tab.text || tab.cardid || '未知页面';
        let switched = await switchTab(tab);
        if (!switched && !stopping && !stopAfterCurrent) {
          tab = findTabByKey(key);
          if (tab) switched = await switchTab(tab);
        }
        if (stopping || stopAfterCurrent) return false;
        if (!switched) {
          complete = false;
          say(`未能切换到内容页：${tabLabel}，不会自动进入下一章。`, 'warn');
          continue;
        }
        const block = detectBlock();
        if (block) throw new BlockedError(block);
        await delay(500);
        const pageComplete = await processCurrentPage();
        if (stopping || stopAfterCurrent) return false;
        if (!pageComplete) {
          complete = false;
          say(`内容页仍有未完成的任务点：${tabLabel}`, 'warn');
        }
        while (anyQuizOpen() && !stopping) {
          const block2 = detectBlock();
          if (block2) throw new BlockedError(block2);
          await delay(500);
        }
        if (stopping || stopAfterCurrent) return false;
      }
    }
    const remaining = listTabs()
      .map((tab, index) => tabKeyOf(tab, index))
      .filter((key) => !seen.has(key));
    if (remaining.length) {
      complete = false;
      say(`仍有未检查的内容页：${remaining.join('、')}，不会自动进入下一章。`, 'warn');
    }
    return complete;
  }

  function tocItems() {
    const doc = win.document;
    if (!doc) return [];
    const names = safe(() => Array.from(doc.querySelectorAll('.posCatalog_name, .posCatalog_level a')), []) || [];
    const seen = new Set();
    const items = [];
    for (const el of names) {
      if (seen.has(el)) continue;
      seen.add(el);
      const text = oneLine(textOfNode(el));
      const id = parseTocChapterId(el);
      items.push({
        el,
        text,
        id,
        state: tocRowState(el),
        key: id || text.replace(/^\d+(?:\.\d+)*\s*/, '').slice(0, 40)
      });
    }
    return items;
  }

  function locateCurrentToc(items, chapterId) {
    if (!items.length) return -1;
    if (chapterId) {
      const hits = [];
      items.forEach((item, index) => {
        if (item.id === chapterId) hits.push(index);
      });
      if (hits.length) {
        const active = hits.find((index) => safe(() => {
          const row = items[index].el.closest('.posCatalog_select, .posCatalog_level, li');
          return row && /posCatalog_(click|active|cur|current)|\b(active|cur|current|selected)\b/i.test(String(row.className || ''));
        }, false));
        return active !== undefined ? active : hits[0];
      }
    }
    const active = items.findIndex((item) => safe(() => {
      const row = item.el.closest('.posCatalog_select, .posCatalog_level, li');
      return /posCatalog_(click|active|cur|current)|\b(active|cur|current|selected)\b/i.test(`${item.el.className || ''} ${row?.className || ''}`);
    }, false));
    if (active >= 0) return active;
    const pageText = safe(() => oneLine(win.document.body?.innerText || '').slice(0, 1000), '');
    if (pageText) {
      const byText = items.findIndex((item) => {
        const name = item.text.replace(/^\d+(?:\.\d+)*\s*/, '').trim();
        return name.length >= 3 && pageText.includes(name);
      });
      if (byText >= 0) return byText;
    }
    return -1;
  }

  function findNextTocItem() {
    const items = tocItems();
    const currentId = currentChapterId();
    const currentIndex = locateCurrentToc(items, currentId);
    if (currentIndex < 0) {
      say('没能定位到目录中的当前章节，无法自动切章。', 'warn');
      return null;
    }
    for (let i = currentIndex + 1; i < items.length; i++) {
      const item = items[i];
      if (item.state === 'locked' || item.state === 'done') continue;
      if (failedToc.has(item.key)) continue;
      return item;
    }
    return null;
  }

  async function gotoChapter(item) {
    const beforeChapter = currentChapterId();
    const beforeCards = cardsFrame()?.url || '';
    const beforeHref = safe(() => win.location.href, '');
    say(`前往下一章：${item.text || item.id || '未命名章节'}`);
    try {
      item.el.click();
    } catch {
      // the inline handler fallback below may still work
    }
    const changed = () => {
      if (stopping) return false;
      const chapter = currentChapterId();
      if (item.id && chapter && chapter === item.id) return true;
      if (beforeChapter && chapter && chapter !== beforeChapter) return true;
      const cards = cardsFrame()?.url || '';
      if (cards && cards !== beforeCards) return true;
      if (!beforeChapter && safe(() => win.location.href, '') !== beforeHref) return true;
      return false;
    };
    let ok = await waitFor(changed, { timeout: tocSwitchTimeout, interval: 250, shouldStop: () => stopping });
    if (!ok) {
      triggerInlineEvent(item.el, pageWindowForCall(win));
      ok = await waitFor(changed, { timeout: tocRetryTimeout, interval: 300, shouldStop: () => stopping });
    }
    if (!ok) {
      failedToc.add(item.key);
      say(`章节切换没有确认成功：${item.text || item.id || '未知章节'}`, 'warn');
      return false;
    }
    await delay(chapterSettle);
    return true;
  }

  async function run() {
    if (stopping || stopAfterCurrent) return;
    if (!isChaoxingStudyPage(win)) {
      say('当前不在学习通学习页面，无法启动。', 'warn');
      onStatus({ phase: 'idle', task: '', detail: '请先打开学习通课程学习页面' });
      return;
    }
    say('开始扫描课程内容...');
    onStatus({ phase: 'scanning', task: '', detail: '正在扫描课程内容' });
    let chapterRounds = 0;
    while (!stopping && !stopAfterCurrent) {
      const block = detectBlock();
      if (block) throw new BlockedError(block);
      const chapter = currentChapterId();
      say(`开始处理章节${chapter ? `（${chapter}）` : ''}`);
      onStatus({ phase: 'scanning', task: '', detail: '正在检查当前章节' });
      const complete = await processChapter();
      if (stopping || stopAfterCurrent) break;
      if (!complete) {
        throw new BlockedError('当前章节还有未完成或无法确认的任务点，已停止自动切章。请手动处理后再继续。');
      }
      const next = findNextTocItem();
      if (!next) {
        say('后面没有发现可继续的章节，自动刷课结束。');
        onStatus({ phase: 'done', task: '', detail: '当前课程后面没有可继续学习的章节' });
        break;
      }
      const moved = await gotoChapter(next);
      if (stopping || stopAfterCurrent) break;
      if (!moved) {
        await delay(800);
        const fallback = findNextTocItem();
        if (!fallback) {
          say('没有找到下一个可切换的章节，自动刷课结束。');
          onStatus({ phase: 'done', task: '', detail: '当前课程后面没有可切换的章节' });
          break;
        }
        continue;
      }
      chapterRounds++;
      if (chapterRounds > 300) {
        say('章节处理数量已达上限，已停止。', 'warn');
        onStatus({ phase: 'done', task: '', detail: '已处理大量章节，自动停止' });
        break;
      }
      await delay(1200);
    }
    if (stopping) {
      onStatus({ phase: 'idle', task: '', detail: '已停止' });
    }
  }

  function stop() {
    stopping = true;
    stopAfterCurrent = false;
    activeTask = null;
    activeMedia = null;
  }

  function requestStopAfterCurrent() {
    stopAfterCurrent = true;
  }

  function cancelStopAfterCurrent() {
    stopAfterCurrent = false;
  }

  function resumeMedia() {
    if (stopping || !activeMedia || anyQuizOpen()) return;
    if (safe(() => activeMedia.ended, false)) return;
    setupMedia(activeMedia);
    tryPlay(activeMedia);
  }

  function resetSession() {
    stopping = false;
    stopAfterCurrent = false;
    activeTask = null;
    activeMedia = null;
    failedToc = new Set();
    failedTasksThisChapter = new Set();
    completedTasksThisChapter = new Set();
  }

  function updateConfig(nextConfig) {
    if (nextConfig) config = nextConfig;
  }

  return {
    name: 'chaoxing',
    isStudyPage: () => isChaoxingStudyPage(win),
    run,
    stop,
    requestStopAfterCurrent,
    cancelStopAfterCurrent,
    resetSession,
    updateConfig,
    getQuizDocuments,
    isAllowedQuiz,
    resumeMedia,
    getCurrentTask: () => activeTask,
    hasOpenQuiz: anyQuizOpen,
    markTabActive,
    config,
    log
  };
}
