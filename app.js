// One-tap record + judge page. Simplified Chinese first, English below.
// Flow: personal link (#k=<code>&r=native|learner) -> Start (= consent) -> auto countdown/record/advance
// -> (native) blind judging of the learner's clips -> thank you. Every take is queued in IndexedDB and uploaded
// at once to the project's Supabase Storage (insert-only). The only network peers: this page's origin + cfg.url.
import cfg from './config.js';
import {
  parseLink, buildRoundPlan, enabledRounds, roundFolder, nextIndex, randomId, clipPath, metaPath, answerPath, manifestUrl, BUCKET, META_BUCKET, REC_VIDEO, recBits, SIZE_GUARD_BYTES, MAX_MEDIA_BYTES, isAlphabet, takeSeconds,
  pickMime, baseMime, extForMime, clipMeta, isWeChat, isIOS, mediaErrorMessage, timing, estimateMinutes, shuffle, rng, ovalFor, FACE_TIMING,
} from './logic.js';
import { createFaceWatcher } from './face.js';
import { getKV, putKV, queueStore } from './db.js';
import { createUploader } from './uploader.js';

const $app = document.getElementById('app');
const T = timing(location.search);
const UA = navigator.userAgent;
const hook = (window.__rec = { screen: '', events: [], upload: { pending: 0, uploaded: 0 } });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const t = (zh, en) => `<span class="zh">${zh}</span><span class="en">${en}</span>`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const S = { link: null, stimuli: [], rounds: null, up: null, stream: null, withVideo: false, mime: '', s: null, abort: null, paused: false, wake: null };
const byId = (id) => S.stimuli.find((r) => r.id === id);

function render(name, html, binds = {}) {
  if (S.halted && name !== 'upload-failed') return; // a permanent upload failure ends the visit on its own screen
  hook.screen = name; document.body.dataset.screen = name;
  $app.innerHTML = html;
  for (const [id, fn] of Object.entries(binds)) { const el = document.getElementById(id); if (el) el.onclick = fn; }
  paintUpload();
  hook.events.push('screen:' + name);
}
const upLine = () => `<p class="up" id="up"></p>`;
function paintUpload() {
  const el = document.getElementById('up'); if (!el) return;
  const { pending, uploaded } = hook.upload;
  el.innerHTML = pending > 0
    ? t(`☁ 已上传 ${uploaded} · 等待上传 ${pending}`, `☁ uploaded ${uploaded} · waiting ${pending}`)
    : uploaded > 0 ? t(`☁ 全部已上传 (${uploaded})`, `☁ all uploaded (${uploaded})`) : '';
  el.classList.toggle('waiting', pending > 0);
  if (hook.screen === 'thanks') thanksStatus();
}

// ---------- simple screens
function wechatScreen() {
  render('wechat', `<div class="wechat" id="wechat">
    <div class="arrow" aria-hidden="true">↗</div>
    <div class="dots" aria-hidden="true">···</div>
    <h1>${t('请在浏览器中打开', 'Please open in your browser')}</h1>
    <p class="big">${t('点右上角 <b>···</b><br>再选 <b>「在浏览器中打开」</b>', 'Tap <b>···</b> at the top right,<br>then <b>“Open in Browser”</b>')}</p>
    <p class="muted">${t('微信里不能录音。', 'WeChat cannot record audio.')}</p></div>`);
}
const simple = (name, zh, en) => render(name, `<section class="card center"><p class="big">${t(zh, en)}</p></section>`);

// ---------- boot
async function boot() {
  if (isWeChat(UA)) return wechatScreen();
  S.link = parseLink(location.hash);
  if (!S.link) return simple('badlink', '这个链接不完整。请用发给你的完整链接打开。', 'This link is incomplete. Please open the full link you were sent.');
  if (!cfg.url || !cfg.publishableKey) return simple('noconfig', '页面还没有配置好。', 'This page is not configured yet.');
  if (!navigator.mediaDevices || !window.MediaRecorder) return simple('nosupport', mediaErrorMessage(null).zh, mediaErrorMessage(null).en);
  try {
    [S.stimuli, S.rounds] = await Promise.all(['./stimuli.json', './rounds.json'].map((u) => fetch(u, { cache: 'no-cache' }).then((r) => r.json())));
  } catch { return simple('loaderr', '加载失败，请刷新页面。', 'Could not load. Please reload the page.'); }
  S.up = createUploader({ store: queueStore, cfg, onChange: (st) => {
    hook.upload = { pending: st.pending, uploaded: st.uploaded, failed: st.failed, lastError: st.lastError };
    paintUpload();
    if (st.failed > 0) uploadFailed();
  } });
  S.up.kick();
  addEventListener('online', () => S.up.kick());
  addEventListener('beforeunload', (e) => { if (hook.upload.pending > 0) { e.preventDefault(); e.returnValue = ''; } });
  return route();
}

