import {
  answerKey,
  applyChoices,
  countQuestionGroups,
  extractQuiz,
  findContinueButton,
  findQuizBoxes,
  findQuizCloseButton,
  quizCandidates,
  quizResult,
  submitQuiz,
  waitQuizResult
} from './quiz.js';
import { aiReady, askAi } from './ai.js';
import { decodeSecretFonts } from './font.js';
import { sleep, waitFor } from './util.js';

const MONITOR_INTERVAL = 800;
const MAX_CANDIDATES_ATTEMPTS = 40;

export class StudyEngine {
  constructor({ platform, config, log = () => {}, onStatus = () => {}, onRunningChange = () => {} }) {
    this.platform = platform;
    this.config = config;
    this.log = log;
    this.onStatus = onStatus;
    this.onRunningChange = onRunningChange;
    this.running = false;
    this.generation = 0;
    this.monitorTimer = null;
    this.handlingQuiz = false;
    this.quizAttemptCounts = new Map();
    this.startedAt = 0;
    this.limitRequested = false;
    this.limitTriggeredMinutes = 0;
  }

  setConfig(nextConfig) {
    if (!nextConfig) return;
    this.config = nextConfig;
    if (typeof this.platform.updateConfig === 'function') this.platform.updateConfig(nextConfig);
    if (this.running && this.limitRequested && !this.isLimitReached()) {
      this.limitRequested = false;
      if (typeof this.platform.cancelStopAfterCurrent === 'function') this.platform.cancelStopAfterCurrent();
    }
  }

  status(phase, task, detail) {
    try {
      this.onStatus({ phase, task, detail });
    } catch {
      // A UI error must not stop study.
    }
  }

