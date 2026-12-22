// Pure logic for the one-tap record + judge page. No DOM, no network. Unit-tested in test/logic.test.mjs.

/** mulberry32: small deterministic PRNG, returns floats in [0,1). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(arr, r) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/** Shuffle so that no two neighbours share `keyOf` (best effort; repaired by swapping). */
export function spreadShuffle(arr, r, keyOf) {
  let p = arr;
  for (let tries = 0; tries < 300; tries++) {
    p = shuffle(arr, r);
    if (p.every((s, i) => i === 0 || keyOf(s) !== keyOf(p[i - 1]))) return p;
  }
  for (let i = 1; i < p.length; i++) {
    if (keyOf(p[i]) === keyOf(p[i - 1])) {
      const j = p.findIndex((s, k) => k > i && keyOf(s) !== keyOf(p[i]) && (k + 1 >= p.length || keyOf(p[k + 1]) !== keyOf(p[i - 1])));
      if (j > 0) [p[i], p[j]] = [p[j], p[i]];
    }
  }
  return p;
}

const matches = (spec, row) => (spec.group === '*' || spec.group === row.contrast_group) && (spec.condition === '*' || spec.condition === row.condition);

/** How many takes of `row` a spec asks for. `repeats` is a number, or "rest" = file repeats minus earlier rounds. */
function wanted(spec, row, role, usedBefore) {
  if (spec.repeats === 'rest') return Math.max(0, ((row.repeats || {})[role] || 0) - (usedBefore.get(row.id) || 0));
  return Number(spec.repeats) || 0;
}

/**
 * Recording plan for one round. Data-driven from docs/m0-stimuli.json rows and rounds.json.
 * Blocks follow the spec order (e.g. tone normal, sibilant normal, sibilant exaggerated); within a block
 * items are shuffled with no item twice in a row. Returns [{itemId, rep, block}].
 */
export function buildRoundPlan(stimuli, roundsDoc, roundId, role, seed) {
  const rounds = roundsDoc.rounds;
  const idx = rounds.findIndex((r) => r.id === roundId);
  if (idx < 0) throw new Error(`unknown round ${roundId}`);
  const usedBefore = new Map();
  for (const prev of rounds.slice(0, idx)) {
    for (const spec of prev[role] || []) for (const row of stimuli) {
      if (row.roles.includes(role) && matches(spec, row)) usedBefore.set(row.id, (usedBefore.get(row.id) || 0) + wanted(spec, row, role, usedBefore));
    }
  }
  const r = rng(seed);
  const plan = [];
  (rounds[idx][role] || []).forEach((spec, block) => {
    const slots = [];
    for (const row of stimuli) {
      if (!row.roles.includes(role) || !matches(spec, row)) continue;
      const n = wanted(spec, row, role, usedBefore);
      const start = usedBefore.get(row.id) || 0;
      for (let k = 1; k <= n; k++) slots.push({ itemId: row.id, rep: start + k, block });
    }
    plan.push(...spreadShuffle(slots, r, (s) => s.itemId));
  });
  return plan;
}

/** Enabled rounds in order. */
export const enabledRounds = (roundsDoc) => roundsDoc.rounds.filter((r) => (roundsDoc.enabled || []).includes(r.id)).map((r) => r.id);

/** First plan index without a take; plan.length when finished. `done` maps slot index -> clipId. */
export function nextIndex(planLength, done) {
  for (let i = 0; i < planLength; i++) if (!(done && done[i])) return i;
  return planLength;
}