/** Decide what this visit shows: first unfinished enabled round, else judging, else thank-you. */
async function route() {
  const { code, role } = S.link;
  const rids = enabledRounds(S.rounds);
  for (let ri = 0; ri < rids.length; ri++) {
    const rid = rids[ri];
    let s = await getKV(`s:${code}:${rid}`);
    if (s && s.finished) continue;
    if (!s) {
      const seed = (Math.random() * 2 ** 32) >>> 0;
      s = { code, role, round: rid, folder: roundFolder(S.rounds, rid), seed, plan: buildRoundPlan(S.stimuli, S.rounds, rid, role, seed), done: {}, takes: {}, superseded: {}, seenBlocks: [], sessionId: randomId(12), startedAt: new Date().toISOString(), finished: false };
    }
    S.s = s;
    if (!s.plan.length) { s.finished = true; await putKV(`s:${code}:${rid}`, s); continue; }
    // clips left in the rounds after this one (all rounds come before judging)
    S.laterLeft = 0;
    for (const later of rids.slice(ri + 1)) {
      const ls = await getKV(`s:${code}:${later}`);
      if (ls && ls.finished) continue;
      S.laterLeft += ls ? ls.plan.length - Object.keys(ls.done).length : buildRoundPlan(S.stimuli, S.rounds, later, role, 1).length;
    }
    if (role === 'native') S.judgeLeft = await judgeLeftCount();
    if (S.breakNext) { S.breakNext = false; return breakScreen(rids); }
    return startScreen();
  }
  if (role === 'native' && await judgeInit()) return;
  return thanks();
}

/** Between rounds: what is done, what is left, and permission to stop and come back with the same link. */
async function breakScreen(rids) {
  const { code, role } = S.link;
  let done = 0, total = 0;
  for (const rid of rids) {
    const rs = await getKV(`s:${code}:${rid}`);
    const plan = rs ? rs.plan : buildRoundPlan(S.stimuli, S.rounds, rid, role, 1);
    total += plan.length; done += rs ? (rs.finished ? plan.length : Object.keys(rs.done).length) : 0;
  }
  const left = total - done, nj = S.judgeLeft || 0;
  render('break', `<section class="card center">
    <h1>${t('休息一下 ☕', 'Take a break ☕')}</h1>
    <p class="big" id="brk-done">${t(`已完成：<b>${done}</b> 段`, `Done so far: <b>${done}</b> clips`)}</p>
    <p class="big" id="brk-left">${t(`还剩：<b>${left}</b> 段${nj ? `，再听 <b>${nj}</b> 段` : ''}`, `Left: <b>${left}</b> clips${nj ? ` + ${nj} to judge` : ''}`)}</p>
    <p class="muted" id="brk-stop">${t('现在可以先停下，之后用同一个链接回来，会接着录。', 'You can stop now and come back later with the same link; it picks up where you left off.')}</p>
    <button id="go-on" class="primary huge">${t('继续下一部分', 'Continue to the next part')}</button>${upLine()}</section>`, { 'go-on': startScreen });
}

