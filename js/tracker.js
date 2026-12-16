// Image-target tracker built on OpenCV.js.
//
// 1. Detection: ORB features in the camera frame are matched against every saved photo.
//    A match only counts if enough matches agree on one homography (RANSAC inliers),
//    which stops the video jumping onto random textured surfaces.
// 2. Tracking: once a photo is found, its points are followed frame to frame with
//    Lucas-Kanade optical flow, which is much cheaper than re-matching and far steadier.
//    Detection re-runs now and then to refresh points, or when tracking is lost.

const TERM_COUNT_EPS = 3; // cv.TermCriteria COUNT | EPS

export class ImageTracker {
  constructor(cv, opts = {}) {
    this.cv = cv;
    this.procWidth = opts.procWidth || 480;      // camera frames are analysed at this width
    this.targetMaxDim = opts.targetMaxDim || 480; // saved photos are analysed at this size
    this.minGoodMatches = 15;
    this.minInliers = 14;
    this.minInlierRatio = 0.3;
    this.refreshEvery = 20; // frames between detection refreshes while tracking

    this.frameOrb = new cv.ORB(opts.frameFeatures || 800);
    this.targetOrb = new cv.ORB(opts.targetFeatures || 900);
    this.matcher = new cv.BFMatcher(cv.NORM_HAMMING, false);
    this.lkWin = new cv.Size(21, 21);
    this.lkCrit = new cv.TermCriteria(TERM_COUNT_EPS, 12, 0.03);

    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.targets = [];
    this.prevGray = null;
    this.track = null; // { target, tPts:number[], fPts:number[], H:number[9], age }
    this.frameNo = 0;
  }

  // ---------------------------------------------------------------- targets
  /** Adds a saved photo. `source` is an <img>, <canvas> or ImageBitmap. Returns its keypoint count. */
  addTarget(id, source, meta = {}) {
    const cv = this.cv;
    const sw = source.naturalWidth || source.videoWidth || source.width;
    const sh = source.naturalHeight || source.videoHeight || source.height;
    const s = Math.min(1, this.targetMaxDim / Math.max(sw, sh));
    const w = Math.round(sw * s), h = Math.round(sh * s);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const cctx = c.getContext('2d', { willReadFrequently: true });
    cctx.drawImage(source, 0, 0, w, h);

    const rgba = cv.matFromImageData(cctx.getImageData(0, 0, w, h));
    const gray = new cv.Mat();
    cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
    const kp = new cv.KeyPointVector();
    const desc = new cv.Mat();
    const noMask = new cv.Mat();
    this.targetOrb.detectAndCompute(gray, noMask, kp, desc);
    const pts = new Float32Array(kp.size() * 2);
    for (let i = 0; i < kp.size(); i++) {
      const p = kp.get(i).pt;
      pts[i * 2] = p.x; pts[i * 2 + 1] = p.y;
    }
    rgba.delete(); gray.delete(); kp.delete(); noMask.delete();

    this.removeTarget(id);
    const target = { id, width: w, height: h, pts, desc, count: pts.length / 2, ...meta };
    this.targets.push(target);
    return target.count;
  }

  removeTarget(id) {
    const i = this.targets.findIndex((t) => t.id === id);
    if (i < 0) return;
    this.targets[i].desc.delete();
    if (this.track && this.track.target.id === id) this.track = null;
    this.targets.splice(i, 1);
  }

  reset() {
    this.track = null;
    if (this.prevGray) { this.prevGray.delete(); this.prevGray = null; }
  }

  // ---------------------------------------------------------------- per frame
  /**
   * Analyses one camera frame. Returns null, or
   * { target, corners:[{x,y}x4] in source pixels (TL,TR,BR,BL), tracking:boolean }.
   */
  process(source, sw, sh) {
    const cv = this.cv;
    if (!sw || !sh) return null;
    const scale = this.procWidth / sw;
    const pw = this.procWidth, ph = Math.round(sh * scale);
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw; this.canvas.height = ph;
      this.reset();
    }
    this.ctx.drawImage(source, 0, 0, pw, ph);
    const rgba = cv.matFromImageData(this.ctx.getImageData(0, 0, pw, ph));
    const gray = new cv.Mat();
    cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
    rgba.delete();
    this.frameNo++;

