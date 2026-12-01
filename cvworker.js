// Traitement d'image hors du fil principal : détection des bords, redressement, filtres.
let CV = null;
self.Module = {};
try { importScripts('lib/opencv.js'); } catch (e) { postMessage({ type: 'fail', msg: String(e) }); }
(async () => {
  try {
    let c = self.cv;
    if (c && typeof c.then === 'function' && !c.Mat) {
      // Module emscripten « thenable » : on attend Mat par sondage pour éviter une boucle de résolution
    }
    if (c instanceof Promise) c = await c;
    const t0 = Date.now();
    while (!(c && c.Mat) && Date.now() - t0 < 90000) { await new Promise(r => setTimeout(r, 100)); c = self.cv; }
    if (c && c.Mat) { CV = c; postMessage({ type: 'ready' }); } else postMessage({ type: 'fail', msg: 'timeout' });
  } catch (e) { postMessage({ type: 'fail', msg: String(e) }); }
})();

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function order(p) {
  const s = p.map(q => q[0] + q[1]), d = p.map(q => q[1] - q[0]);
  return [p[s.indexOf(Math.min(...s))], p[d.indexOf(Math.min(...d))], p[s.indexOf(Math.max(...s))], p[d.indexOf(Math.max(...d))]];
}
function matFrom(img) { const m = new CV.Mat(img.height, img.width, CV.CV_8UC4); m.data.set(img.data); return m; }
function toImg(m) {
  let rgba = m;
  if (m.type() !== CV.CV_8UC4) { rgba = new CV.Mat(); CV.cvtColor(m, rgba, m.channels() === 1 ? CV.COLOR_GRAY2RGBA : CV.COLOR_RGB2RGBA); }
  const out = new ImageData(new Uint8ClampedArray(rgba.data), rgba.cols, rgba.rows);
  if (rgba !== m) rgba.delete();
  return out;
}
function detect(img, scale) {
  const cv = CV; const src = matFrom(img), g = new cv.Mat(), cs = new cv.MatVector(), hi = new cv.Mat();
  const k = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
  let best = null, ba = 0;
  try {
    cv.cvtColor(src, g, cv.COLOR_RGBA2GRAY); cv.GaussianBlur(g, g, new cv.Size(5, 5), 0);
    cv.morphologyEx(g, g, cv.MORPH_CLOSE, k); cv.Canny(g, g, 30, 120); cv.dilate(g, g, k);
    cv.findContours(g, cs, hi, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
    const minA = img.width * img.height * 0.15;
    for (let i = 0; i < cs.size(); i++) {
      const c = cs.get(i); const a = cv.contourArea(c);
      if (a < minA || a <= ba) { c.delete(); continue; }
      const hull = new cv.Mat(); cv.convexHull(c, hull);
      const ap = new cv.Mat(); cv.approxPolyDP(hull, ap, 0.02 * cv.arcLength(hull, true), true);
      if (ap.rows === 4 && cv.isContourConvex(ap)) { ba = a; best = []; for (let j = 0; j < 4; j++) best.push([ap.data32S[j * 2] / scale, ap.data32S[j * 2 + 1] / scale]); }
      ap.delete(); hull.delete(); c.delete();
    }
  } catch (e) { best = null; }
  src.delete(); g.delete(); cs.delete(); hi.delete(); k.delete();
  return best ? order(best) : null;
}
function processImg(img, q, filter, rot) {
  const cv = CV; const src = matFrom(img); let dst = new cv.Mat();
  let w = Math.max(dist(q[0], q[1]), dist(q[3], q[2])), h = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
  const s = Math.min(1, 2600 / Math.max(w, h)); w = Math.round(w * s); h = Math.round(h * s);
  const a = cv.matFromArray(4, 1, cv.CV_32FC2, q.flat()), b = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, w, 0, w, h, 0, h]);
  const M = cv.getPerspectiveTransform(a, b);
  cv.warpPerspective(src, dst, M, new cv.Size(w, h), cv.INTER_LINEAR, cv.BORDER_REPLICATE);
  a.delete(); b.delete(); M.delete(); src.delete();
  if (filter === 'scan' || filter === 'nb') {
    // 1. fond du papier estimé (ombres, éclairage) puis divisé : texte noir sur fond blanc
    const rgb = new cv.Mat(); cv.cvtColor(dst, rgb, cv.COLOR_RGBA2RGB); dst.delete();
    const g = new cv.Mat(); cv.cvtColor(rgb, g, cv.COLOR_RGB2GRAY);
    const sm = new cv.Mat(); cv.resize(g, sm, new cv.Size(Math.max(1, Math.round(g.cols / 4)), Math.max(1, Math.round(g.rows / 4))), 0, 0, cv.INTER_AREA);
    const k = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5)); cv.dilate(sm, sm, k); cv.medianBlur(sm, sm, 15);
    const bg = new cv.Mat(); cv.resize(sm, bg, new cv.Size(g.cols, g.rows), 0, 0, cv.INTER_LINEAR); cv.GaussianBlur(bg, bg, new cv.Size(0, 0), 8);
    sm.delete(); k.delete();
    if (filter === 'scan') {
      const ch = new cv.MatVector(); cv.split(rgb, ch); const outv = new cv.MatVector();
      for (let i = 0; i < 3; i++) { const c = ch.get(i), v = new cv.Mat(); cv.divide(c, bg, v, 235); outv.push_back(v); c.delete(); v.delete(); }
      dst = new cv.Mat(); cv.merge(outv, dst); ch.delete(); outv.delete();
    } else {
      dst = new cv.Mat(); cv.divide(g, bg, dst, 235);
    }
    g.delete(); bg.delete(); rgb.delete();
    // 2. niveaux : noir à 70, blanc à 225 (texte plus foncé, fond blanc)
    dst.convertTo(dst, -1, 255 / 155, -70 * 255 / 155);
    // 3. netteté (masque flou)
    const bl = new cv.Mat(); cv.GaussianBlur(dst, bl, new cv.Size(0, 0), 1.2); cv.addWeighted(dst, 1.6, bl, -0.6, 0, dst); bl.delete();
    if (filter === 'nb') { cv.adaptiveThreshold(dst, dst, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, 41, 12); }
  }
  if (rot) { const r = new cv.Mat(); cv.rotate(dst, r, rot === 90 ? cv.ROTATE_90_CLOCKWISE : rot === 180 ? cv.ROTATE_180 : cv.ROTATE_90_COUNTERCLOCKWISE); dst.delete(); dst = r; }
  const out = toImg(dst); dst.delete(); return out;
}
onmessage = e => {
  const { id, op } = e.data;
  if (!CV) { postMessage({ id, err: 'not ready' }); return; }
  try {
    if (op === 'detect') postMessage({ id, quad: detect(e.data.img, e.data.scale) });
    else if (op === 'process') { const out = processImg(e.data.img, e.data.quad, e.data.filter, e.data.rot); postMessage({ id, img: out }, [out.data.buffer]); }
  } catch (err) { postMessage({ id, err: String(err) }); }
};