function startScreen() {
  const s = S.s, n = s.plan.length, left = n - Object.keys(s.done).length;
  const resume = left < n, nj = S.judgeLeft || 0, later = S.laterLeft || 0, all = left + later;
  const mins = estimateMinutes(all, T.recSec, T.countdownSec, nj);
  const alpha = s.plan.every((p) => isAlphabet(byId(p.itemId)));
  const tones = s.plan.every((p) => byId(p.itemId)?.tones);
  const repeats = new Set(s.plan.map((p) => p.itemId)).size < n;
  const count = nj
    ? (resume ? t(`还剩 <b>${left}</b> / ${n} 段录音，之后再听 <b>${nj}</b> 段录音选字，约 ${mins} 分钟`, `${left} of ${n} clips left, then listen to ${nj} clips and pick the word, about ${mins} min`)
      : t(`先录 <b>${n}</b> 段（每段几秒），再听 <b>${nj}</b> 段录音选字，一共约 ${mins} 分钟`, `Record ${n} short clips, then listen to ${nj} clips and pick the word: about ${mins} min in total`))
    : (resume ? t(`还剩 <b>${left}</b> / ${n} 段`, `${left} of ${n} clips left`) : t(`共 <b>${n}</b> 段，每段几秒，约 ${mins} 分钟`, `${n} short clips, about ${mins} min`));
  render('start', `<section class="card">
    <h1>${tones ? t('韵母四声调', 'Finals in four tones') : alpha ? t('拼音字母表', 'Pinyin alphabet') : t('读字录音', 'Read-aloud recording')}</h1>
    <p class="count">${count}</p>
    <p class="count total" id="total">${t(`全部还剩：<b>${all}</b> 段录音${nj ? `，再听 <b>${nj}</b> 段` : ''}，约 ${mins} 分钟`, `Left in total: ${all} clips${nj ? ` + ${nj} to judge` : ''}, about ${mins} min`)}</p>
    ${tones ? `<p>${t('每个韵母按一二三四声连着读一遍，每段 5 秒。高亮到哪个就读哪个。', 'Read each final in tones 1-2-3-4 in one go, 5 s per clip. Say the one that is highlighted.')}</p>` : alpha ? `<p>${t('每个声母、韵母读一次，按课本顺序。大字是要读的音，小字是例字。', 'Each initial and final once, in school order. The big letters are the sound; the small character is an example.')}</p>` : ''}
    ${repeats ? `<p class="note">${t('有些字会故意出现 2–3 次，用来比较你的几次读音。', 'Some words come up 2–3 times on purpose, to compare your takes.')}</p>` : ''}
    <p>${t('先对好镜头，点「开始」。屏幕变红时读出来，会自动进到下一个。', 'Frame your mouth, tap Start. When the screen turns red, read aloud. It moves on by itself.')}</p>
    <p class="consent">${t('点「开始」后会录下你的<b>视频和声音</b>（前置摄像头和麦克风），上传到私密的云端存储，只用来测试这个应用；想删除随时告诉我。',
      'Tapping Start records <b>video and audio</b> of you (front camera and microphone) and uploads it to private cloud storage, used only to test this app; ask any time to have it deleted.')}</p>
    <button id="start" class="primary huge">${resume ? t('继续', 'Continue') : t('开始', 'Start')}</button>
    <div id="error-box"></div>${upLine()}</section>`, { start: begin });
}

async function getStream() {
  const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: true };
  try {
    return { stream: await navigator.mediaDevices.getUserMedia({ audio, video: { facingMode: 'user', width: { ideal: REC_VIDEO.width }, height: { ideal: REC_VIDEO.height }, frameRate: { ideal: REC_VIDEO.frameRate } } }), withVideo: true };
  } catch (e) {
    hook.events.push('video-failed:' + (e && e.name));
    return { stream: await navigator.mediaDevices.getUserMedia({ audio }), withVideo: false };
  }
}