/** Personal link: #k=<22-char code>&r=native|learner. The code is the upload folder; never sent to the page host. */
export const CODE_RE = /^[A-Za-z0-9_-]{22}$/;
export function parseLink(hash = '') {
  const p = new URLSearchParams(String(hash).replace(/^#/, ''));
  const code = p.get('k') || '';
  const r = p.get('r');
  if (!CODE_RE.test(code)) return null;
  return { code, role: r === 'learner' || r === 'l' ? 'learner' : 'native' };
}

const ID_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
/** Opaque random id (no item names, so a judge cannot read the answer from a URL). */
export function randomId(len = 16, bytes = null) {
  const b = bytes || globalThis.crypto.getRandomValues(new Uint8Array(len));
  let s = '';
  for (let i = 0; i < len; i++) s += ID_ALPHA[b[i] % ID_ALPHA.length];
  return s;
}

export const BUCKET = 'kouxing';            // media only (1 MB/object, bucket-wide cap; see supabase/setup.sql)
export const META_BUCKET = 'kouxing_meta';  // json sidecars + judge answers (16 KB/object)
export const JUDGE_BUCKET = 'kouxing_judge';
export const JUDGE_PREFIX = '_j';           // admin-made judge copies: kouxing/_j/<manifest id>/<clip id>.<ext> (anon cannot write)
/** Must equal the 'kouxing' bucket file_size_limit in supabase/setup.sql (unit-tested). */
export const MAX_MEDIA_BYTES = 1000000;
/** Requested recorder bitrates: a 2.5 s take is ~110 KB, a 5 s take (max) ~220 KB, far below MAX_MEDIA_BYTES. */
export const REC_BITS = { video: 300000, audio: 48000 };
/** Object paths. Must match the regexes in supabase/setup.sql. */
export const clipPath = (code, round, clipId, ext) => `${code}/${round}/${clipId}.${ext}`;
export const metaPath = (code, round, clipId) => `${code}/${round}/${clipId}.json`;
export const answerPath = (code, clipId) => `${code}/judge/${clipId}.json`;
export const PATH_RE = /^[A-Za-z0-9_-]{22}\/(r[0-9]{1,2}|judge)\/[A-Za-z0-9_-]{6,40}\.(webm|mp4|m4a|ogg|json)$/;
export const MEDIA_PATH_RE = /^[A-Za-z0-9_-]{22}\/(r[0-9]{1,2}|judge)\/[A-Za-z0-9_-]{6,40}\.(webm|mp4|m4a|ogg)$/;
export const META_PATH_RE = /^[A-Za-z0-9_-]{22}\/(r[0-9]{1,2}|judge)\/[A-Za-z0-9_-]{6,40}\.json$/;

export function uploadUrl(base, bucket, path) {
  return `${String(base).replace(/\/+$/, '')}/storage/v1/object/${bucket}/${path.split('/').map(encodeURIComponent).join('/')}`;
}
export function manifestUrl(base, code) {
  return `${String(base).replace(/\/+$/, '')}/storage/v1/object/public/${JUDGE_BUCKET}/${code}.json`;
}

/** Retry delay in ms: 1s, 2s, 4s ... capped at 60s. */
export const backoff = (tries) => Math.min(60000, 1000 * 2 ** Math.max(0, tries));

/** Classify a Storage upload response. 'ok' and 'duplicate' both mean the object is safely stored. */
export function classifyUpload(status, bodyText = '') {
  if (status >= 200 && status < 300) return 'ok';
  if (status === 409 || /duplicate|already exists/i.test(bodyText)) return 'duplicate';
  if (status === 0 || status === 408 || status === 429 || status >= 500) return 'retry';
  return 'rejected'; // 400/401/403/413/415: config, policy or quota problem; kept, retried a few times, then reported
}

const VIDEO_TYPES = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4'];
const AUDIO_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/ogg;codecs=opus'];
export function pickMime(withVideo, isTypeSupported) {
  if (typeof isTypeSupported !== 'function') return '';
  return (withVideo ? VIDEO_TYPES : AUDIO_TYPES).find((t) => { try { return isTypeSupported(t); } catch { return false; } }) || '';
}
/** Content-Type without codec parameters (bucket MIME allow-list matches on this). */
export function baseMime(mime = '', withVideo = false) {
  const m = String(mime).split(';')[0].trim().toLowerCase();
  if (m) return m;
  return withVideo ? 'video/mp4' : 'audio/mp4';
}
export function extForMime(mime = '') {
  const m = mime.toLowerCase();
  if (m.includes('webm')) return 'webm';
  if (m.startsWith('audio/mp4') || m.includes('aac')) return 'm4a';
  if (m.includes('mp4')) return 'mp4';
  if (m.includes('ogg')) return 'ogg';
  return 'webm';
}

/** Sidecar metadata uploaded next to each clip (the clip file name itself is opaque). */
export function clipMeta({ row, slot, round, role, clipId, take, supersedes, mime, bytes, durationMs, sessionId, recordedAt, withVideo }) {
  return { app: 'kouxing', v: 2, kind: 'clip', clipId, round, role, itemId: row.id, key: row.key, hanzi: row.hanzi, pinyin: row.pinyin,
    tone: row.tone, contrast_group: row.contrast_group, set: row.set, condition: row.condition, choices: row.choices,
    say_as: row.say_as || null, rep: slot.rep, take, supersedes: supersedes || null, mime, bytes, durationMs, withVideo: !!withVideo,
    sessionId, recordedAt };
}

/** Display choices for a set: key -> {key, hanzi, pinyin} from the stimuli file (normal-condition row preferred). */
export function choiceLabels(stimuli, keys) {
  if (!Array.isArray(keys)) return [];
  return keys.map((k) => {
    const row = stimuli.find((r) => r.key === k && r.condition === 'normal') || stimuli.find((r) => r.key === k);
    return { key: k, hanzi: row ? row.hanzi : k, pinyin: row ? row.pinyin : k };
  });
}

export const isWeChat = (ua = '') => /MicroMessenger/i.test(ua);
export const isIOS = (ua = '', maxTouchPoints = 0) => /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && maxTouchPoints > 1);

export function mediaErrorMessage(err) {
  const name = err && err.name;
  if (!err) return { zh: '这个浏览器不能录音。请用手机自带的 Safari 或 Chrome 打开这个链接。', en: 'This browser cannot record. Please open the link in Safari or Chrome.' };
  if (name === 'NotAllowedError' || name === 'SecurityError') return {
    zh: '没有麦克风权限。请在浏览器设置里允许本网页使用麦克风和摄像头，然后点下面的按钮。',
    en: 'No microphone permission. Allow the microphone and camera for this page in browser settings, then tap the button below.' };
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return { zh: '找不到麦克风。', en: 'No microphone was found.' };
  if (name === 'NotReadableError' || name === 'AbortError') return {
    zh: '麦克风正被别的应用使用。请关掉其他应用后再试。', en: 'The microphone is busy in another app. Close other apps and try again.' };
  return { zh: `出错了：${name || err}`, en: `Something went wrong: ${name || err}` };
}

/** ?sec= / ?cd= overrides (automated tests only), clamped. */
export function timing(search = '') {
  const q = new URLSearchParams(search);
  const num = (k, d, lo, hi) => { const v = parseFloat(q.get(k)); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
  return { recSec: num('sec', 2.5, 0.5, 5), countdownSec: num('cd', 2, 0, 3) };
}

/** Rough visit length in minutes for the start screen. */
export const estimateMinutes = (nClips, recSec = 2.5, countdownSec = 2, nJudge = 0) => Math.max(1, Math.round((nClips * (recSec + countdownSec + 1) + nJudge * 6) / 60));
