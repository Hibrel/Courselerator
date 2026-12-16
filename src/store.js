import { clamp } from './util.js';
import { ACCENT_VALUES, DEFAULT_ACCENT } from './theme.js';

export const STORAGE_KEYS = {
  config: 'course-autopilot:config:v1',
  running: 'course-autopilot:running:v1',
  startedAt: 'course-autopilot:started-at:v1'
};

export const DEFAULT_CONFIG = {
  version: 1,
  playback: {
    speed: 1.5,
    muted: true
  },
  quiz: {
    enabled: true,
    strategy: 'smart',
    maxAttempts: 10
  },
  ai: {
    endpoint: '',
    model: '',
    apiKey: ''
  },
  limit: {
    enabled: true,
    minutes: 120
  },
  ui: {
    hideLog: false,
    accent: DEFAULT_ACCENT
  }
};

export function sanitizeConfig(input) {
  const src = input && typeof input === 'object' ? input : {};
  const playback = src.playback && typeof src.playback === 'object' ? src.playback : {};
  const quiz = src.quiz && typeof src.quiz === 'object' ? src.quiz : {};
  const ai = src.ai && typeof src.ai === 'object' ? src.ai : {};
  const limit = src.limit && typeof src.limit === 'object' ? src.limit : {};
  const ui = src.ui && typeof src.ui === 'object' ? src.ui : {};
  const strategy = ['smart', 'ai', 'sequence'].includes(quiz.strategy) ? quiz.strategy : DEFAULT_CONFIG.quiz.strategy;
  const limitMinutes = limit.minutes === '' || limit.minutes == null
    ? DEFAULT_CONFIG.limit.minutes
    : Math.round(clamp(limit.minutes, 1, 1440, DEFAULT_CONFIG.limit.minutes));
  return {
    version: 1,
    playback: {
      speed: clamp(playback.speed, 0.5, 2, DEFAULT_CONFIG.playback.speed),
      muted: playback.muted !== false
    },
    quiz: {
      enabled: quiz.enabled !== false,
      strategy,
      maxAttempts: Math.round(clamp(quiz.maxAttempts, 1, 15, DEFAULT_CONFIG.quiz.maxAttempts))
    },
    ai: {
      endpoint: String(ai.endpoint || '').trim(),
      model: String(ai.model || '').trim(),
      apiKey: String(ai.apiKey || '').trim()
    },
    limit: {
      enabled: limit.enabled !== false,
      minutes: limitMinutes
    },
    ui: {
      hideLog: ui.hideLog === true,
      accent: ACCENT_VALUES.includes(ui.accent) ? ui.accent : DEFAULT_ACCENT
    }
  };
}

function defaultGet(key, fallback) {
  try {
    if (typeof GM_getValue === 'function') return GM_getValue(key, fallback);
    const raw = localStorage.getItem(key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function defaultSet(key, value) {
  try {
    if (typeof GM_setValue === 'function') {
      GM_setValue(key, value);
      return;
    }
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage is best effort */
  }
}

export function createStore(get = defaultGet, set = defaultSet) {
  return {
    loadConfig() {
      try {
        const raw = get(STORAGE_KEYS.config, null);
        return sanitizeConfig(typeof raw === 'string' ? JSON.parse(raw) : raw);
      } catch {
        return sanitizeConfig(null);
      }
    },
    saveConfig(config) {
      const clean = sanitizeConfig(config);
      set(STORAGE_KEYS.config, clean);
      return clean;
    },
    loadRunning() {
      try {
        const raw = get(STORAGE_KEYS.running, false);
        return raw === true || raw === 'true';
      } catch {
        return false;
      }
    },
    setRunning(running) {
      set(STORAGE_KEYS.running, !!running);
    },
    loadStartedAt() {
      try {
        const raw = get(STORAGE_KEYS.startedAt, null);
        const value = Number(raw);
        return Number.isFinite(value) && value > 0 ? value : null;
      } catch {
        return null;
      }
    },
    setStartedAt(value) {
      const timestamp = Number(value);
      set(STORAGE_KEYS.startedAt, Number.isFinite(timestamp) && timestamp > 0 ? timestamp : null);
    }
  };
}