async function begin() {
  const btn = document.getElementById('start'); if (btn) btn.disabled = true;
  try {
    if (!S.stream) Object.assign(S, await getStream());
  } catch (e) {
    const m = mediaErrorMessage(e);
    hook.events.push('media-error:' + (e && e.name));
    return render('permission', `<section class="card center"><p class="big">${t(esc(m.zh), esc(m.en))}</p>
      <button id="retry" class="primary">${t('再试一次', 'Try again')}</button>${upLine()}</section>`, { retry: () => location.reload() });
  }
  if (S.withVideo && !S.face) S.face = createFaceWatcher({ getVideo: () => document.getElementById('live'), loadMs: T.faceLoadMs, onChange: paintFace });
  hook.face = S.face ? S.face.state : { st: 'off', reason: 'no-video' };
  S.mime = pickMime(S.withVideo, (x) => MediaRecorder.isTypeSupported(x));
  try { S.wake = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
  await saveSession();
  return recordLoop();
}
const saveSession = () => putKV(`s:${S.s.code}:${S.s.round}`, S.s);

// ---------- recording
const pauseLabel = () => (S.paused ? `▶ ${t('开始', 'Start')}` : `❚❚ ${t('暂停', 'Pause')}`);
function recordScreen() {
  render('record', `<section class="rec">
    <div class="top"><div class="bar"><div id="bar-fill"></div></div><span id="progress"></span></div>
    <div class="stage${S.withVideo ? '' : ' novideo'}"><video id="live" muted playsinline autoplay class="${S.withVideo ? '' : 'hidden'}"></video>
      ${S.withVideo ? `<div id="oval" class="oval" aria-hidden="true"></div><div id="facehint" class="facehint"></div>
      <button id="anyway" class="anyway hidden">${t('仍然录制', 'Record anyway')}</button>` : ''}
      <div id="cond" class="cond"></div><div id="status" class="status"></div></div>
    <div class="word"><div id="hanzi" class="hanzi"></div><div id="pinyin" class="pinyin"></div><div id="sayas" class="sayas"></div></div>
    <div class="row ctl"><button id="redo" class="ghost">${t('重录上一个', 'Redo last')}</button><button id="pause" class="go${S.paused ? ' paused' : ''}">${pauseLabel()}</button></div>
    ${upLine()}</section>`, { redo: redoLast, pause: togglePause, anyway: recordAnyway });
  const v = document.getElementById('live'); if (S.withVideo && v) { v.srcObject = S.stream; v.play().catch(() => {}); v.addEventListener('loadedmetadata', placeOval); }
  placeOval(); paintFace();
}

// ---------- face outline: Start waits for the face; leaving it mid-take discards the take and retries
const FACE_HINT = {
  loading: ['正在准备镜头…', 'Getting the camera ready…'],
  noface: ['把脸放进框里', 'Put your face in the outline'],
  closer: ['靠近一点', 'Move closer'],
  back: ['往后一点', 'Move back a little'],
  centre: ['把脸放到框中间', 'Centre your face in the outline'],
  ok: ['很好！', 'Good!'],
};
const faceSt = () => (S.face ? S.face.state : null);
const faceActive = () => !!faceSt() && faceSt().st === 'active' && !S.faceBypass;
/** Start / auto-retry allowed? (detector loading: wait, max T.faceLoadMs; failed or no video: never blocks) */
const faceOk = () => !faceSt() || S.faceBypass || faceSt().st === 'off' || (faceSt().st === 'active' && faceSt().inside);
const faceLost = () => faceActive() && !faceSt().inside && performance.now() - faceSt().since >= FACE_TIMING.lostMs;
const faceBack = () => faceOk() && (!faceActive() || performance.now() - faceSt().since >= FACE_TIMING.backMs);
function faceCheckLabel() {
  if (!S.withVideo) return 'off:no-video';
  if (S.faceBypass) return 'bypassed';
  const f = faceSt(); return f && f.st === 'active' ? 'active' : 'off:' + String(f ? f.reason || f.st : 'none').split(':')[0];
}
function placeOval() {
  const o = document.getElementById('oval'), v = document.getElementById('live'); if (!o || !v) return;
  const { cx, cy, rx, ry } = ovalFor(v.clientWidth, v.clientHeight);
  Object.assign(o.style, { left: `${cx - rx}px`, top: `${cy - ry}px`, width: `${2 * rx}px`, height: `${2 * ry}px` });
}
addEventListener('resize', placeOval);
function paintFace() {
  const f = faceSt(); if (!f) return;
  hook.face = f; hook.faceBypass = !!S.faceBypass;
  const o = document.getElementById('oval'); if (!o) return;
  const checking = faceActive(), inside = checking && f.inside;
  o.classList.toggle('ok', inside); o.classList.toggle('guide', !checking && f.st !== 'loading');
  const key = f.st === 'loading' ? 'loading' : checking ? f.hint : '';
  const h = document.getElementById('facehint');
  if (h) { h.innerHTML = key ? t(...FACE_HINT[key]) : ''; h.className = 'facehint' + (inside ? ' ok' : '') + (key ? ' on' : ''); }
  const b = document.getElementById('pause');
  if (b && S.paused) b.disabled = !faceOk();
  const a = document.getElementById('anyway');
  if (a) a.classList.toggle('hidden', !(checking && !f.inside && performance.now() - f.since >= T.anywayMs));
}
setInterval(() => { if (hook.screen === 'record') paintFace(); }, 250);
function recordAnyway() { S.faceBypass = true; hook.events.push('face-bypass'); paintFace(); }
/** Face left the outline: wait until it is back for FACE_TIMING.backMs (or Pause / bypass / detector gone). */
async function faceWait(i, lost) {
  S.faceWaiting = true;
  if (lost) hook.events.push(`face-lost:${i}`);
  setStatus('face', lost ? t('请把脸放回框里，会自动重录这一个', 'Put your face back in the outline; this one will be redone') : t('把脸放进框里', 'Put your face in the outline'));
  paintFace();
  while (!S.paused && !S.halted && !faceBack()) await sleep(50);
  S.faceWaiting = false;
  if (!S.paused) hook.events.push(`face-back:${i}`);
  paintFace();
}
/** Wait (max 2 s) until the camera delivers frames, so the first take is not empty. */
async function streamReady() {
  const v = document.getElementById('live');
  for (let k = 0; k < 40 && S.withVideo && v && v.readyState < 2; k++) await sleep(50);
  await sleep(200);
}
const COND = {
  exaggerated: ['夸张地读：嘴型做大、慢一点', 'Exaggerate: big, slow mouth movements'],
  elicited_error: ['故意读成下面的音', 'On purpose, say it as shown below'],
};
function showItem(i) {
  const s = S.s, row = byId(s.plan[i].itemId), n = s.plan.length;
  const done = Object.keys(s.done).length;
  document.getElementById('progress').textContent = `${Math.min(done + 1, n)} / ${n}`;
  document.getElementById('bar-fill').style.width = `${(100 * done) / n}%`;
  const alpha = isAlphabet(row);
  const hz = document.getElementById('hanzi');
  if (row.tones) hz.innerHTML = row.tones.map((x) => `<span class="tn">${esc(x)}</span>`).join(''); else hz.textContent = alpha ? row.sound : row.hanzi;
  hz.classList.toggle('alpha', alpha); hz.classList.toggle('tones', !!row.tones);
  document.getElementById('pinyin').textContent = row.tones ? '' : alpha ? row.hanzi : row.pinyin;
  const c = row.tones ? TONES_HINT : alpha ? ALPHA : COND[row.condition];
  const cond = document.getElementById('cond'); cond.innerHTML = c ? t(c[0], c[1]) : ''; cond.classList.toggle('on', !!c);
  document.getElementById('sayas').textContent = row.say_as ? `→ ${row.say_as.hanzi || ''} ${row.say_as.pinyin || row.say_as.key || ''}` : '';
  document.getElementById('redo').disabled = !Object.keys(s.done).length;
  hook.current = { index: i, itemId: row.id, condition: row.condition };
}
const ALPHA = ['读这个音（按小字例字的读音）', 'Say this sound (as in the small example character)'];
const TONES_HINT = ['亮到哪个就读哪个：一声、二声、三声、四声', 'Say each one as it lights up: tones 1, 2, 3, 4'];
function setStatus(kind, html) {
  const el = document.getElementById('status'); if (!el) return;
  el.className = 'status ' + kind; el.innerHTML = html;
  document.body.dataset.rec = kind;
}
/** Sleep that ends early (returns false) when paused/redo was pressed. */
async function wait(ms, token) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (token.watch && !token.cancelled && faceLost()) { token.cancelled = true; token.face = true; }
    if (token.cancelled) return false;
    await sleep(Math.min(50, end - Date.now()));
  }
  return !token.cancelled;
}
function cancelCurrent() { if (S.abort) S.abort.cancelled = true; }
function togglePause() {
  S.paused = !S.paused; cancelCurrent();
  const b = document.getElementById('pause'); if (b) { b.innerHTML = pauseLabel(); b.classList.toggle('paused', S.paused); b.disabled = S.paused && !faceOk(); }
  if (S.paused) setStatus('paused', t('点「开始」继续', 'Tap Start'));
  hook.paused = S.paused;
  hook.events.push(S.paused ? 'paused' : 'resumed');
}
async function redoLast() {
  const s = S.s; const cur = nextIndex(s.plan.length, s.done);
  const prev = Math.max(-1, ...Object.keys(s.done).map(Number).filter((k) => k < cur));
  const target = prev >= 0 ? prev : Math.max(...Object.keys(s.done).map(Number));
  if (!Number.isFinite(target) || target < 0) return;
  (s.superseded[target] ||= []).push(s.done[target]); // the old take stays uploaded; meta marks the new one as its replacement
  delete s.done[target];
  await saveSession();
  hook.events.push('redo:' + target);
  if (S.paused) togglePause(); else cancelCurrent();
}