    let result = null;
    try {
      if (this.track && this.prevGray) {
        result = this._followTrack(gray, pw, ph);
        const t = this.track;
        if (t && (t.age % this.refreshEvery === 0 || t.fPts.length / 2 < 30)) {
          const fresh = this._detect(gray, [t.target], pw, ph);
          if (fresh) { this._startTrack(gray, fresh); result = this.track; }
        }
      }
      if (!this.track && this.targets.length) {
        const found = this._detect(gray, this.targets, pw, ph);
        if (found) { this._startTrack(gray, found); result = this.track; }
      }
    } catch (e) {
      console.warn('tracker frame skipped', e);
      this.track = null;
      result = null;
    }

    if (this.prevGray) this.prevGray.delete();
    this.prevGray = gray;

    if (!result) return null;
    const corners = cornersOf(result.H, result.target.width, result.target.height)
      .map((p) => ({ x: p.x / scale, y: p.y / scale }));
    return { target: result.target, corners, tracking: result.age > 0 };
  }

  // Match ORB features of the frame against candidate targets; return the best verified match.
  _detect(gray, candidates, pw, ph) {
    const cv = this.cv;
    const kp = new cv.KeyPointVector();
    const desc = new cv.Mat();
    const noMask = new cv.Mat();
    let best = null;
    try {
      this.frameOrb.detectAndCompute(gray, noMask, kp, desc);
      if (desc.rows < this.minGoodMatches) return null;
      const fp = new Float32Array(kp.size() * 2);
      for (let i = 0; i < kp.size(); i++) {
        const p = kp.get(i).pt;
        fp[i * 2] = p.x; fp[i * 2 + 1] = p.y;
      }
      for (const target of candidates) {
        if (target.count < this.minGoodMatches) continue;
        const m = this._matchTarget(target, desc, fp, pw, ph);
        if (m && (!best || m.inliers > best.inliers)) best = m;
      }
    } finally {
      kp.delete(); desc.delete(); noMask.delete();
    }
    return best;
  }

  _matchTarget(target, frameDesc, fp, pw, ph) {
    const cv = this.cv;
    const matches = new cv.DMatchVectorVector();
    try {
      this.matcher.knnMatch(target.desc, frameDesc, matches, 2);
      const src = [], dst = [];
      const usedTrain = new Set();
      for (let i = 0; i < matches.size(); i++) {
        const pair = matches.get(i);
        if (pair.size() < 2) continue;
        const a = pair.get(0), b = pair.get(1);
        if (a.distance < 0.75 * b.distance && !usedTrain.has(a.trainIdx)) {
          usedTrain.add(a.trainIdx);
          src.push(target.pts[a.queryIdx * 2], target.pts[a.queryIdx * 2 + 1]);
          dst.push(fp[a.trainIdx * 2], fp[a.trainIdx * 2 + 1]);
        }
      }
      const good = src.length / 2;
      if (good < this.minGoodMatches) return null;
      const fit = this._fitHomography(src, dst, 4);
      if (!fit) return null;
      if (fit.inliers < this.minInliers || fit.inliers / good < this.minInlierRatio) return null;
      if (!plausibleQuad(cornersOf(fit.H, target.width, target.height), pw, ph)) return null;
      return { target, H: fit.H, inliers: fit.inliers, tPts: fit.src, fPts: fit.dst };
    } finally {
      matches.delete();
    }
  }

  // RANSAC homography from target points to frame points. Returns inlier points too.
  _fitHomography(src, dst, thresh) {
    const cv = this.cv;
    const n = src.length / 2;
    const sMat = cv.matFromArray(n, 1, cv.CV_32FC2, src);
    const dMat = cv.matFromArray(n, 1, cv.CV_32FC2, dst);
    const mask = new cv.Mat();
    let H = null;
    try {
      H = cv.findHomography(sMat, dMat, cv.RANSAC, thresh, mask);
      if (!H || H.empty()) return null;
      const h = Array.from(H.data64F);
      if (!h.every(Number.isFinite)) return null;
      const inS = [], inD = [];
      for (let i = 0; i < n; i++) {
        if (mask.data[i]) {
          inS.push(src[i * 2], src[i * 2 + 1]);
          inD.push(dst[i * 2], dst[i * 2 + 1]);
        }
      }
      return { H: h, inliers: inS.length / 2, src: inS, dst: inD };
    } finally {
      sMat.delete(); dMat.delete(); mask.delete();
      if (H) H.delete();
    }
  }

  // Seed optical-flow tracking with corner features found inside the detected photo.
  _startTrack(gray, found) {
    const cv = this.cv;
    const { target, H } = found;
    let tPts = found.tPts.slice();
    let fPts = found.fPts.slice();

    const quad = cornersOf(H, target.width, target.height);
    const mask = cv.Mat.zeros(gray.rows, gray.cols, cv.CV_8UC1);
    const poly = cv.matFromArray(4, 1, cv.CV_32SC2, quad.flatMap((p) => [Math.round(p.x), Math.round(p.y)]));
    const polys = new cv.MatVector();
    const feats = new cv.Mat();
    try {
      polys.push_back(poly);
      cv.fillPoly(mask, polys, new cv.Scalar(255));
      cv.goodFeaturesToTrack(gray, feats, 160, 0.01, 7, mask);
      const Hi = invert3(H);
      if (Hi) {
        for (let i = 0; i < feats.rows; i++) {
          const x = feats.data32F[i * 2], y = feats.data32F[i * 2 + 1];
          const t = applyH(Hi, x, y);
          if (t.x < 0 || t.y < 0 || t.x > target.width || t.y > target.height) continue;
          tPts.push(t.x, t.y);
          fPts.push(x, y);
        }
      }
    } finally {
      mask.delete(); poly.delete(); polys.delete(); feats.delete();
    }
    this.track = { target, H, tPts, fPts, age: 0 };
  }

  _followTrack(gray, pw, ph) {
    const cv = this.cv;
    const t = this.track;
    const n = t.fPts.length / 2;
    const p0 = cv.matFromArray(n, 1, cv.CV_32FC2, t.fPts);
    const p1 = new cv.Mat(), st = new cv.Mat(), err = new cv.Mat();
    try {
      cv.calcOpticalFlowPyrLK(this.prevGray, gray, p0, p1, st, err, this.lkWin, 3, this.lkCrit);
      const src = [], dst = [];
      for (let i = 0; i < n; i++) {
        if (!st.data[i]) continue;
        const x = p1.data32F[i * 2], y = p1.data32F[i * 2 + 1];
        if (x < 0 || y < 0 || x >= pw || y >= ph) continue;
        src.push(t.tPts[i * 2], t.tPts[i * 2 + 1]);
        dst.push(x, y);
      }
      if (src.length / 2 < 10) { this.track = null; return null; }
      const fit = this._fitHomography(src, dst, 3);
      if (!fit || fit.inliers < 10 || fit.inliers / (src.length / 2) < 0.5 ||
          !plausibleQuad(cornersOf(fit.H, t.target.width, t.target.height), pw, ph)) {
        this.track = null;
        return null;
      }
      t.H = fit.H; t.tPts = fit.src; t.fPts = fit.dst; t.age++;
      return t;
    } finally {
      p0.delete(); p1.delete(); st.delete(); err.delete();
    }
  }
}

