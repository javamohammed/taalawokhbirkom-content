import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { needsVoice, questionText, spokenText, voiceId } from '../scripts/voice-questions.mjs';

const recorded = JSON.parse(await readFile(new URL('../content/voice-recorded.json', import.meta.url), 'utf8'));
const q = { question: 'كم عدد الأرجل؟', choices: ['4', 'ستة'], answerIndex: 0 };

test('reads a question like the app does', () => {
  assert.equal(questionText(q), 'كم عدد الأرجل؟ 4، أو ستة');
  assert.equal(spokenText('4، أو 12'), 'أربعة، أو اثنا عشر');
});

test('makes a voice only when missing or the words changed', () => {
  assert.equal(needsVoice('abc', 0, q, recorded), true);
  const id = voiceId('abc', 0, questionText(q));
  assert.match(id, /^q-abc-1-[0-9a-f]{8}$/);
  assert.equal(needsVoice('abc', 0, { ...q, voice: id }, recorded), false);
  assert.equal(needsVoice('abc', 0, { ...q, question: 'كم؟', voice: id }, recorded), true);
});

test('keeps the questions Mohammed recorded by hand', async () => {
  const overrides = JSON.parse(await readFile(new URL('../content/overrides.json', import.meta.url), 'utf8'));
  let kept = 0;
  for (const [v, e] of Object.entries(overrides)) {
    if (!e?.quiz) continue;
    e.quiz.forEach((x, i) => { if (x.voice in recorded && !needsVoice(v, i, x, recorded)) kept++; });
  }
  assert.equal(kept, 108);
  const [id, text] = Object.entries(recorded).find(([k]) => k !== '_help');
  assert.equal(needsVoice('x', 0, { question: text + ' تغيير', choices: [], voice: id }, recorded), true);
});
