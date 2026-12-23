// Lesson 1: j q x. Camera + mic on-device only: no uploads, no storage, no network beyond this origin.
import { analyzeTake, calibrate, lipState, decide, TAG } from './signal.js';
import { cutaway, TARGET } from './mouth.js';
import { loadLips, medianMetrics } from './lips.js';

const SOUNDS = {
  j: { hz: '鸡', py: 'jī', gloss: 'chicken', ipa: '[tɕ]',
    steps: [['Tongue', 'Tip DOWN, touching the back of your bottom teeth. Press the front of your tongue (the part just behind the tip) up against the roof of your mouth, just behind the gum ridge.'],
      ['Lips', 'Smile slightly: lips spread, not pushed forward. (Before "i"; in ju/qu/xu the lips round for ü.)'], ['Jaw', 'Teeth almost together.'], ['Air', 'Release softly: no puff of air.']],
    like: "'j' in 'jeep'",
    diff: "At the start of 'jeep', English j already has little puff, so the air is close. The difference is the mouth: English j usually has the tongue tip or blade up behind the gum ridge and the lips pushed forward. Mandarin j keeps the tip DOWN and the lips smiling, with the front of the tongue against the roof. Think 'jeep' said with a smile and the tip down." },
  q: { hz: '七', py: 'qī', gloss: 'seven', ipa: '[tɕʰ]',
    steps: [['Tongue', 'Same as j: tip DOWN behind the bottom teeth, front of the tongue pressed up just behind the gum ridge.'],
      ['Lips', 'Smile: lips spread. (Before "i"; in ju/qu/xu the lips round for ü.)'], ['Jaw', 'Teeth almost together.'], ['Air', 'Release with a STRONG puff of air (a hand in front of your mouth should feel it).']],
    like: "'ch' in 'cheese'",
    diff: "English ch has the tip UP and the lips pushed forward. Mandarin q keeps the tip DOWN, the lips spread, sounds more hissy, and has a strong puff. Pinyin q is never English 'k' or 'kw'." },
  x: { hz: '西', py: 'xī', gloss: 'west', ipa: '[ɕ]',
    steps: [['Tongue', 'Tip DOWN behind the bottom teeth. Raise the front of your tongue (just behind the tip) close to (not touching) the roof, just behind the gum ridge.'],
      ['Lips', 'Smile: lips spread. (Before "i"; in ju/qu/xu the lips round for ü.)'], ['Jaw', 'Teeth almost together.'], ['Air', 'A long, smooth hiss with no tap at the start.']],
    like: "between 's' in 'see' and 'sh' in 'she'",
    diff: "English sh has the tip UP and rounded lips. Mandarin x keeps the tip DOWN and the lips spread: softer and higher-pitched than sh. Pinyin x is never English 'ks'." },
};
const ORDER = ['j', 'q', 'x'];
const TAKE_MS = 2200;
const seam = window.__kxLesson || {};

const S = { screen: 'intro', sound: 'j', cal: null, calInfo: null, neutral: null, res: {}, last: null, live: null, recording: false, takeLips: [], face: 'off', voice: null, busy: false };
ORDER.forEach((k) => { S.res[k] = { tries: 0, passed: false, last: null }; });
window.__lesson = S;
const app = document.getElementById('app');
let stream = null, ctx = null, node = null, lipsDet = null, chunks = [];

const tag = (t) => `<span class="tag ${t === TAG.CAMERA ? 'cam' : t === TAG.HEARD ? 'heard' : 'est'}">${t}</span>`;
const go = (screen, patch = {}) => { Object.assign(S, patch, { screen }); render(); };
const $ = (sel) => app.querySelector(sel);

// ---------- media ----------
async function startMedia() {
  const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }; // keep the hiss intact
  try { stream = await navigator.mediaDevices.getUserMedia({ audio, video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } } }); }
  catch { stream = await navigator.mediaDevices.getUserMedia({ audio }); } // camera refused: audio still works, lips 'not sure'
  ctx = new AudioContext();
  await ctx.audioWorklet.addModule(new URL('./capture-worklet.js', import.meta.url));
  node = new AudioWorkletNode(ctx, 'kx-capture');
  node.port.onmessage = (e) => { if (S.recording) chunks.push(e.data); };
  const mute = ctx.createGain(); mute.gain.value = 0;
  ctx.createMediaStreamSource(stream).connect(node); node.connect(mute).connect(ctx.destination);
  if (stream.getVideoTracks().length) {
    S.face = 'loading';
    loadLips().then((d) => { lipsDet = d; S.face = 'on'; }).catch((e) => { S.face = 'off'; console.warn('face', e); });
  }
  setInterval(liveTick, 90);
}

