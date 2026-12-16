export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function normalizeText(value) {
  return String(value == null ? '' : value)
    .replace(/\u00a0/g, ' ')
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isVisible(el) {
  if (!el || el.isConnected === false) return false;
  const win = el.ownerDocument && el.ownerDocument.defaultView;
  let style;
  try {
    style = win && win.getComputedStyle ? win.getComputedStyle(el) : null;
  } catch {
    style = null;
  }
  if (style) {
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    if (style.opacity !== '' && Number(style.opacity) === 0) return false;
  }
  try {
    const rect = el.getBoundingClientRect();
    if (rect && rect.width <= 1 && rect.height <= 1) return false;
  } catch {
    /* jsdom and detached frames may not implement layout; fall back to style checks */
  }
  return true;
}

export async function waitFor(fn, { timeout = 10000, interval = 200, shouldStop = null } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (shouldStop && shouldStop()) return null;
    let value;
    try {
      value = fn();
    } catch {
      value = null;
    }
    if (value) return value;
    await sleep(interval);
  }
  return null;
}

export function oneLine(value) {
  return normalizeText(value);
}

export function splitArgs(argText) {
  const source = String(argText || '');
  const args = [];
  let current = '';
  let quote = '';
  let escaped = false;
  let depth = 0;
  for (const ch of source) {
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      current += ch;
      escaped = true;
      continue;
    }
    if (quote) {
      current += ch;
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      depth++;
      current += ch;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
      current += ch;
      continue;
    }
    if (ch === ',' && depth === 0) {
      args.push(convertArgument(current.trim()));
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim() || args.length) args.push(convertArgument(current.trim()));
  return args;
}

function convertArgument(token) {
  if (!token) return '';
  if ((token.startsWith("'") && token.endsWith("'")) || (token.startsWith('"') && token.endsWith('"'))) {
    const body = token.slice(1, -1);
    return body
      .replace(/\\'/g, "'")
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
  if (/^-?\d+(?:\.\d+)?$/.test(token)) return Number(token);
  if (token === 'true') return true;
  if (token === 'false') return false;
  if (token === 'null') return null;
  if (token === 'undefined') return undefined;
  return token;
}

export function parseInlineCall(onclick) {
  const source = String(onclick || '').trim();
  const match = source.match(/^\s*([A-Za-z_$][\w$]*)\s*\(([\s\S]*)\)\s*;?\s*$/);
  if (!match) return null;
  return { name: match[1], args: splitArgs(match[2]) };
}

export function triggerInlineEvent(el, pageWindow) {
  const call = parseInlineCall(el && el.getAttribute && el.getAttribute('onclick'));
  if (call && pageWindow) {
    try {
      const fn = pageWindow[call.name];
      if (typeof fn === 'function') {
        fn.apply(pageWindow, call.args);
        return true;
      }
    } catch {
      /* fall through to a normal click */
    }
  }
  if (el && typeof el.click === 'function') {
    el.click();
    return true;
  }
  return false;
}

export function parseDataJson(raw) {
  if (!raw) return {};
  let text = String(raw).trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    /* some module attributes are HTML-escaped */
  }
  const decoded = text
    .replace(/&quot;/g, '"')
    .replace(/&#34;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
  try {
    return JSON.parse(decoded);
  } catch {
    return {};
  }
}

export function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(r).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
}
