// Gives every episode question a recorded voice:
//   Gemini TTS → MP3 (ffmpeg) → Cloudflare R2 (taalawokhbirkom-audio/v1/<id>.mp3)
// then writes the clip id as "voice" into content/overrides.json and content/content.json.
// The app plays https://taalawokhbirkom-audio.atlasia-labs.workers.dev/v1/<voice>.mp3
// and falls back to the phone's voice until the clip exists.
//
// Needs GEMINI_API_KEY, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY (GitHub secrets) and the
// AWS CLI + ffmpeg that GitHub's ubuntu runners already have.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const FILES = {
  overrides: path.join(ROOT, 'content', 'overrides.json'),
  content: path.join(ROOT, 'content', 'content.json'),
  voice: path.join(ROOT, 'content', 'voice.json'),
  recorded: path.join(ROOT, 'content', 'voice-recorded.json'),
};
const R2_ENDPOINT = 'https://b240dea5638808433a2a57fed7fa4b9b.r2.cloudflarestorage.com';
const BUCKET = 'taalawokhbirkom-audio';

const W = ['صفر', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة', 'عشرة', 'أحد عشر', 'اثنا عشر', 'ثلاثة عشر', 'أربعة عشر', 'خمسة عشر', 'ستة عشر', 'سبعة عشر', 'ثمانية عشر', 'تسعة عشر', 'عشرون'];

/** What the app reads for a question (QuizCard), with numbers in words for the TTS. */
export function questionText(q) {
  return `${q.question} ${q.choices.join('، أو ')}`;
}
export function spokenText(text) {
  return text.replace(/\d+/g, (d) => (+d <= 20 ? W[+d] : d));
}
export function voiceId(videoId, index, text) {
  const hash = createHash('sha1').update(text).digest('hex').slice(0, 8);
  return `q-${videoId}-${index + 1}-${hash}`.replace(/[^A-Za-z0-9_-]/g, '_');
}
const norm = (s) => s.replace(/\s+/g, ' ').trim();
/** True when the question has no voice, or its words changed since the voice was made. */
export function needsVoice(videoId, index, q, recorded = {}) {
  if (!q.voice) return true;
  const text = questionText(q);
  if (q.voice in recorded) return norm(recorded[q.voice]) !== norm(text); // recorded by hand (c0943…)
  return q.voice !== voiceId(videoId, index, text);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Gemini's free tier allows few requests a minute: wait and retry when it says 429. */
async function tts(text, cfg) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await ttsOnce(text, cfg);
    } catch (e) {
      if (!e.retryAfter || attempt >= 4) throw e;
      console.log(`Gemini is busy, waiting ${e.retryAfter} s`);
      await sleep(e.retryAfter * 1000);
    }
  }
}

async function ttsOnce(text, cfg) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${cfg.model}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: spokenText(text), speech_metadata: { style: cfg.style } }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        responseFormat: { audio: { mimeType: 'AUDIO_L16', sampleRate: 24000 } },
        speechConfig: { voiceConfig: { voice: cfg.voice } },
      },
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    const err = new Error(`Gemini answered ${res.status}: ${body.slice(0, 300)}`);
    if (res.status === 429 || res.status >= 500) {
      const s = body.match(/"retryDelay":\s*"(\d+)/);
      err.retryAfter = Math.min(s ? +s[1] + 2 : 30, 120);
      if (/per day|PerDay/i.test(body)) err.retryAfter = 0; // daily quota: try again tomorrow
    }
    throw err;
  }
  const json = await res.json();
  const data = json.candidates?.[0]?.content?.parts?.find((p) => p.inlineData)?.inlineData?.data;
  if (!data) throw new Error('Gemini sent no audio');
  return Buffer.from(data, 'base64');
}

function toMp3(pcm, out) {
  const raw = `${out}.pcm`;
  fs.writeFileSync(raw, pcm);
  // Same settings as the app's clips: trimmed silence, loud enough, 32 kbps mono.
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 's16le', '-ar', '24000', '-ac', '1', '-i', raw,
    '-af', 'silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse,loudnorm=I=-16:TP=-1.5',
    '-ar', '24000', '-c:a', 'libmp3lame', '-b:a', '32k', out]);
  fs.unlinkSync(raw);
}

function upload(file, id) {
  execFileSync('aws', ['s3', 'cp', file, `s3://${BUCKET}/v1/${id}.mp3`, '--endpoint-url', R2_ENDPOINT,
    '--content-type', 'audio/mpeg', '--cache-control', 'public, max-age=31536000, immutable', '--only-show-errors'], {
    env: { ...process.env, AWS_REQUEST_CHECKSUM_CALCULATION: 'when_required', AWS_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY, AWS_DEFAULT_REGION: 'auto' },
  });
}

async function main() {
  for (const k of ['GEMINI_API_KEY', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'])
    if (!process.env[k]) throw new Error(`${k} is missing (GitHub secret)`);
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  execFileSync('aws', ['--version'], { stdio: 'ignore' }); // fail before spending Gemini quota
  const cfg = JSON.parse(fs.readFileSync(FILES.voice, 'utf8'));
  const overrides = JSON.parse(fs.readFileSync(FILES.overrides, 'utf8'));
  const content = JSON.parse(fs.readFileSync(FILES.content, 'utf8'));
  const recorded = JSON.parse(fs.readFileSync(FILES.recorded, 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-'));
  let made = 0;
  const failed = [];
  for (const [videoId, o] of Object.entries(overrides)) {
    if (videoId === '_help' || !Array.isArray(o?.quiz)) continue;
    for (const [i, q] of o.quiz.entries()) {
      if (!needsVoice(videoId, i, q, recorded)) continue;
      const text = questionText(q);
      const id = voiceId(videoId, i, text);
      try {
        const mp3 = path.join(tmp, `${id}.mp3`);
        toMp3(await tts(text, cfg), mp3);
        upload(mp3, id);
        q.voice = id;
        made++;
        await sleep(7000); // stay under the free tier's requests per minute
        console.log(`✓ ${id}  ${text}`);
      } catch (e) {
        failed.push(`${videoId} #${i + 1}: ${e.message}`);
      }
    }
    // Copy the voices into content.json too (a push by this workflow does not start update-content).
    const ep = content.episodes.find((e) => e.id === videoId);
    if (ep?.quiz) for (const [i, q] of ep.quiz.entries()) {
      const src = o.quiz.find((x) => questionText(x) === questionText(q)) ?? o.quiz[i];
      if (src?.voice && questionText(src) === questionText(q)) q.voice = src.voice;
    }
  }
  fs.writeFileSync(FILES.overrides, JSON.stringify(overrides, null, 2) + '\n');
  fs.writeFileSync(FILES.content, JSON.stringify(content, null, 2) + '\n');
  console.log(`Made ${made} voices.`);
  if (failed.length) {
    console.error(`Could not make ${failed.length}:\n${failed.join('\n')}`);
    process.exitCode = 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