function liveTick() {
  const v = $('video');
  if (v && stream && v.srcObject !== stream) { v.srcObject = stream; v.play().catch(() => {}); }
  if (!lipsDet) return;
  let m = null; try { m = lipsDet.read(v, performance.now()); } catch { m = null; }
  S.live = m;
  if (S.recording && m) S.takeLips.push(m);
  if (S.collect && m) S.collect.push(m);
  if (S.screen === 'try') paintLive();
}

async function recordTake(label) {
  chunks = []; S.takeLips = []; S.recording = true;
  if (node) node.port.postMessage(true);
  if (ctx && ctx.state === 'suspended') await ctx.resume();
  await new Promise((ok) => setTimeout(ok, TAKE_MS));
  if (node) node.port.postMessage(false);
  await new Promise((ok) => setTimeout(ok, 30)); // let the last blocks arrive
  S.recording = false;
  if (window.__kxSynth) { const r = await window.__kxSynth(label); return { data: Float32Array.from(r.data), sr: r.sr }; } // e2e seam
  const n = chunks.reduce((a, c) => a + c.length, 0), data = new Float32Array(n); let o = 0;
  for (const c of chunks) { data.set(c, o); o += c.length; }
  chunks = [];
  S.lastCapture = { samples: n, sr: ctx.sampleRate, state: ctx.state };
  return { data, sr: ctx.sampleRate };
}

function zhVoice() {
  if (!('speechSynthesis' in window)) return null;
  const vs = speechSynthesis.getVoices();
  return vs.find((v) => /^zh[-_]CN/i.test(v.lang)) || vs.find((v) => /^zh/i.test(v.lang) && !/HK|TW/i.test(v.lang)) || null;
}
if ('speechSynthesis' in window) speechSynthesis.addEventListener?.('voiceschanged', () => { S.voice = zhVoice(); if (S.screen === 'learn') render(); });
function speak(text) {
  const v = zhVoice(); if (!v) return;
  const u = new SpeechSynthesisUtterance(text); u.voice = v; u.lang = v.lang; u.rate = 0.6;
  speechSynthesis.cancel(); speechSynthesis.speak(u);
}

// ---------- animation of the target cutaway ----------
let anim = 0;
function animate(el, pose) {
  cancelAnimationFrame(anim);
  const t0 = performance.now();
  const step = (now) => {
    if (!el.isConnected) return;
    const ph = ((now - t0) / 3200) % 1; // rest -> target, hold, back
    const t = ph < 0.3 ? ph / 0.3 : ph < 0.8 ? 1 : 1 - (ph - 0.8) / 0.2;
    el.innerHTML = cutaway({ ...pose, puff: pose.puff && t > 0.95, hiss: pose.hiss && t > 0.95, t, title: 'Target (how to do it)' });
    anim = requestAnimationFrame(step);
  };
  anim = requestAnimationFrame(step);
}

// ---------- screens ----------
const dots = () => `<nav class="dots">${ORDER.map((k) => `<span class="${k === S.sound && ['learn', 'try', 'feedback'].includes(S.screen) ? 'cur' : ''} ${S.res[k].passed ? 'ok' : ''}">${k}</span>`).join('')}</nav>`;

