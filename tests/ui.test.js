import test from 'node:test';
import assert from 'node:assert/strict';
import { createPanel } from '../src/ui.js';
import { sanitizeConfig } from '../src/store.js';
import { createDom } from './helpers.js';

function mountPanel(options = {}) {
  const { window, document } = createDom();
  if (options.innerWidth !== undefined) {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: options.innerWidth });
  }
  if (options.innerHeight !== undefined) {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: options.innerHeight });
  }
  const config = sanitizeConfig(options.config || null);
  const events = { start: [], stop: 0, config: [] };
  const panel = createPanel({
    config,
    doc: document,
    onStart: (next) => {
      events.start.push(next);
      return options.startResult !== undefined ? options.startResult : true;
    },
    onStop: () => {
      events.stop++;
    },
    onConfigChange: (next) => {
      events.config.push(next);
    }
  });
  document.body.appendChild(panel.host);
  return { window, document, panel, shadow: panel.host.shadowRoot, events };
}

function findCheck(shadow, labelText) {
  const label = Array.from(shadow.querySelectorAll('.cap-check')).find((node) => node.textContent.trim() === labelText);
  assert.ok(label, `missing checkbox: ${labelText}`);
  return label.querySelector('input');
}

function pointer(window, target, type, clientX, clientY) {
  target.dispatchEvent(
    new window.MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX,
      clientY
    })
  );
}

function mockHostRect(host, initial) {
  Object.defineProperty(host, 'getBoundingClientRect', {
    configurable: true,
    value() {
      const left = host.style.left === '' ? initial.left : Number.parseFloat(host.style.left);
      const top = host.style.top === '' ? initial.top : Number.parseFloat(host.style.top);
      const width = typeof initial.width === 'function' ? initial.width() : initial.width;
      const height = typeof initial.height === 'function' ? initial.height() : initial.height;
      return {
        x: left,
        y: top,
        left,
        top,
        width,
        height,
        right: left + width,
        bottom: top + height,
        toJSON() {
          return this;
        }
      };
    }
  });
}

