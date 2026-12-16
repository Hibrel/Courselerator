import { normalizeText } from './util.js';

export function resolveChatEndpoint(input) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  let url;
  try {
    url = new URL(raw);
  } catch {
    return '';
  }
  if (/\/chat\/completions\/?$/.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\/+$/, '');
    return url.toString();
  }
  if (/\/v\d+(?:\.\d+)?\/?$/.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\/+$/, '') + '/chat/completions';
    return url.toString();
  }
  url.pathname = url.pathname.replace(/\/+$/, '') + (url.pathname.endsWith('/') ? '' : '/') + 'chat/completions';
  return url.toString();
}

export function aiReady(config) {
  const ai = config && config.ai ? config.ai : {};
  return !!(ai.endpoint && ai.model);
}

export function buildAiMessages(question, options = {}) {
  const feedback = options.feedback || null;
  const questionPayload = {
    type: question.type,
    typeText: question.typeText,
    title: question.title,
    options: question.options.map((o) => ({ label: o.label, text: o.text }))
  };
  const system = [
    'You answer course popup quiz questions.',
    'Read the question and options carefully. Some course text may be visually obfuscated; use the readable option text and question labels.',
    'Reply with ONLY compact JSON in the form {"answer":["A"]}.',
    'For a single-choice or true/false question return exactly one label.',
    'For a multiple-choice question return every correct label.',
    'Do not include explanations or markdown.'
  ].join(' ');
  const user = {
    task: 'video-popup-quiz',
    question: questionPayload
  };
  if (feedback && Array.isArray(feedback.wrongAnswers) && feedback.wrongAnswers.length) {
    user.previously_rejected = feedback.wrongAnswers;
    user.instruction = 'Those answers were rejected by the course. Choose a different answer unless you are certain the course is wrong.';
  }
  return [
    { role: 'system', content: system },
    { role: 'user', content: JSON.stringify(user) }
  ];
}

export function parseAiAnswer(content, options, type = 'single') {
  const labels = new Set((options || []).map((o) => String(o.label).toUpperCase()));
  if (!labels.size) return [];
  let candidate = null;
  let text = String(content || '').trim();
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

  const tryParse = (value) => {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  };

  candidate = tryParse(text);
  if (candidate == null) {
    const objectMatch = text.match(/\{[\s\S]*?\}/);
    if (objectMatch) candidate = tryParse(objectMatch[0]);
  }
  if (candidate == null) {
    const arrayMatch = text.match(/\[[\s\S]*?\]/);
    if (arrayMatch) candidate = tryParse(arrayMatch[0]);
  }

  let raw;
  if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
    raw = candidate.answer ?? candidate.answers ?? candidate.choices ?? candidate.choice ?? candidate.result;
  } else if (candidate != null) {
    raw = candidate;
  } else if (/^[A-Za-z](?:\s*[,，、/\s]\s*[A-Za-z])*$/.test(text)) {
    raw = text;
  } else {
    const found = text.match(/(?:答案|answer|choice)\s*(?:是|为|:|：)?\s*([A-Za-z](?:\s*[,，、/\s]\s*[A-Za-z])*)/i);
    if (found) raw = found[1];
    else {
      const letters = text.match(/\b([A-H])\b/g);
      if (letters && letters.length <= 8) raw = letters.join('');
    }
  }

  let answer = [];
  if (Array.isArray(raw)) {
    answer = raw.map((item) => String(item).trim().toUpperCase());
  } else if (typeof raw === 'string') {
    const cleaned = raw.trim().toUpperCase();
    if (/^[A-H](?:\s*[,，、/\s]\s*[A-H])*$/.test(cleaned)) {
      answer = cleaned.split(/[^A-H]+/).filter(Boolean);
    } else {
      answer = cleaned.split('').filter((ch) => /[A-H]/.test(ch));
    }
  }
  answer = Array.from(new Set(answer.filter((label) => labels.has(label))));
  if (type !== 'multi') answer = answer.slice(0, 1);
  return answer;
}

function gmRequest(details) {
  return new Promise((resolve, reject) => {
    if (typeof GM_xmlhttpRequest === 'function') {
      try {
        GM_xmlhttpRequest({
          method: 'POST',
          url: details.url,
          headers: details.headers,
          data: details.body,
          timeout: 30000,
          onload: (res) => resolve({ status: res.status, text: res.responseText }),
          onerror: () => reject(new Error('网络请求失败')),
          ontimeout: () => reject(new Error('AI 请求超时'))
        });
        return;
      } catch (error) {
        reject(error);
        return;
      }
    }
    if (typeof fetch !== 'function') {
      reject(new Error('当前环境不能发送网络请求'));
      return;
    }
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => controller && controller.abort(), 30000);
    fetch(details.url, {
      method: 'POST',
      headers: details.headers,
      body: details.body,
      signal: controller ? controller.signal : undefined
    })
      .then(async (res) => resolve({ status: res.status, text: await res.text() }))
      .catch((error) => reject(error))
      .finally(() => clearTimeout(timer));
  });
}

export async function askAi(question, config, feedback = null) {
  if (!aiReady(config)) throw new Error('尚未配置 AI 接口');
  const endpoint = resolveChatEndpoint(config.ai.endpoint);
  if (!endpoint) throw new Error('AI 接口地址无效');
  const headers = { 'Content-Type': 'application/json' };
  if (config.ai.apiKey) headers.Authorization = `Bearer ${config.ai.apiKey}`;
  const body = JSON.stringify({
    model: config.ai.model,
    messages: buildAiMessages(question, { feedback }),
    temperature: 0,
    stream: false
  });
  let response;
  try {
    response = await gmRequest({ url: endpoint, headers, body });
  } catch (error) {
    throw new Error(`AI 请求失败：${error.message}`);
  }
  if (response.status < 200 || response.status >= 300) {
    const detail = normalizeText(response.text).slice(0, 180);
    throw new Error(`AI 返回 HTTP ${response.status}${detail ? `：${detail}` : ''}`);
  }
  let data;
  try {
    data = JSON.parse(response.text);
  } catch {
    throw new Error('AI 返回的内容不是 JSON');
  }
  const message = data && data.choices && data.choices[0] && data.choices[0].message;
  let content = message && message.content;
  if (Array.isArray(content)) content = content.map((part) => (part && part.text) || '').join('');
  if (content == null) content = data.answer ?? data.output_text;
  if (content == null) throw new Error('AI 响应中没有答案内容');
  const labels = parseAiAnswer(content, question.options, question.type);
  if (!labels.length) throw new Error('AI 没有返回有效选项');
  return { labels, raw: content };
}