const V = {
  intro: () => `<h1>Lesson 1 · j q x</h1><p class="big"><span lang="zh-CN">鸡 jī · 七 qī · 西 xī</span></p>
    <p>You make each sound with the camera on. I watch your <b>lips and jaw</b>, listen to your sound, and tell you one thing to fix.</p>
    <ul class="honest"><li>${tag(TAG.CAMERA)} lips and jaw</li><li>${tag(TAG.HEARD)} the puff of air (j vs q)</li><li>${tag(TAG.EST)} the tongue. The camera can't see your tongue; I estimate it from your hiss and say so.</li></ul>
    <p class="exp">Experimental: not yet checked against native speakers. When I can't tell, I say "not sure".</p>
    <p class="small">Everything stays on this phone. Nothing is recorded to storage or uploaded.</p>
    <button id="begin" class="primary">Start with camera and mic</button>`,
  calib: () => `${dots()}<h2>First: your own s and sh</h2>
    <p>I compare your Mandarin hiss with your English "s" and "sh", so I need one of each. Hold the phone about 30 cm away.</p>
    <div class="prompt" id="cprompt">${S.calMsg || 'Tap Start, then follow the words here.'}</div>
    ${S.calInfo ? `<div class="card">${S.calInfo}</div>` : ''}
    <div class="row"><button id="cstart" class="primary" ${S.busy ? 'disabled' : ''}>${S.calInfo ? 'Redo' : 'Start'}</button>
    ${S.calInfo ? '<button id="cnext" class="primary">Continue</button>' : `<button id="cskip" class="ghost" ${S.busy ? 'disabled' : ''}>Skip (tongue will say "not sure")</button>`}</div>`,
  learn: () => { const s = SOUNDS[S.sound]; const v = zhVoice(); return `${dots()}
    <h2><span class="ini">${S.sound}</span> <span lang="zh-CN" class="hz">${s.hz}</span> ${s.py} <small>"${s.gloss}" ${s.ipa}</small></h2>
    <div class="cut" id="target"></div>
    <ol class="steps">${s.steps.map(([k, t]) => `<li><b>${k}:</b> ${t}</li>`).join('')}</ol>
    <div class="card"><b>English head start:</b> ${s.like}.<br><b>Different from English:</b> ${s.diff}</div>
    ${v ? `<button id="hear" class="ghost">▶ Hear <span lang="zh-CN">${s.hz}</span> ${s.py}</button><p class="small" id="voicenote">Computer voice (${v.name}), not a native recording; may be imperfect.</p>` : ''}
    <button id="totry" class="primary">Try it with the camera</button>`; },
  try: () => { const s = SOUNDS[S.sound]; return `${dots()}
    <div class="stage"><video playsinline muted autoplay></video><div class="oval"></div>
    <div class="say">Say <b lang="zh-CN">${s.hz}</b> <b>${s.py}</b></div><div class="count" id="count"></div></div>
    <div class="chips" id="chips"></div>
    <p class="small">The camera can't see your tongue; I'll estimate it from your sound.</p>
    <button id="rec" class="primary big" ${S.busy ? 'disabled' : ''}>Start</button>
    <button id="back" class="ghost">Back to the steps</button>`; },
  feedback: () => { const d = S.last, s = SOUNDS[S.sound], e = d.estimate; const i = ORDER.indexOf(S.sound);
    const head = { pass: '✓ Sounds right', fix: 'One thing to fix', unsure: 'Not sure' }[d.status];
    const tk = d.take || {};
    return `${dots()}<div class="verdict ${d.status}">${head} <span class="exp">experimental</span></div>
    <div class="main">${d.main.text}<div>${tag(d.main.tag)}</div></div>
    <div class="pair"><div class="cut" id="tgt"></div><div class="cut" id="you"></div></div>
    <p class="small">Estimated you: lips and jaw ${tag(TAG.CAMERA)}${e.lips === 'unknown' ? ' (not tracked)' : ''}; tongue ${tag(TAG.EST)}${e.tip === 'unknown' ? ' (not sure, drawn grey)' : ' (dashed: a guess from the sound, not a picture)'}.</p>
    <ul class="items">${d.items.map((it) => `<li>${it.text} ${tag(it.tag)}</li>`).join('')}</ul>
    <details><summary>Measurements</summary><p class="small">hiss before vowel: ${tk.noiseMs ?? '–'} ms · onset rise: ${tk.riseMs ?? '–'} ms · hiss centre: ${tk.cog ?? '–'} Hz · position (your sh=0, s=1): ${d.tongue && d.tongue.pos != null ? d.tongue.pos : '–'} · loudness above room: ${tk.snr ?? '–'} dB · quality: ${tk.quality || '–'}${S.cal && S.cal.ok ? ` · your s ${S.cal.s} Hz, sh ${S.cal.sh} Hz` : ' · not calibrated'}</p></details>
    <button id="again" class="primary">Try again</button>
    <div class="row"><button id="steps" class="ghost">Steps</button><button id="next" class="ghost">${i < 2 ? `Next: ${ORDER[i + 1]}` : 'See progress'}</button></div>`; },
  progress: () => `<h2>j q x progress</h2>
    <ul class="prog">${ORDER.map((k) => { const r = S.res[k], s = SOUNDS[k];
      const st = r.passed ? ['ok', 'Passed (experimental)'] : r.last === 'fix' ? ['fix', 'Keep practising'] : r.last === 'unsure' ? ['unsure', 'Not sure yet'] : ['none', 'Not tried'];
      return `<li><span class="ini">${k}</span> <span lang="zh-CN">${s.hz}</span> ${s.py}<span class="badge ${st[0]}">${st[1]}</span><small>${r.tries} tries</small><button data-k="${k}" class="ghost pr">Practise</button></li>`; }).join('')}</ul>
    <p class="exp">Passes are experimental: checked against your own s/sh, not native speakers yet.</p>
    <p class="small">Words unlock after the pinyin sound chart. Nothing is saved: closing this page forgets your progress.</p>
    <button id="recal" class="ghost">Redo s / sh calibration</button>`,
  error: () => `<h2>Mic needed</h2><p>${S.err || ''}</p><p>This lesson needs the microphone (and the camera for lips). Allow access and reload.</p>`,
};

