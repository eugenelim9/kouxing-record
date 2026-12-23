// Side-view (sagittal) cutaway of the mouth, facing left, as an SVG string. Pure (no DOM) so it is unit-testable.
// The TARGET view is how to do it. The 'estimated you' view draws lips/jaw from the camera and the tongue only as an
// estimate from the sound (dashed), or as 'not sure' (grey, '?'). It never presents the tongue as measured.

// Upper tongue surface, back to tip: [back, dorsum, front, blade, tip] as x,y pairs. Palate runs from the gum ridge
// (about 62,56) up to (90,47) and back down; lower front teeth span y 84-96 at x 40-49; upper teeth end at y 80.
const TONGUE = {
  rest: [136, 94, 114, 80, 90, 78, 68, 83, 51, 94],
  down: [134, 86, 110, 63, 82, 55, 64, 63, 50, 93],     // x: tip low behind the bottom teeth, front close to the palate
  touch: [134, 86, 110, 60, 82, 49, 64, 57, 50, 93],  // j, q: same, but the front presses the palate
  up: [137, 92, 118, 80, 95, 76, 74, 73, 60, 60],       // English sh-like: tip up at the gum ridge
  forward: [136, 93, 115, 79, 91, 75, 68, 76, 48, 82],  // s-like: tip forward at the teeth
};
const ROOT = [146, 142];
const LIPS = { spread: [35, 3.6, 5], neutral: [32, 5, 6], rounded: [26, 7, 8] }; // x, ry, rx
const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const f = (n) => Math.round(n * 10) / 10;

/** Smooth (Catmull-Rom) cubic segments through the points, starting from the current pen position pts[0]. */
function smooth(pts) {
  let d = '';
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
    d += ` C${f(p1[0] + (p2[0] - p0[0]) / 6)},${f(p1[1] + (p2[1] - p0[1]) / 6)} `
      + `${f(p2[0] - (p3[0] - p1[0]) / 6)},${f(p2[1] - (p3[1] - p1[1]) / 6)} ${f(p2[0])},${f(p2[1])}`;
  }
  return d;
}

export function tonguePath(p, dy = 0) {
  const top = [ROOT, [143, 112 + dy * 0.3], ...[0, 2, 4, 6, 8].map((i) => [p[i], p[i + 1] + dy * (i < 2 ? 0.6 : 1)])];
  const tip = top[top.length - 1];
  const under = [tip, [tip[0] + 9, Math.max(tip[1] + 7, 90 + dy)], [78, 106 + dy], [108, 116 + dy], [132, 132 + dy * 0.5], ROOT];
  return `M${ROOT[0]},${ROOT[1]}${smooth(top)}${smooth(under)} Z`;
}

/**
 * opts: tip 'down'|'up'|'forward'|'unknown'; contact bool (front of tongue touches the palate, j/q);
 * lips 'spread'|'neutral'|'rounded'|'unknown'; jaw 'closed'|'open'; puff true/false/null; hiss bool;
 * estimated bool (dashed tongue); t 0..1 morph from rest (animation); title.
 */