async function recordTake(token, row) {
  const chunks = [];
  let rec;
  const sec = takeSeconds(row, T.recSec), rb = recBits(sec, S.bitScale || 1);
  const bits = { audioBitsPerSecond: rb.audio, videoBitsPerSecond: rb.video }; // ~600 KB target per file, far below the 1 MB bucket limit
  try { rec = new MediaRecorder(S.stream, S.mime ? { mimeType: S.mime, ...bits } : bits); }
  catch { try { rec = new MediaRecorder(S.stream, bits); } catch { rec = new MediaRecorder(S.stream); } }
  const stopped = new Promise((ok) => { rec.onstop = ok; });
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  const t0 = performance.now();
  rec.start();
  const spans = row?.tones ? [...document.querySelectorAll('#hanzi .tn')] : [];
  let step = -1;
  const paceTimer = spans.length ? setInterval(() => { // highlight steps across the four tones, evenly over the take
    const k = Math.min(spans.length - 1, Math.floor(((performance.now() - t0) / (sec * 1000)) * spans.length));
    if (k !== step) { step = k; spans.forEach((x, j) => x.classList.toggle('on', j === k)); hook.events.push(`tone-step:${k}`); }
  }, 60) : 0;
  const ok = await wait(sec * 1000, token);
  clearInterval(paceTimer); spans.forEach((x) => x.classList.remove('on'));
  rec.stop(); await stopped;
  if (!ok) return null;
  return { blob: new Blob(chunks, { type: rec.mimeType || S.mime || chunks[0]?.type || '' }), durationMs: Math.round(performance.now() - t0) };
}

