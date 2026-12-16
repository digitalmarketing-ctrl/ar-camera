// Perspective maths for placing an HTML element (video or canvas) over a detected photo.

/** Homography (array of 9) mapping the 4 `src` points onto the 4 `dst` points. */
export function homographyFromPoints(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i], { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solve(A, b);
  return h ? [...h, 1] : null;
}

function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/** CSS transform that maps an element of size w x h (origin top-left) onto `quad` (TL,TR,BR,BL). */
export function cssMatrixForQuad(w, h, quad) {
  const H = homographyFromPoints(
    [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }], quad);
  if (!H) return null;
  const [a, b, c, d, e, f, g, i, j] = H.map((v) => v / H[8]);
  return `matrix3d(${a},${d},0,${g},${b},${e},0,${i},0,0,1,0,${c},${f},0,${j})`;
}

/** Converts points in a media element's own pixels to on-screen pixels for object-fit: cover. */
export function coverMapper(mediaW, mediaH, boxW, boxH) {
  const s = Math.max(boxW / mediaW, boxH / mediaH);
  const ox = (boxW - mediaW * s) / 2, oy = (boxH - mediaH * s) / 2;
  return (p) => ({ x: p.x * s + ox, y: p.y * s + oy });
}
