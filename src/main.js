import { aiReady } from './ai.js';
import { StudyEngine } from './engine.js';
import { createChaoxingPlatform, isChaoxingStudyPage } from './platform/chaoxing.js';
import { createStore } from './store.js';
import { createPanel } from './ui.js';

const PANEL_ID = 'course-autopilot-root';

function bootPage() {
  if (document.getElementById(PANEL_ID)) return true;
  const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  if (!isChaoxingStudyPage(pageWin)) return false;

  const store = createStore();
  let config = store.loadConfig();
  let panel = null;
  let engine = null;

  const log = (message, level) => {
    if (panel) panel.addLog(message, level);
  };
  const onStatus = (status) => {
    if (panel) panel.setStatus(status);
  };

  const platform = createChaoxingPlatform({
    config,
    win: pageWin,
    log,
    onStatus
  });

  engine = new StudyEngine({
    platform,
    config,
    log,
    onStatus,
    onRunningChange: (running) => {
      store.setRunning(running);
      if (!running) store.setStartedAt(null);
      if (panel) panel.setRunning(running);
    }
  });

  panel = createPanel({
    config,
    doc: pageWin.document,
    onStart: (nextConfig) => {
      config = store.saveConfig(nextConfig);
      engine.setConfig(config);
      if (config.quiz.enabled && config.quiz.strategy === 'ai' && !aiReady(config)) {
        log('已选择“只用 AI 作答”，请先填写 AI 接口地址和模型。', 'warn');
        return false;
      }
      const startedAt = Date.now();
      const started = engine.start({ startedAt });
      if (started) store.setStartedAt(startedAt);
      return started;
    },
    onStop: () => {
      engine.stop();
    },
    onConfigChange: (nextConfig) => {
      config = store.saveConfig(nextConfig);
      engine.setConfig(config);
    }
  });

  (pageWin.document.body || pageWin.document.documentElement).appendChild(panel.host);

  const shouldResume = store.loadRunning();
  if (shouldResume) {
    if (config.quiz.enabled && config.quiz.strategy === 'ai' && !aiReady(config)) {
      panel.addLog('未找到可用的 AI 配置，自动恢复已取消。', 'warn');
      store.setRunning(false);
      store.setStartedAt(null);
    } else {
      const storedStartedAt = store.loadStartedAt();
      const startedAt = storedStartedAt || Date.now();
      const limit = config.limit;
      const limitMinutes = limit && limit.enabled !== false ? Number(limit.minutes) : 0;
      if (Number.isFinite(limitMinutes) && limitMinutes > 0 && Date.now() - startedAt >= limitMinutes * 60000) {
        panel.addLog('已达到连续刷课时长限制，本次自动恢复已取消。', 'warn');
        store.setRunning(false);
        store.setStartedAt(null);
      } else {
        setTimeout(() => {
          if (engine.running || !store.loadRunning()) return;
          const started = engine.start({ startedAt });
          if (started) store.setStartedAt(startedAt);
          else store.setRunning(false);
        }, 500);
      }
    }
  }
  return true;
}

if (!bootPage()) {
  let attempts = 0;
  const timer = setInterval(() => {
    attempts++;
    if (bootPage() || attempts >= 40) clearInterval(timer);
  }, 250);
}