async function saveTake(i, take) {
  const s = S.s, slot = s.plan[i], row = byId(slot.itemId);
  const clipId = randomId(16);
  const mime = take.blob.type;
  const ct = baseMime(mime, S.withVideo);
  const ext = extForMime(ct);
  const prior = s.superseded[i] || [];
  const meta = clipMeta({ row, slot, round: s.round, role: s.role, clipId, take: prior.length + 1, supersedes: prior[prior.length - 1], mime,
    bytes: take.blob.size, durationMs: take.durationMs, sessionId: s.sessionId, recordedAt: new Date().toISOString(), withVideo: S.withVideo, faceCheck: take.faceCheck });
  await S.up.enqueue({ id: 'c_' + clipId, bucket: BUCKET, path: clipPath(s.code, s.folder || s.round, clipId, ext), blob: take.blob, contentType: ct });
  await S.up.enqueue({ id: 'm_' + clipId, bucket: META_BUCKET, path: metaPath(s.code, s.folder || s.round, clipId), blob: new Blob([JSON.stringify(meta)], { type: 'application/json' }), contentType: 'application/json' });
  s.done[i] = clipId; s.takes[i] = (s.takes[i] || 0) + 1;
  await saveSession();
  hook.events.push(`recorded:${i}:${row.id}`);
}

async function blockIntro(row) {
  const c = COND[row.condition];
  render('block', `<section class="card center"><p class="big">${c ? t(c[0], c[1]) : t('接下来：正常地读', 'Next: read normally')}</p>
    <p class="muted">${t('准备好了就点继续。', 'Tap continue when ready.')}</p>
    <button id="go" class="primary huge">${t('继续', 'Continue')}</button>${upLine()}</section>`);
  await new Promise((ok) => { document.getElementById('go').onclick = ok; });
}