test('panel styles and text match the requested visual constraints', () => {
  const { shadow } = mountPanel();
  const css = shadow.querySelector('style').textContent;
  assert.doesNotMatch(css, /gradient/i);
  assert.match(css, /\.cap-shell\s*\{[^}]*background:\s*#ffffff/s);
  assert.match(css, /\.cap-btn\s*\{[^}]*border:\s*1px solid #d9d9d9/s);
  assert.match(css, /\.cap-shell\[hidden\]\s*\{\s*display:\s*none;\s*\}/);
  assert.match(css, /\.cap-restore\[hidden\]\s*\{\s*display:\s*none;\s*\}/);
  const radii = Array.from(css.matchAll(/border-radius:\s*(\d+(?:\.\d+)?)px/g)).map((match) => Number(match[1]));
  assert.ok(radii.length > 0);
  assert.ok(radii.every((radius) => radius <= 8));
  assert.match(css, /font-family:\s*ui-monospace[^;]*monospace/);
  assert.doesNotMatch(css, /SimSun|NSimSun|宋体/);
  assert.match(css, /--cap-accent:\s*#2563eb/);
  assert.match(css, /\.cap-dot\.is-running\s*\{\s*background:\s*#188038;\s*\}/);
  assert.match(css, /\.cap-link:hover\s*\{\s*background:\s*#f2f2f2;\s*color:\s*#111111;\s*\}/);
  const startButtonRule = css.match(/\.cap-btn\s*\{([\s\S]*?)\}/)[1];
  assert.match(startButtonRule, /background:\s*#ffffff/);
  assert.match(startButtonRule, /border:\s*1px solid #d9d9d9/);
  assert.match(startButtonRule, /color:\s*var\(--cap-accent\)/);
  assert.match(css, /\.cap-btn\.is-stop\s*\{[^}]*background:\s*#b42318/s);
  assert.match(css, /\.cap-check input\s*\{[^}]*accent-color:\s*var\(--cap-accent\)/s);
  assert.match(css, /\.cap-restore\s*\{[^}]*background:\s*var\(--cap-accent\)/s);
  assert.match(css, /\.cap-restore-img\s*\{[^}]*filter:\s*brightness\(0\)\s+invert\(1\)/s);

  const logRule = css.match(/\.cap-log\s*\{([\s\S]*?)\}/)[1];
  assert.match(logRule, /background:\s*#ffffff/);
  assert.match(logRule, /color:\s*#333333/);

  assert.equal(shadow.querySelector('.cap-title').textContent, 'Courselerator');
  assert.equal(shadow.textContent.includes('当前适配'), false);
  assert.equal(shadow.textContent.includes('答对后自动继续'), false);
  assert.equal(shadow.textContent.includes('地址可以只填到'), false);
  assert.equal(shadow.textContent.includes('达到时长上限后，会先完成当前任务点再停止自动刷课。'), true);
  assert.equal(shadow.textContent.includes('达到时长后，会等当前播放的视频或音频任务完成再停止。'), false);
});

test('minimized mode uses a Google Material icon without floating text', () => {
  const { shadow } = mountPanel();
  const restore = shadow.querySelector('.cap-restore');
  assert.equal(restore.textContent.trim(), '');
  assert.equal(restore.querySelector('svg'), null);
  const icon = restore.querySelector('img');
  assert.ok(icon);
  assert.match(icon.getAttribute('src'), /^data:image\/svg\+xml/);
  assert.ok(
    decodeURIComponent(icon.getAttribute('src')).includes('M565-220l84-84-11-56')
  );
});

test('start button toggles running state and invokes callbacks', () => {
  const { shadow, events } = mountPanel();
  const button = shadow.querySelector('.cap-btn');
  assert.equal(button.textContent, '开始自动刷课');
  button.click();
  assert.equal(button.textContent, '停止自动刷课');
  assert.equal(events.start.length, 1);
  assert.equal(events.start[0].playback.speed, 1.5);
  button.click();
  assert.equal(button.textContent, '开始自动刷课');
  assert.equal(events.stop, 1);
});

test('AI-only mode refuses to start without an endpoint and model', () => {
  const { shadow, events } = mountPanel({
    config: { quiz: { strategy: 'ai' }, ai: { endpoint: '', model: '' } }
  });
  shadow.querySelector('.cap-btn').click();
  assert.equal(events.start.length, 0);
  const messages = Array.from(shadow.querySelectorAll('.cap-log-msg')).map((node) => node.textContent);
  assert.ok(messages.some((text) => text.includes('请先填写 AI 接口地址和模型')));
});

test('playback controls live in settings and speed is capped at 2x', () => {
  const { shadow, events, panel } = mountPanel();
  const main = shadow.querySelector('#cap-main');
  const settings = shadow.querySelector('#cap-settings');
  assert.equal(settings.hidden, true);
  assert.equal(main.hidden, false);
  assert.equal(main.querySelectorAll('select, input').length, 0);

  const speedSelect = settings.querySelectorAll('.cap-select')[0];
  const speeds = Array.from(speedSelect.options).map((item) => Number(item.value));
  assert.ok(speeds.includes(2));
  assert.ok(speeds.every((speed) => speed <= 2));
  speedSelect.value = '2';
  speedSelect.dispatchEvent(new shadow.ownerDocument.defaultView.Event('change', { bubbles: true }));
  assert.equal(events.config.length, 1);
  assert.equal(events.config[0].playback.speed, 2);
  assert.equal(panel.getConfig().playback.speed, 2);

  assert.ok(findCheck(shadow, '静音播放'));
  assert.ok(findCheck(shadow, '自动处理弹题'));
  assert.ok(findCheck(shadow, '隐藏日志'));
});

test('settings opens as a separate view and minimize/restore works', () => {
  const { shadow } = mountPanel();
  const links = shadow.querySelectorAll('.cap-link');
  const main = shadow.querySelector('#cap-main');
  const settings = shadow.querySelector('#cap-settings');
  const shell = shadow.querySelector('.cap-shell');
  const restore = shadow.querySelector('.cap-restore');

  links[0].click();
  assert.equal(settings.hidden, false);
  assert.equal(main.hidden, true);
  assert.equal(shadow.querySelector('.cap-title').textContent, '设置');
  assert.equal(links[0].textContent, '返回');
  links[0].click();
  assert.equal(settings.hidden, true);
  assert.equal(main.hidden, false);
  assert.equal(shadow.querySelector('.cap-title').textContent, 'Courselerator');
  assert.equal(links[0].textContent, '设置');

  links[1].click();
  assert.equal(shell.hidden, true);
  assert.equal(restore.hidden, false);
  restore.click();
  assert.equal(shell.hidden, false);
  assert.equal(restore.hidden, true);
});

test('hiding logs updates the panel and emits config', () => {
  const { shadow, events, panel } = mountPanel();
  const logBox = shadow.querySelector('.cap-log');
  const hideLog = findCheck(shadow, '隐藏日志');
  assert.equal(logBox.hidden, false);
  hideLog.checked = true;
  hideLog.dispatchEvent(new shadow.ownerDocument.defaultView.Event('change', { bubbles: true }));
  assert.equal(logBox.hidden, true);
  assert.equal(panel.getConfig().ui.hideLog, true);
  assert.equal(events.config.at(-1).ui.hideLog, true);
  hideLog.checked = false;
  hideLog.dispatchEvent(new shadow.ownerDocument.defaultView.Event('change', { bubbles: true }));
  assert.equal(logBox.hidden, false);
});

test('settings expose preset accent colors and continuous study limit controls', () => {
  const { shadow, panel, events } = mountPanel();
  const settings = shadow.querySelector('#cap-settings');
  assert.equal(settings.textContent.includes('刷新或切换页面后自动继续'), false);
  assert.ok(settings.textContent.includes('运行'));
  const select = settings.querySelector('#cap-accent');
  assert.ok(select);
  assert.deepEqual(
    Array.from(select.options).map((item) => item.value),
    ['blue', 'red', 'green', 'orange', 'purple', 'black']
  );
  assert.deepEqual(
    Array.from(select.options).map((item) => item.textContent),
    ['蓝色', '红色', '绿色', '橙色', '紫色', '黑色']
  );
  assert.equal(select.value, 'blue');

  select.value = 'red';
  select.dispatchEvent(new select.ownerDocument.defaultView.Event('change', { bubbles: true }));
  assert.equal(events.config.at(-1).ui.accent, 'red');
  assert.equal(panel.getConfig().ui.accent, 'red');
  assert.match(panel.host.getAttribute('style') || '', /--cap-accent:\s*#dc2626/);
  assert.match(panel.host.getAttribute('style') || '', /--cap-accent-hover:\s*#b91c1c/);
  assert.match(panel.host.getAttribute('style') || '', /--cap-accent-active:\s*#991b1b/);

  const limitCheck = findCheck(shadow, '启用连续刷课时长限制');
  const limitInput = settings.querySelector('#cap-limit-minutes');
  assert.equal(limitCheck.checked, true);
  assert.equal(limitInput.value, '120');
  assert.equal(limitInput.min, '1');
  assert.equal(limitInput.max, '1440');
  limitInput.value = '90';
  limitInput.dispatchEvent(new limitInput.ownerDocument.defaultView.Event('change', { bubbles: true }));
  assert.equal(events.config.at(-1).limit.minutes, 90);
  assert.equal(panel.getConfig().limit.minutes, 90);
  limitCheck.checked = false;
  limitCheck.dispatchEvent(new limitCheck.ownerDocument.defaultView.Event('change', { bubbles: true }));
  assert.equal(events.config.at(-1).limit.enabled, false);
  assert.equal(panel.getConfig().limit.enabled, false);
  assert.equal(limitInput.disabled, true);
});

test('panel can be dragged and is kept inside the viewport', () => {
  const { window, shadow, panel } = mountPanel({ innerWidth: 800, innerHeight: 600 });
  const host = panel.host;
  mockHostRect(host, { left: 100, top: 100, width: 200, height: 100 });
  const head = shadow.querySelector('.cap-head');

  pointer(window, head, 'pointerdown', 100, 100);
  pointer(window, window, 'pointermove', 1000, 1000);
  pointer(window, window, 'pointerup', 1000, 1000);
  assert.equal(host.style.right, 'auto');
  assert.equal(host.style.bottom, 'auto');
  assert.equal(host.style.left, '592px');
  assert.equal(host.style.top, '492px');

  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 700 });
  window.dispatchEvent(new window.Event('resize'));
  assert.equal(host.style.left, '492px');
  assert.equal(host.style.top, '492px');
});

test('drag follows the pointer with a transform and commits the final position on release', () => {
  const { window, shadow, panel } = mountPanel({ innerWidth: 800, innerHeight: 600 });
  const host = panel.host;
  const head = shadow.querySelector('.cap-head');
  mockHostRect(host, { left: 100, top: 100, width: 200, height: 100 });

  pointer(window, head, 'pointerdown', 100, 100);
  pointer(window, window, 'pointermove', 1000, 1000);
  assert.equal(host.style.left, '100px');
  assert.equal(host.style.top, '100px');
  assert.equal(host.style.right, 'auto');
  assert.equal(host.style.bottom, 'auto');
  assert.equal(host.style.willChange, 'transform');
  assert.match(host.style.transform, /translate3d\(492px,\s*392px,\s*0(?:px)?\)/);

  pointer(window, window, 'pointerup', 1000, 1000);
  assert.equal(host.style.transform, '');
  assert.equal(host.style.willChange, '');
  assert.equal(host.style.left, '592px');
  assert.equal(host.style.top, '492px');
});

test('minimized icon can be dragged without accidentally restoring', async () => {
  const { window, shadow, panel } = mountPanel({ innerWidth: 800, innerHeight: 600 });
  const host = panel.host;
  const shell = shadow.querySelector('.cap-shell');
  const restore = shadow.querySelector('.cap-restore');
  mockHostRect(host, { left: 100, top: 100, width: 44, height: 44 });

  shadow.querySelectorAll('.cap-link')[1].click();
  assert.equal(shell.hidden, true);
  assert.equal(restore.hidden, false);

  pointer(window, restore, 'pointerdown', 100, 100);
  pointer(window, window, 'pointermove', 900, 900);
  pointer(window, window, 'pointerup', 900, 900);
  assert.equal(host.style.left, '748px');
  assert.equal(host.style.top, '548px');

  restore.click();
  assert.equal(shell.hidden, true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  restore.click();
  assert.equal(shell.hidden, false);
});

test('opening and closing settings preserves a custom window position', () => {
  const { window, shadow, panel } = mountPanel({ innerWidth: 800, innerHeight: 600 });
  const host = panel.host;
  const head = shadow.querySelector('.cap-head');
  const links = shadow.querySelectorAll('.cap-link');
  const settings = shadow.querySelector('#cap-settings');
  const restore = shadow.querySelector('.cap-restore');
  mockHostRect(host, {
    left: 100,
    top: 100,
    width: () => (restore.hidden ? 340 : 44),
    height: () => (restore.hidden ? (settings.hidden ? 200 : 500) : 44)
  });

  pointer(window, head, 'pointerdown', 100, 100);
  pointer(window, window, 'pointermove', 1000, 1000);
  pointer(window, window, 'pointerup', 1000, 1000);
  assert.equal(host.style.left, '452px');
  assert.equal(host.style.top, '392px');

  links[0].click();
  assert.equal(settings.hidden, false);
  assert.equal(host.style.left, '452px');
  assert.equal(host.style.top, '92px');
  links[0].click();
  assert.equal(settings.hidden, true);
  assert.equal(host.style.left, '452px');
  assert.equal(host.style.top, '392px');
});

test('expanding and collapsing a corner icon preserves its position', async () => {
  const { window, shadow, panel } = mountPanel({ innerWidth: 800, innerHeight: 600 });
  const host = panel.host;
  const head = shadow.querySelector('.cap-head');
  const shell = shadow.querySelector('.cap-shell');
  const links = shadow.querySelectorAll('.cap-link');
  const settings = shadow.querySelector('#cap-settings');
  const restore = shadow.querySelector('.cap-restore');
  mockHostRect(host, {
    left: 100,
    top: 100,
    width: () => (restore.hidden ? 340 : 44),
    height: () => (restore.hidden ? (settings.hidden ? 200 : 500) : 44)
  });

  pointer(window, head, 'pointerdown', 100, 100);
  pointer(window, window, 'pointermove', 1000, 1000);
  pointer(window, window, 'pointerup', 1000, 1000);
  links[1].click();
  assert.equal(shell.hidden, true);

  pointer(window, restore, 'pointerdown', 452, 392);
  pointer(window, window, 'pointermove', 900, 900);
  pointer(window, window, 'pointerup', 900, 900);
  assert.equal(host.style.left, '748px');
  assert.equal(host.style.top, '548px');

  await new Promise((resolve) => setTimeout(resolve, 5));
  restore.click();
  assert.equal(shell.hidden, false);
  links[1].click();
  assert.equal(shell.hidden, true);
  assert.equal(host.style.left, '748px');
  assert.equal(host.style.top, '548px');
});

test('panel keeps at most 80 log lines', () => {
  const { panel, shadow } = mountPanel();
  for (let i = 0; i < 90; i++) panel.addLog(`line ${i}`);
  assert.equal(shadow.querySelectorAll('.cap-log-line').length, 80);
});
