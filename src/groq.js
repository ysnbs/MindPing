// groq.js — Everything that talks to the Groq API (OpenAI-compatible endpoint).
const ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const BATCH_SIZE = 10;

// Question count limits per topic breadth (the LLM proposes, the code clamps).
const BREADTH_RANGES = {
  narrow: [10, 15],
  medium: [20, 30],
  broad: [40, 60],
};

async function chat({ apiKey, model, messages, json = true, maxTokens = 4000 }) {
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.7,
      max_tokens: maxTokens,
      ...(json ? { response_format: { type: 'json_object' } } : {}),
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = body?.error?.message || `HTTP ${res.status}`;
    throw new Error(`Groq: ${msg}`);
  }
  const content = body?.choices?.[0]?.message?.content ?? '';
  if (!json) return content;
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed !== 'object') throw new Error('Groq: the model did not return valid JSON. Try another model.');
  return parsed;
}

async function testConnection({ apiKey, model }) {
  await chat({ apiKey, model, json: false, maxTokens: 1, messages: [{ role: 'user', content: 'ping' }] });
  return true;
}

// Step 1: ask the model how big the topic is and split it into subtopics.
async function planTopic({ apiKey, model, topic }) {
  const data = await chat({
    apiKey,
    model,
    maxTokens: 1500,
    messages: [
      {
        role: 'system',
        content:
          'You are a curriculum designer. Reply ONLY with JSON: ' +
          '{"title": string, "breadth": "narrow"|"medium"|"broad", "questionCount": integer, "subtopics": string[]}. ' +
          'breadth: narrow = a single concept (10-15 questions), medium = a field chapter (20-30), ' +
          'broad = a whole discipline (40-60). Give 4-12 subtopics that cover the topic from basics to advanced. ' +
          'Write in the same language as the topic.',
      },
      { role: 'user', content: `Topic: ${topic}` },
    ],
  });

  const breadth = BREADTH_RANGES[data.breadth] ? data.breadth : 'medium';
  const [min, max] = BREADTH_RANGES[breadth];
  const count = Math.min(max, Math.max(min, parseInt(data.questionCount, 10) || min));
  const subtopics = Array.isArray(data.subtopics)
    ? data.subtopics.filter((s) => typeof s === 'string' && s.trim()).slice(0, 12)
    : [];

  return {
    title: (typeof data.title === 'string' && data.title.trim()) || topic,
    breadth,
    questionCount: count,
    subtopics: subtopics.length ? subtopics : [topic],
  };
}

function validQuestion(q) {
  return (
    q &&
    typeof q.question === 'string' &&
    q.question.trim() &&
    Array.isArray(q.options) &&
    q.options.length === 4 &&
    q.options.every((o) => typeof o === 'string' && o.trim()) &&
    new Set(q.options.map((o) => o.trim().toLowerCase())).size === 4 &&
    Number.isInteger(q.answerIndex) &&
    q.answerIndex >= 0 &&
    q.answerIndex <= 3
  );
}

// Step 2: generate the next batch of MCQs, avoiding questions already asked.
async function generateBatch({ apiKey, model, topic, existing, count = BATCH_SIZE }) {
  const done = existing.length;
  const total = topic.questionCount;
  const asked = existing.map((q) => `- ${q.question}`).slice(-40).join('\n') || '(none yet)';

  const data = await chat({
    apiKey,
    model,
    messages: [
      {
        role: 'system',
        content:
          'You write high-quality multiple-choice quiz questions. Reply ONLY with JSON: ' +
          '{"questions": [{"question": string, "options": [4 strings], "answerIndex": 0-3, ' +
          '"explanation": string (1-2 sentences why the answer is right), "subtopic": string}]}. ' +
          'Exactly one correct option, plausible distractors, vary the position of the correct answer. ' +
          'Do not repeat or rephrase already-asked questions. Same language as the topic.',
      },
      {
        role: 'user',
        content:
          `Topic: ${topic.title}\nSubtopics: ${topic.subtopics.join('; ')}\n` +
          `Progress: questions ${done + 1}-${done + count} of ${total} — ` +
          'go gradually from fundamentals to advanced as progress increases.\n' +
          `Already asked:\n${asked}\n\nWrite ${count} new questions.`,
      },
    ],
  });

  const list = Array.isArray(data.questions) ? data.questions : [];
  return list.filter(validQuestion).map((q) => ({
    question: q.question.trim(),
    options: q.options.map((o) => o.trim()),
    answerIndex: q.answerIndex,
    explanation: typeof q.explanation === 'string' ? q.explanation.trim() : '',
    subtopic: typeof q.subtopic === 'string' ? q.subtopic.trim() : '',
  }));
}

module.exports = { testConnection, planTopic, generateBatch, BATCH_SIZE };
