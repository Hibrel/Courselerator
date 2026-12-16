import { isVisible, normalizeText, oneLine, sleep, waitFor } from './util.js';

export const QUIZ_SELECTORS = {
  boxes: [
    '.ans-videoquiz',
    '#videoquiz',
    '.ans-videoquiz-wrap',
    '.videoquiz-box',
    '.ans-videoquiz-container',
    '.ans-job-video-quiz',
    '.tkTopic'
  ],
  title: ['.tkTopic_title', '.tkTopic-title', '.topic_title', '.ans-videoquiz-title'],
  option: ['.ans-videoquiz-opt', '.ans-videoquiz-options li', '.videoquiz-opt'],
  submit: ['#videoquiz-submit', '.ans-videoquiz-btn', '.videoquiz-submit'],
  right: ['#spanHas', '.spanHas'],
  wrong: ['#spanNot', '#spanNotBack', '.spanNot'],
  continue: ['.ans-videoquiz-continue', '#videoquiz-continue', '.continueStudy', '.continue-learn'],
  close: ['.ans-videoquiz-close', '.close-videoquiz', '.layui-layer-close']
};

const SELECTED_CLASS_TOKENS = new Set(['selected', 'select', 'cur', 'current', 'active', 'checked', 'choose', 'choosed', 'on']);

function firstVisible(scope, selectors) {
  for (const selector of selectors) {
    let list;
    try {
      list = scope.querySelectorAll(selector);
    } catch {
      continue;
    }
    for (const el of list) {
      if (isVisible(el)) return el;
    }
  }
  return null;
}

function firstMatching(scope, selectors) {
  for (const selector of selectors) {
    let el;
    try {
      el = scope.querySelector(selector);
    } catch {
      continue;
    }
    if (el) return el;
  }
  return null;
}

export function findQuizBoxes(docs, { visibleOnly = true } = {}) {
  const boxes = [];
  for (const doc of docs || []) {
    for (const selector of QUIZ_SELECTORS.boxes) {
      let list;
      try {
        list = doc.querySelectorAll(selector);
      } catch {
        continue;
      }
      let found = null;
      for (const el of list) {
        if (!visibleOnly || isVisible(el)) {
          found = el;
          break;
        }
      }
      if (found) {
        if (!boxes.some((box) => box === found || box.contains(found))) boxes.push(found);
        break;
      }
    }
  }
  return boxes;
}

export function stripProgressText(text) {
  return oneLine(String(text || '').replace(/共\s*\d+\s*题[，,、]?\s*已答对\s*\d+\s*题/g, ' '));
}

function findTextButton(scope, texts) {
  if (!scope) return null;
  const nodes = scope.querySelectorAll('a,button,input[type="button"],input[type="submit"],span,div');
  for (const el of nodes) {
    if (!isVisible(el)) continue;
    const value = el.tagName === 'INPUT' ? el.value : el.innerText || el.textContent;
    const text = oneLine(value);
    if (!text || text.length > 12) continue;
    if (texts.some((item) => text === item || text.includes(item))) return el;
  }
  return null;
}

function typeFromText(text, inputs) {
  const t = String(text || '');
  if (/(多选|多项选择|不定项)/.test(t)) return 'multi';
  if (/(判断)/.test(t)) return 'judge';
  if (/(单选|单项选择)/.test(t)) return 'single';
  if (/(填空)/.test(t)) return 'fill';
  if (inputs && inputs.length) {
    if (inputs.some((input) => input.type === 'checkbox')) return 'multi';
    return 'single';
  }
  return 'single';
}

export function answerCombinations(count) {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const n = Math.max(0, Math.min(26, Number(count) || 0));
  const all = [];
  for (let mask = 1; mask < (1 << Math.min(n, 20)); mask++) {
    const set = [];
    for (let i = 0; i < n; i++) {
      if (mask & (1 << i)) set.push(letters[i]);
    }
    all.push(set);
  }
  all.sort((a, b) => a.length - b.length || a.join('').localeCompare(b.join('')));
  return all.filter((set) => set.length >= 2).concat(all.filter((set) => set.length === 1));
}

