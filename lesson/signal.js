// Lesson signal logic (pure, no DOM). EXPERIMENTAL: thresholds are starting points, not tuned on native speakers.
// Honesty rules (docs/phonetics/feedback-rules.md): audio decides, the camera only supports; the tongue is never seen,
// only estimated from the sound; weak or ambiguous evidence -> 'unsure', never a guessed pass.

export const TAG = { CAMERA: 'seen by camera', HEARD: 'heard', EST: 'estimated from your sound' };

// Starting points (calibrate). Affricate noise includes the frication: native j ~66-92 ms, q ~160-185 ms (docs/review-lesson1.md, small n).
export const T = {
  minSnrDb: 15,          // loudest noise frame above the take's own floor
  speechDb: 12,          // onset: frame this far above floor
  fricHf: 0.55,          // share of power above 2.5 kHz for a hiss frame
  voicedLow: 0.35,       // share of power below 1 kHz for a vowel frame
  minNoiseMs: 15,        // shorter than this: no hiss found
  jOkMs: 100, jWrongMs: 130,        // PROVISIONAL noise before the vowel, chosen per target so a native take is rarely marked wrong
  qOkMs: 110, qWrongMs: 60,         // (2,297 j / 1,321 q AISHELL-3 takes, docs/research/scorer-v1.md); between -> unsure
  minCogFrames: 3,       // spectral estimate needs this many hiss frames
  calMinGapHz: 700,      // user's s and sh must differ this much to calibrate
  band: { shMax: 0.30, tLo: 0.42, tHi: 0.85, sMin: 0.92 }, // position between user's sh (0) and s (1); native x ~0.65 [24]
  spread: 1.04, roundW: 0.96, roundR: 1.20, jawOpen: 0.22,  // lips vs the user's own relaxed face; jaw = opening/IOD
};

