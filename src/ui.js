import { sanitizeConfig } from './store.js';
import { aiReady } from './ai.js';
import { ACCENT_OPTIONS, resolveAccent } from './theme.js';

const PANEL_ID = 'course-autopilot-root';
const MAX_LOGS = 80;
const DRAG_MARGIN = 8;
const DRAG_THRESHOLD = 4;
const SPEED_OPTIONS = [1, 1.25, 1.5, 2];

// Google Material Symbols "rocket_launch" (Apache 2.0), copied verbatim from
// https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/rocket_launch/default/24px.svg
const RESTORE_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" height="24" viewBox="0 -960 960 960" width="24"><path d="m226-559 78 33q14-28 29-54t33-52l-56-11-84 84Zm142 83 114 113q42-16 90-49t90-75q70-70 109.5-155.5T806-800q-72-5-158 34.5T492-656q-42 42-75 90t-49 90Zm155-121.5q0-33.5 23-56.5t57-23q34 0 57 23t23 56.5q0 33.5-23 56.5t-57 23q-34 0-57-23t-23-56.5ZM565-220l84-84-11-56q-26 18-52 32.5T532-299l33 79Zm313-653q19 121-23.5 235.5T708-419l20 99q4 20-2 39t-20 33L538-80l-84-197-171-171-197-84 167-168q14-14 33.5-20t39.5-2l99 20q104-104 218-147t235-24ZM157-321q35-35 85.5-35.5T328-322q35 35 34.5 85.5T327-151q-25 25-83.5 43T82-76q14-103 32-161.5t43-83.5Zm57 56q-10 10-20 36.5T180-175q27-4 53.5-13.5T270-208q12-12 13-29t-11-29q-12-12-29-11.5T214-265Z"/></svg>';
const RESTORE_ICON_URL = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(RESTORE_ICON_SVG)}`;

const PHASE_LABELS = {
  idle: '已停止',
  scanning: '检查中',
  playing: '播放中',
  quiz: '处理弹题',
  done: '已完成',
  blocked: '需手动处理',
  error: '运行出错'
};

const STYLES = `
  :host {
    all: initial;
    --cap-accent: #2563eb;
    --cap-accent-hover: #1d4ed8;
    --cap-accent-active: #1e40af;
  }
  * { box-sizing: border-box; }
  .cap-shell {
    width: 340px;
    max-width: calc(100vw - 24px);
    max-height: calc(100vh - 32px);
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 14px;
    border: 1px solid #e5e5e5;
    border-radius: 8px;
    background: #ffffff;
    color: #111111;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    font-size: 13px;
    line-height: 1.45;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.08);
  }
  .cap-shell[hidden] { display: none; }
  .cap-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    cursor: grab;
    user-select: none;
    touch-action: none;
  }
  .cap-head.is-dragging { cursor: grabbing; }
  .cap-title { display: flex; align-items: center; gap: 7px; min-width: 0; font-size: 14px; font-weight: 600; letter-spacing: 0.01em; }
  .cap-dot { width: 8px; height: 8px; flex: 0 0 8px; border-radius: 4px; background: #bdbdbd; }
  .cap-dot.is-running { background: #188038; }
  .cap-dot.is-warn { background: #b26a00; }
  .cap-dot.is-error { background: #b42318; }
  .cap-head-actions { display: flex; align-items: center; gap: 2px; }
  .cap-link {
    appearance: none;
    border: 0;
    outline: none;
    background: transparent;
    color: #555555;
    font: inherit;
    font-size: 12px;
    padding: 4px 7px;
    border-radius: 6px;
    cursor: pointer;
  }
  .cap-link:hover { background: #f2f2f2; color: #111111; }
  .cap-link:active { background: #e8e8e8; }
  .cap-view { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
  .cap-view[hidden] { display: none; }
  .cap-settings-view { gap: 9px; }
  .cap-status-row { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
  .cap-status { font-size: 15px; font-weight: 600; white-space: nowrap; }
  .cap-task { color: #777777; font-size: 12px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .cap-detail { color: #555555; font-size: 12px; min-height: 17px; overflow-wrap: anywhere; }
  .cap-btn {
    appearance: none;
    width: 100%;
    height: 36px;
    border: 1px solid #d9d9d9;
    outline: none;
    border-radius: 6px;
    background: #ffffff;
    color: var(--cap-accent);
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
  }
  .cap-btn:hover { background: #f5f5f5; border-color: #c8c8c8; }
  .cap-btn:active { background: #ececec; }
  .cap-btn:disabled { background: #ffffff; color: #999999; border-color: #eeeeee; cursor: default; }
  .cap-btn.is-stop { background: #b42318; color: #ffffff; border-color: #b42318; }
  .cap-btn.is-stop:hover { background: #8f1c13; border-color: #8f1c13; }
  .cap-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 10px; }
  .cap-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .cap-field > span, .cap-label { color: #555555; font-size: 11px; }
  .cap-input, .cap-select {
    appearance: auto;
    width: 100%;
    height: 30px;
    border: 1px solid #d9d9d9;
    border-radius: 6px;
    background: #ffffff;
    color: #111111;
    font: inherit;
    font-size: 12px;
    padding: 0 8px;
    outline: none;
  }
  .cap-input:focus, .cap-select:focus { border-color: var(--cap-accent); }
  .cap-input:disabled { background: #f5f5f5; color: #999999; }
  .cap-checks { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .cap-check { display: flex; align-items: center; gap: 6px; color: #333333; font-size: 12px; min-height: 24px; cursor: pointer; }
  .cap-check input { margin: 0; accent-color: var(--cap-accent); }
  .cap-settings-title { color: #333333; font-size: 12px; font-weight: 600; }
  .cap-settings-title:not(:first-child) { margin-top: 5px; }
  .cap-help { color: #777777; font-size: 11px; line-height: 1.5; }
  .cap-log {
    height: 108px;
    overflow-y: auto;
    padding: 7px 8px;
    border: 1px solid #e5e5e5;
    border-radius: 6px;
    background: #ffffff;
    color: #333333;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", "Cascadia Mono", "Microsoft YaHei UI", monospace;
    font-size: 11px;
    line-height: 1.55;
  }
  .cap-log[hidden] { display: none; }
  .cap-log-line { display: flex; gap: 6px; align-items: flex-start; }
  .cap-log-time { color: #777777; flex: 0 0 auto; }
  .cap-log-msg { overflow-wrap: anywhere; }
  .cap-log-line.is-warn .cap-log-msg { color: #9a6700; }
  .cap-log-line.is-error .cap-log-msg { color: #b42318; }
  .cap-empty { color: #777777; }
  .cap-restore {
    appearance: none;
    width: 44px;
    height: 44px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: 0;
    outline: none;
    border-radius: 8px;
    background: var(--cap-accent);
    cursor: grab;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    box-shadow: 0 3px 12px rgba(0, 0, 0, 0.16);
  }
  .cap-restore:hover { background: var(--cap-accent-hover); }
  .cap-restore:active { background: var(--cap-accent-active); }
  .cap-restore.is-dragging { cursor: grabbing; }
  .cap-restore[hidden] { display: none; }
  .cap-restore-img {
    width: 22px;
    height: 22px;
    display: block;
    pointer-events: none;
    filter: brightness(0) invert(1);
  }
  @media (max-width: 420px) {
    .cap-shell { width: calc(100vw - 24px); }
  }
`;

function createElement(doc, tag, className, text) {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text != null) el.textContent = text;
  return el;
}

function option(doc, value, label) {
  const el = doc.createElement('option');
  el.value = value;
  el.textContent = label;
  return el;
}

function timestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function createPanel({ config, onStart = () => false, onStop = () => {}, onConfigChange = () => {}, doc = document } = {}) {
  const win = doc.defaultView || (typeof window !== 'undefined' ? window : null);
  const host = doc.createElement('div');
  host.id = PANEL_ID;
  host.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483000;';
  const shadow = typeof host.attachShadow === 'function' ? host.attachShadow({ mode: 'open' }) : host;

  const style = doc.createElement('style');
  style.textContent = STYLES;
  shadow.appendChild(style);

  const shell = createElement(doc, 'div', 'cap-shell');
  shell.setAttribute('role', 'region');
  shell.setAttribute('aria-label', 'Courselerator');
  shadow.appendChild(shell);

  const head = createElement(doc, 'div', 'cap-head');
  const title = createElement(doc, 'div', 'cap-title');
  const dot = createElement(doc, 'span', 'cap-dot');
  const titleLabel = createElement(doc, 'span', '', 'Courselerator');
  title.append(dot, titleLabel);
  const headActions = createElement(doc, 'div', 'cap-head-actions');
  const settingsToggle = createElement(doc, 'button', 'cap-link', '设置');
  settingsToggle.type = 'button';
  settingsToggle.setAttribute('aria-expanded', 'false');
  settingsToggle.setAttribute('aria-controls', 'cap-settings');
  const minimize = createElement(doc, 'button', 'cap-link', '收起');
  minimize.type = 'button';
  headActions.append(settingsToggle, minimize);
  head.append(title, headActions);
  shell.appendChild(head);

  const mainView = createElement(doc, 'div', 'cap-view cap-main-view');
  mainView.id = 'cap-main';
  shell.appendChild(mainView);

  const statusRow = createElement(doc, 'div', 'cap-status-row');
  const statusText = createElement(doc, 'span', 'cap-status', '待机');
  const taskText = createElement(doc, 'span', 'cap-task', '');
  statusRow.append(statusText, taskText);
  mainView.appendChild(statusRow);

  const detail = createElement(doc, 'div', 'cap-detail', '打开课程学习页面后开始。');
  mainView.appendChild(detail);

  const startButton = createElement(doc, 'button', 'cap-btn', '开始自动刷课');
  startButton.type = 'button';
  mainView.appendChild(startButton);

  const logBox = createElement(doc, 'div', 'cap-log');
  logBox.setAttribute('aria-label', '运行记录');
  const emptyLog = createElement(doc, 'div', 'cap-empty', '暂无运行记录');
  logBox.appendChild(emptyLog);
  mainView.appendChild(logBox);

  const settingsView = createElement(doc, 'div', 'cap-view cap-settings-view');
  settingsView.id = 'cap-settings';
  settingsView.hidden = true;
  shell.appendChild(settingsView);

  settingsView.appendChild(createElement(doc, 'div', 'cap-settings-title', '播放'));
  const speedField = createElement(doc, 'label', 'cap-field');
  speedField.appendChild(createElement(doc, 'span', '', '播放倍速'));
  const speedSelect = createElement(doc, 'select', 'cap-select');
  for (const value of SPEED_OPTIONS) speedSelect.appendChild(option(doc, String(value), `${value}x`));
  speedField.appendChild(speedSelect);
  settingsView.appendChild(speedField);

  const mutedCheck = createCheck(doc, '静音播放');
  settingsView.appendChild(mutedCheck.label);

  settingsView.appendChild(createElement(doc, 'div', 'cap-settings-title', '弹题'));
  const quizCheck = createCheck(doc, '自动处理弹题');
  settingsView.appendChild(quizCheck.label);

  const strategyField = createElement(doc, 'label', 'cap-field');
  strategyField.appendChild(createElement(doc, 'span', '', '作答方式'));
  const strategySelect = createElement(doc, 'select', 'cap-select');
  strategySelect.append(
    option(doc, 'smart', 'AI 优先，未配置时按顺序尝试'),
    option(doc, 'ai', '只用 AI 作答'),
    option(doc, 'sequence', '按顺序尝试')
  );
  strategyField.appendChild(strategySelect);
  settingsView.appendChild(strategyField);

  const attemptsField = createElement(doc, 'label', 'cap-field');
  attemptsField.appendChild(createElement(doc, 'span', '', '每道弹题尝试次数'));
  const attemptsInput = createElement(doc, 'input', 'cap-input');
  attemptsInput.type = 'number';
  attemptsInput.min = '1';
  attemptsInput.max = '15';
  attemptsField.appendChild(attemptsInput);
  settingsView.appendChild(attemptsField);

  settingsView.appendChild(createElement(doc, 'div', 'cap-settings-title', 'AI 接口'));
  const endpointField = createElement(doc, 'label', 'cap-field');
  endpointField.appendChild(createElement(doc, 'span', '', '接口地址'));
  const endpointInput = createElement(doc, 'input', 'cap-input');
  endpointInput.type = 'url';
  endpointInput.placeholder = 'https://api.example.com/v1';
  endpointField.appendChild(endpointInput);
  settingsView.appendChild(endpointField);

  const aiGrid = createElement(doc, 'div', 'cap-grid');
  const modelField = createElement(doc, 'label', 'cap-field');
  modelField.appendChild(createElement(doc, 'span', '', '模型'));
  const modelInput = createElement(doc, 'input', 'cap-input');
  modelInput.type = 'text';
  modelInput.placeholder = '模型名称';
  modelField.appendChild(modelInput);
  aiGrid.appendChild(modelField);
  const keyField = createElement(doc, 'label', 'cap-field');
  keyField.appendChild(createElement(doc, 'span', '', 'API Key'));
  const keyInput = createElement(doc, 'input', 'cap-input');
  keyInput.type = 'password';
  keyInput.placeholder = '仅保存在本机';
  keyField.appendChild(keyInput);
  aiGrid.appendChild(keyField);
  settingsView.appendChild(aiGrid);
  settingsView.appendChild(createElement(doc, 'div', 'cap-help', '接口需兼容 OpenAI Chat Completions。'));

  settingsView.appendChild(createElement(doc, 'div', 'cap-settings-title', '运行'));
  const limitCheck = createCheck(doc, '启用连续刷课时长限制');
  limitCheck.input.id = 'cap-limit-enabled';
  settingsView.appendChild(limitCheck.label);

  const limitField = createElement(doc, 'label', 'cap-field');
  limitField.appendChild(createElement(doc, 'span', '', '连续刷课时长上限（分钟）'));
  const limitInput = createElement(doc, 'input', 'cap-input');
  limitInput.id = 'cap-limit-minutes';
  limitInput.type = 'number';
  limitInput.min = '1';
  limitInput.max = '1440';
  limitInput.step = '1';
  limitField.appendChild(limitInput);
  settingsView.appendChild(limitField);
  settingsView.appendChild(createElement(doc, 'div', 'cap-help', '达到时长上限后，会先完成当前任务点再停止自动刷课。'));

  settingsView.appendChild(createElement(doc, 'div', 'cap-settings-title', '面板'));
  const accentField = createElement(doc, 'label', 'cap-field');
  accentField.appendChild(createElement(doc, 'span', '', '强调色'));
  const accentSelect = createElement(doc, 'select', 'cap-select');
  accentSelect.id = 'cap-accent';
  for (const accent of ACCENT_OPTIONS) accentSelect.appendChild(option(doc, accent.value, accent.label));
  accentField.appendChild(accentSelect);
  settingsView.appendChild(accentField);

  const hideLogCheck = createCheck(doc, '隐藏日志');
  settingsView.appendChild(hideLogCheck.label);

  const restore = createElement(doc, 'button', 'cap-restore');
  restore.type = 'button';
  restore.setAttribute('aria-label', '展开面板');
  const restoreIcon = createElement(doc, 'img', 'cap-restore-img');
  restoreIcon.src = RESTORE_ICON_URL;
  restoreIcon.alt = '';
  restoreIcon.draggable = false;
  restore.appendChild(restoreIcon);
  restore.hidden = true;
  shadow.appendChild(restore);

  let current = sanitizeConfig(JSON.parse(JSON.stringify(config || {})));
  let running = false;
  let settingsOpen = false;
  let minimized = false;
  let logCount = 0;
  let customPosition = false;
  let suppressRestoreClick = false;
  const positions = { main: null, settings: null, icon: null };

  function createCheck(scopeDoc, labelText) {
    const label = createElement(scopeDoc, 'label', 'cap-check');
    const input = createElement(scopeDoc, 'input');
    input.type = 'checkbox';
    label.append(input, createElement(scopeDoc, 'span', '', labelText));
    return { label, input };
  }

  function applyAccent(value) {
    const accent = resolveAccent(value);
    host.style.setProperty('--cap-accent', accent.base);
    host.style.setProperty('--cap-accent-hover', accent.hover);
    host.style.setProperty('--cap-accent-active', accent.active);
  }

  function applyConfigToControls() {
    const speedValue = String(current.playback.speed);
    if (!Array.from(speedSelect.options).some((item) => item.value === speedValue)) {
      speedSelect.appendChild(option(doc, speedValue, `${speedValue}x`));
    }
    speedSelect.value = speedValue;
    mutedCheck.input.checked = !!current.playback.muted;
    quizCheck.input.checked = !!current.quiz.enabled;
    limitCheck.input.checked = !!current.limit.enabled;
    limitInput.value = String(current.limit.minutes);
    limitInput.disabled = !current.limit.enabled;
    hideLogCheck.input.checked = !!current.ui.hideLog;
    logBox.hidden = !!current.ui.hideLog;
    accentSelect.value = current.ui.accent;
    applyAccent(current.ui.accent);
    strategySelect.value = current.quiz.strategy;
    attemptsInput.value = String(current.quiz.maxAttempts);
    endpointInput.value = current.ai.endpoint || '';
    modelInput.value = current.ai.model || '';
    keyInput.value = current.ai.apiKey || '';
  }

  function readConfigFromControls() {
    current = sanitizeConfig({
      playback: {
        speed: speedSelect.value,
        muted: mutedCheck.input.checked
      },
      quiz: {
        enabled: quizCheck.input.checked,
        strategy: strategySelect.value,
        maxAttempts: attemptsInput.value
      },
      ai: {
        endpoint: endpointInput.value,
        model: modelInput.value,
        apiKey: keyInput.value
      },
      limit: {
        enabled: limitCheck.input.checked,
        minutes: limitInput.value
      },
      ui: {
        hideLog: hideLogCheck.input.checked,
        accent: accentSelect.value
      }
    });
    return JSON.parse(JSON.stringify(current));
  }

  function emitConfig() {
    const next = readConfigFromControls();
    applyConfigToControls();
    onConfigChange(next);
  }

  function setRunning(next) {
    running = !!next;
    startButton.textContent = running ? '停止自动刷课' : '开始自动刷课';
    startButton.classList.toggle('is-stop', running);
    startButton.setAttribute('aria-pressed', running ? 'true' : 'false');
    if (running) {
      setStatus({ phase: 'scanning', task: '', detail: '准备开始' });
    } else if (statusText.textContent !== '已完成' && statusText.textContent !== '需手动处理' && statusText.textContent !== '运行出错') {
      setStatus({ phase: 'idle', task: '', detail: '已停止' });
    }
  }

  function setStatus(value = {}) {
    const phase = value.phase || 'idle';
    statusText.textContent = PHASE_LABELS[phase] || '处理中';
    taskText.textContent = value.task || '';
    detail.textContent = value.detail || '';
    dot.className = 'cap-dot';
    if (phase === 'playing' || phase === 'quiz' || phase === 'scanning') {
      dot.classList.add('is-running');
    } else if (phase === 'blocked') {
      dot.classList.add('is-warn');
    } else if (phase === 'error') {
      dot.classList.add('is-error');
    }
  }

  function addLog(message, level = 'info') {
    if (message == null || message === '') return;
    if (emptyLog.parentNode === logBox) emptyLog.remove();
    const line = createElement(doc, 'div', 'cap-log-line');
    if (level === 'warn' || level === 'error') line.classList.add(`is-${level}`);
    line.append(
      createElement(doc, 'span', 'cap-log-time', timestamp()),
      createElement(doc, 'span', 'cap-log-msg', String(message))
    );
    logBox.appendChild(line);
    logCount++;
    while (logCount > MAX_LOGS && logBox.firstElementChild) {
      logBox.firstElementChild.remove();
      logCount--;
    }
    logBox.scrollTop = logBox.scrollHeight;
  }

  function clampPosition(left, top, width, height) {
    if (!win) return { left, top };
    const viewportWidth = Number(win.innerWidth) || 0;
    const viewportHeight = Number(win.innerHeight) || 0;
    if (!viewportWidth || !viewportHeight) return { left, top };
    const maxLeft = Math.max(DRAG_MARGIN, viewportWidth - width - DRAG_MARGIN);
    const maxTop = Math.max(DRAG_MARGIN, viewportHeight - height - DRAG_MARGIN);
    return {
      left: Math.min(Math.max(left, DRAG_MARGIN), maxLeft),
      top: Math.min(Math.max(top, DRAG_MARGIN), maxTop)
    };
  }

  function getMode() {
    if (minimized) return 'icon';
    return settingsOpen ? 'settings' : 'main';
  }

  function getHostRect() {
    const rect = host.getBoundingClientRect();
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width || host.offsetWidth || 0,
      height: rect.height || host.offsetHeight || 0
    };
  }

  function placeHost(position) {
    customPosition = true;
    host.style.right = 'auto';
    host.style.bottom = 'auto';
    host.style.left = `${position.left}px`;
    host.style.top = `${position.top}px`;
  }

  function clampCurrentPosition() {
    if (!customPosition || !win) return;
    const rect = getHostRect();
    const position = clampPosition(rect.left, rect.top, rect.width, rect.height);
    positions[getMode()] = position;
    placeHost(position);
  }

  function transition(change) {
    const previousMode = getMode();
    const previousRect = customPosition ? getHostRect() : null;
    if (previousRect) {
      positions[previousMode] = { left: previousRect.left, top: previousRect.top };
    }
    change();
    if (!customPosition) return;
    const mode = getMode();
    const rect = getHostRect();
    const start = positions[mode] || previousRect || { left: rect.left, top: rect.top };
    const position = clampPosition(start.left, start.top, rect.width, rect.height);
    positions[mode] = position;
    placeHost(position);
  }

  function startDrag(event, handle, { allowButton = false, suppressClick = false } = {}) {
    if (!win) return;
    if (event.button != null && event.button !== 0) return;
    const target = event.target;
    if (!allowButton && target && typeof target.closest === 'function' && target.closest('button, input, select, textarea, a, label')) return;
    const originX = Number(event.clientX);
    const originY = Number(event.clientY);
    if (!Number.isFinite(originX) || !Number.isFinite(originY)) return;
    const rect = host.getBoundingClientRect();
    const width = rect.width || host.offsetWidth || 0;
    const height = rect.height || host.offsetHeight || 0;
    const mode = getMode();
    const pointerId = event.pointerId;
    let moved = false;
    const capture = () => {
      if (pointerId == null || typeof handle.setPointerCapture !== 'function') return;
      try {
        handle.setPointerCapture(pointerId);
      } catch {
        // Synthetic pointer events may not support pointer capture.
      }
    };
    const release = () => {
      if (pointerId == null || typeof handle.releasePointerCapture !== 'function') return;
      try {
        handle.releasePointerCapture(pointerId);
      } catch {
        // The browser may have released the capture already.
      }
    };

    const onMove = (moveEvent) => {
      const dx = Number(moveEvent.clientX) - originX;
      const dy = Number(moveEvent.clientY) - originY;
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
      if (!moved) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
        moved = true;
        for (const key of Object.keys(positions)) {
          if (key !== mode) positions[key] = null;
        }
        handle.classList.add('is-dragging');
        host.style.right = 'auto';
        host.style.bottom = 'auto';
        host.style.left = `${rect.left}px`;
        host.style.top = `${rect.top}px`;
        host.style.willChange = 'transform';
      }
      const position = clampPosition(rect.left + dx, rect.top + dy, width, height);
      positions[mode] = position;
      host.style.transform = `translate3d(${position.left - rect.left}px, ${position.top - rect.top}px, 0)`;
    };

    const cleanup = () => {
      win.removeEventListener('pointermove', onMove);
      win.removeEventListener('pointerup', cleanup);
      win.removeEventListener('pointercancel', cleanup);
      handle.classList.remove('is-dragging');
      release();
      if (moved) {
        host.style.transform = '';
        host.style.willChange = '';
        placeHost(positions[mode] || { left: rect.left, top: rect.top });
      }
      if (moved && suppressClick) {
        suppressRestoreClick = true;
        setTimeout(() => {
          suppressRestoreClick = false;
        }, 0);
      }
    };

    capture();
    win.addEventListener('pointermove', onMove);
    win.addEventListener('pointerup', cleanup);
    win.addEventListener('pointercancel', cleanup);
    if (!suppressClick) event.preventDefault();
  }

  function setSettingsOpen(next) {
    transition(() => {
      settingsOpen = !!next;
      settingsToggle.textContent = settingsOpen ? '返回' : '设置';
      settingsToggle.setAttribute('aria-expanded', settingsOpen ? 'true' : 'false');
      titleLabel.textContent = settingsOpen ? '设置' : 'Courselerator';
      mainView.hidden = settingsOpen;
      settingsView.hidden = !settingsOpen;
      shell.scrollTop = 0;
    });
  }

  function setMinimized(next) {
    transition(() => {
      minimized = !!next;
      shell.hidden = minimized;
      restore.hidden = !minimized;
    });
  }

  startButton.addEventListener('click', () => {
    if (running) {
      onStop();
      setRunning(false);
      return;
    }
    const next = readConfigFromControls();
    applyConfigToControls();
    if (next.quiz.enabled && next.quiz.strategy === 'ai' && !aiReady(next)) {
      addLog('已选择“只用 AI 作答”，请先填写 AI 接口地址和模型。', 'warn');
      return;
    }
    onConfigChange(next);
    const started = onStart(next);
    if (started) setRunning(true);
  });

  settingsToggle.addEventListener('click', () => setSettingsOpen(!settingsOpen));
  minimize.addEventListener('click', () => setMinimized(true));
  restore.addEventListener('click', (event) => {
    if (suppressRestoreClick) {
      suppressRestoreClick = false;
      event.preventDefault();
      return;
    }
    setMinimized(false);
  });
  head.addEventListener('pointerdown', (event) => startDrag(event, head));
  restore.addEventListener('pointerdown', (event) => startDrag(event, restore, { allowButton: true, suppressClick: true }));

  speedSelect.addEventListener('change', emitConfig);
  mutedCheck.input.addEventListener('change', emitConfig);
  quizCheck.input.addEventListener('change', emitConfig);
  limitCheck.input.addEventListener('change', emitConfig);
  limitInput.addEventListener('change', emitConfig);
  accentSelect.addEventListener('change', emitConfig);
  hideLogCheck.input.addEventListener('change', emitConfig);
  strategySelect.addEventListener('change', emitConfig);
  attemptsInput.addEventListener('change', emitConfig);
  endpointInput.addEventListener('change', emitConfig);
  modelInput.addEventListener('change', emitConfig);
  keyInput.addEventListener('change', emitConfig);

  const onWindowResize = () => {
    if (customPosition) clampCurrentPosition();
  };
  if (win) win.addEventListener('resize', onWindowResize);

  applyConfigToControls();
  setStatus({ phase: 'idle', task: '', detail: '打开课程学习页面后开始。' });
  setSettingsOpen(false);
  setMinimized(false);

  return {
    host,
    setRunning,
    setStatus,
    addLog,
    getConfig: () => JSON.parse(JSON.stringify(current)),
    destroy() {
      if (win) win.removeEventListener('resize', onWindowResize);
      host.remove();
    }
  };
}
