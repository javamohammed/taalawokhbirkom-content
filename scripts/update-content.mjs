#!/usr/bin/env node
// Builds content/content.json from the channel's YouTube feed (no API key needed).
//
// - Reads the public feed (latest 15 uploads) and keeps every episode already in
//   content.json, so the list grows over time.
// - A video is a Short when https://www.youtube.com/shorts/<id> answers 200;
//   long videos redirect to /watch.
// - The topic is guessed from title and description keywords (content/topics.json).
// - content/overrides.json wins over anything guessed.
//
// Usage: node scripts/update-content.mjs [--feed-file path] [--offline]

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const CHANNEL_ID = 'UCOU1CWwV2a2dprMkOWahD_Q';
export const CHANNEL_URL = 'https://www.youtube.com/@taalawokhbirkom';
const FEED_URL = `https://www.youtube.com/feeds/videos.xml?channel_id=${CHANNEL_ID}`;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILES = {
  content: path.join(ROOT, 'content', 'content.json'),
  topics: path.join(ROOT, 'content', 'topics.json'),
  overrides: path.join(ROOT, 'content', 'overrides.json'),
};
const UA = 'Mozilla/5.0 (compatible; taalawokhbirkom-content-bot/1.0)';

const decode = (s) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');

function tag(xml, name) {
  const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`));
  return m ? decode(m[1]).trim() : '';
}

export function parseFeed(xml) {
  return xml
    .split('<entry>')
    .slice(1)
    .map((entry) => ({
      id: tag(entry, 'yt:videoId'),
      rawTitle: tag(entry, 'title'),
      publishedAt: tag(entry, 'published'),
      description: tag(entry, 'media:description'),
    }))
    .filter((e) => /^[\w-]{11}$/.test(e.id));
}

const EMOJI = /\s*[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{1F3FB}-\u{1F3FF}]+\s*/gu;

export function cleanTitle(raw) {
  const base = raw
    .replace(/#\S+/g, '')
    .replace(/\|\s*تعالوا أخبركم\s*$/u, '')
    .trim();
  // An emoji between two phrases becomes ": ", unless the first ends with ? or !.
  return base
    .replace(EMOJI, (m, offset, str) => {
      const end = offset + m.length >= str.length;
      if (offset === 0 || end) return '';
      return /[؟?!.،:]$/u.test(str.slice(0, offset)) ? ' ' : ': ';
    })
    .replace(/\s+/g, ' ')
    .replace(/\s+([؟!،.])/g, '$1')
    .replace(/[|:\-–\s]+$/u, '')
    .trim();
}

export function guessTopic(title, description, topics) {
  let best = null;
  let bestScore = 0;
  for (const t of topics) {
    let score = 0;
    for (const k of t.keywords) {
      if (title.includes(k)) score += 3;
      if (description.includes(k)) score += 1;
    }
    if (score > bestScore) {
      best = t.id;
      bestScore = score;
    }
  }
  return best ?? 'akhlaq';
}

/** Lines of the description that cite a hadith or a verse. */
export function extractSources(description) {
  return description
    .split('\n')
    .map((l) => l.replace(/[\p{Extended_Pictographic}\u{FE0F}]/gu, '').trim())
    .filter((l) => l.length > 0 && l.length < 400 && /(رواه|متفق عليه|﴿)/.test(l));
}

async function isShort(id, fetchImpl) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetchImpl(`https://www.youtube.com/shorts/${id}`, {
        method: 'HEAD',
        redirect: 'manual',
        headers: { 'User-Agent': UA },
      });
      if (res.status === 200) return true;
      if (res.status >= 300 && res.status < 400) return false;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
  }
  return null; // unknown
}

/** Downloads the feed, trying again when YouTube is briefly unavailable. */
export async function fetchFeed({ fetchImpl = fetch, delays = [15, 30, 60, 120], sleep } = {}) {
  sleep ??= (seconds) => new Promise((r) => setTimeout(r, seconds * 1000));
  for (let attempt = 0; ; attempt++) {
    let problem;
    try {
      const res = await fetchImpl(FEED_URL, {
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(20_000),
      });
      if (res.ok) {
        const xml = await res.text();
        if (parseFeed(xml).length > 0) return xml;
        problem = 'Feed has no videos';
      } else {
        problem = `Feed answered ${res.status}`;
      }
    } catch (e) {
      problem = `Feed request failed: ${e.message}`;
    }
    if (attempt >= delays.length) {
      const err = new Error(`${problem}; keeping the current file.`);
      err.feedDown = true; // YouTube's problem, not ours: the next run tries again
      throw err;
    }
    console.log(`${problem}; trying again in ${delays[attempt]} s.`);
    await sleep(delays[attempt]);
  }
}

export async function buildContent({ feedXml, existing, topics, overrides, fetchImpl = fetch, today }) {
  const byId = new Map((existing?.episodes ?? []).map((e) => [e.id, e]));

  for (const item of parseFeed(feedXml)) {
    const prev = byId.get(item.id);
    let kind = prev?.kind;
    if (!kind) {
      const short = await isShort(item.id, fetchImpl);
      kind = short === false ? 'video' : 'short';
    }
    const title = cleanTitle(item.rawTitle);
    byId.set(item.id, {
      ...prev,
      id: item.id,
      title,
      topic: guessTopic(title, item.description, topics),
      kind,
      publishedAt: item.publishedAt,
      sources: extractSources(item.description),
    });
  }

  const episodes = [...byId.values()]
    .map((e) => {
      const o = overrides[e.id] ?? {};
      const merged = { ...e, ...o };
      if (!merged.sources?.length) delete merged.sources;
      return merged;
    })
    .filter((e) => !e.hidden)
    .sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''));

  return {
    version: 1,
    updatedAt: today,
    channelUrl: CHANNEL_URL,
    topics: topics.map(({ id, title, color }) => ({ id, title, color })),
    episodes,
  };
}

const readJson = async (file, fallback) => {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (e) {
    if (fallback !== undefined) return fallback;
    throw e;
  }
};

async function main() {
  const args = process.argv.slice(2);
  const feedFile = args.includes('--feed-file') ? args[args.indexOf('--feed-file') + 1] : null;

  let feedXml;
  if (feedFile) {
    feedXml = await readFile(feedFile, 'utf8');
  } else {
    feedXml = await fetchFeed();
  }
  if (parseFeed(feedXml).length === 0) throw new Error('Feed has no videos; keeping the current file.');

  const existing = await readJson(FILES.content, null);
  const topics = await readJson(FILES.topics);
  const overrides = await readJson(FILES.overrides, {});
  delete overrides._help;

  const offline = args.includes('--offline');
  const fetchImpl = offline ? async () => ({ status: 0 }) : fetch;
  const today = new Date().toISOString().slice(0, 10);
  const next = await buildContent({ feedXml, existing, topics, overrides, fetchImpl, today });

  // Only rewrite when something other than the date changed.
  const strip = (c) => JSON.stringify({ ...c, updatedAt: '' });
  if (existing && strip(existing) === strip(next)) {
    console.log('No changes.');
    return;
  }
  await writeFile(FILES.content, JSON.stringify(next, null, 2) + '\n');
  console.log(`Wrote ${next.episodes.length} episodes.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => {
    if (e.feedDown) {
      // A warning, not a failed run: no failure email for a short YouTube outage.
      console.log(`::warning::${e.message}`);
      return;
    }
    console.error(e.message);
    process.exit(1);
  });
}
