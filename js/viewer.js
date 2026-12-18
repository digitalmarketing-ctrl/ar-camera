import { loadOpenCV } from './cv-loader.js';
import { ImageTracker } from './tracker.js';
import { cssMatrixForQuad, coverMapper } from './geometry.js';
import { loadPublishedTargets, loadTestTargets, esc } from './data.js';
import { drawDemoCard, createDemoAnimation } from './demo.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const LOST_FRAMES = 8;        // frames without the photo before the video hides
const OVERLAY_W = 1000;       // CSS size of overlay elements before the perspective transform

const state = {
  targets: [],
  tracker: null,
  stream: null,
  running: false,
  resumeOnShow: false,
  active: null,      // target currently shown
  corners: null,     // smoothed corners in source pixels
  lost: 0,
  soundOn: true,      // videos play with sound by default
  soundBlocked: false, // the browser refused sound until the next tap
  still: null,       // {img, w, h} when showing a snapped photo instead of the live camera
  overlays: new Map(),
};

// ------------------------------------------------------------------ UI helpers
function toast(msg, type = 'info', ms = 4000) {
  const d = document.createElement('div');
  d.className = type;
  d.textContent = msg;
  $('toast').appendChild(d);
  setTimeout(() => d.remove(), ms);
}

function setStatus(text, kind = '') {
  $('status').className = `pill ${kind}`;
  $('status-text').textContent = text;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Could not load ${src}`));
    img.src = src;
  });
}

// ------------------------------------------------------------------ boot
async function boot() {
  if (params.has('card')) return showCard();

  const [published, test] = await Promise.all([loadPublishedTargets(), loadTestTargets()]);
  state.targets = [...published, ...test].filter((t) => t.active !== false);
  if (params.has('demo') || state.targets.length === 0) {
    const card = drawDemoCard();
    state.targets.push({
      id: 'demo', title: 'Demo card', demo: true, source: 'demo',
      width: card.width, height: card.height, image: card.toDataURL('image/jpeg', 0.9), canvas: card,
    });
  }
  renderThumbs();

  let cv;
  try {
    cv = await loadOpenCV();
  } catch (e) {
    $('st-engine').textContent = e.message;
    $('btn-start').textContent = 'Reload to try again';
    $('btn-start').disabled = false;
    $('btn-start').onclick = () => location.reload();
    return;
  }
  state.tracker = new ImageTracker(cv);
  $('st-engine').textContent = 'Vision engine ready';

  const weak = [];
  await Promise.all(state.targets.map(async (t) => {
    try {
      const src = t.canvas || await loadImage(t.image);
      if (!t.width || !t.height) { t.width = src.naturalWidth || src.width; t.height = src.naturalHeight || src.height; }
      const n = state.tracker.addTarget(t.id, src);
      if (n < 60) weak.push(t.title);
    } catch (e) {
      console.warn(e);
      toast(`Could not load photo "${t.title}"`, 'error');
    }
  }));
  if (weak.length) toast(`These photos have little detail and may be hard to recognise: ${weak.join(', ')}`, 'info', 7000);

  $('btn-start').disabled = false;
  $('btn-start').textContent = 'Start AR camera';
  $('btn-start').onclick = startCamera;
  setStatus('Ready');
}

// ------------------------------------------------------------------ camera
async function getStream() {
  const tiers = [
    { audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } },
    { audio: false, video: { facingMode: 'environment' } },
    { audio: false, video: true },
  ];
  let last;
  for (const c of tiers) {
    try { return await navigator.mediaDevices.getUserMedia(c); } catch (e) {
      last = e;
      if (e.name === 'NotAllowedError' || e.name === 'SecurityError') throw e;
    }
  }
  throw last;
}

// Browsers only allow a video to play with sound after the user taps. The "Start AR camera" tap
// is that tap: touching every overlay video now (play + immediate pause) lets each one play with
// sound later, when its photo is found. Must run before any await, while the tap still counts.
function unlockSound() {
  state.targets.forEach((t) => {
    const el = overlayFor(t);
    if (t.demo) return;
    el.muted = !state.soundOn;
    try {
      const p = el.play();
      el.pause();
      if (p && p.catch) p.catch(() => {});
    } catch (_) { /* ignore */ }
  });
}

async function startCamera() {
  $('btn-start').disabled = true;
  unlockSound();
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return cameraUnavailable(window.isSecureContext
      ? 'This browser cannot open a live camera here (in-app browsers often block it). Open the page in Chrome or Safari, or take a photo instead.'
      : 'The live camera only works over HTTPS. Use the GitHub Pages address or the local HTTPS server, or take a photo instead.');
  }
  try {
    state.stream = await getStream();
  } catch (e) {
    console.warn(e);
    return cameraUnavailable(e.name === 'NotAllowedError'
      ? 'Camera permission was refused. Allow the camera for this site in your browser settings, or take a photo instead.'
      : `Could not open the camera (${e.name || e.message}). You can take a photo instead.`);
  }
  const cam = $('cam');
  cam.srcObject = state.stream;
  try { await cam.play(); } catch (_) { /* autoplay with muted usually succeeds */ }
  clearStill();
  $('start-sheet').hidden = true;
  $('controls').hidden = false;
  setStatus('Looking for a photo…');
  state.running = true;
  scheduleFrame();
  // Start fetching the beginning of each video now, so playback starts sooner once a photo is found.
  state.targets.forEach((t) => overlayFor(t));
}

function stopCamera() {
  state.running = false;
  if (state.stream) state.stream.getTracks().forEach((t) => t.stop());
  state.stream = null;
  $('cam').srcObject = null;
  hideActive();
}

function cameraUnavailable(message) {
  $('start-sheet').hidden = true;
  $('controls').hidden = false;
  setStatus('Live camera unavailable', 'bad');
  $('hint').textContent = 'Tap "Take photo instead" and photograph a saved photo';
  toast(message, 'error', 9000);
}

function scheduleFrame() {
  const cam = $('cam');
  if (!state.running) return;
  if ('requestVideoFrameCallback' in cam) cam.requestVideoFrameCallback(onFrame);
  else requestAnimationFrame(onFrame);
}

function onFrame() {
  if (!state.running) return;
  const cam = $('cam');
  if (cam.readyState >= 2 && cam.videoWidth) {
    const r = state.tracker.process(cam, cam.videoWidth, cam.videoHeight);
    handleResult(r, cam.videoWidth, cam.videoHeight);
  }
  scheduleFrame();
}

// ------------------------------------------------------------------ results → overlay
function handleResult(r, mw, mh) {
  if (r) {
    state.lost = 0;
    if (!state.active || state.active.id !== r.target.id) {
      const t = state.targets.find((x) => x.id === r.target.id);
      showTarget(t);
      state.corners = r.corners;
    } else {
      const a = r.tracking ? 0.65 : 0.5;
      state.corners = state.corners.map((p, i) => ({
        x: p.x + (r.corners[i].x - p.x) * a,
        y: p.y + (r.corners[i].y - p.y) * a,
      }));
    }
    place(mw, mh);
  } else if (state.active) {
    state.lost++;
    if (state.lost > LOST_FRAMES) hideActive();
  }
}

function overlayFor(t) {
  if (state.overlays.has(t.id)) return state.overlays.get(t.id);
  let el;
  if (t.demo) {
    el = createDemoAnimation(640, Math.round(640 * t.height / t.width));
  } else {
    el = document.createElement('video');
    el.setAttribute('playsinline', '');
    el.setAttribute('webkit-playsinline', '');
    el.playsInline = true;
    el.loop = true;
    el.preload = 'metadata';
    el.muted = !state.soundOn;
    el.poster = t.image;
    el.src = t.video;
    el.addEventListener('waiting', () => { if (state.active === t) setStatus(`Loading video: ${t.title}`); });
    el.addEventListener('playing', () => { if (state.active === t) setStatus(`Playing: ${t.title}`, 'ok'); });
    el.addEventListener('error', () => toast(`The video for "${t.title}" could not be played on this device.`, 'error', 7000));
  }
  el.className = 'overlay';
  el.style.width = `${OVERLAY_W}px`;
  el.style.height = `${Math.round(OVERLAY_W * t.height / t.width)}px`;
  $('overlays').appendChild(el);
  state.overlays.set(t.id, el);
  return el;
}

function showTarget(t) {
  hideActive();
  state.active = t;
  const el = overlayFor(t);
  if (el.preload) el.preload = 'auto';
  el.classList.add('on');
  const p = el.play();
  if (p && p.catch) {
    p.catch(() => {
      if (el.muted) return;
      // The browser refused sound without a fresh tap: play muted for now and ask for one tap.
      el.muted = true;
      state.soundBlocked = true;
      updateSoundButton();
      el.play().catch(() => {});
    });
  }
  setStatus(el.readyState >= 3 || t.demo ? `Playing: ${t.title}` : `Loading video: ${t.title}`, 'ok');
  $('reticle').classList.add('off');
}

function hideActive() {
  if (!state.active) return;
  const el = state.overlays.get(state.active.id);
  if (el) { el.pause(); el.classList.remove('on'); }
  state.active = null;
  state.corners = null;
  setStatus(state.running ? 'Looking for a photo…' : 'Paused');
  $('reticle').classList.remove('off');
}

function place(mw, mh) {
  const t = state.active;
  if (!t || !state.corners) return;
  const el = state.overlays.get(t.id);
  const stage = $('stage');
  const map = coverMapper(mw, mh, stage.clientWidth, stage.clientHeight);
  const m = cssMatrixForQuad(OVERLAY_W, Math.round(OVERLAY_W * t.height / t.width), state.corners.map(map));
  if (m) el.style.transform = m;
}

// ------------------------------------------------------------------ photo fallback
$('btn-snap').onclick = () => { unlockSound(); $('snap-input').click(); };
$('snap-input').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file || !state.tracker) return;
  stopCamera();
  const url = URL.createObjectURL(file);
  const img = await loadImage(url);
  const still = $('still');
  still.src = url;
  still.hidden = false;
  const w = img.naturalWidth, h = img.naturalHeight;
  state.still = { w, h };
  state.tracker.reset();
  const r = state.tracker.process(img, w, h);
  state.tracker.reset();
  if (r) {
    const t = state.targets.find((x) => x.id === r.target.id);
    showTarget(t);
    state.corners = r.corners;
    place(w, h);
    $('btn-snap').textContent = 'Take another photo';
  } else {
    setStatus('No saved photo found in that picture', 'bad');
    toast('No saved photo was found. Fill more of the picture with the photo and avoid glare.', 'error', 6000);
  }
};

function clearStill() {
  state.still = null;
  $('still').hidden = true;
  $('btn-snap').textContent = 'Take photo instead';
}

addEventListener('resize', () => {
  if (state.still) place(state.still.w, state.still.h);
});

// ------------------------------------------------------------------ controls
function updateSoundButton() {
  const b = $('btn-sound');
  b.textContent = state.soundBlocked ? 'Tap for sound' : state.soundOn ? 'Sound on' : 'Sound off';
  b.classList.toggle('btn-primary', state.soundBlocked);
}
function applySound() {
  state.soundBlocked = false;
  state.overlays.forEach((el) => { el.muted = !state.soundOn; });
  if (state.active) state.overlays.get(state.active.id).play().catch(() => {});
  updateSoundButton();
}
$('btn-sound').onclick = (e) => {
  e.stopPropagation();
  state.soundOn = state.soundBlocked ? true : !state.soundOn;
  applySound();
};
// If sound was blocked, any tap on the camera view turns it on.
$('stage').addEventListener('pointerdown', () => { if (state.soundBlocked && state.soundOn) applySound(); });

function renderThumbs() {
  $('thumbs').innerHTML = state.targets.map((t) => `
    <figure><img src="${esc(t.thumb || t.image)}" alt="">
    <figcaption>${esc(t.title)} ${t.source === 'test' ? '<span class="tag">test</span>' : ''}</figcaption></figure>`).join('');
}
$('btn-photos').onclick = () => { $('photos-drawer').hidden = false; };
$('btn-close-photos').onclick = () => { $('photos-drawer').hidden = true; };

// Release the camera when the page is hidden (saves battery, turns off the camera light).
document.addEventListener('visibilitychange', () => {
  if (document.hidden && state.running) {
    state.resumeOnShow = true;
    stopCamera();
  } else if (!document.hidden && state.resumeOnShow) {
    state.resumeOnShow = false;
    startCamera();
  }
});

// ------------------------------------------------------------------ demo card page
function showCard() {
  document.body.className = 'card-mode';
  document.body.innerHTML = '';
  const c = drawDemoCard(1200);
  document.body.appendChild(c);
  const p = document.createElement('p');
  p.textContent = 'Open the AR camera at this site address followed by ?demo on your phone and point it at this card.';
  document.body.appendChild(p);
}

boot();