export function extractQuiz(box) {
  if (!box) return null;
  const titleEl = firstMatching(box, QUIZ_SELECTORS.title);
  let title = titleEl ? stripProgressText(titleEl.innerText || titleEl.textContent) : '';
  if (!title) {
    const text = stripProgressText(box.innerText || box.textContent || '');
    title = text.slice(0, 260);
  }

  const inputs = Array.from(box.querySelectorAll('input[type="radio"], input[type="checkbox"]'));
  const optionEls = [];
  for (const selector of QUIZ_SELECTORS.option) {
    let found;
    try {
      found = box.querySelectorAll(selector);
    } catch {
      continue;
    }
    for (const el of found) {
      if (el.tagName === 'LI') {
        optionEls.push(el);
        continue;
      }
      const lis = Array.from(el.querySelectorAll('li'));
      if (lis.length) optionEls.push(...lis);
      else optionEls.push(el);
    }
    if (optionEls.length) break;
  }
  if (!optionEls.length) {
    optionEls.push(...Array.from(box.querySelectorAll('li')).filter((li) => li.querySelector('input[type="radio"], input[type="checkbox"]')));
  }
  if (!optionEls.length && inputs.length) {
    optionEls.push(...inputs.map((input) => input.closest('label, li') || input.parentElement || input));
  }
  const uniqueOptionEls = optionEls.filter((el, index, arr) => arr.indexOf(el) === index);
  const leafOptionEls = uniqueOptionEls.filter((el) => !uniqueOptionEls.some((other) => other !== el && el.contains(other)));

  const options = [];
  for (const el of leafOptionEls) {
    const input = el.matches('input') ? el : el.querySelector('input[type="radio"], input[type="checkbox"]');
    const rawText = oneLine(el.innerText || el.textContent);
    const value = input ? String(input.getAttribute('value') || '').trim() : '';
    let label = '';
    if (/^[A-Za-z]$/.test(value)) label = value.toUpperCase();
    else if (/^[A-Za-z]{0,6}[A-Za-z]$/.test(value) && /[A-Za-z]$/.test(value)) {
      const tail = value.match(/([A-Za-z])$/);
      if (tail) label = tail[1].toUpperCase();
    }
    const prefix = rawText.match(/^\s*([A-Za-z])\s*[、.．:：)）]\s*/);
    if (prefix) label = prefix[1].toUpperCase();
    if (!label) label = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[options.length] || String(options.length + 1);
    let text = rawText;
    if (prefix) text = rawText.slice(prefix[0].length);
    if (!text) text = label;
    options.push({ label, text: text.trim(), el, input: input || null });
  }

  const type = typeFromText(title + ' ' + oneLine(box.innerText || box.textContent || '').slice(0, 180), inputs);
  let submit = firstVisible(box, QUIZ_SELECTORS.submit);
  if (!submit) submit = findTextButton(box, ['提交', '确定', '回答']);
  const hasSecretFont = !!box.querySelector('.font-cxsecret, [class*="font-cxsecret"]');

  return {
    box,
    title,
    type,
    typeText: type,
    options,
    submit,
    hasSecretFont,
    mark: [title, options.map((option) => option.label + option.text).join('|')].join('||')
  };
}

export function countQuestionGroups(box) {
  if (!box) return 0;
  const inputs = Array.from(box.querySelectorAll('input[type="radio"], input[type="checkbox"]'));
  if (!inputs.length) return 0;
  const names = new Set();
  inputs.forEach((input, index) => names.add(input.name || `__${index}`));
  return names.size;
}

