// Lips and jaw from MediaPipe Face Landmarker (self-hosted in ../vendor/, on-device). Camera measures lips/jaw only;
// it cannot see the tongue. Metric math mirrors spike/metrics.js (pixels / inter-ocular distance, frontal 2D, no z).
const VENDOR = new URL('../vendor/', import.meta.url).href;
const I = { eL0: 33, eL1: 133, eR0: 362, eR1: 263, mL: 61, mR: 291, uIn: 13, lIn: 14, uOut: 0, lOut: 17, nose: 1 };

export function mouthMetrics(lm, w, h) {
  if (!lm || lm.length < 468 || !(w > 0) || !(h > 0)) return null;
  const d = (a, b) => Math.hypot((a.x - b.x) * w, (a.y - b.y) * h);
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const iod = d(mid(lm[I.eL0], lm[I.eL1]), mid(lm[I.eR0], lm[I.eR1]));
  if (!(iod > 1e-6)) return null;
  const wpx = d(lm[I.mL], lm[I.mR]), opx = d(lm[I.uOut], lm[I.lOut]);
  return { width: wpx / iod, opening: d(lm[I.uIn], lm[I.lIn]) / iod, rounding: wpx > 1e-6 ? opx / wpx : null, nose: { x: lm[I.nose].x, y: lm[I.nose].y } };
}

export function median(list, key) {
  const v = list.map((m) => m[key]).filter(Number.isFinite).sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : null;
}
export function medianMetrics(list) {
  if (!list.length) return null;
  return { width: median(list, 'width'), opening: median(list, 'opening'), rounding: median(list, 'rounding') };
}

/** Returns { read(video, ts) -> metrics|null, stub }. e2e seam: window.__kxLesson.lips (scripted metrics). */
export async function loadLips() {
  const seam = window.__kxLesson;
  if (seam && 'lips' in seam) return { read: () => seam.lips, stub: true };
  const { FilesetResolver, FaceLandmarker } = await import('../vendor/vision_bundle.mjs');
  const files = await FilesetResolver.forVisionTasks(VENDOR.replace(/\/$/, ''));
  const make = (delegate) => FaceLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: VENDOR + 'face_landmarker.task', delegate }, runningMode: 'VIDEO', numFaces: 1,
  });
  let fl; try { fl = await make('GPU'); } catch { fl = await make('CPU'); }
  let last = 0;
  return {
    stub: false,
    read(video, ts) {
      if (!video || video.readyState < 2 || !video.videoWidth) return null;
      const t = Math.max(last + 1, ts); last = t;
      const r = fl.detectForVideo(video, t);
      const lm = r.faceLandmarks && r.faceLandmarks[0];
      return lm ? mouthMetrics(lm, video.videoWidth, video.videoHeight) : null;
    },
  };
}
