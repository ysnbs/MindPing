// quiz.js — The quiz popup: shows one question, takes one answer, explains it.
const api = window.mindping;
const $ = (id) => document.getElementById(id);
const KEYS = ['A', 'B', 'C', 'D'];

let current = null;

function fmtTime(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function showResult({ correct, answerIndex, explanation, chosen, nextDueAt, done }, animate) {
  const buttons = [...$('options').children];
  $('options').classList.add('locked');
  buttons.forEach((b, i) => {
    b.disabled = true;
    if (i === answerIndex) b.classList.add('right');
    else if (i === chosen) b.classList.add('wrong');
  });
  $('verdict').textContent = correct ? 'Right.' : `Not quite. The answer is ${KEYS[answerIndex]}.`;
  $('verdict').className = 'verdict ' + (correct ? 'right' : 'wrong');
  $('explanation').textContent = explanation || '';
  $('next').textContent = done
    ? 'That was the last question of this topic.'
    : nextDueAt
      ? `Next question at ${fmtTime(nextDueAt)}.`
      : '';
  $('feedback').hidden = false;
  $('feedback').classList.toggle('enter', !!animate);
  $('close-btn').focus();
}

let busy = false; // blocks a double click / double key press while the answer is being saved

async function choose(i) {
  if (!current || current.answered || busy) return;
  busy = true;
  try {
    const res = await api.answer(current.id, i);
    current = { ...current, answered: true };
    showResult({ ...res, chosen: i }, true);
  } catch {
    // Stale question (topic changed since the notification): show whatever is current instead.
    await load(null);
  } finally {
    busy = false;
  }
}

async function load(id) {
  const q = await api.getQuestion(id || null).catch(() => null);
  current = q;
  $('card').hidden = !q;
  $('empty').hidden = !!q;
  if (!q) return;

  $('q-topic').textContent = q.topic;
  $('q-count').textContent = `Question ${q.index} of ${q.total}`;
  $('q-text').textContent = q.question;
  $('feedback').hidden = true;
  $('options').classList.remove('locked');
  $('options').replaceChildren(
    ...q.options.map((text, i) => {
      const b = document.createElement('button');
      b.className = 'option';
      b.type = 'button';
      const key = document.createElement('span');
      key.className = 'key';
      key.textContent = KEYS[i];
      const label = document.createElement('span');
      label.textContent = text;
      b.append(key, label);
      b.setAttribute('aria-label', `${KEYS[i]}: ${text}`);
      b.addEventListener('click', () => choose(i));
      return b;
    }),
  );
  if (q.answered) {
    const s = await api.getState();
    showResult({ ...q, nextDueAt: s.nextDueAt, done: s.status === 'done' }, false);
  } else {
    $('options').firstChild.focus();
  }
}

// Keyboard: A-D or 1-4 to answer, Esc to close.
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return; // Ctrl+C must not pick option C
  const k = e.key.toUpperCase();
  const idx = KEYS.indexOf(k) >= 0 ? KEYS.indexOf(k) : ['1', '2', '3', '4'].indexOf(k);
  if (idx >= 0 && current && !current.answered) choose(idx);
  if (e.key === 'Escape') api.closeQuiz();
});

$('close-btn').addEventListener('click', () => api.closeQuiz());
$('open-settings').addEventListener('click', () => {
  api.openSettings();
  api.closeQuiz();
});

api.onShowQuestion((id) => load(id));
load(new URLSearchParams(location.search).get('id'));