// ------------------------------------------------------------------ geometry helpers
export function applyH(h, x, y) {
  const w = h[6] * x + h[7] * y + h[8];
  return { x: (h[0] * x + h[1] * y + h[2]) / w, y: (h[3] * x + h[4] * y + h[5]) / w };
}

export function cornersOf(h, w, hgt) {
  return [applyH(h, 0, 0), applyH(h, w, 0), applyH(h, w, hgt), applyH(h, 0, hgt)];
}

function invert3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  return [
    A / det, -(b * i - c * h) / det, (b * f - c * e) / det,
    B / det, (a * i - c * g) / det, -(a * f - c * d) / det,
    C / det, -(a * h - b * g) / det, (a * e - b * d) / det,
  ];
}

// Rejects twisted, tiny, huge or wildly stretched quads that come from bad homographies.
function plausibleQuad(q, fw, fh) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    const s = Math.sign(cross);
    if (!s) return false;
    if (!sign) sign = s; else if (s !== sign) return false;
  }
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    area += q[i].x * q[j].y - q[j].x * q[i].y;
  }
  area = Math.abs(area) / 2;
  const fa = fw * fh;
  if (area < fa * 0.015 || area > fa * 4) return false;
  const len = (p, r) => Math.hypot(p.x - r.x, p.y - r.y);
  const top = len(q[0], q[1]), bottom = len(q[3], q[2]);
  const left = len(q[0], q[3]), right = len(q[1], q[2]);
  const ratio = (u, v) => Math.max(u, v) / Math.max(1e-6, Math.min(u, v));
  return ratio(top, bottom) < 3.5 && ratio(left, right) < 3.5;
}
