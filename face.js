// Face-in-outline watcher. On-device only: MediaPipe FaceDetector (BlazeFace short-range), self-hosted under
// ./vendor/ (no CDN: the page must work from mainland China). Frames never leave the device.
// State is published through onChange; the geometry lives in logic.js (faceInElement + faceFit, unit-tested).
import { faceInElement, faceFit, ovalFor } from './logic.js';

const VENDOR = new URL('./vendor/', import.meta.url).href;

async function loadDetector() {
  if (window.__kxFace) return { detect: () => window.__kxFace.det || null, stub: true }; // e2e seam: scripted detections
  const { FilesetResolver, FaceDetector } = await import('./vendor/vision_bundle.mjs');
  const files = await FilesetResolver.forVisionTasks(VENDOR.replace(/\/$/, ''));
  const make = (delegate) => FaceDetector.createFromOptions(files, {
    baseOptions: { modelAssetPath: VENDOR + 'blaze_face_short_range.tflite', delegate },
    runningMode: 'VIDEO', minDetectionConfidence: 0.5,
  });
  let fd;
  try { fd = await make('GPU'); } catch { fd = await make('CPU'); }
  return {
    detect(video, ts) {
      const r = fd.detectForVideo(video, ts);
      const vw = video.videoWidth, vh = video.videoHeight;
      let best = null;
      for (const d of r.detections || []) {
        const b = d.boundingBox; if (!b) continue;
        if (!best || b.width * b.height > best.b.width * best.b.height) best = { b, k: d.keypoints || [] };
      }
      if (!best) return null;
      const m = best.k[3]; // BlazeFace keypoints: 0 r-eye, 1 l-eye, 2 nose, 3 mouth, 4 r-ear, 5 l-ear
      return { box: { x: best.b.originX / vw, y: best.b.originY / vh, w: best.b.width / vw, h: best.b.height / vh }, mouth: m ? { x: m.x, y: m.y } : null };
    },
    close: () => fd.close(),
  };
}

/** Start watching. getVideo() returns the current <video> (it is re-rendered between screens). */
export function createFaceWatcher({ getVideo, loadMs = 20000, onChange = () => {}, intervalMs = 100 }) {
  const F = { st: 'loading', reason: '', inside: false, hint: 'noface', since: performance.now(), seen: 0, frames: 0, stub: false };
  let det = null, stopped = false;
  const set = (patch) => { Object.assign(F, patch); onChange(F); };
  const timeout = new Promise((_, no) => setTimeout(() => no(new Error('timeout')), loadMs));
  Promise.race([loadDetector(), timeout]).then((d) => {
    if (stopped) return; det = d; set({ st: 'active', stub: !!d.stub, since: performance.now() }); tick();
  }).catch((e) => set({ st: 'off', reason: 'load-failed:' + (e && e.message || e) }));

  let lastTs = 0;
  function tick() {
    if (stopped) return;
    const v = getVideo();
    if (v && v.readyState >= 2 && v.videoWidth && v.clientWidth) {
      let d = null;
      try { const ts = Math.max(lastTs + 1, performance.now()); lastTs = ts; d = det.detect(v, ts); F.frames++; }
      catch (e) { set({ st: 'off', reason: 'detect-failed:' + (e && e.message) }); return; }
      const cs = getComputedStyle(v);
      const pos = cs.objectPosition.split(' ').map((p) => (p.endsWith('%') ? parseFloat(p) / 100 : 0.5));
      const mirror = cs.transform && cs.transform !== 'none' && new DOMMatrix(cs.transform).a < 0;
      const ew = v.clientWidth, eh = v.clientHeight;
      const face = faceInElement(d, v.videoWidth, v.videoHeight, ew, eh, { mirror, px: pos[0], py: pos[1] ?? 0.5 });
      const fit = faceFit(face, ovalFor(ew, eh), F.inside);
      if (d) F.seen++;
      if (fit.inside !== F.inside) set({ inside: fit.inside, hint: fit.hint, since: performance.now() });
      else if (fit.hint !== F.hint) set({ hint: fit.hint });
      F.face = face;
    }
    setTimeout(tick, intervalMs);
  }
  return { state: F, stop() { stopped = true; try { det && det.close && det.close(); } catch { /* */ } } };
}