  start(options = {}) {
    if (this.running) return false;
    const requestedStart = Number(options && typeof options === 'object' ? options.startedAt : 0);
    this.startedAt = Number.isFinite(requestedStart) && requestedStart > 0 ? requestedStart : Date.now();
    this.limitRequested = false;
    this.limitTriggeredMinutes = 0;
    this.generation++;
    const generation = this.generation;
    this.running = true;
    this.quizAttemptCounts.clear();
    if (typeof this.platform.resetSession === 'function') this.platform.resetSession();
    if (typeof this.platform.updateConfig === 'function') this.platform.updateConfig(this.config);
    this.onRunningChange(true);
    this.status('scanning', '', '准备开始');
    this.startMonitor(generation);
    this.checkLimit();
    if (!this.running || this.generation !== generation) return false;
    Promise.resolve()
      .then(() => this.platform.run())
      .then(() => {
        if (this.generation !== generation) return;
        const limitStop = this.limitRequested;
        const limitMinutes = this.limitTriggeredMinutes || this.limitMinutes();
        this.finish(generation);
        if (limitStop) {
          this.log(`已达到连续刷课时长限制（${limitMinutes} 分钟），自动刷课已停止。`, 'warn');
          this.status('idle', '', '已达到连续刷课时长限制，已停止');
        }
      })
      .catch((error) => {
        if (this.generation !== generation) return;
        const message = error && error.message ? error.message : String(error || '未知错误');
        if (error && error.name === 'BlockedError') {
          this.log(`已停止：${message}`, 'warn');
          this.status('blocked', '', message);
        } else {
          this.log(`运行出错：${message}`, 'error');
          this.status('error', '', `运行出错：${message}`);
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
    if (typeof this.platform.stop === 'function') this.platform.stop();
    this.status('idle', '', '已停止');
    this.onRunningChange(false);
  }

  halt(reason) {
    if (!this.running) return;
    const detail = reason || '需要手动处理';
    this.log(`已停止自动刷课：${detail}`, 'warn');
    this.stop();
    this.status('blocked', '需要手动处理', detail);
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
        this.log(`处理防刷题时出错：${error && error.message ? error.message : error}`, 'error');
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
    return !!minutes && !!this.startedAt && now - this.startedAt >= minutes * 60000;
  }

  checkLimit() {
    if (!this.running || this.limitRequested) return;
    const minutes = this.limitMinutes();
    if (!minutes || !this.startedAt || Date.now() - this.startedAt < minutes * 60000) return;
    this.limitRequested = true;
    this.limitTriggeredMinutes = minutes;
    const activeTask = typeof this.platform.getCurrentTask === 'function' ? this.platform.getCurrentTask() : null;
    this.log(
      activeTask
        ? `已达到连续刷课时长限制（${minutes} 分钟），当前任务播放完成后将自动停止。`
        : `已达到连续刷课时长限制（${minutes} 分钟），将自动停止。`,
      'warn'
    );
    if (typeof this.platform.requestStopAfterCurrent === 'function') {
      this.platform.requestStopAfterCurrent();
    } else {
      this.stop();
      this.status('idle', '', '已达到连续刷课时长限制，已停止');
    }
  }

  async tickQuiz(generation) {
    if (!this.running || this.generation !== generation || this.handlingQuiz) return;
    const docs = this.platform.getQuizDocuments();
    const boxes = findQuizBoxes(docs).filter((box) => this.platform.isAllowedQuiz(box));
    if (!boxes.length) return;
    const box = boxes[0];
    this.handlingQuiz = true;
    try {
      await this.handleQuiz(box, generation);
    } finally {
      this.handlingQuiz = false;
      if (this.running && this.generation === generation && typeof this.platform.resumeMedia === 'function') {
        this.platform.resumeMedia();
      }
    }
  }

  async handleQuiz(box, generation) {
    if (box.querySelector && box.querySelector('.font-cxsecret')) {
      this.status('quiz', '防刷题', '正在还原题目字体');
      const fontResult = await decodeSecretFonts(box, { timeoutMs: 6000 });
      if (!this.running || this.generation !== generation) return;
      if (fontResult.decoded) {
        this.log(`字体还原完成：${fontResult.mapped}/${fontResult.total} 个字符`);
      } else {
        this.log('题目字体未能还原，将尝试依据可读选项作答。', 'warn');
      }
    }

    const quiz = extractQuiz(box);
    if (!quiz) return;
    if (quizResult(box) === 'right') {
      await this.finishQuizBox(box, generation);
      return;
    }
    if (countQuestionGroups(box) > 1) {
      this.halt('检测到包含多道题的检测页面，无法自动处理，请手动完成');
      return;
    }
    if (!quiz.options.length || quiz.type === 'fill') {
      this.halt('这道防刷题没有可自动选择的选项，请手动处理');
      return;
    }
    if (!quiz.title) {
      this.halt('弹题没有读取到题干，请手动检查');
      return;
    }

    this.status('quiz', '防刷题', '正在处理课程弹题');
    this.log(`发现弹题：${quiz.title.slice(0, 80)}`);
    const maxAttempts = Math.max(1, Math.min(15, Number(this.config.quiz.maxAttempts) || 10));
    const aiOnly = this.config.quiz.strategy === 'ai';
    const attempted = new Map();
    let lastLabels = null;
    let solved = false;
    let boxGone = false;
    let haltReason = '';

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
          this.log(`AI 调用失败：${error && error.message ? error.message : error}`, 'warn');
          if (aiOnly) {
            haltReason = 'AI 调用失败，已停止自动作答，请手动处理';
            break;
          }
        }
      }
      if (!labels || !labels.length || !labels.every((label) => currentQuiz.options.some((option) => option.label === label))) {
        if (aiOnly) {
          haltReason = 'AI 没有返回有效选项，已停止自动作答，请手动处理';
          break;
        }
        labels = this.nextFallbackAnswer(currentQuiz, attempted);
      }
      if (!labels) break;
      const key = answerKey(labels);
      if (attempted.has(key)) {
        if (aiOnly) {
          haltReason = 'AI 重复给出了已经尝试过的答案，请手动处理';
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
        this.log('没有找到弹题的提交按钮，请手动处理。', 'warn');
        haltReason = '没有找到弹题的提交按钮，请手动处理';
        break;
      }
      const totalTries = (this.quizAttemptCounts.get(quiz.mark) || 0) + 1;
      this.quizAttemptCounts.set(quiz.mark, totalTries);
      if (totalTries > MAX_CANDIDATES_ATTEMPTS) {
        haltReason = '这道弹题尝试次数过多，已停止自动作答，请手动处理';
        break;
      }
      this.log(`第 ${attempt} 次作答：${labels.join('、')}`);
      const result = await waitQuizResult(live, {
        timeout: 4500,
        interval: 150,
        shouldStop: () => !this.running || this.generation !== generation
      });
      if (result === 'right') {
        this.log('弹题回答正确');
        solved = true;
        break;
      }
      if (result === 'wrong') {
        this.log(`回答错误，继续尝试（第 ${attempt} 次）`, 'warn');
        lastLabels = labels;
        // Some course skins keep the old error banner until the next submit.
        // Do not treat that stale banner as the result of the next attempt.
        const cleared = await waitFor(() => {
          const now = quizResult(live);
          if (now === 'right') return 'right';
          if (now !== 'wrong') return 'cleared';
          return null;
        }, {
          timeout: 1000,
          interval: 120,
          shouldStop: () => !this.running || this.generation !== generation
        });
        if (cleared === 'right') {
          this.log('弹题回答正确');
          solved = true;
          break;
        }
        await sleep(120);
        continue;
      }
      await sleep(700);
      const stillOpen = this.platform
        .getQuizDocuments()
        .some((doc) => {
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
      // The dialog may close briefly between a wrong answer and the next popup.
      // Leave the question eligible so the monitor can handle the new dialog.
      this.status('playing', '学习任务', '继续学习');
      return;
    } else if (haltReason) {
      this.halt(haltReason);
      return;
    } else {
      this.halt('弹题未能在限定次数内完成，请手动处理');
      return;
    }
    if (this.running && this.generation === generation) {
      this.status('playing', '学习任务', '继续学习');
    }
  }

  shouldUseAi() {
    const strategy = this.config && this.config.quiz ? this.config.quiz.strategy : 'smart';
    if (strategy === 'sequence' || strategy === 'attempt') return false;
    if (strategy === 'ai') return true;
    return aiReady(this.config);
  }

  nextFallbackAnswer(quiz, attempted) {
    const candidates = quizCandidates(quiz);
    for (const labels of candidates) {
      if (!attempted.has(answerKey(labels))) return labels;
    }
    const all = [];
    const letters = quiz.options.map((option) => option.label);
    if (!letters.length) return null;
    for (const label of letters) all.push([label]);
    for (const labels of all) {
      if (!attempted.has(answerKey(labels))) return labels;
    }
    return null;
  }

  async finishQuizBox(box, generation) {
    if (!this.running || this.generation !== generation) return;
    // Wait briefly for the site's own success animation; most players auto-resume.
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
        // ignore
      }
      await sleep(500);
      return;
    }
    const close = findQuizCloseButton(box);
    if (close) {
      try {
        close.click();
      } catch {
        // ignore
      }
    }
  }

}

export { MAX_CANDIDATES_ATTEMPTS };