export function optionSelected(option) {
  if (!option) return false;
  if (option.input) return !!option.input.checked;
  const el = option.el;
  if (!el) return false;
  if (el.getAttribute && (el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-selected') === 'true')) return true;
  const tokens = String(el.className || '').split(/\s+/);
  return tokens.some((token) => SELECTED_CLASS_TOKENS.has(token));
}

function clickOption(option, desired) {
  const input = option.input;
  if (input) {
    if (!!input.checked === desired) return;
    if (typeof input.click === 'function') input.click();
    if (!!input.checked === desired) return;
    const label = input.closest('label');
    if (label && typeof label.click === 'function') label.click();
    if (!!input.checked === desired) return;
    const clickable = option.el && option.el !== input ? option.el : null;
    if (clickable && typeof clickable.click === 'function') clickable.click();
    if (!!input.checked !== desired) {
      input.checked = desired;
      const win = input.ownerDocument && input.ownerDocument.defaultView;
      const EventCtor = (win && win.Event) || Event;
      input.dispatchEvent(new EventCtor('input', { bubbles: true }));
      input.dispatchEvent(new EventCtor('change', { bubbles: true }));
    }
    return;
  }
  if (optionSelected(option) === desired) return;
  if (option.el && typeof option.el.click === 'function') option.el.click();
}

export function applyChoices(quiz, labels) {
  const chosen = new Set((labels || []).map((label) => String(label).toUpperCase()));
  for (const option of quiz.options) {
    if (!chosen.has(option.label)) clickOption(option, false);
  }
  for (const option of quiz.options) {
    if (chosen.has(option.label)) clickOption(option, true);
  }
  return quiz.options.every((option) => optionSelected(option) === chosen.has(option.label));
}

export function submitQuiz(quiz) {
  const button = quiz.submit && quiz.submit.isConnected ? quiz.submit : findTextButton(quiz.box, ['提交', '确定', '回答']);
  if (!button) return false;
  if (typeof button.click === 'function') button.click();
  return true;
}

export function quizResult(box) {
  if (!box || box.isConnected === false) return null;
  const right = firstVisible(box, QUIZ_SELECTORS.right);
  if (right && oneLine(right.innerText || right.textContent).length) return 'right';
  const wrong = firstVisible(box, QUIZ_SELECTORS.wrong);
  if (wrong && oneLine(wrong.innerText || wrong.textContent).length) return 'wrong';

  let text = oneLine(box.innerText || box.textContent || '').slice(0, 500);
  text = text.replace(/共\s*\d+\s*题[，,、]?\s*已答对\s*\d+\s*题/g, ' ');
  if (/回答正确|答对了/.test(text)) return 'right';
  if (/回答错误|答错了|回答不正确/.test(text)) return 'wrong';
  return null;
}

export async function waitQuizResult(box, { timeout = 4000, interval = 160, shouldStop = null } = {}) {
  return waitFor(() => quizResult(box), { timeout, interval, shouldStop });
}

export function findContinueButton(scope) {
  if (!scope || typeof scope.querySelectorAll !== 'function') return null;
  for (const selector of QUIZ_SELECTORS.continue) {
    let list;
    try {
      list = scope.querySelectorAll(selector);
    } catch {
      continue;
    }
    for (const el of list) {
      if (isVisible(el)) return el;
    }
  }
  return findTextButton(scope, ['继续学习', '继续观看', '继续播放', '继续']);
}

export function findQuizCloseButton(scope) {
  if (!scope || typeof scope.querySelectorAll !== 'function') return null;
  for (const selector of QUIZ_SELECTORS.close) {
    let list;
    try {
      list = scope.querySelectorAll(selector);
    } catch {
      continue;
    }
    for (const el of list) {
      if (isVisible(el)) return el;
    }
  }
  return null;
}

export function quizCandidates(quiz) {
  const labels = quiz.options.map((option) => option.label);
  if (quiz.type === 'multi') {
    return answerCombinations(labels.length).map((set) =>
      set.map((letter) => labels[letter.charCodeAt(0) - 65] ?? letter)
    );
  }
  return labels.map((label) => [label]);
}

export function answerKey(labels) {
  return (labels || []).slice().sort().join('');
}

export { firstVisible, firstMatching, findTextButton, sleep };
