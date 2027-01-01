import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { buildContent, cleanTitle, extractSources, fetchFeed, guessTopic, parseFeed } from '../scripts/update-content.mjs';

const feedXml = await readFile(new URL('./fixture-feed.xml', import.meta.url), 'utf8');
const shorts = JSON.parse(await readFile(new URL('./fixture-shorts.json', import.meta.url), 'utf8'));
const topics = JSON.parse(await readFile(new URL('../content/topics.json', import.meta.url), 'utf8'));
const fakeFetch = async (url) => ({ status: shorts[url.split('/').pop()] ? 200 : 303 });

test('parses all feed entries', () => {
  const items = parseFeed(feedXml);
  assert.equal(items.length, 15);
  assert.equal(items[0].id, 'kx9KJsdF-ks');
});

test('cleans titles', () => {
  assert.equal(cleanTitle('مَن كسر الكوب؟ 🥤 الصدق ولو خفنا | تعالوا أخبركم #Shorts'), 'مَن كسر الكوب؟ الصدق ولو خفنا');
  assert.equal(cleanTitle('القطة العطشى 🐱 | تعالوا أخبركم'), 'القطة العطشى');
});

test('guesses topics from keywords', () => {
  assert.equal(guessTopic('الجراثيم الصغيرة كيف نغسل أيدينا؟', '', topics), 'health');
  assert.equal(guessTopic('طق طق... هل أدخل؟ أدب الاستئذان للأطفال', '', topics), 'adab');
  assert.equal(guessTopic('رحلة الحديقة عجائب خلق الله للأطفال', '', topics), 'creation');
  assert.equal(guessTopic('هل يسمعني الله؟ دعاء يونس', 'قصة نبي الله يونس عليه السلام', topics), 'quran');
});

test('extracts hadith and verse lines', () => {
  const s = extractSources('نص\n\nقال رسول الله ﷺ: «في كل كبد رطبة أجر» رواه البخاري\n#وسم');
  assert.deepEqual(s, ['قال رسول الله ﷺ: «في كل كبد رطبة أجر» رواه البخاري']);
});

test('builds content: kinds, overrides, order, keeps old episodes', async () => {
  const existing = { episodes: [{ id: 'oldOldOld01', title: 'قديمة', topic: 'adab', kind: 'short', publishedAt: '2026-01-01T00:00:00+00:00' }] };
  const overrides = { 'X55SZt9bbcs': { topic: 'akhlaq' }, '2l9B4B8YsD4': { hidden: true } };
  const c = await buildContent({ feedXml, existing, topics, overrides, fetchImpl: fakeFetch, today: '2026-12-21' });
  const by = Object.fromEntries(c.episodes.map((e) => [e.id, e]));
  assert.equal(by['kx9KJsdF-ks'].kind, 'video');
  assert.equal(by['euRB-F6rbhE'].kind, 'short');
  assert.equal(by['X55SZt9bbcs'].topic, 'akhlaq');
  assert.equal(by['2l9B4B8YsD4'], undefined);
  assert.ok(by['oldOldOld01']);
  assert.equal(c.episodes[0].id, 'kx9KJsdF-ks');
  assert.equal(c.episodes.at(-1).id, 'oldOldOld01');
});

test('questions prepared before the video is out wait, then come with it', async () => {
  const q = [{ question: 'سؤال؟', choices: ['أ', 'ب', 'ج'], answerIndex: 0 }];
  const overrides = { futureVid01: { quiz: q }, 'kx9KJsdF-ks': { quiz: q } };
  const c = await buildContent({ feedXml, existing: null, topics, overrides, fetchImpl: fakeFetch, today: '2026-12-21' });
  assert.equal(c.episodes.some((e) => e.id === 'futureVid01'), false);
  assert.deepEqual(c.episodes.find((e) => e.id === 'kx9KJsdF-ks').quiz, q);
});

test('feed: tries again after an error, an empty answer and a lost connection', async () => {
  const answers = [
    () => ({ ok: false, status: 503 }),
    () => ({ ok: true, text: async () => '<feed></feed>' }),
    () => { throw new Error('socket hang up'); },
    () => ({ ok: true, text: async () => feedXml }),
  ];
  const waits = [];
  const xml = await fetchFeed({ fetchImpl: async () => answers.shift()(), sleep: async (s) => waits.push(s) });
  assert.equal(xml, feedXml);
  assert.deepEqual(waits, [15, 30, 60]);
});

test('feed: gives up with the reason when YouTube stays down', async () => {
  let calls = 0;
  const fetchImpl = async () => (calls++, { ok: false, status: 503 });
  await assert.rejects(fetchFeed({ fetchImpl, sleep: async () => {} }), /Feed answered 503/);
  assert.equal(calls, 5);
});

test('feed: a long outage is marked as YouTube being down', async () => {
  const down = async () => ({ ok: false, status: 503, text: async () => '' });
  await assert.rejects(fetchFeed({ fetchImpl: down, delays: [0, 0], sleep: async () => {} }), (e) => e.feedDown === true && /503/.test(e.message));
});
