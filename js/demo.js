// A built-in demo card and animation, so the viewer can be tried before anything is uploaded.
// Open index.html?card on a laptop to show the card, then scan it with index.html?demo on a phone.

function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Draws the demo card (always identical) and returns the canvas. */
export function drawDemoCard(width = 960) {
  const h = Math.round(width * 0.68);
  const c = document.createElement('canvas');
  c.width = width; c.height = h;
  const g = c.getContext('2d');
  const k = width / 960;
  const r = rng(7);
  g.fillStyle = '#f7f3e9';
  g.fillRect(0, 0, width, h);
  const palette = ['#1d3557', '#e63946', '#2a9d8f', '#f4a261', '#264653', '#8338ec', '#ffbe0b'];
  for (let i = 0; i < 140; i++) {
    g.fillStyle = palette[Math.floor(r() * palette.length)];
    const x = r() * width, y = r() * h, s = (12 + r() * 60) * k;
    g.save();
    g.translate(x, y);
    g.rotate(r() * Math.PI);
    const kind = i % 3;
    if (kind === 0) g.fillRect(-s / 2, -s / 2, s, s * (0.4 + r()));
    else if (kind === 1) { g.beginPath(); g.moveTo(0, -s); g.lineTo(s, s); g.lineTo(-s, s * 0.6); g.closePath(); g.fill(); }
    else { g.beginPath(); g.arc(0, 0, s / 2, 0, Math.PI * 1.5); g.lineTo(0, 0); g.fill(); }
    g.restore();
  }
  g.fillStyle = 'rgba(247,243,233,0.9)';
  g.fillRect(150 * k, 230 * k, 660 * k, 190 * k);
  g.fillStyle = '#1d3557';
  g.font = `800 ${74 * k}px system-ui, sans-serif`;
  g.textAlign = 'center';
  g.fillText('AR DEMO CARD', width / 2, 318 * k);
  g.font = `600 ${30 * k}px system-ui, sans-serif`;
  g.fillText('Point the AR camera here', width / 2, 380 * k);
  g.lineWidth = 14 * k;
  g.strokeStyle = '#1d3557';
  g.strokeRect(7 * k, 7 * k, width - 14 * k, h - 14 * k);
  return c;
}

/** Returns a canvas that animates itself; used in place of a video for the demo card. */
export function createDemoAnimation(w = 640, h = 435) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  let running = false, t0 = 0;
  const draw = (now) => {
    if (!running) return;
    if (!t0) t0 = now;
    const t = Math.max(0, now - t0) / 1000;
    const hue = (t * 40) % 360;
    g.fillStyle = `hsl(${hue},70%,20%)`;
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 6; i++) {
      g.strokeStyle = `hsla(${(hue + i * 50) % 360},90%,65%,0.85)`;
      g.lineWidth = 8;
      g.beginPath();
      g.arc(w / 2, h / 2, ((t * 120 + i * 60) % 360), 0, Math.PI * 2);
      g.stroke();
    }
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.font = '800 54px system-ui, sans-serif';
    g.fillText('It works!', w / 2, h / 2 + 18);
    requestAnimationFrame(draw);
  };
  c.play = () => { if (!running) { running = true; requestAnimationFrame(draw); } return Promise.resolve(); };
  c.pause = () => { running = false; };
  c.muted = true;
  return c;
}