export function cutaway({ tip = 'down', contact = false, lips = 'spread', jaw = 'closed', puff = false, hiss = false, estimated = false, t = 1, title = '' } = {}) {
  const dy = jaw === 'open' ? 12 : 0, unknown = tip === 'unknown';
  const pose = tip === 'down' && contact ? TONGUE.touch : TONGUE[unknown ? 'rest' : tip] || TONGUE.rest;
  const now = lerp(TONGUE.rest, pose, t);
  const L = lerp(LIPS.neutral, LIPS[lips] || LIPS.neutral, t), lipsUnknown = lips === 'unknown';
  const tongueStyle = unknown ? 'fill="#ddd" stroke="#999" stroke-dasharray="4 3"'
    : estimated ? 'fill="#f4a3a3" stroke="#b71c1c" stroke-dasharray="5 3"' : 'fill="#e57373" stroke="#b71c1c"';
  const lipStyle = lipsUnknown ? 'fill="#e8d5d5" stroke="#999" stroke-dasharray="3 2"' : 'fill="#d9777f" stroke="#8e3b46"';
  const air = [];
  if (puff) for (let i = 0; i < 4; i++) air.push(`<circle class="puff" cx="${f(18 - i * 5)}" cy="${81 + dy / 2 + (i % 2 ? 3 : -3)}" r="${2.5 + i * 0.6}" style="animation-delay:${i * 0.12}s"/>`);
  if (hiss) for (let i = 0; i < 3; i++) air.push(`<path class="hiss" d="M${40 - i * 2},${80 + dy / 2 + (i - 1) * 3} l-14,${(i - 1) * 2}" style="animation-delay:${i * 0.1}s"/>`);
  // Where to put it: mark the tip, and for j/q the contact patch on the palate.
  const tx = now[8], ty = now[9] + dy;
  const marks = unknown || t < 0.95 ? '' :
    (contact && tip === 'down' ? '<path d="M64,54.5 Q72,50.5 84,47.5" fill="none" stroke="#f9a825" stroke-width="4" stroke-linecap="round"/>' : '')
    + `<circle cx="${f(tx)}" cy="${f(ty)}" r="3" fill="#f9a825" stroke="#7a4f00" stroke-width="0.8"/>`
    + `<text x="${f(tx + 8)}" y="${f(ty + 3)}" class="lbl">tip</text>`;
  return `<svg viewBox="0 0 175 150" class="cutaway" role="img" aria-label="${title || 'mouth side view'}">`
    + `<path d="M40,8 L36,30 L20,52 Q17,58 26,61 L33,64 Q30,68 31,70" fill="none" stroke="#7a5a4a" stroke-width="2"/>`
    + `<path d="M46,66 Q50,57 62,56 Q84,42 104,45 Q132,49 146,62 Q152,70 152,78" fill="none" stroke="#7a5a4a" stroke-width="3"/>`
    + `<text x="100" y="34" class="lbl" text-anchor="middle">roof of mouth</text>`
    + `<path d="M160,70 L162,150" stroke="#7a5a4a" stroke-width="2.5"/>`
    + `<path d="M41,65 L39,80 L46,80 L49,62 Z" fill="#fff" stroke="#888"/>`
    + `<path d="${tonguePath(now, dy)}" ${tongueStyle} stroke-width="1.6" stroke-linejoin="round"/>`
    + `<g transform="translate(0,${dy})"><path d="M42,84 L40,96 L47,96 L47,85 Z" fill="#fff" stroke="#888"/>`
    + `<path d="M34,100 Q28,124 50,134 Q90,146 150,150" fill="none" stroke="#7a5a4a" stroke-width="2"/></g>`
    + `<ellipse cx="${f(L[0])}" cy="${lips === 'rounded' ? 75 : 74}" rx="${f(L[2])}" ry="${f(L[1])}" ${lipStyle}/>`
    + `<ellipse cx="${f(L[0] + 1)}" cy="${f((lips === 'rounded' ? 88 : 90) + dy)}" rx="${f(L[2])}" ry="${f(L[1])}" ${lipStyle}/>`
    + air.join('') + marks
    + (unknown ? `<text x="95" y="96" class="q">?</text>` : '')
    + (title ? `<text x="172" y="12" class="cap" text-anchor="end">${title}</text>` : '')
    + `</svg>`;
}

/** Target pose per sound. */
export const TARGET = {
  j: { tip: 'down', contact: true, lips: 'spread', jaw: 'closed', puff: false, hiss: true },
  q: { tip: 'down', contact: true, lips: 'spread', jaw: 'closed', puff: true, hiss: true },
  x: { tip: 'down', contact: false, lips: 'spread', jaw: 'closed', puff: false, hiss: true },
};
