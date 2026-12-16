import test from 'node:test';
import assert from 'node:assert/strict';
import {
  answerCombinations,
  answerKey,
  applyChoices,
  countQuestionGroups,
  extractQuiz,
  findContinueButton,
  findQuizBoxes,
  quizCandidates,
  quizResult,
  submitQuiz
} from '../src/quiz.js';
import { createDom } from './helpers.js';

function buildQuiz(document, { multi = false } = {}) {
  const box = document.createElement('div');
  box.className = 'ans-videoquiz';
  const type = multi ? 'checkbox' : 'radio';
  const labels = multi ? ['A', 'B', 'C'] : ['A', 'B'];
  box.innerHTML = `
    <div class="tkTopic_title">${multi ? '【多选题】以下哪些正确？' : '【单选题】1 + 1 = ?'}</div>
    <ul class="ans-videoquiz-options">
      ${labels
        .map((label, index) => `<li class="ans-videoquiz-opt"><label><input type="${type}" name="q1" value="${label}"> ${label}. 选项${index + 1}</label></li>`)
        .join('')}
    </ul>
    <button id="videoquiz-submit">提交</button>
    <span id="spanHas" style="display:none"></span>
    <span id="spanNot" style="display:none"></span>
  `;
  document.body.appendChild(box);
  return box;
}

test('extractQuiz reads type, options, title and submit button', () => {
  const { document } = createDom();
  const box = buildQuiz(document);
  const quiz = extractQuiz(box);
  assert.equal(quiz.type, 'single');
  assert.equal(quiz.title, '【单选题】1 + 1 = ?');
  assert.deepEqual(
    quiz.options.map((option) => [option.label, option.text]),
    [
      ['A', '选项1'],
      ['B', '选项2']
    ]
  );
  assert.ok(quiz.submit);
  assert.equal(countQuestionGroups(box), 1);
});

test('extractQuiz detects multiple choice and countQuestionGroups detects multiple groups', () => {
  const { document } = createDom();
  const box = buildQuiz(document, { multi: true });
  const quiz = extractQuiz(box);
  assert.equal(quiz.type, 'multi');
  assert.equal(countQuestionGroups(box), 1);
  box.querySelector('input[name="q1"]').name = 'q2';
  assert.equal(countQuestionGroups(box), 2);
});

test('applyChoices sets radio and checkbox states', () => {
  const { document } = createDom();
  const singleBox = buildQuiz(document);
  const singleQuiz = extractQuiz(singleBox);
  assert.equal(applyChoices(singleQuiz, ['B']), true);
  assert.equal(singleQuiz.options[0].input.checked, false);
  assert.equal(singleQuiz.options[1].input.checked, true);

  const multiBox = buildQuiz(document, { multi: true });
  const multiQuiz = extractQuiz(multiBox);
  assert.equal(applyChoices(multiQuiz, ['A', 'C']), true);
  assert.deepEqual(
    multiQuiz.options.map((option) => option.input.checked),
    [true, false, true]
  );
  assert.equal(answerKey(['C', 'A']), 'AC');
});

test('quizCandidates maps generated letters back to real option labels', () => {
  assert.deepEqual(
    quizCandidates({ type: 'multi', options: [{ label: '甲' }, { label: '乙' }] }),
    [['甲', '乙'], ['甲'], ['乙']]
  );
  assert.equal(answerCombinations(3).length, 7);
  assert.deepEqual(quizCandidates({ type: 'single', options: [{ label: 'A' }, { label: 'B' }] }), [['A'], ['B']]);
});

test('submitQuiz clicks the detected submit button', () => {
  const { document } = createDom();
  const box = buildQuiz(document);
  const quiz = extractQuiz(box);
  let submitted = 0;
  quiz.submit.addEventListener('click', () => {
    submitted++;
  });
  assert.equal(submitQuiz(quiz), true);
  assert.equal(submitted, 1);
});

test('findQuizBoxes ignores hidden boxes and duplicates', () => {
  const { document } = createDom();
  const hidden = buildQuiz(document);
  hidden.style.display = 'none';
  const visible = buildQuiz(document);
  const nested = document.createElement('div');
  nested.className = 'ans-videoquiz-wrap';
  nested.appendChild(visible);
  document.body.appendChild(nested);
  const boxes = findQuizBoxes([document]);
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0], visible);
});

test('quizResult reads right/wrong markers and text without false positives', () => {
  const { document } = createDom();
  const box = buildQuiz(document);
  assert.equal(quizResult(box), null);
  const right = box.querySelector('#spanHas');
  right.style.display = 'block';
  right.textContent = '回答正确';
  assert.equal(quizResult(box), 'right');
  right.style.display = 'none';
  right.textContent = '';
  const wrong = box.querySelector('#spanNot');
  wrong.style.display = 'block';
  wrong.textContent = '回答错误';
  assert.equal(quizResult(box), 'wrong');

  const textBox = document.createElement('div');
  textBox.className = 'ans-videoquiz';
  textBox.textContent = '以下说法正确的是：A. 对 B. 错';
  document.body.appendChild(textBox);
  assert.equal(quizResult(textBox), null);
});

test('findContinueButton finds a visible button by known text', () => {
  const { document } = createDom();
  const scope = document.createElement('div');
  scope.innerHTML = '<button>继续学习</button><button>取消</button>';
  document.body.appendChild(scope);
  const button = findContinueButton(scope);
  assert.ok(button);
  assert.equal(button.textContent, '继续学习');
});
