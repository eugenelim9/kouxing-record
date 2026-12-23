// Upload queue: every clip/answer is first written to a durable store (IndexedDB in the page), then uploaded.
// A job is removed only after the server confirms (2xx) or reports it already exists (duplicate = stored).
// Nothing is ever dropped. Network/5xx errors are retried with backoff forever; a rejection (4xx: link disabled,
// storage cap reached, file too large) is tried REJECT_TRIES times, then flagged `failed` (kept in the store) so the
// page can stop and say so instead of spinning forever. The next page load tries failed jobs once more.
import { backoff, classifyUpload, uploadUrl } from './logic.js';

export const REJECT_TRIES = 3;

/**
 * store: { put(job), all() -> [job], del(id) }   job: {id, bucket, path, blob, contentType, createdAt, tries, nextAt, last}
 * cfg:   { url, publishableKey }
 */
export function createUploader({ store, cfg, fetchFn = (...a) => fetch(...a), now = () => Date.now(), setTimer = setTimeout, onChange = () => {} }) {
  let running = null, again = false, timer = null;
  const state = { pending: 0, uploaded: 0, failed: 0, lastError: '' };

  async function uploadOne(job) {
    let status = 0, text = '';
    try {
      const res = await fetchFn(uploadUrl(cfg.url, job.bucket, job.path), {
        method: 'POST',
        headers: { apikey: cfg.publishableKey, authorization: `Bearer ${cfg.publishableKey}`, 'content-type': job.contentType, 'x-upsert': 'false', 'cache-control': '3600' },
        body: job.blob,
      });
      status = res.status;
      try { text = await res.text(); } catch { text = ''; }
    } catch (e) { status = 0; text = String(e && e.message || e); }
    return { verdict: classifyUpload(status, text), status, text };
  }

  /** Upload everything due. If a run is in progress, it re-scans once more and the same promise is returned. */
  function pump() {
    if (running) { again = true; return running; }
    running = run().finally(() => { running = null; onChange({ ...state }); });
    return running;
  }
  async function run() {
    {
      do {
        again = false;
        const all = await store.all();
        const jobs = all.filter((j) => !j.failed).sort((a, b) => a.createdAt - b.createdAt);
        state.pending = jobs.length; state.failed = all.length - jobs.length; onChange({ ...state });
        let soonest = Infinity;
        for (const job of jobs) {
          if ((job.nextAt || 0) > now()) { soonest = Math.min(soonest, job.nextAt); continue; }
          const r = await uploadOne(job);
          if (r.verdict === 'ok' || r.verdict === 'duplicate') {
            await store.del(job.id); state.uploaded++; state.pending--; state.lastError = '';
          } else {
            const tries = (job.tries || 0) + 1;
            const failed = r.verdict === 'rejected' && tries >= REJECT_TRIES; // permanent: stop retrying, keep the data
            const wait = backoff(tries);
            await store.put({ ...job, tries, failed, nextAt: failed ? 0 : now() + wait, last: `${r.status} ${r.text}`.slice(0, 200) });
            state.lastError = `${r.status}`;
            if (failed) { state.pending--; state.failed++; } else soonest = Math.min(soonest, now() + wait);
            if (r.verdict === 'retry' && r.status === 0) break; // offline: stop hammering, wait for timer/online
          }
          onChange({ ...state });
        }
        if (soonest !== Infinity && !again) {
          if (timer) clearTimeout(timer);
          timer = setTimer(() => { timer = null; pump(); }, Math.max(200, soonest - now()));
        }
      } while (again);
    }
  }

  return {
    state,
    /** Persist first, then try to upload. Resolves once the job is durable (not when uploaded). */
    async enqueue(job) {
      const j = { tries: 0, nextAt: 0, createdAt: now(), ...job };
      await store.put(j);
      state.pending++; onChange({ ...state });
      pump();
      return j.id;
    },
    /** Retry everything now (called on load and on the browser 'online' event). Failed jobs get one more round of tries. */
    async kick() {
      for (const j of await store.all()) if (j.nextAt || j.failed) await store.put({ ...j, nextAt: 0, failed: false, tries: j.failed ? REJECT_TRIES - 1 : j.tries });
      return pump();
    },
    pump,
    async pendingCount() { return (await store.all()).filter((j) => !j.failed).length; },
  };
}

/** In-memory store with the same interface (tests). */
export function memoryStore() {
  const m = new Map();
  return { put: async (j) => { m.set(j.id, j); }, all: async () => [...m.values()], del: async (id) => { m.delete(id); }, map: m };
}