async function recordLoop() {
  const s = S.s;
  S.paused = true; hook.paused = true; // READY: preview live, nothing counts down until Start is tapped
  recordScreen();
  await streamReady();
  for (;;) {
    if (S.halted) return;
    const i = nextIndex(s.plan.length, s.done);
    if (i >= s.plan.length) break;
    const blk = s.plan[i].block;
    if (!s.seenBlocks.includes(blk)) {
      if (i > 0 || s.plan.some((p, k) => k !== i && p.block !== blk && s.done[k])) { await blockIntro(byId(s.plan[i].itemId)); recordScreen(); }
      s.seenBlocks.push(blk); await saveSession();
    }
    if (S.halted) return;
    showItem(i);
    if (S.paused) { setStatus('paused', t('把脸放进框里，点「开始」', 'Face in the outline, tap Start')); paintFace(); await new Promise((ok) => { const iv = setInterval(() => { if (!S.paused) { clearInterval(iv); ok(); } }, 100); }); continue; }
    if (!faceOk()) { await faceWait(i, false); continue; }
    const token = (S.abort = { cancelled: false, watch: true });
    let ok = true;
    for (let c = Math.ceil(T.countdownSec); c > 0 && ok; c--) { setStatus('count', `${c}`); ok = await wait(Math.min(1000, T.countdownSec * 1000), token); }
    if (!ok) { if (token.face) await faceWait(i, true); continue; }
    setStatus('rec', t('● 请读', '● Speak now'));
    const faceCheck = faceCheckLabel();
    const take = await recordTake(token, byId(s.plan[i].itemId));
    if (!take) { if (token.face) { hook.events.push(`discarded:${i}`); await faceWait(i, true); } continue; } // that take is dropped, never uploaded
    take.faceCheck = faceCheck;
    if (take.blob.size >= SIZE_GUARD_BYTES) { // never upload near the 1 MB limit: lower the bitrate and redo this item
      S.bitScale = (S.bitScale || 1) * 0.6; hook.events.push(`too-big:${i}:${take.blob.size}`); continue;
    }
    token.watch = false; // the take is in; leaving now only affects the next item
    if (take.blob.size < 1000) { hook.events.push(`empty-take:${i}:${take.blob.size}`); await wait(300, token); continue; } // nothing captured: same slot again
    setStatus('saved', '✓');
    await saveTake(i, take);
    await wait(500, token);
  }
  s.finished = true; s.finishedAt = new Date().toISOString(); await saveSession();
  hook.events.push('round-finished:' + s.round);
  document.body.dataset.rec = '';
  S.breakNext = true;
  return route(); // next enabled round (its own start screen); judging only after all rounds
}

// ---------- judging (native, same visit): blind, randomised, forced choice + unclear
async function loadManifest() {
  if (S.man !== undefined) return S.man;
  let man = null;
  try {
    const r = await fetch(manifestUrl(cfg.url, S.link.code), { cache: 'no-store', credentials: 'omit' });
    if (r.ok) man = await r.json();
  } catch { man = null; }
  if (!man || !Array.isArray(man.clips) || !man.clips.length) man = null;
  return (S.man = man);
}
/** Judging clips still to do (shown on the start screen so the native knows the whole job up front). */
async function judgeLeftCount() {
  const man = await loadManifest(); if (!man) return 0;
  const j = await getKV(`j:${S.link.code}:${man.id}`);
  return man.clips.filter((c) => !(j && j.picks[c.id])).length;
}
async function judgeInit() {
  const man = await loadManifest();
  if (!man) return false;
  const key = `j:${S.link.code}:${man.id}`;
  let j = await getKV(key);
  if (!j) { j = { key, manifestId: man.id, seed: (Math.random() * 2 ** 32) >>> 0, picks: {} }; await putKV(key, j); }
  const order = shuffle(man.clips.map((c) => c.id), rng(j.seed));
  const clips = new Map(man.clips.map((c) => [c.id, c]));
  S.judge = { j, order, clips, total: order.length };
  const left = order.filter((id) => !j.picks[id]).length;
  if (!left) return false;
  render('judge-intro', `<section class="card center">
    <h1>${t('最后一步：听录音', 'Last step: listen')}</h1>
    <p class="count">${t(`听 <b>${left}</b> 段录音，选出你听到的字。`, `Listen to ${left} clips and pick the word you hear.`)}</p>
    <p>${t('听不清就选「听不清」。', 'If you cannot tell, choose “unclear”.')}</p>
    <button id="jstart" class="primary huge">${t('开始听', 'Start listening')}</button>${upLine()}</section>`, { jstart: judgeNext });
  return true;
}