function fft(re, im) { // in-place radix-2
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) {
    const a = -2 * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const p = i + k, q = p + len / 2, tr = re[q] * cr - im[q] * ci, ti = re[q] * ci + im[q] * cr;
        re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

/** Per-frame features: 5 ms hop, ~10 ms Hann window. */
export function frames(x, sr) {
  const hop = Math.round(sr * 0.005); let N = 64; while (N < sr * 0.0105) N <<= 1;
  const win = new Float32Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
  const out = [], re = new Float64Array(N), im = new Float64Array(N), bin = sr / N;
  const k1k = Math.round(1000 / bin), k25 = Math.round(2500 / bin), kTop = Math.min(N / 2, Math.round(11000 / bin));
  for (let s = 0; s + N <= x.length; s += hop) {
    let e = 0;
    for (let i = 0; i < N; i++) { const v = x[s + i]; e += v * v; re[i] = v * win[i]; im[i] = 0; }
    fft(re, im);
    let tot = 0, low = 0, hi = 0, cw = 0, cp = 0;
    for (let k = 1; k <= N / 2; k++) {
      const p = re[k] * re[k] + im[k] * im[k]; tot += p;
      if (k < k1k) low += p; if (k >= k25) hi += p;
      if (k >= k1k && k <= kTop) { cw += k * bin * p; cp += p; }
    }
    out.push({ db: 10 * Math.log10(e / N + 1e-12), low: tot ? low / tot : 0, hf: tot ? hi / tot : 0, cog: cp ? cw / cp : 0 });
  }
  return { f: out, hopMs: 5 };
}

const pct = (a, p) => { const s = [...a].sort((u, v) => u - v); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

/**
 * Measure one take (Float32 mono). Returns quality ('ok'|'quiet'|'clipped'|'nohiss'), noiseMs (hiss before the vowel:
 * frication + aspiration, a VOT-like measure), riseMs (abrupt affricate vs gradual fricative), cog (Hz), snr, voiced.
 */
export function analyzeTake(x, sr) {
  const none = (quality, extra = {}) => ({ quality, noiseMs: null, riseMs: null, cog: null, snr: null, voiced: false, cogFrames: 0, ...extra });
  if (!x || x.length < sr * 0.2) return none('quiet');
  let clip = 0; for (const v of x) if (Math.abs(v) >= 0.99) clip++;
  const { f, hopMs } = frames(x, sr);
  const floor = Math.max(pct(f.map((q) => q.db), 0.1), -90);
  const on = f.findIndex((q) => q.db > floor + T.speechDb && q.db > -65);
  const peak = Math.max(...f.map((q) => q.db));
  if (on < 0 || peak - floor < T.minSnrDb) return none('quiet', { snr: +(peak - floor).toFixed(1) });
  if (clip > x.length * 0.002) return none('clipped');
  const isVoiced = (q) => q.low >= T.voicedLow && q.db > floor + T.speechDb;
  // hiss run from onset until the vowel starts (3 voiced frames in a row) or the sound stops
  let v = -1;
  for (let i = on; i < f.length - 2; i++) if (isVoiced(f[i]) && isVoiced(f[i + 1]) && isVoiced(f[i + 2])) { v = i; break; }
  let end = v;
  if (v < 0) { end = on; while (end < f.length && f[end].db > floor + T.speechDb) end++; }
  const seg = f.slice(on, end);
  const hiss = seg.filter((q) => q.hf >= T.fricHf);
  // window-length smear: onset is detected ~half a window early, the vowel ~half a window late -> subtract one window's worth
  const noiseMs = Math.max(0, (end - on) * hopMs - 5);
  if (!seg.length || noiseMs < T.minNoiseMs || hiss.length < 2) return none('nohiss', { snr: +(peak - floor).toFixed(1), voiced: v >= 0 });
  const segPeak = Math.max(...seg.map((q) => q.db));
  const i20 = seg.findIndex((q) => q.db >= segPeak - 20), i3 = seg.findIndex((q) => q.db >= segPeak - 3);
  const strong = hiss.filter((q) => q.db >= segPeak - 10);
  let cw = 0, cp = 0; for (const q of strong) { const p = 10 ** (q.db / 10); cw += q.cog * p; cp += p; }
  return {
    quality: 'ok', noiseMs, riseMs: Math.max(0, (i3 - i20) * hopMs), cog: cp ? Math.round(cw / cp) : null,
    cogFrames: strong.length, snr: +(segPeak - floor).toFixed(1), voiced: v >= 0,
  };
}

/** Calibration from the user's own English 's' (see) and 'sh' (she). */
export function calibrate(sCog, shCog) {
  const ok = Number.isFinite(sCog) && Number.isFinite(shCog) && sCog - shCog >= T.calMinGapHz;
  return { s: sCog ?? null, sh: shCog ?? null, ok };
}

/** Tongue place ESTIMATE from the hiss spectrum, relative to the user's own s and sh. Never a camera claim. */
export function tonguePlace(cog, cal) {
  if (!cal || !cal.ok) return { verdict: 'unsure', pos: null, why: 'no-calibration' };
  if (!Number.isFinite(cog)) return { verdict: 'unsure', pos: null, why: 'no-hiss' };
  const pos = (cog - cal.sh) / (cal.s - cal.sh), b = T.band;
  const verdict = pos <= b.shMax ? 'sh-like' : pos >= b.sMin ? 's-like' : pos >= b.tLo && pos <= b.tHi ? 'target' : 'unsure';
  return { verdict, pos: +pos.toFixed(2), why: verdict === 'unsure' ? 'between' : '' };
}

/** Aspiration (heard): hiss length before the vowel. Needs a vowel to measure. */
export function aspiration(take, sound = 'j') {
  if (!take || take.quality !== 'ok' || !take.voiced || !Number.isFinite(take.noiseMs)) return { verdict: 'unsure', ms: null };
  const ms = take.noiseMs;
  const short = sound === 'q' ? T.qWrongMs : T.jOkMs, long = sound === 'q' ? T.qOkMs : T.jWrongMs;
  return { verdict: ms <= short ? 'unaspirated' : ms >= long ? 'aspirated' : 'unsure', ms };
}

/** Lips and jaw (seen by camera) vs the user's own relaxed face. m = {width, rounding, opening} (IOD-normalised). */
export function lipState(m, neutral) {
  if (!m || !neutral || !(neutral.width > 0) || !(neutral.rounding > 0)) return { lips: 'unsure', jaw: 'unsure' };
  const w = m.width / neutral.width, r = m.rounding / neutral.rounding;
  const lips = (w <= T.roundW || r >= T.roundR) ? 'rounded' : (w >= T.spread && r <= 1.05) ? 'spread' : 'neutral';
  return { lips, jaw: m.opening > T.jawOpen ? 'open' : 'closed', w: +w.toFixed(3), r: +r.toFixed(3) };
}

const SOUND = { j: { aspirated: false, affricate: true }, q: { aspirated: true, affricate: true }, x: { aspirated: null, affricate: false } };

/**
 * One main fix (audio only), supporting camera lines, and the 'estimated you' for the mouth view.
 * status: 'pass' only when every audio check is confident and on target; 'fix' when audio is confident and off;
 * otherwise 'unsure'.
 */
export function decide(target, take, lips, cal) {
  const S = SOUND[target], items = [], fixes = [], unsure = [];
  const est = { tip: 'unknown', body: 'unknown', lips: lips && lips.lips !== 'unsure' ? lips.lips : 'unknown', jaw: lips && lips.jaw !== 'unsure' ? lips.jaw : 'closed', puff: null };
  if (!take || take.quality !== 'ok') {
    const why = { quiet: "I couldn't hear a clear hiss. Hold the phone closer (about 30 cm) and say it a bit louder.",
      clipped: 'It was too loud and distorted. Move the phone a little further away.',
      nohiss: 'I heard no hiss at the start. Make sure the word starts with the hissy j / q / x sound, not straight into the "ee".' }[take && take.quality] || 'No sound recorded.';
    return { status: 'unsure', main: { text: 'Not sure: ' + why, tag: TAG.HEARD }, items: [{ text: 'Nothing was scored for this try.', tag: TAG.HEARD }], estimate: est, take };
  }
  // 1. aspiration (heard)
  if (S.aspirated !== null) {
    const a = aspiration(take, target), want = S.aspirated ? 'aspirated' : 'unaspirated';
    est.puff = a.verdict === 'unsure' ? null : a.verdict === 'aspirated';
    if (a.verdict === 'unsure') {
      unsure.push('the puff of air'); items.push({ text: `Puff of air: not sure (${a.ms ?? '?'} ms of hiss before the vowel is in between).`, tag: TAG.HEARD });
    } else if (a.verdict === want) items.push({ text: S.aspirated ? 'Strong puff of air: good.' : 'No puff of air: good.', tag: TAG.HEARD });
    else {
      const t = S.aspirated ? 'Add a strong puff of air: let a long breathy hiss come out before the "ee", longer than the ch in "cheese" (a hand in front of your mouth should feel it).'
        : 'Less air: no puff. Go straight into the "ee", like the soft j inside "a jeep" (hand in front of your mouth should barely feel air).';
      fixes.push({ text: t, tag: TAG.HEARD }); items.push({ text: `It sounded like ${S.aspirated ? 'j (no puff)' : 'q (with a puff)'}.`, tag: TAG.HEARD });
    }
  }
  // 2. manner for x (heard): an abrupt start sounds like q/ch
  if (!S.affricate && Number.isFinite(take.riseMs) && take.riseMs < 10 && take.noiseMs < T.qOkMs) {
    fixes.push({ text: 'Start smoothly: let the hiss fade in like steam, with no tap of the tongue at the start (that makes it q).', tag: TAG.HEARD });
  }
  // 3. tongue place (estimated from your sound)
  const tp = take.cogFrames >= T.minCogFrames ? tonguePlace(take.cog, cal) : { verdict: 'unsure', why: 'too-short' };
  if (tp.verdict === 'target') {
    est.tip = 'down'; est.body = 'high'; items.push({ text: 'Tongue: probably right (tip down, front raised), based on the hiss.', tag: TAG.EST });
  } else if (tp.verdict === 'sh-like') {
    est.tip = 'up'; est.body = 'low';
    fixes.push({ text: est.lips === 'rounded'
      ? 'Smile so your lips are spread, and keep the tongue tip DOWN behind your bottom teeth. It sounded like English "sh"; rounded lips (which the camera saw) make that sound.'
      : 'Put the tongue tip DOWN behind your bottom teeth and smile. It sounded like English "sh", so your tip was probably up (or your lips were pushed forward).', tag: TAG.EST });
  } else if (tp.verdict === 's-like') {
    est.tip = 'forward'; est.body = 'low';
    fixes.push({ text: target === 'x'
      ? 'Keep the tip down, and raise the front of your tongue close to the roof of your mouth (close, not touching). It sounded like "s", so that part was probably too low.'
      : 'Keep the tip down, and press the front of your tongue (just behind the tip) up against the roof, just behind the gum ridge. It sounded like "s", so that part was probably too low.', tag: TAG.EST });
  } else {
    const why = { 'no-calibration': 'no calibration with your own "see"/"she"', 'too-short': 'the hiss was too short to judge', 'no-hiss': 'no clear hiss', between: 'the sound was in between' }[tp.why] || 'weak signal';
    unsure.push('the tongue'); items.push({ text: `Tongue: not sure (${why}).`, tag: TAG.EST });
  }
  // 4. camera: supporting lines only
  if (est.lips === 'spread') items.push({ text: 'Lips spread (smile): good.', tag: TAG.CAMERA });
  else if (est.lips === 'rounded') items.push({ text: fixes.length ? 'Your lips also looked rounded. Smile instead.' : 'Tip: your lips looked a bit rounded; a slight smile helps.', tag: TAG.CAMERA });
  else if (est.lips === 'neutral') items.push({ text: 'Lips: relaxed. A slight smile helps.', tag: TAG.CAMERA });
  else items.push({ text: 'Lips: not sure (face not tracked, or no relaxed-face baseline from calibration).', tag: TAG.CAMERA });
  if (est.jaw === 'open' && lips && lips.jaw !== 'unsure') items.push({ text: 'Jaw: quite open. Teeth nearly together helps.', tag: TAG.CAMERA });

  if (fixes.length) return { status: 'fix', main: fixes[0], items, estimate: est, take, tongue: tp };
  if (unsure.length) return { status: 'unsure', main: { text: `Not sure about ${unsure.join(' and ')}. Try again, a bit louder and closer.`, tag: unsure.includes('the tongue') ? TAG.EST : TAG.HEARD }, items, estimate: est, take, tongue: tp };
  return { status: 'pass', main: { text: 'Sounds right (experimental check). Try once more to make it stick.', tag: TAG.HEARD }, items, estimate: est, take, tongue: tp };
}