function paintLive() {
  const el = $('#chips'); if (!el) return;
  const m = S.live, ls = lipState(m, S.neutral);
  const face = S.face === 'loading' ? 'Face tracker loading…' : S.face !== 'on' ? 'Camera tracking off' : !m ? 'No face found: look at the screen'
    : m.nose && (Math.abs(m.nose.x - 0.5) > 0.2 || Math.abs(m.nose.y - 0.5) > 0.25) ? 'Move your face into the outline' : 'Face in the outline ✓';
  const lips = !m ? 'Lips: –' : !S.neutral ? 'Lips: not sure (no relaxed-face baseline)' : ls.lips === 'spread' ? 'Lips spread ✓' : ls.lips === 'rounded' ? 'Lips rounded → smile' : 'Lips relaxed → smile a little';
  const jaw = !m || !S.neutral ? 'Jaw: –' : ls.jaw === 'open' ? 'Jaw open → teeth nearly together' : 'Jaw nearly closed ✓';
  el.innerHTML = [face, lips, jaw].map((t) => `<span class="chip">${t}</span>`).join('') + tag(TAG.CAMERA);
}

function render() {
  app.innerHTML = V[S.screen]();
  const on = (id, fn) => { const b = $('#' + id); if (b) b.onclick = fn; };
  if (S.screen === 'intro') on('begin', async () => {
    $('#begin').disabled = true;
    try { await startMedia(); go('calib'); } catch (e) { go('error', { err: String(e && e.message || e) }); }
  });
  if (S.screen === 'calib') { on('cstart', runCalibration); on('cskip', () => go('learn', { cal: null })); on('cnext', () => go('learn')); }
  if (S.screen === 'learn') { animate($('#target'), TARGET[S.sound]); on('hear', () => speak(SOUNDS[S.sound].hz)); on('totry', () => go('try')); }
  if (S.screen === 'try') { paintLive(); on('rec', runTry); on('back', () => go('learn')); }
  if (S.screen === 'feedback') {
    const e = S.last.estimate;
    $('#tgt').innerHTML = cutaway({ ...TARGET[S.sound], title: 'Target' });
    $('#you').innerHTML = cutaway({ tip: e.tip, contact: TARGET[S.sound].contact, lips: e.lips, jaw: e.jaw, puff: !!e.puff, hiss: e.tip !== 'unknown', estimated: true, title: 'Estimated you' });
    const i = ORDER.indexOf(S.sound);
    on('again', () => go('try')); on('steps', () => go('learn'));
    on('next', () => (i < 2 ? go('learn', { sound: ORDER[i + 1] }) : go('progress')));
  }
  if (S.screen === 'progress') {
    app.querySelectorAll('.pr').forEach((b) => { b.onclick = () => go('learn', { sound: b.dataset.k }); });
    on('recal', () => go('calib', { calInfo: null, calMsg: '' }));
  }
}

const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const say = (t) => { S.calMsg = t; const p = $('#cprompt'); if (p) p.textContent = t; };

async function runCalibration() {
  S.busy = true; S.calInfo = null; render();
  say('Relax your face, lips gently closed…'); S.collect = []; await wait(1200);
  S.neutral = medianMetrics(S.collect); S.collect = null;
  say('Say "sssee" (hold the s)'); const a = analyzeTake(...Object.values(await recordTake('calS')));
  say('Now say "shhhe" (hold the sh)'); const b = analyzeTake(...Object.values(await recordTake('calSh')));
  S.cal = calibrate(a.quality === 'ok' ? a.cog : null, b.quality === 'ok' ? b.cog : null);
  const lipsNote = S.neutral ? 'Relaxed face captured.' : 'No face seen, so lips will say "not sure".';
  S.calInfo = S.cal.ok ? `✓ Your s ≈ ${S.cal.s} Hz, your sh ≈ ${S.cal.sh} Hz. ${lipsNote}`
    : `Not sure: ${a.quality !== 'ok' || b.quality !== 'ok' ? "I couldn't hear one of them clearly" : 'your s and sh sounded too similar'}. You can redo it, or continue and the tongue estimate will say "not sure". ${lipsNote}`;
  S.calMsg = 'Done.'; S.busy = false; render();
}

async function runTry() {
  S.busy = true; $('#rec').disabled = true;
  const c = $('#count'); c.textContent = 'Get ready…';
  const t = recordTake(S.sound); // recording starts now: the first moment is the room's own noise
  await wait(350); c.textContent = `Now: ${SOUNDS[S.sound].py}`; c.classList.add('go');
  const { data, sr } = await t;
  const take = analyzeTake(data, sr), lips = lipState(medianMetrics(S.takeLips), S.neutral);
  const d = decide(S.sound, take, lips, S.cal);
  const r = S.res[S.sound]; r.tries++; r.last = d.status; if (d.status === 'pass') r.passed = true;
  S.busy = false; go('feedback', { last: d });
}

render();
