// ==UserScript==
// @name         Courselerator
// @namespace    https://github.com/courselerator/courselerator
// @version      0.1.0
// @description  Automatic course study assistant. Currently supports Chaoxing: video/audio tasks and popup quizzes.
// @author       Courselerator
// @match        *://*.chaoxing.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      *
// @run-at       document-idle
// @noframes
// @license      MIT
// ==/UserScript==

(() => {
  // src/util.js
  var sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  function clamp(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }
  function normalizeText(value) {
    return String(value == null ? "" : value).replace(/\u00a0/g, " ").replace(/[\t\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  }
  function isVisible(el) {
    if (!el || el.isConnected === false) return false;
    const win = el.ownerDocument && el.ownerDocument.defaultView;
    let style;
    try {
      style = win && win.getComputedStyle ? win.getComputedStyle(el) : null;
    } catch {
      style = null;
    }
    if (style) {
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
      if (style.opacity !== "" && Number(style.opacity) === 0) return false;
    }
    try {
      const rect = el.getBoundingClientRect();
      if (rect && rect.width <= 1 && rect.height <= 1) return false;
    } catch {
    }
    return true;
  }
  async function waitFor(fn, { timeout = 1e4, interval = 200, shouldStop = null } = {}) {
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
  function oneLine(value) {
    return normalizeText(value);
  }
  function splitArgs(argText) {
    const source = String(argText || "");
    const args = [];
    let current = "";
    let quote = "";
    let escaped = false;
    let depth = 0;
    for (const ch of source) {
      if (escaped) {
        current += ch;
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        current += ch;
        escaped = true;
        continue;
      }
      if (quote) {
        current += ch;
        if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
        current += ch;
        continue;
      }
      if (ch === "(" || ch === "[" || ch === "{") {
        depth++;
        current += ch;
        continue;
      }
      if (ch === ")" || ch === "]" || ch === "}") {
        depth = Math.max(0, depth - 1);
        current += ch;
        continue;
      }
      if (ch === "," && depth === 0) {
        args.push(convertArgument(current.trim()));
        current = "";
        continue;
      }
      current += ch;
    }
    if (current.trim() || args.length) args.push(convertArgument(current.trim()));
    return args;
  }
  function convertArgument(token) {
    if (!token) return "";
    if (token.startsWith("'") && token.endsWith("'") || token.startsWith('"') && token.endsWith('"')) {
      const body = token.slice(1, -1);
      return body.replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    }
    if (/^-?\d+(?:\.\d+)?$/.test(token)) return Number(token);
    if (token === "true") return true;
    if (token === "false") return false;
    if (token === "null") return null;
    if (token === "undefined") return void 0;
    return token;
  }
  function parseInlineCall(onclick) {
    const source = String(onclick || "").trim();
    const match = source.match(/^\s*([A-Za-z_$][\w$]*)\s*\(([\s\S]*)\)\s*;?\s*$/);
    if (!match) return null;
    return { name: match[1], args: splitArgs(match[2]) };
  }
  function triggerInlineEvent(el, pageWindow) {
    const call = parseInlineCall(el && el.getAttribute && el.getAttribute("onclick"));
    if (call && pageWindow) {
      try {
        const fn = pageWindow[call.name];
        if (typeof fn === "function") {
          fn.apply(pageWindow, call.args);
          return true;
        }
      } catch {
      }
    }
    if (el && typeof el.click === "function") {
      el.click();
      return true;
    }
    return false;
  }

  // src/ai.js
  function resolveChatEndpoint(input) {
    const raw = String(input || "").trim();
    if (!raw) return "";
    let url;
    try {
      url = new URL(raw);
    } catch {
      return "";
    }
    if (/\/chat\/completions\/?$/.test(url.pathname)) {
      url.pathname = url.pathname.replace(/\/+$/, "");
      return url.toString();
    }
    if (/\/v\d+(?:\.\d+)?\/?$/.test(url.pathname)) {
      url.pathname = url.pathname.replace(/\/+$/, "") + "/chat/completions";
      return url.toString();
    }
    url.pathname = url.pathname.replace(/\/+$/, "") + (url.pathname.endsWith("/") ? "" : "/") + "chat/completions";
    return url.toString();
  }
  function aiReady(config) {
    const ai = config && config.ai ? config.ai : {};
    return !!(ai.endpoint && ai.model);
  }
  function buildAiMessages(question, options = {}) {
    const feedback = options.feedback || null;
    const questionPayload = {
      type: question.type,
      typeText: question.typeText,
      title: question.title,
      options: question.options.map((o) => ({ label: o.label, text: o.text }))
    };
    const system = [
      "You answer course popup quiz questions.",
      "Read the question and options carefully. Some course text may be visually obfuscated; use the readable option text and question labels.",
      'Reply with ONLY compact JSON in the form {"answer":["A"]}.',
      "For a single-choice or true/false question return exactly one label.",
      "For a multiple-choice question return every correct label.",
      "Do not include explanations or markdown."
    ].join(" ");
    const user = {
      task: "video-popup-quiz",
      question: questionPayload
    };
    if (feedback && Array.isArray(feedback.wrongAnswers) && feedback.wrongAnswers.length) {
      user.previously_rejected = feedback.wrongAnswers;
      user.instruction = "Those answers were rejected by the course. Choose a different answer unless you are certain the course is wrong.";
    }
    return [
      { role: "system", content: system },
      { role: "user", content: JSON.stringify(user) }
    ];
  }
  function parseAiAnswer(content, options, type = "single") {
    const labels = new Set((options || []).map((o) => String(o.label).toUpperCase()));
    if (!labels.size) return [];
    let candidate = null;
    let text = String(content || "").trim();
    text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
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
    if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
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
        if (letters && letters.length <= 8) raw = letters.join("");
      }
    }
    let answer = [];
    if (Array.isArray(raw)) {
      answer = raw.map((item) => String(item).trim().toUpperCase());
    } else if (typeof raw === "string") {
      const cleaned = raw.trim().toUpperCase();
      if (/^[A-H](?:\s*[,，、/\s]\s*[A-H])*$/.test(cleaned)) {
        answer = cleaned.split(/[^A-H]+/).filter(Boolean);
      } else {
        answer = cleaned.split("").filter((ch) => /[A-H]/.test(ch));
      }
    }
    answer = Array.from(new Set(answer.filter((label) => labels.has(label))));
    if (type !== "multi") answer = answer.slice(0, 1);
    return answer;
  }
  function gmRequest(details) {
    return new Promise((resolve, reject) => {
      if (typeof GM_xmlhttpRequest === "function") {
        try {
          GM_xmlhttpRequest({
            method: "POST",
            url: details.url,
            headers: details.headers,
            data: details.body,
            timeout: 3e4,
            onload: (res) => resolve({ status: res.status, text: res.responseText }),
            onerror: () => reject(new Error("\u7F51\u7EDC\u8BF7\u6C42\u5931\u8D25")),
            ontimeout: () => reject(new Error("AI \u8BF7\u6C42\u8D85\u65F6"))
          });
          return;
        } catch (error) {
          reject(error);
          return;
        }
      }
      if (typeof fetch !== "function") {
        reject(new Error("\u5F53\u524D\u73AF\u5883\u4E0D\u80FD\u53D1\u9001\u7F51\u7EDC\u8BF7\u6C42"));
        return;
      }
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const timer = setTimeout(() => controller && controller.abort(), 3e4);
      fetch(details.url, {
        method: "POST",
        headers: details.headers,
        body: details.body,
        signal: controller ? controller.signal : void 0
      }).then(async (res) => resolve({ status: res.status, text: await res.text() })).catch((error) => reject(error)).finally(() => clearTimeout(timer));
    });
  }
  async function askAi(question, config, feedback = null) {
    if (!aiReady(config)) throw new Error("\u5C1A\u672A\u914D\u7F6E AI \u63A5\u53E3");
    const endpoint = resolveChatEndpoint(config.ai.endpoint);
    if (!endpoint) throw new Error("AI \u63A5\u53E3\u5730\u5740\u65E0\u6548");
    const headers = { "Content-Type": "application/json" };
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
      throw new Error(`AI \u8BF7\u6C42\u5931\u8D25\uFF1A${error.message}`);
    }
    if (response.status < 200 || response.status >= 300) {
      const detail = normalizeText(response.text).slice(0, 180);
      throw new Error(`AI \u8FD4\u56DE HTTP ${response.status}${detail ? `\uFF1A${detail}` : ""}`);
    }
    let data;
    try {
      data = JSON.parse(response.text);
    } catch {
      throw new Error("AI \u8FD4\u56DE\u7684\u5185\u5BB9\u4E0D\u662F JSON");
    }
    const message = data && data.choices && data.choices[0] && data.choices[0].message;
    let content = message && message.content;
    if (Array.isArray(content)) content = content.map((part) => part && part.text || "").join("");
    if (content == null) content = data.answer ?? data.output_text;
    if (content == null) throw new Error("AI \u54CD\u5E94\u4E2D\u6CA1\u6709\u7B54\u6848\u5185\u5BB9");
    const labels = parseAiAnswer(content, question.options, question.type);
    if (!labels.length) throw new Error("AI \u6CA1\u6709\u8FD4\u56DE\u6709\u6548\u9009\u9879");
    return { labels, raw: content };
  }

  // src/quiz.js
  var QUIZ_SELECTORS = {
    boxes: [
      ".ans-videoquiz",
      "#videoquiz",
      ".ans-videoquiz-wrap",
      ".videoquiz-box",
      ".ans-videoquiz-container",
      ".ans-job-video-quiz",
      ".tkTopic"
    ],
    title: [".tkTopic_title", ".tkTopic-title", ".topic_title", ".ans-videoquiz-title"],
    option: [".ans-videoquiz-opt", ".ans-videoquiz-options li", ".videoquiz-opt"],
    submit: ["#videoquiz-submit", ".ans-videoquiz-btn", ".videoquiz-submit"],
    right: ["#spanHas", ".spanHas"],
    wrong: ["#spanNot", "#spanNotBack", ".spanNot"],
    continue: [".ans-videoquiz-continue", "#videoquiz-continue", ".continueStudy", ".continue-learn"],
    close: [".ans-videoquiz-close", ".close-videoquiz", ".layui-layer-close"]
  };
  var SELECTED_CLASS_TOKENS = /* @__PURE__ */ new Set(["selected", "select", "cur", "current", "active", "checked", "choose", "choosed", "on"]);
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
  function findQuizBoxes(docs, { visibleOnly = true } = {}) {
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
  function stripProgressText(text) {
    return oneLine(String(text || "").replace(/共\s*\d+\s*题[，,、]?\s*已答对\s*\d+\s*题/g, " "));
  }
  function findTextButton(scope, texts) {
    if (!scope) return null;
    const nodes = scope.querySelectorAll('a,button,input[type="button"],input[type="submit"],span,div');
    for (const el of nodes) {
      if (!isVisible(el)) continue;
      const value = el.tagName === "INPUT" ? el.value : el.innerText || el.textContent;
      const text = oneLine(value);
      if (!text || text.length > 12) continue;
      if (texts.some((item) => text === item || text.includes(item))) return el;
    }
    return null;
  }
  function typeFromText(text, inputs) {
    const t = String(text || "");
    if (/(多选|多项选择|不定项)/.test(t)) return "multi";
    if (/(判断)/.test(t)) return "judge";
    if (/(单选|单项选择)/.test(t)) return "single";
    if (/(填空)/.test(t)) return "fill";
    if (inputs && inputs.length) {
      if (inputs.some((input) => input.type === "checkbox")) return "multi";
      return "single";
    }
    return "single";
  }
  function answerCombinations(count) {
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const n = Math.max(0, Math.min(26, Number(count) || 0));
    const all = [];
    for (let mask = 1; mask < 1 << Math.min(n, 20); mask++) {
      const set = [];
      for (let i = 0; i < n; i++) {
        if (mask & 1 << i) set.push(letters[i]);
      }
      all.push(set);
    }
    all.sort((a, b) => a.length - b.length || a.join("").localeCompare(b.join("")));
    return all.filter((set) => set.length >= 2).concat(all.filter((set) => set.length === 1));
  }
  function extractQuiz(box) {
    if (!box) return null;
    const titleEl = firstMatching(box, QUIZ_SELECTORS.title);
    let title = titleEl ? stripProgressText(titleEl.innerText || titleEl.textContent) : "";
    if (!title) {
      const text = stripProgressText(box.innerText || box.textContent || "");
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
        if (el.tagName === "LI") {
          optionEls.push(el);
          continue;
        }
        const lis = Array.from(el.querySelectorAll("li"));
        if (lis.length) optionEls.push(...lis);
        else optionEls.push(el);
      }
      if (optionEls.length) break;
    }
    if (!optionEls.length) {
      optionEls.push(...Array.from(box.querySelectorAll("li")).filter((li) => li.querySelector('input[type="radio"], input[type="checkbox"]')));
    }
    if (!optionEls.length && inputs.length) {
      optionEls.push(...inputs.map((input) => input.closest("label, li") || input.parentElement || input));
    }
    const uniqueOptionEls = optionEls.filter((el, index, arr) => arr.indexOf(el) === index);
    const leafOptionEls = uniqueOptionEls.filter((el) => !uniqueOptionEls.some((other) => other !== el && el.contains(other)));
    const options = [];
    for (const el of leafOptionEls) {
      const input = el.matches("input") ? el : el.querySelector('input[type="radio"], input[type="checkbox"]');
      const rawText = oneLine(el.innerText || el.textContent);
      const value = input ? String(input.getAttribute("value") || "").trim() : "";
      let label = "";
      if (/^[A-Za-z]$/.test(value)) label = value.toUpperCase();
      else if (/^[A-Za-z]{0,6}[A-Za-z]$/.test(value) && /[A-Za-z]$/.test(value)) {
        const tail = value.match(/([A-Za-z])$/);
        if (tail) label = tail[1].toUpperCase();
      }
      const prefix = rawText.match(/^\s*([A-Za-z])\s*[、.．:：)）]\s*/);
      if (prefix) label = prefix[1].toUpperCase();
      if (!label) label = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"[options.length] || String(options.length + 1);
      let text = rawText;
      if (prefix) text = rawText.slice(prefix[0].length);
      if (!text) text = label;
      options.push({ label, text: text.trim(), el, input: input || null });
    }
    const type = typeFromText(title + " " + oneLine(box.innerText || box.textContent || "").slice(0, 180), inputs);
    let submit = firstVisible(box, QUIZ_SELECTORS.submit);
    if (!submit) submit = findTextButton(box, ["\u63D0\u4EA4", "\u786E\u5B9A", "\u56DE\u7B54"]);
    const hasSecretFont = !!box.querySelector('.font-cxsecret, [class*="font-cxsecret"]');
    return {
      box,
      title,
      type,
      typeText: type,
      options,
      submit,
      hasSecretFont,
      mark: [title, options.map((option2) => option2.label + option2.text).join("|")].join("||")
    };
  }
  function countQuestionGroups(box) {
    if (!box) return 0;
    const inputs = Array.from(box.querySelectorAll('input[type="radio"], input[type="checkbox"]'));
    if (!inputs.length) return 0;
    const names = /* @__PURE__ */ new Set();
    inputs.forEach((input, index) => names.add(input.name || `__${index}`));
    return names.size;
  }
  function optionSelected(option2) {
    if (!option2) return false;
    if (option2.input) return !!option2.input.checked;
    const el = option2.el;
    if (!el) return false;
    if (el.getAttribute && (el.getAttribute("aria-checked") === "true" || el.getAttribute("aria-selected") === "true")) return true;
    const tokens = String(el.className || "").split(/\s+/);
    return tokens.some((token) => SELECTED_CLASS_TOKENS.has(token));
  }
  function clickOption(option2, desired) {
    const input = option2.input;
    if (input) {
      if (!!input.checked === desired) return;
      if (typeof input.click === "function") input.click();
      if (!!input.checked === desired) return;
      const label = input.closest("label");
      if (label && typeof label.click === "function") label.click();
      if (!!input.checked === desired) return;
      const clickable = option2.el && option2.el !== input ? option2.el : null;
      if (clickable && typeof clickable.click === "function") clickable.click();
      if (!!input.checked !== desired) {
        input.checked = desired;
        const win = input.ownerDocument && input.ownerDocument.defaultView;
        const EventCtor = win && win.Event || Event;
        input.dispatchEvent(new EventCtor("input", { bubbles: true }));
        input.dispatchEvent(new EventCtor("change", { bubbles: true }));
      }
      return;
    }
    if (optionSelected(option2) === desired) return;
    if (option2.el && typeof option2.el.click === "function") option2.el.click();
  }
  function applyChoices(quiz, labels) {
    const chosen = new Set((labels || []).map((label) => String(label).toUpperCase()));
    for (const option2 of quiz.options) {
      if (!chosen.has(option2.label)) clickOption(option2, false);
    }
    for (const option2 of quiz.options) {
      if (chosen.has(option2.label)) clickOption(option2, true);
    }
    return quiz.options.every((option2) => optionSelected(option2) === chosen.has(option2.label));
  }
  function submitQuiz(quiz) {
    const button = quiz.submit && quiz.submit.isConnected ? quiz.submit : findTextButton(quiz.box, ["\u63D0\u4EA4", "\u786E\u5B9A", "\u56DE\u7B54"]);
    if (!button) return false;
    if (typeof button.click === "function") button.click();
    return true;
  }
  function quizResult(box) {
    if (!box || box.isConnected === false) return null;
    const right = firstVisible(box, QUIZ_SELECTORS.right);
    if (right && oneLine(right.innerText || right.textContent).length) return "right";
    const wrong = firstVisible(box, QUIZ_SELECTORS.wrong);
    if (wrong && oneLine(wrong.innerText || wrong.textContent).length) return "wrong";
    let text = oneLine(box.innerText || box.textContent || "").slice(0, 500);
    text = text.replace(/共\s*\d+\s*题[，,、]?\s*已答对\s*\d+\s*题/g, " ");
    if (/回答正确|答对了/.test(text)) return "right";
    if (/回答错误|答错了|回答不正确/.test(text)) return "wrong";
    return null;
  }
  async function waitQuizResult(box, { timeout = 4e3, interval = 160, shouldStop = null } = {}) {
    return waitFor(() => quizResult(box), { timeout, interval, shouldStop });
  }
  function findContinueButton(scope) {
    if (!scope || typeof scope.querySelectorAll !== "function") return null;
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
    return findTextButton(scope, ["\u7EE7\u7EED\u5B66\u4E60", "\u7EE7\u7EED\u89C2\u770B", "\u7EE7\u7EED\u64AD\u653E", "\u7EE7\u7EED"]);
  }
  function findQuizCloseButton(scope) {
    if (!scope || typeof scope.querySelectorAll !== "function") return null;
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
  function quizCandidates(quiz) {
    const labels = quiz.options.map((option2) => option2.label);
    if (quiz.type === "multi") {
      return answerCombinations(labels.length).map(
        (set) => set.map((letter) => labels[letter.charCodeAt(0) - 65] ?? letter)
      );
    }
    return labels.map((label) => [label]);
  }
  function answerKey(labels) {
    return (labels || []).slice().sort().join("");
  }

  // src/font.js
  var GLYPH_SIZE = 32;
  var GLYPH_FONT_SIZE = 28;
  var GLYPH_BASELINE_Y = 17;
  var FALLBACK_CANDIDATES = "\u7684\u4E00\u662F\u5728\u4E0D\u4E86\u6709\u548C\u4EBA\u8FD9\u4E2D\u5927\u4E3A\u4E0A\u4E2A\u56FD\u6211\u4EE5\u8981\u4ED6\u65F6\u6765\u7528\u4EEC\u751F\u5230\u4F5C\u5730\u4E8E\u51FA\u5C31\u5206\u5BF9\u6210\u4F1A\u53EF\u4E3B\u53D1\u5E74\u52A8\u540C\u5DE5\u4E5F\u80FD\u4E0B\u8FC7\u5B50\u8BF4\u4EA7\u79CD\u9762\u800C\u65B9\u540E\u591A\u5B9A\u884C\u5B66\u6CD5\u6240\u6C11\u5F97\u7ECF\u5341\u4E09\u4E4B\u8FDB\u7740\u7B49\u90E8\u5EA6\u5BB6\u7535\u529B\u91CC\u5982\u6C34\u5316\u9AD8\u81EA\u4E8C\u7406\u8D77\u5C0F\u7269\u5B9E\u73B0\u52A0\u91CF\u90FD\u4E24\u4F53\u5236\u673A\u5F53\u4F7F\u70B9\u4ECE\u4E1A\u672C\u53BB\u628A\u6027\u597D\u5E94\u5F00\u5B83\u5408\u8FD8\u56E0\u7531\u5176\u4E9B\u7136\u524D\u5916\u5929\u653F\u56DB\u65E5\u90A3\u793E\u4E49\u4E8B\u5E73\u5F62\u76F8\u5168\u8868\u95F4\u6837\u4E0E\u5173\u5404\u91CD\u65B0\u7EBF\u5185\u6570\u6B63\u5FC3\u53CD\u4F60\u660E\u770B\u539F\u53C8\u4E48\u5229\u6BD4\u6216\u4F46\u8D28\u6C14\u7B2C\u5411\u9053\u547D\u6B64\u53D8\u6761\u53EA\u6CA1\u7ED3\u89E3\u95EE\u610F\u5EFA\u6708\u516C\u65E0\u7CFB\u519B\u5F88\u60C5\u8005\u6700\u7ACB\u4EE3\u60F3\u5DF2\u901A\u5E76\u63D0\u76F4\u9898\u515A\u7A0B\u5C55\u4E94\u679C\u6599\u8C61\u5458\u9769\u4F4D\u5165\u5E38\u6587\u603B\u6B21\u54C1\u5F0F\u6D3B\u8BBE\u53CA\u7BA1\u7279\u4EF6\u957F\u6C42\u8001\u5934\u57FA\u8D44\u8FB9\u6D41\u8DEF\u7EA7\u5C11\u56FE\u5C71\u7EDF\u63A5\u77E5\u8F83\u5C06\u7EC4\u89C1\u8BA1\u522B\u5979\u624B\u89D2\u671F\u6839\u8BBA\u8FD0\u519C\u6307\u51E0\u4E5D\u533A\u5F3A\u653E\u51B3\u897F\u88AB\u5E72\u505A\u5FC5\u6218\u5148\u56DE\u5219\u4EFB\u53D6\u636E\u5904\u961F\u5357\u7ED9\u8272\u5149\u95E8\u5373\u4FDD\u6CBB\u5317\u9020\u767E\u89C4\u70ED\u9886\u4E03\u6D77\u53E3\u4E1C\u5BFC\u5668\u538B\u5FD7\u4E16\u91D1\u589E\u4E89\u6D4E\u9636\u6CB9\u601D\u672F\u6781\u4EA4\u53D7\u8054\u4EC0\u8BA4\u516D\u5171\u6743\u6536\u8BC1\u6539\u6E05\u5DF1\u7F8E\u518D\u91C7\u8F6C\u66F4\u5355\u98CE\u5207\u6253\u767D\u6559\u901F\u82B1\u5E26\u5B89\u573A\u8EAB\u8F66\u4F8B\u771F\u52A1\u5177\u4E07\u6BCF\u76EE\u81F3\u8FBE\u8D70\u79EF\u793A\u8BAE\u58F0\u62A5\u6597\u5B8C\u7C7B\u516B\u79BB\u534E\u540D\u786E\u624D\u79D1\u5F20\u4FE1\u9A6C\u8282\u8BDD\u7C73\u6574\u7A7A\u5143\u51B5\u4ECA\u96C6\u6E29\u4F20\u571F\u8BB8\u6B65\u7FA4\u5E7F\u77F3\u8BB0\u9700\u6BB5\u7814\u754C\u62C9\u6797\u5F8B\u53EB\u4E14\u7A76\u89C2\u8D8A\u7EC7\u88C5\u5F71\u7B97\u4F4E\u6301\u97F3\u4F17\u4E66\u5E03\u590D\u5BB9\u513F\u987B\u9645\u5546\u975E\u9A8C\u8FDE\u65AD\u6DF1\u96BE\u8FD1\u5343\u5468\u59D4\u7D20\u6280\u5907\u534A\u529E\u9752\u7701\u5217\u4E60\u54CD\u7EA6\u652F\u822C\u53F2\u611F\u52B3\u4FBF\u56E2\u5F80\u9178\u5386\u5E02\u514B\u4F55\u9664\u6D88\u6784\u5E9C\u79F0\u592A\u51C6\u7CBE\u503C\u53F7\u7387\u65CF\u7EF4\u5212\u9009\u6807\u5199\u5B58\u5019\u6BDB\u4EB2\u5FEB\u6548\u65AF\u9662\u67E5\u6C5F\u578B\u773C\u738B\u6309\u683C\u517B\u6613\u7F6E\u6D3E\u5C42\u7247\u59CB\u5374\u4E13\u72B6\u80B2\u5382\u4EAC\u8BC6\u9002\u5C5E\u5706\u5305\u706B\u4F4F\u8C03\u6EE1\u53BF\u5C40\u7167\u53C2\u7EA2\u7EC6\u5F15\u542C\u8BE5\u94C1\u4EF7\u4E25\u9F99\u98DE";
  var faceSequence = 0;
  function quoteFamily(name) {
    return `"${String(name).replace(/["\\]/g, "\\$&")}"`;
  }
  function cleanFamily(value) {
    return String(value || "").split(",")[0].trim().replace(/^['"]|['"]$/g, "");
  }
  function familyTokens(value) {
    return String(value || "").split(",").map((item) => item.trim().replace(/^['"]|['"]$/g, "").toLowerCase()).filter(Boolean);
  }
  function extractFirstUrl(src) {
    const re = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;
    let match;
    while (match = re.exec(String(src || ""))) {
      const value = match[2].trim();
      if (value) return value;
    }
    return "";
  }
  function candidateChars() {
    let gbText = "";
    try {
      if (typeof TextDecoder === "function") {
        const decoder = new TextDecoder("gbk");
        const pair = new Uint8Array(2);
        for (let high = 176; high <= 215; high++) {
          const last = high === 215 ? 249 : 254;
          for (let low = 161; low <= last; low++) {
            pair[0] = high;
            pair[1] = low;
            const ch = decoder.decode(pair);
            if (ch.length === 1 && ch !== "\uFFFD") gbText += ch;
          }
        }
      }
    } catch {
    }
    const text = FALLBACK_CANDIDATES + gbText + "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz\uFF0C\u3002\u3001\uFF1B\uFF1A\uFF1F\uFF01\u201C\u201D\u2018\u2019\uFF08\uFF09\u300A\u300B\u3008\u3009\u3010\u3011[]{}\xB7\u2014\u2026%\uFF0B\uFF0D\xD7\xF7\uFF1D\u221A\uFF08\uFF09+-\xD7\xF7=%/\\.,;:!?_*&#@";
    return Array.from(new Set(Array.from(text))).filter((ch) => ch && !/\s/.test(ch));
  }
  function collectFontFaces(doc) {
    const faces = [];
    const add = (family, src) => {
      const name = cleanFamily(family);
      const url = extractFirstUrl(src);
      if (name && url) faces.push({ family: name, src: url });
    };
    for (const sheet of Array.from(doc.styleSheets || [])) {
      let rules;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      for (const rule of Array.from(rules || [])) {
        try {
          const css = String(rule.cssText || "");
          if (!/^@font-face/i.test(css)) continue;
          const style = rule.style;
          if (!style) continue;
          add(
            style.getPropertyValue("font-family") || style.fontFamily,
            style.getPropertyValue("src") || style.src
          );
        } catch {
        }
      }
    }
    for (const style of Array.from(doc.querySelectorAll("style"))) {
      const css = String(style.textContent || "");
      if (!/@font-face/i.test(css)) continue;
      const re = /@font-face\s*\{([^}]*)\}/gi;
      let match;
      while (match = re.exec(css)) {
        const block = match[1];
        const family = block.match(/font-family\s*:\s*([^;]+)/i);
        const src = block.match(/src\s*:\s*([^;]+)/i);
        if (family && src) add(family[1], src[1]);
      }
    }
    const seen = /* @__PURE__ */ new Set();
    return faces.filter((face) => {
      const key = `${face.family}\0${face.src}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  function selectFace(element, faces, computedFamily) {
    const tokens = familyTokens(computedFamily);
    for (const face of faces) {
      if (tokens.includes(face.family.toLowerCase())) return face;
    }
    if (faces.length === 1) return faces[0];
    return null;
  }
  async function loadFaceAlias(doc, face) {
    const win = doc.defaultView;
    const FontFaceCtor = win && win.FontFace;
    if (!FontFaceCtor || !doc.fonts) return "";
    try {
      const alias = `CourseAutopilotFont${++faceSequence}`;
      const source = `url("${String(face.src).replace(/"/g, "%22")}")`;
      const fontFace = new FontFaceCtor(alias, source);
      doc.fonts.add(fontFace);
      await fontFace.load();
      return alias;
    } catch {
      return "";
    }
  }
  function makeRenderer(doc, fontSpec) {
    let canvas;
    let ctx;
    try {
      canvas = doc.createElement("canvas");
      canvas.width = GLYPH_SIZE;
      canvas.height = GLYPH_SIZE;
      ctx = canvas.getContext("2d");
    } catch {
      return null;
    }
    if (!ctx) return null;
    return (ch) => {
      ctx.clearRect(0, 0, GLYPH_SIZE, GLYPH_SIZE);
      ctx.font = `${GLYPH_FONT_SIZE}px ${fontSpec}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#000";
      ctx.fillText(ch, 16, GLYPH_BASELINE_Y);
      const data = ctx.getImageData(0, 0, GLYPH_SIZE, GLYPH_SIZE).data;
      let bits = "";
      for (let i = 3; i < data.length; i += 4) bits += data[i] > 120 ? "1" : "0";
      return bits;
    };
  }
  function collectTextNodes(element, out = []) {
    for (const node of Array.from(element.childNodes || [])) {
      if (node.nodeType === 3) out.push(node);
      else if (node.nodeType === 1) collectTextNodes(node, out);
    }
    return out;
  }
  function replaceTextNodes(nodes, mapping) {
    let changed = false;
    for (const node of nodes) {
      const value = String(node.nodeValue || "");
      let next = "";
      for (const ch of Array.from(value)) {
        const replacement = mapping.get(ch);
        if (replacement && replacement !== ch) {
          next += replacement;
          changed = true;
        } else {
          next += ch;
        }
      }
      if (next !== value) node.nodeValue = next;
    }
    return changed;
  }
  async function matchGlyphs(targets, candidates, render, { timeoutMs = 6e3, now = () => Date.now(), yieldEvery = 400 } = {}) {
    const targetChars = Array.from(new Set(Array.from(targets || [])));
    const bitsToTargets = /* @__PURE__ */ new Map();
    const pending = /* @__PURE__ */ new Set();
    for (const ch of targetChars) {
      let bits = "";
      try {
        bits = render(ch) || "";
      } catch {
        bits = "";
      }
      if (!bits) continue;
      if (!bitsToTargets.has(bits)) bitsToTargets.set(bits, []);
      bitsToTargets.get(bits).push(ch);
      pending.add(ch);
    }
    const mapping = /* @__PURE__ */ new Map();
    const started = now();
    let examined = 0;
    let timedOut = false;
    for (const candidate of candidates) {
      if (!pending.size) break;
      if (examined > 0 && examined % yieldEvery === 0) {
        if (now() - started > timeoutMs) {
          timedOut = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      examined++;
      let bits = "";
      try {
        bits = render(candidate) || "";
      } catch {
        bits = "";
      }
      if (!bits) continue;
      const hits = bitsToTargets.get(bits);
      if (!hits) continue;
      for (const target of hits) {
        if (!pending.has(target) || target === candidate) continue;
        mapping.set(target, candidate);
        pending.delete(target);
      }
    }
    return {
      mapping,
      total: targetChars.length,
      unresolved: Array.from(pending),
      timedOut,
      examined
    };
  }
  async function decodeSecretFonts(root, { timeoutMs = 6e3 } = {}) {
    const box = root && root.nodeType === 1 ? root : null;
    const doc = box && box.ownerDocument;
    if (!doc) return { mapped: 0, total: 0, decoded: false, timedOut: false };
    const elements = [];
    if (box.classList && box.classList.contains("font-cxsecret")) elements.push(box);
    for (const el of Array.from(box.querySelectorAll(".font-cxsecret"))) {
      if (!elements.includes(el)) elements.push(el);
    }
    if (!elements.length) return { mapped: 0, total: 0, decoded: false, timedOut: false };
    const faces = collectFontFaces(doc);
    const groups = /* @__PURE__ */ new Map();
    for (const element of elements) {
      let computedFamily = "";
      try {
        computedFamily = doc.defaultView.getComputedStyle(element).fontFamily || "";
      } catch {
        computedFamily = "";
      }
      const face = selectFace(element, faces, computedFamily);
      const key = face ? `face\0${face.family}\0${face.src}` : `family\0${computedFamily}`;
      if (!groups.has(key)) groups.set(key, { face, computedFamily, elements: [] });
      groups.get(key).elements.push(element);
    }
    let mapped = 0;
    let total = 0;
    let timedOut = false;
    const candidates = candidateChars();
    for (const group of groups.values()) {
      const nodes = [];
      for (const element of group.elements) collectTextNodes(element, nodes);
      const targetText = nodes.map((node) => node.nodeValue || "").join("");
      if (!targetText) continue;
      let fontSpec = group.computedFamily || "sans-serif";
      if (group.face) {
        const alias = await loadFaceAlias(doc, group.face);
        if (alias) fontSpec = `${quoteFamily(alias)}, ${fontSpec}`;
      }
      const render = makeRenderer(doc, fontSpec);
      if (!render) continue;
      let result;
      try {
        result = await matchGlyphs(
          Array.from(new Set(Array.from(targetText))),
          candidates,
          render,
          { timeoutMs }
        );
      } catch {
        continue;
      }
      total += result.total;
      mapped += result.mapping.size;
      if (result.timedOut) timedOut = true;
      for (const element of group.elements) {
        const elementNodes = collectTextNodes(element);
        if (replaceTextNodes(elementNodes, result.mapping)) {
          element.classList.remove("font-cxsecret");
        }
      }
    }
    return { mapped, total, decoded: mapped > 0, timedOut };
  }

  // src/engine.js
  var MONITOR_INTERVAL = 800;
  var MAX_CANDIDATES_ATTEMPTS = 40;
  var StudyEngine = class {
    constructor({ platform, config, log = () => {
    }, onStatus = () => {
    }, onRunningChange = () => {
    } }) {
      this.platform = platform;
      this.config = config;
      this.log = log;
      this.onStatus = onStatus;
      this.onRunningChange = onRunningChange;
      this.running = false;
      this.generation = 0;
      this.monitorTimer = null;
      this.handlingQuiz = false;
      this.quizAttemptCounts = /* @__PURE__ */ new Map();
      this.startedAt = 0;
      this.limitRequested = false;
      this.limitTriggeredMinutes = 0;
    }
    setConfig(nextConfig) {
      if (!nextConfig) return;
      this.config = nextConfig;
      if (typeof this.platform.updateConfig === "function") this.platform.updateConfig(nextConfig);
      if (this.running && this.limitRequested && !this.isLimitReached()) {
        this.limitRequested = false;
        if (typeof this.platform.cancelStopAfterCurrent === "function") this.platform.cancelStopAfterCurrent();
      }
    }
    status(phase, task, detail) {
      try {
        this.onStatus({ phase, task, detail });
      } catch {
      }
    }
    start(options = {}) {
      if (this.running) return false;
      const requestedStart = Number(options && typeof options === "object" ? options.startedAt : 0);
      this.startedAt = Number.isFinite(requestedStart) && requestedStart > 0 ? requestedStart : Date.now();
      this.limitRequested = false;
      this.limitTriggeredMinutes = 0;
      this.generation++;
      const generation = this.generation;
      this.running = true;
      this.quizAttemptCounts.clear();
      if (typeof this.platform.resetSession === "function") this.platform.resetSession();
      if (typeof this.platform.updateConfig === "function") this.platform.updateConfig(this.config);
      this.onRunningChange(true);
      this.status("scanning", "", "\u51C6\u5907\u5F00\u59CB");
      this.startMonitor(generation);
      this.checkLimit();
      if (!this.running || this.generation !== generation) return false;
      Promise.resolve().then(() => this.platform.run()).then(() => {
        if (this.generation !== generation) return;
        const limitStop = this.limitRequested;
        const limitMinutes = this.limitTriggeredMinutes || this.limitMinutes();
        this.finish(generation);
        if (limitStop) {
          this.log(`\u5DF2\u8FBE\u5230\u8FDE\u7EED\u5237\u8BFE\u65F6\u957F\u9650\u5236\uFF08${limitMinutes} \u5206\u949F\uFF09\uFF0C\u81EA\u52A8\u5237\u8BFE\u5DF2\u505C\u6B62\u3002`, "warn");
          this.status("idle", "", "\u5DF2\u8FBE\u5230\u8FDE\u7EED\u5237\u8BFE\u65F6\u957F\u9650\u5236\uFF0C\u5DF2\u505C\u6B62");
        }
      }).catch((error) => {
        if (this.generation !== generation) return;
        const message = error && error.message ? error.message : String(error || "\u672A\u77E5\u9519\u8BEF");
        if (error && error.name === "BlockedError") {
          this.log(`\u5DF2\u505C\u6B62\uFF1A${message}`, "warn");
          this.status("blocked", "", message);
        } else {
          this.log(`\u8FD0\u884C\u51FA\u9519\uFF1A${message}`, "error");
          this.status("error", "", `\u8FD0\u884C\u51FA\u9519\uFF1A${message}`);
        }
        this.finish(generation);
      });
      return true;
    }
    finish(generation) {
      if (this.generation !== generation) return;
      this.running = false;
      if (this.monitorTimer) {
        clearInterval(this.monitorTimer);
        this.monitorTimer = null;
      }
      this.handlingQuiz = false;
      this.onRunningChange(false);
    }
    stop() {
      if (!this.running) return;
      this.generation++;
      this.running = false;
      this.handlingQuiz = false;
      if (this.monitorTimer) {
        clearInterval(this.monitorTimer);
        this.monitorTimer = null;
      }
      if (typeof this.platform.stop === "function") this.platform.stop();
      this.status("idle", "", "\u5DF2\u505C\u6B62");
      this.onRunningChange(false);
    }
    halt(reason) {
      if (!this.running) return;
      const detail = reason || "\u9700\u8981\u624B\u52A8\u5904\u7406";
      this.log(`\u5DF2\u505C\u6B62\u81EA\u52A8\u5237\u8BFE\uFF1A${detail}`, "warn");
      this.stop();
      this.status("blocked", "\u9700\u8981\u624B\u52A8\u5904\u7406", detail);
    }
    startMonitor(generation) {
      if (this.monitorTimer) clearInterval(this.monitorTimer);
      this.monitorTimer = setInterval(() => {
        if (!this.running || this.generation !== generation) return;
        this.checkLimit();
        if (!this.running || this.generation !== generation) return;
        if (this.handlingQuiz) return;
        if (!this.config || !this.config.quiz || !this.config.quiz.enabled) return;
        this.tickQuiz(generation).catch((error) => {
          this.log(`\u5904\u7406\u9632\u5237\u9898\u65F6\u51FA\u9519\uFF1A${error && error.message ? error.message : error}`, "error");
        });
      }, MONITOR_INTERVAL);
    }
    limitMinutes() {
      const limit = this.config && this.config.limit;
      if (!limit || limit.enabled === false) return 0;
      const minutes = Number(limit.minutes);
      return Number.isFinite(minutes) && minutes > 0 ? minutes : 120;
    }
    isLimitReached(now = Date.now()) {
      const minutes = this.limitMinutes();
      return !!minutes && !!this.startedAt && now - this.startedAt >= minutes * 6e4;
    }
    checkLimit() {
      if (!this.running || this.limitRequested) return;
      const minutes = this.limitMinutes();
      if (!minutes || !this.startedAt || Date.now() - this.startedAt < minutes * 6e4) return;
      this.limitRequested = true;
      this.limitTriggeredMinutes = minutes;
      const activeTask = typeof this.platform.getCurrentTask === "function" ? this.platform.getCurrentTask() : null;
      this.log(
        activeTask ? `\u5DF2\u8FBE\u5230\u8FDE\u7EED\u5237\u8BFE\u65F6\u957F\u9650\u5236\uFF08${minutes} \u5206\u949F\uFF09\uFF0C\u5F53\u524D\u4EFB\u52A1\u64AD\u653E\u5B8C\u6210\u540E\u5C06\u81EA\u52A8\u505C\u6B62\u3002` : `\u5DF2\u8FBE\u5230\u8FDE\u7EED\u5237\u8BFE\u65F6\u957F\u9650\u5236\uFF08${minutes} \u5206\u949F\uFF09\uFF0C\u5C06\u81EA\u52A8\u505C\u6B62\u3002`,
        "warn"
      );
      if (typeof this.platform.requestStopAfterCurrent === "function") {
        this.platform.requestStopAfterCurrent();
      } else {
        this.stop();
        this.status("idle", "", "\u5DF2\u8FBE\u5230\u8FDE\u7EED\u5237\u8BFE\u65F6\u957F\u9650\u5236\uFF0C\u5DF2\u505C\u6B62");
      }
    }
    async tickQuiz(generation) {
      if (!this.running || this.generation !== generation || this.handlingQuiz) return;
      const docs = this.platform.getQuizDocuments();
      const boxes = findQuizBoxes(docs).filter((box2) => this.platform.isAllowedQuiz(box2));
      if (!boxes.length) return;
      const box = boxes[0];
      this.handlingQuiz = true;
      try {
        await this.handleQuiz(box, generation);
      } finally {
        this.handlingQuiz = false;
        if (this.running && this.generation === generation && typeof this.platform.resumeMedia === "function") {
          this.platform.resumeMedia();
        }
      }
    }
    async handleQuiz(box, generation) {
      if (box.querySelector && box.querySelector(".font-cxsecret")) {
        this.status("quiz", "\u9632\u5237\u9898", "\u6B63\u5728\u8FD8\u539F\u9898\u76EE\u5B57\u4F53");
        const fontResult = await decodeSecretFonts(box, { timeoutMs: 6e3 });
        if (!this.running || this.generation !== generation) return;
        if (fontResult.decoded) {
          this.log(`\u5B57\u4F53\u8FD8\u539F\u5B8C\u6210\uFF1A${fontResult.mapped}/${fontResult.total} \u4E2A\u5B57\u7B26`);
        } else {
          this.log("\u9898\u76EE\u5B57\u4F53\u672A\u80FD\u8FD8\u539F\uFF0C\u5C06\u5C1D\u8BD5\u4F9D\u636E\u53EF\u8BFB\u9009\u9879\u4F5C\u7B54\u3002", "warn");
        }
      }
      const quiz = extractQuiz(box);
      if (!quiz) return;
      if (quizResult(box) === "right") {
        await this.finishQuizBox(box, generation);
        return;
      }
      if (countQuestionGroups(box) > 1) {
        this.halt("\u68C0\u6D4B\u5230\u5305\u542B\u591A\u9053\u9898\u7684\u68C0\u6D4B\u9875\u9762\uFF0C\u65E0\u6CD5\u81EA\u52A8\u5904\u7406\uFF0C\u8BF7\u624B\u52A8\u5B8C\u6210");
        return;
      }
      if (!quiz.options.length || quiz.type === "fill") {
        this.halt("\u8FD9\u9053\u9632\u5237\u9898\u6CA1\u6709\u53EF\u81EA\u52A8\u9009\u62E9\u7684\u9009\u9879\uFF0C\u8BF7\u624B\u52A8\u5904\u7406");
        return;
      }
      if (!quiz.title) {
        this.halt("\u5F39\u9898\u6CA1\u6709\u8BFB\u53D6\u5230\u9898\u5E72\uFF0C\u8BF7\u624B\u52A8\u68C0\u67E5");
        return;
      }
      this.status("quiz", "\u9632\u5237\u9898", "\u6B63\u5728\u5904\u7406\u8BFE\u7A0B\u5F39\u9898");
      this.log(`\u53D1\u73B0\u5F39\u9898\uFF1A${quiz.title.slice(0, 80)}`);
      const maxAttempts = Math.max(1, Math.min(15, Number(this.config.quiz.maxAttempts) || 10));
      const aiOnly = this.config.quiz.strategy === "ai";
      const attempted = /* @__PURE__ */ new Map();
      let lastLabels = null;
      let solved = false;
      let boxGone = false;
      let haltReason = "";
      for (let attempt = 1; attempt <= maxAttempts && this.running && this.generation === generation; attempt++) {
        const live = findQuizBoxes(this.platform.getQuizDocuments()).find((candidate) => candidate === box || candidate.contains(box) || box.contains(candidate));
        if (!live) {
          boxGone = true;
          break;
        }
        const currentQuiz = extractQuiz(live) || quiz;
        if (!currentQuiz.options.length || countQuestionGroups(live) > 1) break;
        let labels = null;
        const useAi = this.shouldUseAi();
        if (useAi) {
          try {
            const answer = await askAi(currentQuiz, { ai: this.config.ai }, { wrongAnswers: lastLabels || [] });
            labels = answer && answer.labels;
          } catch (error) {
            this.log(`AI \u8C03\u7528\u5931\u8D25\uFF1A${error && error.message ? error.message : error}`, "warn");
            if (aiOnly) {
              haltReason = "AI \u8C03\u7528\u5931\u8D25\uFF0C\u5DF2\u505C\u6B62\u81EA\u52A8\u4F5C\u7B54\uFF0C\u8BF7\u624B\u52A8\u5904\u7406";
              break;
            }
          }
        }
        if (!labels || !labels.length || !labels.every((label) => currentQuiz.options.some((option2) => option2.label === label))) {
          if (aiOnly) {
            haltReason = "AI \u6CA1\u6709\u8FD4\u56DE\u6709\u6548\u9009\u9879\uFF0C\u5DF2\u505C\u6B62\u81EA\u52A8\u4F5C\u7B54\uFF0C\u8BF7\u624B\u52A8\u5904\u7406";
            break;
          }
          labels = this.nextFallbackAnswer(currentQuiz, attempted);
        }
        if (!labels) break;
        const key = answerKey(labels);
        if (attempted.has(key)) {
          if (aiOnly) {
            haltReason = "AI \u91CD\u590D\u7ED9\u51FA\u4E86\u5DF2\u7ECF\u5C1D\u8BD5\u8FC7\u7684\u7B54\u6848\uFF0C\u8BF7\u624B\u52A8\u5904\u7406";
            break;
          }
          labels = this.nextFallbackAnswer(currentQuiz, attempted);
          if (!labels) break;
        }
        const currentKey = answerKey(labels);
        attempted.set(currentKey, true);
        applyChoices(currentQuiz, labels);
        await sleep(260);
        if (!submitQuiz(currentQuiz)) {
          this.log("\u6CA1\u6709\u627E\u5230\u5F39\u9898\u7684\u63D0\u4EA4\u6309\u94AE\uFF0C\u8BF7\u624B\u52A8\u5904\u7406\u3002", "warn");
          haltReason = "\u6CA1\u6709\u627E\u5230\u5F39\u9898\u7684\u63D0\u4EA4\u6309\u94AE\uFF0C\u8BF7\u624B\u52A8\u5904\u7406";
          break;
        }
        const totalTries = (this.quizAttemptCounts.get(quiz.mark) || 0) + 1;
        this.quizAttemptCounts.set(quiz.mark, totalTries);
        if (totalTries > MAX_CANDIDATES_ATTEMPTS) {
          haltReason = "\u8FD9\u9053\u5F39\u9898\u5C1D\u8BD5\u6B21\u6570\u8FC7\u591A\uFF0C\u5DF2\u505C\u6B62\u81EA\u52A8\u4F5C\u7B54\uFF0C\u8BF7\u624B\u52A8\u5904\u7406";
          break;
        }
        this.log(`\u7B2C ${attempt} \u6B21\u4F5C\u7B54\uFF1A${labels.join("\u3001")}`);
        const result = await waitQuizResult(live, {
          timeout: 4500,
          interval: 150,
          shouldStop: () => !this.running || this.generation !== generation
        });
        if (result === "right") {
          this.log("\u5F39\u9898\u56DE\u7B54\u6B63\u786E");
          solved = true;
          break;
        }
        if (result === "wrong") {
          this.log(`\u56DE\u7B54\u9519\u8BEF\uFF0C\u7EE7\u7EED\u5C1D\u8BD5\uFF08\u7B2C ${attempt} \u6B21\uFF09`, "warn");
          lastLabels = labels;
          const cleared = await waitFor(() => {
            const now = quizResult(live);
            if (now === "right") return "right";
            if (now !== "wrong") return "cleared";
            return null;
          }, {
            timeout: 1e3,
            interval: 120,
            shouldStop: () => !this.running || this.generation !== generation
          });
          if (cleared === "right") {
            this.log("\u5F39\u9898\u56DE\u7B54\u6B63\u786E");
            solved = true;
            break;
          }
          await sleep(120);
          continue;
        }
        await sleep(700);
        const stillOpen = this.platform.getQuizDocuments().some((doc) => {
          const boxes = findQuizBoxes([doc]).filter((candidate) => this.platform.isAllowedQuiz(candidate));
          return boxes.some((candidate) => candidate === box || candidate.contains(box) || box.contains(candidate));
        });
        if (!stillOpen) {
          boxGone = true;
          break;
        }
        lastLabels = labels;
      }
      if (solved) {
        await this.finishQuizBox(box, generation);
      } else if (boxGone) {
        this.status("playing", "\u5B66\u4E60\u4EFB\u52A1", "\u7EE7\u7EED\u5B66\u4E60");
        return;
      } else if (haltReason) {
        this.halt(haltReason);
        return;
      } else {
        this.halt("\u5F39\u9898\u672A\u80FD\u5728\u9650\u5B9A\u6B21\u6570\u5185\u5B8C\u6210\uFF0C\u8BF7\u624B\u52A8\u5904\u7406");
        return;
      }
      if (this.running && this.generation === generation) {
        this.status("playing", "\u5B66\u4E60\u4EFB\u52A1", "\u7EE7\u7EED\u5B66\u4E60");
      }
    }
    shouldUseAi() {
      const strategy = this.config && this.config.quiz ? this.config.quiz.strategy : "smart";
      if (strategy === "sequence" || strategy === "attempt") return false;
      if (strategy === "ai") return true;
      return aiReady(this.config);
    }
    nextFallbackAnswer(quiz, attempted) {
      const candidates = quizCandidates(quiz);
      for (const labels of candidates) {
        if (!attempted.has(answerKey(labels))) return labels;
      }
      const all = [];
      const letters = quiz.options.map((option2) => option2.label);
      if (!letters.length) return null;
      for (const label of letters) all.push([label]);
      for (const labels of all) {
        if (!attempted.has(answerKey(labels))) return labels;
      }
      return null;
    }
    async finishQuizBox(box, generation) {
      if (!this.running || this.generation !== generation) return;
      await sleep(450);
      let button = findContinueButton(box);
      if (!button) {
        for (const doc of this.platform.getQuizDocuments()) {
          button = findContinueButton(doc);
          if (button) break;
        }
      }
      if (button) {
        try {
          button.click();
        } catch {
        }
        await sleep(500);
        return;
      }
      const close = findQuizCloseButton(box);
      if (close) {
        try {
          close.click();
        } catch {
        }
      }
    }
  };

  // src/platform/chaoxing.js
  var MEDIA_KINDS = [
    { kind: "video", re: /\/ananas\/modules\/video\//i },
    { kind: "audio", re: /\/ananas\/modules\/audio\//i }
  ];
  var MEDIA_LOAD_TIMEOUT = 18e3;
  var STALL_TIMEOUT = 65e3;
  var END_SETTLE_TIMEOUT = 6e4;
  var fallbackTaskKeys = /* @__PURE__ */ new WeakMap();
  var fallbackTaskSeq = 0;
  var BlockedError = class extends Error {
    constructor(message) {
      super(message);
      this.name = "BlockedError";
    }
  };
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
  function isChaoxingStudyPage(win = typeof window !== "undefined" ? window : null) {
    if (!win) return false;
    const top = safe(() => win.top, win);
    if (top !== win) return false;
    const host = safe(() => win.location.hostname, "");
    if (!/(^|\.)chaoxing\.com$/i.test(host)) return false;
    const path = safe(() => win.location.pathname, "");
    if (!/\/mycourse\/studentstudy\b|\/studentstudy\b/.test(path)) return false;
    const doc = safe(() => win.document);
    if (!doc) return false;
    return !!safe(() => doc.querySelector("#prev_tab, .prev_list, .posCatalog_name, .chapter_item, #chapterList"), null);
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
      let url = "";
      try {
        url = win.location.href;
      } catch {
        url = "";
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
    collectFrames(win, out, /* @__PURE__ */ new Set());
    return out;
  }
  function textOfNode(el) {
    if (!el) return "";
    return normalizeText(el.innerText || el.textContent || el.value || "");
  }
  function dataTaskId(el) {
    const data = safe(() => el.getAttribute("data"), "");
    if (!data) return "";
    try {
      const parsed = JSON.parse(data);
      if (!parsed || typeof parsed !== "object") return "";
      const id = parsed.jobid ?? parsed.objectid ?? parsed.objectId ?? parsed.id;
      return id ? String(id) : "";
    } catch {
      return "";
    }
  }
  function taskKeyOf(icon, wrapper, iframe) {
    const elements = [icon, wrapper, iframe].filter(Boolean);
    for (const el of elements) {
      const jobid = safe(() => el.getAttribute("jobid"), "") || safe(() => el.getAttribute("data-jobid"), "") || safe(() => el.getAttribute("data-objectid"), "");
      if (jobid) return `job:${jobid}`;
    }
    for (const el of elements) {
      const id = dataTaskId(el);
      if (id) return `job:${id}`;
    }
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
    const src = safe(() => iframe.getAttribute("src"), "") || safe(() => iframe.src, "");
    for (const item of MEDIA_KINDS) {
      if (item.re.test(src)) return item.kind;
    }
    const cls = safe(() => `${wrapper.className || ""} ${wrapper.querySelector("iframe")?.className || ""}`, "");
    if (/(^|\s)[^\s]*ans-insertvideo-online/.test(cls) || /module-video/.test(cls)) return "video";
    if (/module-audio/.test(cls)) return "audio";
    return "";
  }
  function readTaskState(icon, wrapper) {
    const wrapperClass = safe(() => String(wrapper.className || ""), "");
    if (/(?:^|\s)ans-job-finished(?:\s|$)/.test(wrapperClass)) return "done";
    const aria = safe(() => String(icon.getAttribute("aria-label") || "").trim(), "");
    if (aria) {
      if (/已完成/.test(aria)) return "done";
      if (/未完成/.test(aria)) return "todo";
    }
    return "todo";
  }
  function parseTocChapterId(el) {
    const onclick = safe(() => String(el.getAttribute("onclick") || ""), "");
    const nums = (onclick.match(/['"](\d+)['"]/g) || []).map((s) => s.replace(/['"]/g, ""));
    if (nums.length >= 3) return nums[2];
    const row = safe(() => el.closest(".posCatalog_select, .posCatalog_level, li"), null);
    const id = safe(() => String(row && row.id || ""), "");
    const m = id.match(/^cur(\d{3,})/);
    if (m) return m[1];
    const attr = safe(() => el.getAttribute("knowledgeid") || el.getAttribute("chapterid") || el.getAttribute("data-id") || "", "");
    return attr ? String(attr) : "";
  }
  function tocRowState(nameEl) {
    const row = safe(() => nameEl.closest(".posCatalog_select, .posCatalog_level, li"), null);
    if (!row) return "unknown";
    if (safe(() => row.querySelector(".catalog_points_sa"), null)) return "locked";
    if (safe(() => row.querySelector(".icon_Completed"), null)) return "done";
    if (safe(() => row.querySelector(".catalog_points_yi"), null)) return "todo";
    const unf = safe(() => row.querySelector(".jobUnfinishCount"), null);
    if (unf && String(unf.value || "") !== "0") return "todo";
    const hint = safe(() => {
      let out = "";
      for (const child of row.children) {
        if (child === nameEl || child.classList.contains("posCatalog_name")) continue;
        out += ` ${child.textContent || ""} ${child.getAttribute("title") || ""}`;
      }
      return out;
    }, "");
    if (/需完成之前|闯关任务点|未解锁|解锁后|未开放/.test(hint)) return "locked";
    if (/已完成|已学完/.test(hint)) return "done";
    if (/待完成|未完成|进行中/.test(hint)) return "todo";
    return "unknown";
  }
  function pageWindowForCall(frameWin) {
    return pageWindowOf(frameWin);
  }
  function createChaoxingPlatform({
    config: initialConfig,
    log = () => {
    },
    onStatus = () => {
    },
    win = typeof window !== "undefined" ? window : null,
    timings = {}
  }) {
    const timing = (name, fallback) => {
      const value = timings && timings[name];
      return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
    };
    const tabSwitchTimeout = timing("tabSwitch", 4500);
    const tabSettle = timing("tabSettle", 700);
    const tocSwitchTimeout = timing("tocSwitch", 2500);
    const tocRetryTimeout = timing("tocRetry", 7e3);
    const chapterSettle = timing("chapterSettle", 1e3);
    let config = initialConfig;
    let stopping = false;
    let stopAfterCurrent = false;
    let activeMedia = null;
    let activeTask = null;
    let failedToc = /* @__PURE__ */ new Set();
    let failedTasksThisChapter = /* @__PURE__ */ new Set();
    let completedTasksThisChapter = /* @__PURE__ */ new Set();
    function say(message, level = "info") {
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
      const root = safe(() => box.closest(".ans-videoquiz, #videoquiz, .ans-videoquiz-wrap, .videoquiz-box, .ans-videoquiz-container, .ans-job-video-quiz"), null);
      if (root) return true;
      if (safe(() => !!box.querySelector(".ans-videoquiz-opt, .ans-videoquiz-btn, .ans-videoquiz-continue, #videoquiz-submit"), false)) return true;
      const url = safe(() => box.ownerDocument.defaultView.location.href, "");
      return /\/ananas\/modules\/(video|audio)\//i.test(url);
    }
    function anyQuizOpen() {
      const docs = getQuizDocuments();
      return findQuizBoxes(docs).some(isAllowedQuiz);
    }
    function currentChapterId() {
      let text = "";
      text += ` ${safe(() => win.location.search, "")}`;
      const cards = allFrames().find((frame) => /\/knowledge\/cards\b/i.test(frame.url) || safe(() => !!frame.doc.querySelector("#cardId"), false));
      if (cards) text += ` ${safe(() => cards.url, "")}`;
      const m = text.match(/(?:chapterId|knowledgeid|knowledgeId)=(\d+)/i);
      if (m) return m[1];
      const html = safe(() => win.document.documentElement?.innerHTML || "", "");
      const mm = html.match(/stu_knowledgeId\s*=\s*"?(\d+)/);
      return mm ? mm[1] : "";
    }
    function cardsFrame() {
      return allFrames().find((frame) => /\/knowledge\/cards\b/i.test(frame.url) || safe(() => !!frame.doc.querySelector("#cardId"), false)) || null;
    }
    function readCardsCardId() {
      const frame = cardsFrame();
      if (!frame) return "";
      const el = safe(() => frame.doc.querySelector("#cardId"), null);
      if (!el) return "";
      return oneLine(String(el.value || el.innerText || el.textContent || ""));
    }
    function listTabs() {
      const doc = win.document;
      if (!doc) return [];
      const sections = [];
      const seen = /* @__PURE__ */ new Set();
      const push = (el) => {
        if (seen.has(el)) return;
        seen.add(el);
        const onclick = safe(() => String(el.getAttribute("onclick") || ""), "");
        const cardid = safe(() => String(el.getAttribute("cardid") || el.getAttribute("data-cardid") || ""), "");
        if (!cardid && !/changeDisplayContent\s*\(/.test(onclick)) return;
        const text = oneLine(textOfNode(el)).slice(0, 40);
        sections.push({ el, cardid, text, onclick, index: sections.length });
      };
      for (const el of doc.querySelectorAll("#prev_tab li, .prev_list li")) push(el);
      if (!sections.length) {
        for (const el of doc.querySelectorAll('[onclick*="changeDisplayContent"]')) {
          if (el.closest("#prev_tab, .prev_list")) push(el);
        }
      }
      return sections;
    }
    function markTabActive() {
      const doc = win.document;
      if (!doc) return;
      for (const el of doc.querySelectorAll("#prev_tab li, .prev_list li")) {
        const active = safe(() => el.classList.contains("active") || el.classList.contains("cur") || safe(() => String(el.className).includes("on")), false);
        if (active) el.setAttribute("data-course-autopilot-active", "1");
      }
    }
    function moduleIframe(wrapper) {
      const iframes = safe(() => Array.from(wrapper.querySelectorAll("iframe")), []) || [];
      if (!iframes.length) return null;
      const media = iframes.find((iframe) => {
        const src = safe(() => iframe.getAttribute("src"), "") || safe(() => iframe.src, "");
        return MEDIA_KINDS.some((item) => item.re.test(src));
      });
      if (media) return media;
      const module = iframes.find((iframe) => /\/ananas\/modules\//i.test(safe(() => iframe.getAttribute("src"), "") || safe(() => iframe.src, "")));
      return module || iframes[0];
    }
    function inventoryMediaTasks() {
      const tasks = [];
      let taskIndex = 0;
      const seenIcons = /* @__PURE__ */ new Set();
      const usedKeys = /* @__PURE__ */ new Map();
      for (const frame of allFrames()) {
        const icons = safe(() => frame.doc.querySelectorAll(".ans-job-icon"), []) || [];
        for (const icon of icons) {
          if (seenIcons.has(icon)) continue;
          seenIcons.add(icon);
          const wrapper = safe(() => icon.closest(".ans-attach-ct") || icon.closest("[jobid]") || icon.parentElement, null);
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
              if (completedTasksThisChapter.has(key)) return "done";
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
      if (completedTasksThisChapter.has(task.key)) return "done";
      const fresh = findTask(task.key);
      if (fresh) return fresh.state;
      if (!task.icon || !safe(() => task.icon.isConnected, false)) return "unknown";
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
      const host = safe(() => win.location.hostname, "");
      const path = safe(() => win.location.pathname, "");
      if (/passport\d*\.chaoxing\.com$/i.test(host) || /\/login\b/i.test(path)) {
        return "\u767B\u5F55\u72B6\u6001\u5DF2\u5931\u6548\uFF0C\u8BF7\u5148\u767B\u5F55\u5B66\u4E60\u901A\u540E\u518D\u542F\u52A8\u3002";
      }
      for (const doc of docs) {
        const loginVisible = safe(() => {
          const phone = doc.querySelector('#phone, input[name="uname"]');
          const pwd = doc.querySelector('#pwd, input[type="password"]');
          return !!phone && !!pwd && isVisible(phone) && isVisible(pwd);
        }, false);
        if (loginVisible) return "\u767B\u5F55\u72B6\u6001\u5DF2\u5931\u6548\uFF0C\u8BF7\u5148\u767B\u5F55\u5B66\u4E60\u901A\u540E\u518D\u542F\u52A8\u3002";
        const text = safe(() => normalizeText(doc.body?.innerText || ""), "");
        if (!text) continue;
        if (/为保障您的账号安全[，,]?\s*请输入验证码/.test(text)) return "\u9875\u9762\u51FA\u73B0\u4E86\u56FE\u5F62\u9A8C\u8BC1\u7801\uFF0C\u8BF7\u624B\u52A8\u5B8C\u6210\u9A8C\u8BC1\u540E\u518D\u7EE7\u7EED\u3002";
        if (/本次学习时长已达上限|请休息\s*\d+\s*分钟/.test(text)) return "\u672C\u6B21\u5B66\u4E60\u65F6\u957F\u5DF2\u8FBE\u4E0A\u9650\uFF0C\u8BF7\u7A0D\u540E\u518D\u7EE7\u7EED\u3002";
        if (/今日视频任务点完成数已达上限/.test(text)) return "\u4ECA\u65E5\u89C6\u9891\u4EFB\u52A1\u70B9\u5B8C\u6210\u6570\u5DF2\u8FBE\u4E0A\u9650\uFF0C\u8BF7\u660E\u5929\u518D\u7EE7\u7EED\u3002";
        if (/请完成人脸识别|请进行人脸识别|需要人脸识别/.test(text)) return "\u9875\u9762\u8981\u6C42\u4EBA\u8138\u8BC6\u522B\u6216\u6293\u62CD\uFF0C\u8BF7\u624B\u52A8\u5904\u7406\u540E\u7EE7\u7EED\u3002";
        if (/请拖动滑块|拖动滑块完成拼图|请完成安全验证/.test(text)) return "\u9875\u9762\u8981\u6C42\u5B8C\u6210\u5B89\u5168\u9A8C\u8BC1\uFF0C\u8BF7\u624B\u52A8\u5904\u7406\u540E\u7EE7\u7EED\u3002";
      }
      return "";
    }
    function isTabSwitchTarget(tab, cardId) {
      if (!tab) return false;
      if (tab.cardid && cardId) return String(tab.cardid) === String(cardId);
      if (!tab.cardid && tab.el) {
        return safe(() => tab.el.classList.contains("active") || tab.el.classList.contains("cur") || tab.el.getAttribute("data-course-autopilot-active") === "1", false);
      }
      return false;
    }
    async function switchTab(tab) {
      const currentCard = readCardsCardId();
      if (tab.cardid && currentCard && String(tab.cardid) === String(currentCard)) return true;
      if (isTabSwitchTarget(tab, currentCard)) return true;
      say(`\u5207\u6362\u9875\u9762\uFF1A${tab.text || tab.cardid || "\u5185\u5BB9\u9875"}`);
      const beforeCard = currentCard;
      const beforeUrl = safe(() => win.location.href, "");
      try {
        tab.el.click();
      } catch {
      }
      const ok = await waitFor(() => {
        if (stopping) return false;
        const nowCard = readCardsCardId();
        if (tab.cardid && nowCard && String(nowCard) === String(tab.cardid)) return true;
        if (!tab.cardid && nowCard && nowCard !== beforeCard) return true;
        if (!tab.cardid && safe(() => win.location.href, "") !== beforeUrl) return true;
        return false;
      }, { timeout: tabSwitchTimeout, interval: Math.min(250, Math.max(20, tabSwitchTimeout)), shouldStop: () => stopping });
      if (ok) {
        await delay(tabSettle);
        return true;
      }
      say(`\u9875\u9762\u5207\u6362\u6CA1\u6709\u786E\u8BA4\u6210\u529F\uFF1A${tab.text || tab.cardid || "\u672A\u77E5\u9875\u9762"}`, "warn");
      return false;
    }
    function findMedia(task) {
      const moduleDoc = safe(() => task.iframe.contentDocument, null);
      if (moduleDoc) {
        const direct = safe(() => moduleDoc.querySelector("video, audio"), null);
        if (direct) return direct;
        const nested = allFrames().find((frame) => frame.win === safe(() => task.iframe.contentWindow, null));
        if (nested) {
          const found = safe(() => nested.doc.querySelector("video, audio"), null);
          if (found) return found;
        }
      }
      const moduleWindow = safe(() => task.iframe.contentWindow, null);
      if (moduleWindow) {
        for (const frame of framesOf(moduleWindow)) {
          const found = safe(() => frame.doc.querySelector("video, audio"), null);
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
        if (typeof isUnFinishJob !== "function") continue;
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
          media.dataset.courseAutopilotHooked = "1";
          media.addEventListener("ratechange", () => {
            if (stopping) return;
            const latest = config && config.playback ? config.playback : {};
            const rate = clamp(Number(latest.speed) || 1, 0.5, 2);
            if (Math.abs((media.playbackRate || 1) - rate) > 0.01) {
              try {
                media.playbackRate = rate;
              } catch {
              }
            }
          });
        } catch {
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
        if (promise && typeof promise.catch === "function") {
          promise.then(() => {
            if (activeMedia === media) setupMedia(media);
          }).catch(() => {
          });
        }
      } catch {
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
        say(`${task.kind === "video" ? "\u89C6\u9891" : "\u97F3\u9891"}\u4EFB\u52A1\u52A0\u8F7D\u8D85\u65F6\uFF0C\u6682\u65F6\u8DF3\u8FC7\u3002`, "warn");
        failedTasksThisChapter.add(task.key);
        return false;
      }
      activeTask = task;
      activeMedia = media;
      setupMedia(media);
      tryPlay(media);
      const label = task.kind === "video" ? "\u89C6\u9891" : "\u97F3\u9891";
      onStatus({ phase: "playing", task: `${label}\u4EFB\u52A1`, detail: "\u6B63\u5728\u64AD\u653E\uFF0C\u9047\u5230\u5F39\u9898\u4F1A\u81EA\u52A8\u5904\u7406" });
      say(`\u5F00\u59CB\u64AD\u653E${label}\u4EFB\u52A1${task.key ? `\uFF08${task.key}\uFF09` : ""}`);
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
        if (state === "done") {
          completedTasksThisChapter.add(task.key);
          say(`${label}\u4EFB\u52A1\u5DF2\u5B8C\u6210`);
          activeTask = null;
          activeMedia = null;
          return true;
        }
        if (taskReportedDone(task)) {
          completedTasksThisChapter.add(task.key);
          say(`${label}\u4EFB\u52A1\u5DF2\u5B8C\u6210`);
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
              say(`${label}\u64AD\u653E\u7ED3\u675F\u4F46\u4EFB\u52A1\u70B9\u8FD8\u6CA1\u6709\u53D8\u6210\u5DF2\u5B8C\u6210\uFF0C\u6682\u65F6\u8DF3\u8FC7\u3002`, "warn");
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
              const now2 = Number(current.currentTime) || 0;
              if (now2 > lastTime + 0.15) {
                lastTime = now2;
                stalledSince = Date.now();
                stallRetries = 0;
                playbackRetries = 0;
              } else if (Date.now() - stalledSince > STALL_TIMEOUT) {
                stallRetries++;
                if (stallRetries > 2) {
                  say(`${label}\u4EFB\u52A1\u64AD\u653E\u505C\u6EDE\uFF0C\u6682\u65F6\u8DF3\u8FC7\uFF08\u53EF\u4EE5\u7A0D\u540E\u624B\u52A8\u68C0\u67E5\u7F51\u7EDC\u6216\u9875\u9762\uFF09\u3002`, "warn");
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
        if (now - lastStatusAt > 3e3) {
          lastStatusAt = now;
          const duration = Number(current.duration) || 0;
          const time = Number(current.currentTime) || 0;
          const progress = duration > 0 ? ` ${Math.min(100, Math.floor(time / duration * 100))}%` : "";
          onStatus({
            phase: "playing",
            task: `${label}\u4EFB\u52A1`,
            detail: current.ended ? "\u7B49\u5F85\u4EFB\u52A1\u70B9\u5B8C\u6210\u786E\u8BA4" : `\u5DF2\u64AD\u653E${progress}${current.paused ? "\uFF08\u5DF2\u6682\u505C\uFF09" : ""}`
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
        const task = tasks.find((item) => item.state !== "done" && !failedTasksThisChapter.has(item.key));
        if (!task) return tasks.every((item) => item.state === "done");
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
      failedTasksThisChapter = /* @__PURE__ */ new Set();
      completedTasksThisChapter = /* @__PURE__ */ new Set();
      const tabs = listTabs();
      if (!tabs.length) {
        const block = detectBlock();
        if (block) throw new BlockedError(block);
        return processCurrentPage();
      }
      const seen = /* @__PURE__ */ new Set();
      let complete = true;
      for (let pass = 0; pass < 4; pass++) {
        if (stopping || stopAfterCurrent) return false;
        const currentTabs = listTabs();
        const pending = currentTabs.map((tab, index) => ({ key: tabKeyOf(tab, index), tab })).filter((item) => !seen.has(item.key));
        if (!pending.length) break;
        for (const { key } of pending) {
          if (seen.has(key)) continue;
          seen.add(key);
          if (stopping || stopAfterCurrent) return false;
          let tab = findTabByKey(key);
          if (!tab) {
            complete = false;
            say(`\u5185\u5BB9\u9875\u5DF2\u6D88\u5931\uFF0C\u65E0\u6CD5\u786E\u8BA4\u4EFB\u52A1\u70B9\uFF1A${key}`, "warn");
            continue;
          }
          const tabLabel = tab.text || tab.cardid || "\u672A\u77E5\u9875\u9762";
          let switched = await switchTab(tab);
          if (!switched && !stopping && !stopAfterCurrent) {
            tab = findTabByKey(key);
            if (tab) switched = await switchTab(tab);
          }
          if (stopping || stopAfterCurrent) return false;
          if (!switched) {
            complete = false;
            say(`\u672A\u80FD\u5207\u6362\u5230\u5185\u5BB9\u9875\uFF1A${tabLabel}\uFF0C\u4E0D\u4F1A\u81EA\u52A8\u8FDB\u5165\u4E0B\u4E00\u7AE0\u3002`, "warn");
            continue;
          }
          const block = detectBlock();
          if (block) throw new BlockedError(block);
          await delay(500);
          const pageComplete = await processCurrentPage();
          if (stopping || stopAfterCurrent) return false;
          if (!pageComplete) {
            complete = false;
            say(`\u5185\u5BB9\u9875\u4ECD\u6709\u672A\u5B8C\u6210\u7684\u4EFB\u52A1\u70B9\uFF1A${tabLabel}`, "warn");
          }
          while (anyQuizOpen() && !stopping) {
            const block2 = detectBlock();
            if (block2) throw new BlockedError(block2);
            await delay(500);
          }
          if (stopping || stopAfterCurrent) return false;
        }
      }
      const remaining = listTabs().map((tab, index) => tabKeyOf(tab, index)).filter((key) => !seen.has(key));
      if (remaining.length) {
        complete = false;
        say(`\u4ECD\u6709\u672A\u68C0\u67E5\u7684\u5185\u5BB9\u9875\uFF1A${remaining.join("\u3001")}\uFF0C\u4E0D\u4F1A\u81EA\u52A8\u8FDB\u5165\u4E0B\u4E00\u7AE0\u3002`, "warn");
      }
      return complete;
    }
    function tocItems() {
      const doc = win.document;
      if (!doc) return [];
      const names = safe(() => Array.from(doc.querySelectorAll(".posCatalog_name, .posCatalog_level a")), []) || [];
      const seen = /* @__PURE__ */ new Set();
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
          key: id || text.replace(/^\d+(?:\.\d+)*\s*/, "").slice(0, 40)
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
          const active2 = hits.find((index) => safe(() => {
            const row = items[index].el.closest(".posCatalog_select, .posCatalog_level, li");
            return row && /posCatalog_(click|active|cur|current)|\b(active|cur|current|selected)\b/i.test(String(row.className || ""));
          }, false));
          return active2 !== void 0 ? active2 : hits[0];
        }
      }
      const active = items.findIndex((item) => safe(() => {
        const row = item.el.closest(".posCatalog_select, .posCatalog_level, li");
        return /posCatalog_(click|active|cur|current)|\b(active|cur|current|selected)\b/i.test(`${item.el.className || ""} ${row?.className || ""}`);
      }, false));
      if (active >= 0) return active;
      const pageText = safe(() => oneLine(win.document.body?.innerText || "").slice(0, 1e3), "");
      if (pageText) {
        const byText = items.findIndex((item) => {
          const name = item.text.replace(/^\d+(?:\.\d+)*\s*/, "").trim();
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
        say("\u6CA1\u80FD\u5B9A\u4F4D\u5230\u76EE\u5F55\u4E2D\u7684\u5F53\u524D\u7AE0\u8282\uFF0C\u65E0\u6CD5\u81EA\u52A8\u5207\u7AE0\u3002", "warn");
        return null;
      }
      for (let i = currentIndex + 1; i < items.length; i++) {
        const item = items[i];
        if (item.state === "locked" || item.state === "done") continue;
        if (failedToc.has(item.key)) continue;
        return item;
      }
      return null;
    }
    async function gotoChapter(item) {
      const beforeChapter = currentChapterId();
      const beforeCards = cardsFrame()?.url || "";
      const beforeHref = safe(() => win.location.href, "");
      say(`\u524D\u5F80\u4E0B\u4E00\u7AE0\uFF1A${item.text || item.id || "\u672A\u547D\u540D\u7AE0\u8282"}`);
      try {
        item.el.click();
      } catch {
      }
      const changed = () => {
        if (stopping) return false;
        const chapter = currentChapterId();
        if (item.id && chapter && chapter === item.id) return true;
        if (beforeChapter && chapter && chapter !== beforeChapter) return true;
        const cards = cardsFrame()?.url || "";
        if (cards && cards !== beforeCards) return true;
        if (!beforeChapter && safe(() => win.location.href, "") !== beforeHref) return true;
        return false;
      };
      let ok = await waitFor(changed, { timeout: tocSwitchTimeout, interval: 250, shouldStop: () => stopping });
      if (!ok) {
        triggerInlineEvent(item.el, pageWindowForCall(win));
        ok = await waitFor(changed, { timeout: tocRetryTimeout, interval: 300, shouldStop: () => stopping });
      }
      if (!ok) {
        failedToc.add(item.key);
        say(`\u7AE0\u8282\u5207\u6362\u6CA1\u6709\u786E\u8BA4\u6210\u529F\uFF1A${item.text || item.id || "\u672A\u77E5\u7AE0\u8282"}`, "warn");
        return false;
      }
      await delay(chapterSettle);
      return true;
    }
    async function run() {
      if (stopping || stopAfterCurrent) return;
      if (!isChaoxingStudyPage(win)) {
        say("\u5F53\u524D\u4E0D\u5728\u5B66\u4E60\u901A\u5B66\u4E60\u9875\u9762\uFF0C\u65E0\u6CD5\u542F\u52A8\u3002", "warn");
        onStatus({ phase: "idle", task: "", detail: "\u8BF7\u5148\u6253\u5F00\u5B66\u4E60\u901A\u8BFE\u7A0B\u5B66\u4E60\u9875\u9762" });
        return;
      }
      say("\u5F00\u59CB\u626B\u63CF\u8BFE\u7A0B\u5185\u5BB9...");
      onStatus({ phase: "scanning", task: "", detail: "\u6B63\u5728\u626B\u63CF\u8BFE\u7A0B\u5185\u5BB9" });
      let chapterRounds = 0;
      while (!stopping && !stopAfterCurrent) {
        const block = detectBlock();
        if (block) throw new BlockedError(block);
        const chapter = currentChapterId();
        say(`\u5F00\u59CB\u5904\u7406\u7AE0\u8282${chapter ? `\uFF08${chapter}\uFF09` : ""}`);
        onStatus({ phase: "scanning", task: "", detail: "\u6B63\u5728\u68C0\u67E5\u5F53\u524D\u7AE0\u8282" });
        const complete = await processChapter();
        if (stopping || stopAfterCurrent) break;
        if (!complete) {
          throw new BlockedError("\u5F53\u524D\u7AE0\u8282\u8FD8\u6709\u672A\u5B8C\u6210\u6216\u65E0\u6CD5\u786E\u8BA4\u7684\u4EFB\u52A1\u70B9\uFF0C\u5DF2\u505C\u6B62\u81EA\u52A8\u5207\u7AE0\u3002\u8BF7\u624B\u52A8\u5904\u7406\u540E\u518D\u7EE7\u7EED\u3002");
        }
        const next = findNextTocItem();
        if (!next) {
          say("\u540E\u9762\u6CA1\u6709\u53D1\u73B0\u53EF\u7EE7\u7EED\u7684\u7AE0\u8282\uFF0C\u81EA\u52A8\u5237\u8BFE\u7ED3\u675F\u3002");
          onStatus({ phase: "done", task: "", detail: "\u5F53\u524D\u8BFE\u7A0B\u540E\u9762\u6CA1\u6709\u53EF\u7EE7\u7EED\u5B66\u4E60\u7684\u7AE0\u8282" });
          break;
        }
        const moved = await gotoChapter(next);
        if (stopping || stopAfterCurrent) break;
        if (!moved) {
          await delay(800);
          const fallback = findNextTocItem();
          if (!fallback) {
            say("\u6CA1\u6709\u627E\u5230\u4E0B\u4E00\u4E2A\u53EF\u5207\u6362\u7684\u7AE0\u8282\uFF0C\u81EA\u52A8\u5237\u8BFE\u7ED3\u675F\u3002");
            onStatus({ phase: "done", task: "", detail: "\u5F53\u524D\u8BFE\u7A0B\u540E\u9762\u6CA1\u6709\u53EF\u5207\u6362\u7684\u7AE0\u8282" });
            break;
          }
          continue;
        }
        chapterRounds++;
        if (chapterRounds > 300) {
          say("\u7AE0\u8282\u5904\u7406\u6570\u91CF\u5DF2\u8FBE\u4E0A\u9650\uFF0C\u5DF2\u505C\u6B62\u3002", "warn");
          onStatus({ phase: "done", task: "", detail: "\u5DF2\u5904\u7406\u5927\u91CF\u7AE0\u8282\uFF0C\u81EA\u52A8\u505C\u6B62" });
          break;
        }
        await delay(1200);
      }
      if (stopping) {
        onStatus({ phase: "idle", task: "", detail: "\u5DF2\u505C\u6B62" });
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
      failedToc = /* @__PURE__ */ new Set();
      failedTasksThisChapter = /* @__PURE__ */ new Set();
      completedTasksThisChapter = /* @__PURE__ */ new Set();
    }
    function updateConfig(nextConfig) {
      if (nextConfig) config = nextConfig;
    }
    return {
      name: "chaoxing",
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

  // src/theme.js
  var ACCENT_OPTIONS = [
    { value: "blue", label: "\u84DD\u8272", base: "#2563eb", hover: "#1d4ed8", active: "#1e40af" },
    { value: "red", label: "\u7EA2\u8272", base: "#dc2626", hover: "#b91c1c", active: "#991b1b" },
    { value: "green", label: "\u7EFF\u8272", base: "#15803d", hover: "#166534", active: "#14532d" },
    { value: "orange", label: "\u6A59\u8272", base: "#c2410c", hover: "#9a3412", active: "#7c2d12" },
    { value: "purple", label: "\u7D2B\u8272", base: "#7c3aed", hover: "#6d28d9", active: "#5b21b6" },
    { value: "black", label: "\u9ED1\u8272", base: "#111111", hover: "#333333", active: "#000000" }
  ];
  var DEFAULT_ACCENT = "blue";
  var ACCENT_VALUES = ACCENT_OPTIONS.map((option2) => option2.value);
  function resolveAccent(value) {
    return ACCENT_OPTIONS.find((option2) => option2.value === value) || ACCENT_OPTIONS[0];
  }

  // src/store.js
  var STORAGE_KEYS = {
    config: "course-autopilot:config:v1",
    running: "course-autopilot:running:v1",
    startedAt: "course-autopilot:started-at:v1"
  };
  var DEFAULT_CONFIG = {
    version: 1,
    playback: {
      speed: 1.5,
      muted: true
    },
    quiz: {
      enabled: true,
      strategy: "smart",
      maxAttempts: 10
    },
    ai: {
      endpoint: "",
      model: "",
      apiKey: ""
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
  function sanitizeConfig(input) {
    const src = input && typeof input === "object" ? input : {};
    const playback = src.playback && typeof src.playback === "object" ? src.playback : {};
    const quiz = src.quiz && typeof src.quiz === "object" ? src.quiz : {};
    const ai = src.ai && typeof src.ai === "object" ? src.ai : {};
    const limit = src.limit && typeof src.limit === "object" ? src.limit : {};
    const ui = src.ui && typeof src.ui === "object" ? src.ui : {};
    const strategy = ["smart", "ai", "sequence"].includes(quiz.strategy) ? quiz.strategy : DEFAULT_CONFIG.quiz.strategy;
    const limitMinutes = limit.minutes === "" || limit.minutes == null ? DEFAULT_CONFIG.limit.minutes : Math.round(clamp(limit.minutes, 1, 1440, DEFAULT_CONFIG.limit.minutes));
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
        endpoint: String(ai.endpoint || "").trim(),
        model: String(ai.model || "").trim(),
        apiKey: String(ai.apiKey || "").trim()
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
      if (typeof GM_getValue === "function") return GM_getValue(key, fallback);
      const raw = localStorage.getItem(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  }
  function defaultSet(key, value) {
    try {
      if (typeof GM_setValue === "function") {
        GM_setValue(key, value);
        return;
      }
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
    }
  }
  function createStore(get = defaultGet, set = defaultSet) {
    return {
      loadConfig() {
        try {
          const raw = get(STORAGE_KEYS.config, null);
          return sanitizeConfig(typeof raw === "string" ? JSON.parse(raw) : raw);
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
          return raw === true || raw === "true";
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
        const timestamp2 = Number(value);
        set(STORAGE_KEYS.startedAt, Number.isFinite(timestamp2) && timestamp2 > 0 ? timestamp2 : null);
      }
    };
  }

  // src/ui.js
  var PANEL_ID = "course-autopilot-root";
  var MAX_LOGS = 80;
  var DRAG_MARGIN = 8;
  var DRAG_THRESHOLD = 4;
  var SPEED_OPTIONS = [1, 1.25, 1.5, 2];
  var RESTORE_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" height="24" viewBox="0 -960 960 960" width="24"><path d="m226-559 78 33q14-28 29-54t33-52l-56-11-84 84Zm142 83 114 113q42-16 90-49t90-75q70-70 109.5-155.5T806-800q-72-5-158 34.5T492-656q-42 42-75 90t-49 90Zm155-121.5q0-33.5 23-56.5t57-23q34 0 57 23t23 56.5q0 33.5-23 56.5t-57 23q-34 0-57-23t-23-56.5ZM565-220l84-84-11-56q-26 18-52 32.5T532-299l33 79Zm313-653q19 121-23.5 235.5T708-419l20 99q4 20-2 39t-20 33L538-80l-84-197-171-171-197-84 167-168q14-14 33.5-20t39.5-2l99 20q104-104 218-147t235-24ZM157-321q35-35 85.5-35.5T328-322q35 35 34.5 85.5T327-151q-25 25-83.5 43T82-76q14-103 32-161.5t43-83.5Zm57 56q-10 10-20 36.5T180-175q27-4 53.5-13.5T270-208q12-12 13-29t-11-29q-12-12-29-11.5T214-265Z"/></svg>';
  var RESTORE_ICON_URL = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(RESTORE_ICON_SVG)}`;
  var PHASE_LABELS = {
    idle: "\u5DF2\u505C\u6B62",
    scanning: "\u68C0\u67E5\u4E2D",
    playing: "\u64AD\u653E\u4E2D",
    quiz: "\u5904\u7406\u5F39\u9898",
    done: "\u5DF2\u5B8C\u6210",
    blocked: "\u9700\u624B\u52A8\u5904\u7406",
    error: "\u8FD0\u884C\u51FA\u9519"
  };
  var STYLES = `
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
    const el = doc.createElement("option");
    el.value = value;
    el.textContent = label;
    return el;
  }
  function timestamp() {
    const d = /* @__PURE__ */ new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  function createPanel({ config, onStart = () => false, onStop = () => {
  }, onConfigChange = () => {
  }, doc = document } = {}) {
    const win = doc.defaultView || (typeof window !== "undefined" ? window : null);
    const host = doc.createElement("div");
    host.id = PANEL_ID;
    host.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483000;";
    const shadow = typeof host.attachShadow === "function" ? host.attachShadow({ mode: "open" }) : host;
    const style = doc.createElement("style");
    style.textContent = STYLES;
    shadow.appendChild(style);
    const shell = createElement(doc, "div", "cap-shell");
    shell.setAttribute("role", "region");
    shell.setAttribute("aria-label", "Courselerator");
    shadow.appendChild(shell);
    const head = createElement(doc, "div", "cap-head");
    const title = createElement(doc, "div", "cap-title");
    const dot = createElement(doc, "span", "cap-dot");
    const titleLabel = createElement(doc, "span", "", "Courselerator");
    title.append(dot, titleLabel);
    const headActions = createElement(doc, "div", "cap-head-actions");
    const settingsToggle = createElement(doc, "button", "cap-link", "\u8BBE\u7F6E");
    settingsToggle.type = "button";
    settingsToggle.setAttribute("aria-expanded", "false");
    settingsToggle.setAttribute("aria-controls", "cap-settings");
    const minimize = createElement(doc, "button", "cap-link", "\u6536\u8D77");
    minimize.type = "button";
    headActions.append(settingsToggle, minimize);
    head.append(title, headActions);
    shell.appendChild(head);
    const mainView = createElement(doc, "div", "cap-view cap-main-view");
    mainView.id = "cap-main";
    shell.appendChild(mainView);
    const statusRow = createElement(doc, "div", "cap-status-row");
    const statusText = createElement(doc, "span", "cap-status", "\u5F85\u673A");
    const taskText = createElement(doc, "span", "cap-task", "");
    statusRow.append(statusText, taskText);
    mainView.appendChild(statusRow);
    const detail = createElement(doc, "div", "cap-detail", "\u6253\u5F00\u8BFE\u7A0B\u5B66\u4E60\u9875\u9762\u540E\u5F00\u59CB\u3002");
    mainView.appendChild(detail);
    const startButton = createElement(doc, "button", "cap-btn", "\u5F00\u59CB\u81EA\u52A8\u5237\u8BFE");
    startButton.type = "button";
    mainView.appendChild(startButton);
    const logBox = createElement(doc, "div", "cap-log");
    logBox.setAttribute("aria-label", "\u8FD0\u884C\u8BB0\u5F55");
    const emptyLog = createElement(doc, "div", "cap-empty", "\u6682\u65E0\u8FD0\u884C\u8BB0\u5F55");
    logBox.appendChild(emptyLog);
    mainView.appendChild(logBox);
    const settingsView = createElement(doc, "div", "cap-view cap-settings-view");
    settingsView.id = "cap-settings";
    settingsView.hidden = true;
    shell.appendChild(settingsView);
    settingsView.appendChild(createElement(doc, "div", "cap-settings-title", "\u64AD\u653E"));
    const speedField = createElement(doc, "label", "cap-field");
    speedField.appendChild(createElement(doc, "span", "", "\u64AD\u653E\u500D\u901F"));
    const speedSelect = createElement(doc, "select", "cap-select");
    for (const value of SPEED_OPTIONS) speedSelect.appendChild(option(doc, String(value), `${value}x`));
    speedField.appendChild(speedSelect);
    settingsView.appendChild(speedField);
    const mutedCheck = createCheck(doc, "\u9759\u97F3\u64AD\u653E");
    settingsView.appendChild(mutedCheck.label);
    settingsView.appendChild(createElement(doc, "div", "cap-settings-title", "\u5F39\u9898"));
    const quizCheck = createCheck(doc, "\u81EA\u52A8\u5904\u7406\u5F39\u9898");
    settingsView.appendChild(quizCheck.label);
    const strategyField = createElement(doc, "label", "cap-field");
    strategyField.appendChild(createElement(doc, "span", "", "\u4F5C\u7B54\u65B9\u5F0F"));
    const strategySelect = createElement(doc, "select", "cap-select");
    strategySelect.append(
      option(doc, "smart", "AI \u4F18\u5148\uFF0C\u672A\u914D\u7F6E\u65F6\u6309\u987A\u5E8F\u5C1D\u8BD5"),
      option(doc, "ai", "\u53EA\u7528 AI \u4F5C\u7B54"),
      option(doc, "sequence", "\u6309\u987A\u5E8F\u5C1D\u8BD5")
    );
    strategyField.appendChild(strategySelect);
    settingsView.appendChild(strategyField);
    const attemptsField = createElement(doc, "label", "cap-field");
    attemptsField.appendChild(createElement(doc, "span", "", "\u6BCF\u9053\u5F39\u9898\u5C1D\u8BD5\u6B21\u6570"));
    const attemptsInput = createElement(doc, "input", "cap-input");
    attemptsInput.type = "number";
    attemptsInput.min = "1";
    attemptsInput.max = "15";
    attemptsField.appendChild(attemptsInput);
    settingsView.appendChild(attemptsField);
    settingsView.appendChild(createElement(doc, "div", "cap-settings-title", "AI \u63A5\u53E3"));
    const endpointField = createElement(doc, "label", "cap-field");
    endpointField.appendChild(createElement(doc, "span", "", "\u63A5\u53E3\u5730\u5740"));
    const endpointInput = createElement(doc, "input", "cap-input");
    endpointInput.type = "url";
    endpointInput.placeholder = "https://api.example.com/v1";
    endpointField.appendChild(endpointInput);
    settingsView.appendChild(endpointField);
    const aiGrid = createElement(doc, "div", "cap-grid");
    const modelField = createElement(doc, "label", "cap-field");
    modelField.appendChild(createElement(doc, "span", "", "\u6A21\u578B"));
    const modelInput = createElement(doc, "input", "cap-input");
    modelInput.type = "text";
    modelInput.placeholder = "\u6A21\u578B\u540D\u79F0";
    modelField.appendChild(modelInput);
    aiGrid.appendChild(modelField);
    const keyField = createElement(doc, "label", "cap-field");
    keyField.appendChild(createElement(doc, "span", "", "API Key"));
    const keyInput = createElement(doc, "input", "cap-input");
    keyInput.type = "password";
    keyInput.placeholder = "\u4EC5\u4FDD\u5B58\u5728\u672C\u673A";
    keyField.appendChild(keyInput);
    aiGrid.appendChild(keyField);
    settingsView.appendChild(aiGrid);
    settingsView.appendChild(createElement(doc, "div", "cap-help", "\u63A5\u53E3\u9700\u517C\u5BB9 OpenAI Chat Completions\u3002"));
    settingsView.appendChild(createElement(doc, "div", "cap-settings-title", "\u8FD0\u884C"));
    const limitCheck = createCheck(doc, "\u542F\u7528\u8FDE\u7EED\u5237\u8BFE\u65F6\u957F\u9650\u5236");
    limitCheck.input.id = "cap-limit-enabled";
    settingsView.appendChild(limitCheck.label);
    const limitField = createElement(doc, "label", "cap-field");
    limitField.appendChild(createElement(doc, "span", "", "\u8FDE\u7EED\u5237\u8BFE\u65F6\u957F\u4E0A\u9650\uFF08\u5206\u949F\uFF09"));
    const limitInput = createElement(doc, "input", "cap-input");
    limitInput.id = "cap-limit-minutes";
    limitInput.type = "number";
    limitInput.min = "1";
    limitInput.max = "1440";
    limitInput.step = "1";
    limitField.appendChild(limitInput);
    settingsView.appendChild(limitField);
    settingsView.appendChild(createElement(doc, "div", "cap-help", "\u8FBE\u5230\u65F6\u957F\u4E0A\u9650\u540E\uFF0C\u4F1A\u5148\u5B8C\u6210\u5F53\u524D\u4EFB\u52A1\u70B9\u518D\u505C\u6B62\u81EA\u52A8\u5237\u8BFE\u3002"));
    settingsView.appendChild(createElement(doc, "div", "cap-settings-title", "\u9762\u677F"));
    const accentField = createElement(doc, "label", "cap-field");
    accentField.appendChild(createElement(doc, "span", "", "\u5F3A\u8C03\u8272"));
    const accentSelect = createElement(doc, "select", "cap-select");
    accentSelect.id = "cap-accent";
    for (const accent of ACCENT_OPTIONS) accentSelect.appendChild(option(doc, accent.value, accent.label));
    accentField.appendChild(accentSelect);
    settingsView.appendChild(accentField);
    const hideLogCheck = createCheck(doc, "\u9690\u85CF\u65E5\u5FD7");
    settingsView.appendChild(hideLogCheck.label);
    const restore = createElement(doc, "button", "cap-restore");
    restore.type = "button";
    restore.setAttribute("aria-label", "\u5C55\u5F00\u9762\u677F");
    const restoreIcon = createElement(doc, "img", "cap-restore-img");
    restoreIcon.src = RESTORE_ICON_URL;
    restoreIcon.alt = "";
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
      const label = createElement(scopeDoc, "label", "cap-check");
      const input = createElement(scopeDoc, "input");
      input.type = "checkbox";
      label.append(input, createElement(scopeDoc, "span", "", labelText));
      return { label, input };
    }
    function applyAccent(value) {
      const accent = resolveAccent(value);
      host.style.setProperty("--cap-accent", accent.base);
      host.style.setProperty("--cap-accent-hover", accent.hover);
      host.style.setProperty("--cap-accent-active", accent.active);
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
      endpointInput.value = current.ai.endpoint || "";
      modelInput.value = current.ai.model || "";
      keyInput.value = current.ai.apiKey || "";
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
      startButton.textContent = running ? "\u505C\u6B62\u81EA\u52A8\u5237\u8BFE" : "\u5F00\u59CB\u81EA\u52A8\u5237\u8BFE";
      startButton.classList.toggle("is-stop", running);
      startButton.setAttribute("aria-pressed", running ? "true" : "false");
      if (running) {
        setStatus({ phase: "scanning", task: "", detail: "\u51C6\u5907\u5F00\u59CB" });
      } else if (statusText.textContent !== "\u5DF2\u5B8C\u6210" && statusText.textContent !== "\u9700\u624B\u52A8\u5904\u7406" && statusText.textContent !== "\u8FD0\u884C\u51FA\u9519") {
        setStatus({ phase: "idle", task: "", detail: "\u5DF2\u505C\u6B62" });
      }
    }
    function setStatus(value = {}) {
      const phase = value.phase || "idle";
      statusText.textContent = PHASE_LABELS[phase] || "\u5904\u7406\u4E2D";
      taskText.textContent = value.task || "";
      detail.textContent = value.detail || "";
      dot.className = "cap-dot";
      if (phase === "playing" || phase === "quiz" || phase === "scanning") {
        dot.classList.add("is-running");
      } else if (phase === "blocked") {
        dot.classList.add("is-warn");
      } else if (phase === "error") {
        dot.classList.add("is-error");
      }
    }
    function addLog(message, level = "info") {
      if (message == null || message === "") return;
      if (emptyLog.parentNode === logBox) emptyLog.remove();
      const line = createElement(doc, "div", "cap-log-line");
      if (level === "warn" || level === "error") line.classList.add(`is-${level}`);
      line.append(
        createElement(doc, "span", "cap-log-time", timestamp()),
        createElement(doc, "span", "cap-log-msg", String(message))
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
      if (minimized) return "icon";
      return settingsOpen ? "settings" : "main";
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
      host.style.right = "auto";
      host.style.bottom = "auto";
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
      if (!allowButton && target && typeof target.closest === "function" && target.closest("button, input, select, textarea, a, label")) return;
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
        if (pointerId == null || typeof handle.setPointerCapture !== "function") return;
        try {
          handle.setPointerCapture(pointerId);
        } catch {
        }
      };
      const release = () => {
        if (pointerId == null || typeof handle.releasePointerCapture !== "function") return;
        try {
          handle.releasePointerCapture(pointerId);
        } catch {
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
          handle.classList.add("is-dragging");
          host.style.right = "auto";
          host.style.bottom = "auto";
          host.style.left = `${rect.left}px`;
          host.style.top = `${rect.top}px`;
          host.style.willChange = "transform";
        }
        const position = clampPosition(rect.left + dx, rect.top + dy, width, height);
        positions[mode] = position;
        host.style.transform = `translate3d(${position.left - rect.left}px, ${position.top - rect.top}px, 0)`;
      };
      const cleanup = () => {
        win.removeEventListener("pointermove", onMove);
        win.removeEventListener("pointerup", cleanup);
        win.removeEventListener("pointercancel", cleanup);
        handle.classList.remove("is-dragging");
        release();
        if (moved) {
          host.style.transform = "";
          host.style.willChange = "";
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
      win.addEventListener("pointermove", onMove);
      win.addEventListener("pointerup", cleanup);
      win.addEventListener("pointercancel", cleanup);
      if (!suppressClick) event.preventDefault();
    }
    function setSettingsOpen(next) {
      transition(() => {
        settingsOpen = !!next;
        settingsToggle.textContent = settingsOpen ? "\u8FD4\u56DE" : "\u8BBE\u7F6E";
        settingsToggle.setAttribute("aria-expanded", settingsOpen ? "true" : "false");
        titleLabel.textContent = settingsOpen ? "\u8BBE\u7F6E" : "Courselerator";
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
    startButton.addEventListener("click", () => {
      if (running) {
        onStop();
        setRunning(false);
        return;
      }
      const next = readConfigFromControls();
      applyConfigToControls();
      if (next.quiz.enabled && next.quiz.strategy === "ai" && !aiReady(next)) {
        addLog("\u5DF2\u9009\u62E9\u201C\u53EA\u7528 AI \u4F5C\u7B54\u201D\uFF0C\u8BF7\u5148\u586B\u5199 AI \u63A5\u53E3\u5730\u5740\u548C\u6A21\u578B\u3002", "warn");
        return;
      }
      onConfigChange(next);
      const started = onStart(next);
      if (started) setRunning(true);
    });
    settingsToggle.addEventListener("click", () => setSettingsOpen(!settingsOpen));
    minimize.addEventListener("click", () => setMinimized(true));
    restore.addEventListener("click", (event) => {
      if (suppressRestoreClick) {
        suppressRestoreClick = false;
        event.preventDefault();
        return;
      }
      setMinimized(false);
    });
    head.addEventListener("pointerdown", (event) => startDrag(event, head));
    restore.addEventListener("pointerdown", (event) => startDrag(event, restore, { allowButton: true, suppressClick: true }));
    speedSelect.addEventListener("change", emitConfig);
    mutedCheck.input.addEventListener("change", emitConfig);
    quizCheck.input.addEventListener("change", emitConfig);
    limitCheck.input.addEventListener("change", emitConfig);
    limitInput.addEventListener("change", emitConfig);
    accentSelect.addEventListener("change", emitConfig);
    hideLogCheck.input.addEventListener("change", emitConfig);
    strategySelect.addEventListener("change", emitConfig);
    attemptsInput.addEventListener("change", emitConfig);
    endpointInput.addEventListener("change", emitConfig);
    modelInput.addEventListener("change", emitConfig);
    keyInput.addEventListener("change", emitConfig);
    const onWindowResize = () => {
      if (customPosition) clampCurrentPosition();
    };
    if (win) win.addEventListener("resize", onWindowResize);
    applyConfigToControls();
    setStatus({ phase: "idle", task: "", detail: "\u6253\u5F00\u8BFE\u7A0B\u5B66\u4E60\u9875\u9762\u540E\u5F00\u59CB\u3002" });
    setSettingsOpen(false);
    setMinimized(false);
    return {
      host,
      setRunning,
      setStatus,
      addLog,
      getConfig: () => JSON.parse(JSON.stringify(current)),
      destroy() {
        if (win) win.removeEventListener("resize", onWindowResize);
        host.remove();
      }
    };
  }

  // src/main.js
  var PANEL_ID2 = "course-autopilot-root";
  function bootPage() {
    if (document.getElementById(PANEL_ID2)) return true;
    const pageWin = typeof unsafeWindow !== "undefined" ? unsafeWindow : window;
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
        if (config.quiz.enabled && config.quiz.strategy === "ai" && !aiReady(config)) {
          log("\u5DF2\u9009\u62E9\u201C\u53EA\u7528 AI \u4F5C\u7B54\u201D\uFF0C\u8BF7\u5148\u586B\u5199 AI \u63A5\u53E3\u5730\u5740\u548C\u6A21\u578B\u3002", "warn");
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
      if (config.quiz.enabled && config.quiz.strategy === "ai" && !aiReady(config)) {
        panel.addLog("\u672A\u627E\u5230\u53EF\u7528\u7684 AI \u914D\u7F6E\uFF0C\u81EA\u52A8\u6062\u590D\u5DF2\u53D6\u6D88\u3002", "warn");
        store.setRunning(false);
        store.setStartedAt(null);
      } else {
        const storedStartedAt = store.loadStartedAt();
        const startedAt = storedStartedAt || Date.now();
        const limit = config.limit;
        const limitMinutes = limit && limit.enabled !== false ? Number(limit.minutes) : 0;
        if (Number.isFinite(limitMinutes) && limitMinutes > 0 && Date.now() - startedAt >= limitMinutes * 6e4) {
          panel.addLog("\u5DF2\u8FBE\u5230\u8FDE\u7EED\u5237\u8BFE\u65F6\u957F\u9650\u5236\uFF0C\u672C\u6B21\u81EA\u52A8\u6062\u590D\u5DF2\u53D6\u6D88\u3002", "warn");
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
})();