function judgeNext() {
  const { j, order, clips, total } = S.judge;
  const id = order.find((x) => !j.picks[x]);
  if (!id) { hook.events.push('judge-finished'); return thanks(); }
  const c = clips.get(id), n = Object.keys(j.picks).length;
  render('judge', `<section class="judge">
    <div class="top"><div class="bar"><div id="bar-fill"></div></div><span>${n + 1} / ${total}</span></div>
    <button id="play" class="play" aria-label="play">▶ ${t('再听一次', 'Play again')}</button>
    <div class="choices">${c.choices.map((ch) => `<button class="choice" data-k="${esc(ch.key)}"><b>${esc(ch.hanzi)}</b><small>${esc(ch.pinyin)}</small></button>`).join('')}</div>
    <button class="choice unclear" data-k="unclear">${t('听不清', 'Unclear')}</button>
    ${upLine()}</section>`);
  document.getElementById('bar-fill').style.width = `${(100 * n) / total}%`;
  const audio = new Audio(); audio.preload = 'auto'; audio.src = c.url;
  let plays = 0; const t0 = performance.now(); let answered = false;
  const play = () => { plays++; audio.currentTime = 0; audio.play().catch(() => {}); };
  audio.onerror = () => { if (!answered) { hook.events.push('judge-unplayable:' + id); pick('unplayable'); } };
  document.getElementById('play').onclick = play;
  const pick = async (choice) => {
    if (answered) return; answered = true; audio.pause();
    const rec = { app: 'kouxing', v: 2, kind: 'answer', manifestId: j.manifestId, clipId: id, choice, plays, ms: Math.round(performance.now() - t0), at: new Date().toISOString() };
    j.picks[id] = choice; await putKV(j.key, j);
    await S.up.enqueue({ id: 'a_' + id, bucket: META_BUCKET, path: answerPath(S.link.code, id), blob: new Blob([JSON.stringify(rec)], { type: 'application/json' }), contentType: 'application/json' });
    hook.events.push(`judged:${id}:${choice}`);
    if (S.halted) return;
    judgeNext();
  };
  for (const b of document.querySelectorAll('.choice')) b.onclick = () => pick(b.dataset.k);
  hook.judgeClip = id;
  play();
}

// ---------- end
/** Permanent upload rejection (link disabled, storage cap reached, file too large): stop and say so clearly. */
function uploadFailed() {
  if (S.halted) return;
  S.halted = true; cancelCurrent();
  hook.events.push('upload-failed');
  if (S.wake) { S.wake.release().catch(() => {}); S.wake = null; }
  if (S.stream) { S.stream.getTracks().forEach((x) => x.stop()); S.stream = null; }
  document.body.dataset.rec = '';
  const { uploaded, failed } = hook.upload;
  render('upload-failed', `<section class="card center">
    <div class="tick warn" aria-hidden="true">!</div>
    <h1>${t('上传被拒绝了，已经停止', 'Upload refused, recording stopped')}</h1>
    <p class="big">${t(`有 <b>${failed}</b> 个文件没能上传（链接可能已停用，或云端空间已满）。已上传 ${uploaded} 个。`,
      `${failed} file(s) could not be uploaded (the link may be disabled or the storage full). ${uploaded} were uploaded.`)}</p>
    <p>${t('请告诉给你链接的人。不用再做什么，可以关闭这个页面了。', 'Please tell the person who sent you the link. Nothing else to do; you can close this page.')}</p>
    </section>`);
}
function thanks() {
  if (S.wake) { S.wake.release().catch(() => {}); S.wake = null; }
  if (S.stream) { S.stream.getTracks().forEach((x) => x.stop()); S.stream = null; }
  render('thanks', `<section class="card center thanks">
    <div class="tick" aria-hidden="true">✓</div>
    <h1>${t('完成了，谢谢你！', 'Done — thank you!')}</h1>
    <p id="thanks-status" class="big"></p>${upLine()}</section>`);
  thanksStatus();
}
function thanksStatus() {
  const el = document.getElementById('thanks-status'); if (!el) return;
  el.innerHTML = hook.upload.pending > 0
    ? t('正在上传… 请先别关闭这个页面。', 'Uploading… please keep this page open.')
    : t('全部已上传，可以关闭页面了。', 'Everything is uploaded. You can close this page.');
}

hook.ios = isIOS(UA, navigator.maxTouchPoints || 0);
boot().catch((e) => { hook.events.push('fatal:' + e.message); simple('fatal', '出错了，请刷新页面。', 'Something went wrong. Please reload.'); });
