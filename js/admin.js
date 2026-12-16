import { CONFIG, detectRepo } from './config.js';
import { GitHubRepo, b64FromBlob } from './github.js';
import { testStore, newId, esc } from './data.js';
import { loadOpenCV } from './cv-loader.js';
import { ImageTracker } from './tracker.js';
import { makeLock, openLock } from './lock.js';

const $ = (id) => document.getElementById(id);
const EMPTY = { version: 1, targets: [] };
const onPages = location.hostname.endsWith('.github.io');

const state = {
  mode: localStorage.getItem('ar-admin-mode') || (onPages ? 'github' : 'test'),
  gh: null,
  items: [],
  photo: null,   // { blob, thumb, width, height, features }
  video: null,   // File
  busy: false,
  user: null,    // admin username for this session
  pass: null,    // kept in memory only (never stored) so the lock can be re-saved
};

function toast(msg, type = 'info', ms = 4500) {
  const d = document.createElement('div');
  d.className = type;
  d.textContent = msg;
  $('toast').appendChild(d);
  setTimeout(() => d.remove(), ms);
}

function note(id, text, kind) {
  const el = $(id);
  el.hidden = !text;
  el.className = `note ${kind || ''}`;
  el.textContent = text || '';
}

// Where the "keep me signed in" choice puts session data.
const store = () => (localStorage.getItem('ar-admin-user') ? localStorage : sessionStorage);
function getToken() { return localStorage.getItem('ar-admin-token') || sessionStorage.getItem('ar-admin-token'); }

// ------------------------------------------------------------------ admin login (username + password)
async function fetchLocks() {
  const locks = [];
  try {
    const res = await fetch(`${CONFIG.lockFile}?t=${Date.now()}`, { cache: 'no-store' });
    if (res.ok) locks.push(await res.json());
  } catch (_) {}
  const cached = localStorage.getItem('ar-admin-lock');
  if (cached) { try { locks.push(JSON.parse(cached)); } catch (_) {} }
  // Only the newest lock counts, so an old password stops working as soon as it is changed.
  return locks.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 1);
}

$('gate-form').onsubmit = async (e) => {
  e.preventDefault();
  const user = $('in-user').value.trim();
  const pass = $('in-pass').value;
  note('gate-error', '');
  if (!user || !pass) return note('gate-error', 'Enter the username and password.', 'bad');
  $('btn-login').disabled = true;
  $('btn-login').textContent = 'Checking…';
  try {
    const locks = await fetchLocks();
    if (!locks.length) throw new Error('The admin login file (data/admin-lock.json) is missing from the site.');
    let payload = null;
    for (const lock of locks) {
      try { const p = await openLock(lock, user, pass); if (!payload || (p.token && !payload.token)) payload = p; } catch (_) {}
    }
    if (!payload) throw new Error('Wrong username or password.');
    state.user = user; state.pass = pass;
    const remember = $('in-remember').checked;
    (remember ? localStorage : sessionStorage).setItem('ar-admin-user', user);
    if (payload.token) {
      localStorage.setItem('ar-admin-repo', JSON.stringify({ owner: payload.owner, repo: payload.repo, branch: payload.branch }));
      (remember ? localStorage : sessionStorage).setItem('ar-admin-token', payload.token);
    }
    $('in-pass').value = '';
    enterApp();
  } catch (err) {
    note('gate-error', err.message, 'bad');
  } finally {
    $('btn-login').disabled = false;
    $('btn-login').textContent = 'Log in';
  }
};

function enterApp() {
  $('gate').hidden = true;
  $('app').hidden = false;
  $('btn-signout').hidden = false;
  $('who').textContent = `Logged in as ${localStorage.getItem('ar-admin-user') || sessionStorage.getItem('ar-admin-user')}`;
  setMode(state.mode);
}

$('btn-signout').onclick = () => {
  for (const s of [localStorage, sessionStorage]) {
    s.removeItem('ar-admin-user'); s.removeItem('ar-admin-token');
  }
  state.gh = null; state.user = null; state.pass = null;
  location.reload();
};

// ------------------------------------------------------------------ mode + GitHub connection
function setMode(mode) {
  state.mode = mode;
  localStorage.setItem('ar-admin-mode', mode);
  $('tab-github').classList.toggle('on', mode === 'github');
  $('tab-test').classList.toggle('on', mode === 'test');
  $('mode-help').textContent = mode === 'github'
    ? 'Pairs are saved to your GitHub repository and appear on the public site about a minute later.'
    : 'Test mode: pairs are kept only in this browser on this device. The AR camera on this device can scan them; nobody else sees them.';
  if (mode === 'github') {
    const token = getToken();
    if (token && !state.gh) connectGitHub(token, true);
    else showGitHub(!!state.gh);
  } else {
    $('signin').hidden = true;
    $('add').hidden = false;
    $('saved').hidden = false;
    refresh();
  }
  updateSaveButton();
}

function showGitHub(connected) {
  $('signin').hidden = connected;
  $('add').hidden = !connected;
  $('saved').hidden = !connected;
  $('connected-as').textContent = connected ? `Connected to github.com/${state.gh.owner}/${state.gh.repo} (${state.gh.branch})` : 'Not connected to GitHub';
  if (!connected) {
    const r = detectRepo();
    if (!$('in-owner').value) $('in-owner').value = r.owner || '';
    if (!$('in-repo').value) $('in-repo').value = r.repo || '';
    if (!$('in-branch').value) $('in-branch').value = r.branch || 'main';
    $('pass-for-connect').hidden = !!state.pass;
  } else {
    refresh();
  }
}

/** Saves the admin lock (token encrypted with the admin login) to the repository and this device. */
async function saveLock(user, pass, payload, gh) {
  const lock = await makeLock(user, pass, payload);
  localStorage.setItem('ar-admin-lock', JSON.stringify(lock));
  if (gh) {
    await gh.commit('Update admin login', CONFIG.lockFile, {}, () => ({ data: lock, files: [] }));
  }
  return lock;
}

async function connectGitHub(token, silent = false) {
  const saved = JSON.parse(localStorage.getItem('ar-admin-repo') || '{}');
  const owner = silent ? (saved.owner || detectRepo().owner) : $('in-owner').value.trim();
  const repo = silent ? (saved.repo || detectRepo().repo) : $('in-repo').value.trim();
  const branch = silent ? (saved.branch || CONFIG.branch) : ($('in-branch').value.trim() || 'main');
  note('signin-error', '');
  if (!owner || !repo || !token) {
    if (!silent) note('signin-error', 'Fill in the user, repository and token.', 'bad');
    return showGitHub(false);
  }
  let pass = state.pass;
  if (!silent && !pass) {
    pass = $('in-pass-connect').value;
    if (!pass) return note('signin-error', 'Enter your admin password so the connection can be saved with it.', 'bad');
  }
  $('btn-signin').disabled = true;
  try {
    const gh = new GitHubRepo({ owner, repo, branch, token });
    await gh.check();
    await gh.api(`/git/ref/heads/${encodeURIComponent(branch)}`).catch(() => {
      throw new Error(`Branch "${branch}" was not found. Upload the site files to the repository first.`);
    });
    if (!silent) {
      const user = localStorage.getItem('ar-admin-user') || sessionStorage.getItem('ar-admin-user');
      // Make sure the password typed here is the admin password before saving the lock with it.
      const locks = await fetchLocks();
      let ok = false;
      for (const l of locks) { try { await openLock(l, user, pass); ok = true; break; } catch (_) {} }
      if (!ok) throw new Error('That admin password is not correct.');
      await saveLock(user, pass, { token, owner, repo, branch }, gh);
      state.pass = pass;
      store().setItem('ar-admin-token', token);
    }
    state.gh = gh;
    localStorage.setItem('ar-admin-repo', JSON.stringify({ owner, repo, branch }));
    $('in-token').value = '';
    showGitHub(true);
    if (!silent) toast(`Connected to ${owner}/${repo}. From now on your admin username and password are all you need, on any device.`, 'success', 8000);
  } catch (e) {
    if (silent) { localStorage.removeItem('ar-admin-token'); sessionStorage.removeItem('ar-admin-token'); }
    showGitHub(false);
    note('signin-error', e.status === 401 ? 'GitHub did not accept that token. Check it was copied fully and has not expired.'
      : e.status === 404 ? 'Repository not found, or the token is not allowed to see it.' : e.message, 'bad');
  } finally {
    $('btn-signin').disabled = false;
    updateSaveButton();
  }
}

$('btn-signin').onclick = () => connectGitHub($('in-token').value.trim());
$('tab-github').onclick = () => setMode('github');
$('tab-test').onclick = () => setMode('test');

// ------------------------------------------------------------------ change username / password
$('btn-change').onclick = async () => {
  const user = localStorage.getItem('ar-admin-user') || sessionStorage.getItem('ar-admin-user');
  const cur = $('in-cur-pass').value;
  const newUser = $('in-new-user').value.trim() || user;
  const p1 = $('in-new-pass').value, p2 = $('in-new-pass2').value;
  note('change-msg', '');
  if (p1.length < 10) return note('change-msg', 'Use at least 10 characters for the new password.', 'bad');
  if (p1 !== p2) return note('change-msg', 'The two new passwords do not match.', 'bad');
  if (p1.toLowerCase() === newUser.toLowerCase()) return note('change-msg', 'The password must not be the same as the username.', 'bad');
  $('btn-change').disabled = true;
  try {
    let payload = null;
    for (const l of await fetchLocks()) { try { const p = await openLock(l, user, cur); if (!payload || (p.token && !payload.token)) payload = p; } catch (_) {} }
    if (!payload) throw new Error('The current password is not correct.');
    const lock = await saveLock(newUser, p1, payload, state.gh);
    state.user = newUser; state.pass = p1;
    store().setItem('ar-admin-user', newUser);
    $('who').textContent = `Logged in as ${newUser}`;
    for (const id of ['in-cur-pass', 'in-new-pass', 'in-new-pass2', 'in-new-user']) $(id).value = '';
    if (state.gh) {
      note('change-msg', 'Changed. The new login works on every device in about a minute.', 'ok');
    } else {
      // Not connected to GitHub (e.g. local testing): hand over the file to put in the project folder.
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(lock, null, 2) + '\n'], { type: 'application/json' }));
      a.download = 'admin-lock.json';
      a.click();
      note('change-msg', 'Changed on this device. To make it permanent, put the downloaded admin-lock.json into the data/ folder of the project (replacing the old one).', 'ok');
    }
  } catch (err) {
    note('change-msg', err.message, 'bad');
  } finally {
    $('btn-change').disabled = false;
  }
};

// ------------------------------------------------------------------ choosing files
let trackerPromise = null;
function getTracker() {
  trackerPromise = trackerPromise || loadOpenCV().then((cv) => new ImageTracker(cv));
  return trackerPromise;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('This photo could not be opened. Try a JPG or PNG.'));
    img.src = src;
  });
}

function canvasToBlob(c, type, q) {
  return new Promise((resolve) => c.toBlob(resolve, type, q));
}

$('in-photo').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  state.photo = null;
  updateSaveButton();
  note('photo-note', 'Checking photo…');
  try {
    const url = URL.createObjectURL(file);
    const img = await loadImage(url);
    URL.revokeObjectURL(url);
    const s = Math.min(1, CONFIG.photoMaxDim / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * s);
    c.height = Math.round(img.naturalHeight * s);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const blob = await canvasToBlob(c, 'image/jpeg', 0.88);
    const t = document.createElement('canvas');
    const ts = 220 / Math.max(c.width, c.height);
    t.width = Math.round(c.width * ts); t.height = Math.round(c.height * ts);
    t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
    state.photo = { blob, thumb: t.toDataURL('image/jpeg', 0.7), width: c.width, height: c.height };
    $('photo-preview').src = URL.createObjectURL(blob);
    $('photo-preview').hidden = false;
    $('photo-empty').hidden = true;
    if (!$('in-title').value) $('in-title').value = file.name.replace(/\.[^.]+$/, '').slice(0, 80);
    note('photo-note', 'Checking how easy it is to recognise…');
    updateSaveButton();

    const tracker = await getTracker();
    const n = tracker.addTarget('check', c);
    tracker.removeTarget('check');
    state.photo.features = n;
    if (n >= 300) note('photo-note', `Excellent detail (${n} points). This photo will be recognised easily.`, 'ok');
    else if (n >= 120) note('photo-note', `Good detail (${n} points).`, 'ok');
    else note('photo-note', `Low detail (${n} points). Plain or blurry photos are hard to recognise; choose a busier picture if you can.`, 'warn');
  } catch (err) {
    note('photo-note', err.message, 'bad');
  }
};

$('in-video').onchange = (e) => {
  const file = e.target.files[0];
  state.video = null;
  updateSaveButton();
  if (!file) return;
  const mb = file.size / 1048576;
  if (mb > CONFIG.maxVideoMB) {
    note('video-note', `This video is ${mb.toFixed(0)} MB. The limit is ${CONFIG.maxVideoMB} MB (GitHub refuses files over 100 MB). Export it smaller, e.g. at 720p.`, 'bad');
    return;
  }
  const v = $('video-preview');
  v.src = URL.createObjectURL(file);
  v.hidden = false;
  $('video-empty').hidden = true;
  const warnings = [];
  if (/quicktime/.test(file.type) || /\.mov$/i.test(file.name)) {
    warnings.push('This is a .MOV file. iPhone .MOV videos are often HEVC, which many Android phones cannot play. MP4 (H.264) is safest.');
  }
  if (/webm/.test(file.type)) warnings.push('WEBM videos do not play on older iPhones. MP4 (H.264) is safest.');
  if (mb > 25) warnings.push(`${mb.toFixed(0)} MB is large: viewers download the whole video on mobile data. Around 10 MB (720p) starts much faster.`);
  v.onloadedmetadata = () => {
    note('video-note', [`${mb.toFixed(1)} MB · ${Math.round(v.duration)} s · ${v.videoWidth}×${v.videoHeight}`, ...warnings].join('\n'), warnings.length ? 'warn' : 'ok');
  };
  v.onerror = () => note('video-note', 'This browser cannot play this video, so phones probably cannot either. Convert it to MP4 (H.264).', 'bad');
  state.video = file;
  updateSaveButton();
};

function updateSaveButton() {
  const ready = state.photo && state.video && !state.busy && (state.mode === 'test' || state.gh);
  $('btn-save').disabled = !ready;
  $('btn-save').textContent = state.mode === 'github' ? 'Save and publish' : 'Save for testing on this device';
}

function progress(frac, text) {
  $('save-progress').hidden = frac == null;
  if (frac != null) $('save-bar').style.width = `${Math.round(frac * 100)}%`;
  if (text) $('save-stage').textContent = text;
}

function resetForm() {
  state.photo = null; state.video = null;
  $('in-title').value = '';
  $('in-photo').value = ''; $('in-video').value = '';
  $('photo-preview').hidden = true; $('photo-empty').hidden = false;
  $('video-preview').hidden = true; $('video-preview').removeAttribute('src'); $('video-empty').hidden = false;
  note('photo-note', ''); note('video-note', '');
  updateSaveButton();
}

function videoExt(file) {
  const m = /\.([a-z0-9]{2,4})$/i.exec(file.name);
  if (m) return m[1].toLowerCase();
  return { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' }[file.type] || 'mp4';
}

// ------------------------------------------------------------------ saving
$('btn-save').onclick = async () => {
  if (state.busy) return;
  state.busy = true;
  updateSaveButton();
  const title = $('in-title').value.trim() || 'Untitled';
  const id = newId();
  try {
    if (state.mode === 'test') {
      progress(0.5, 'Saving on this device…');
      await testStore.save({
        id, title, active: true, createdAt: Date.now(),
        width: state.photo.width, height: state.photo.height, thumb: state.photo.thumb,
        photo: state.photo.blob, video: state.video,
      });
      progress(1, 'Saved.');
      toast(`"${title}" saved for testing. Open the AR camera on this device to scan it.`, 'success', 6000);
    } else {
      const gh = state.gh;
      const dir = `${CONFIG.mediaDir}/${id}`;
      const photoPath = `${dir}/photo.jpg`;
      const videoPath = `${dir}/video.${videoExt(state.video)}`;
      progress(0.02, 'Preparing photo…');
      const photoSha = await gh.createBlob(await b64FromBlob(state.photo.blob));
      progress(0.06, 'Preparing video…');
      const videoB64 = await b64FromBlob(state.video);
      const videoSha = await gh.createBlob(videoB64, (f) =>
        progress(0.08 + f * 0.82, `Uploading video… ${Math.round(f * 100)}%`));
      progress(0.92, 'Publishing…');
      await gh.commit(`Add AR pair: ${title}`, CONFIG.dataFile, EMPTY, (cur) => ({
        data: {
          ...cur,
          targets: [...(cur.targets || []), {
            id, title, active: true, createdAt: Date.now(),
            image: photoPath, video: videoPath,
            width: state.photo.width, height: state.photo.height, thumb: state.photo.thumb,
          }],
        },
        files: [{ path: photoPath, sha: photoSha }, { path: videoPath, sha: videoSha }],
      }));
      progress(1, 'Saved to GitHub. The public site updates in about a minute.');
      toast(`"${title}" saved to GitHub.`, 'success', 6000);
      watchPublish(id, title);
    }
    resetForm();
    refresh();
  } catch (e) {
    console.error(e);
    progress(0, `Not saved: ${e.message}`);
    toast(`Not saved: ${e.message}`, 'error', 9000);
  } finally {
    state.busy = false;
    updateSaveButton();
  }
};

// Polls the live website until the new pair shows up (only when this page runs on GitHub Pages).
async function watchPublish(id, title) {
  if (!onPages) return;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 10000));
    try {
      const res = await fetch(`${CONFIG.dataFile}?t=${Date.now()}`, { cache: 'no-store' });
      const json = await res.json();
      if ((json.targets || []).some((t) => t.id === id)) {
        toast(`"${title}" is now live in the AR camera.`, 'success', 7000);
        refresh();
        return;
      }
    } catch (_) { /* keep waiting */ }
  }
}

// ------------------------------------------------------------------ list
async function refresh() {
  const box = $('items');
  if (state.mode === 'test') {
    $('saved-title').textContent = 'Test pairs on this device';
    $('saved-help').textContent = 'Only this browser can see these. They are not published.';
    const items = (await testStore.list()).sort((a, b) => b.createdAt - a.createdAt);
    state.items = items;
    box.innerHTML = items.length ? items.map((t) => itemHtml(t, false)).join('') : '<p class="muted small">Nothing saved for testing yet.</p>';
    return;
  }
  if (!state.gh) return;
  $('saved-title').textContent = 'Published pairs';
  $('saved-help').textContent = 'Hidden pairs stay in the repository but the AR camera ignores them.';
  box.innerHTML = '<p class="muted small">Loading…</p>';
  try {
    const data = await state.gh.readJson(CONFIG.dataFile, EMPTY);
    const items = [...(data.targets || [])].sort((a, b) => b.createdAt - a.createdAt);
    state.items = items;
    let live = new Set();
    if (onPages) {
      try {
        const res = await fetch(`${CONFIG.dataFile}?t=${Date.now()}`, { cache: 'no-store' });
        live = new Set(((await res.json()).targets || []).map((t) => t.id));
      } catch (_) {}
    }
    box.innerHTML = items.length
      ? items.map((t) => itemHtml(t, true, onPages && !live.has(t.id))).join('')
      : '<p class="muted small">Nothing published yet.</p>';
  } catch (e) {
    box.innerHTML = `<p class="note bad">${esc(e.message)}</p>`;
  }
}

function itemHtml(t, published, pending) {
  const status = published
    ? (pending ? '<span class="tag">publishing…</span>' : t.active === false ? '<span class="tag">hidden</span>' : '<span class="small" style="color:var(--ok)">live</span>')
    : '<span class="tag">test</span>';
  return `<div class="item" data-id="${esc(t.id)}">
    <img src="${esc(t.thumb || '')}" alt="">
    <div class="grow"><div class="title">${esc(t.title)}</div>
      <div class="small muted">${new Date(t.createdAt).toLocaleDateString()} · ${status}</div></div>
    <div class="actions">
      ${published ? `<button class="btn-small" data-act="toggle">${t.active === false ? 'Show' : 'Hide'}</button>` : ''}
      <button class="btn-small btn-danger" data-act="delete">Delete</button>
    </div></div>`;
}

$('items').onclick = async (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn || state.busy) return;
  const id = btn.closest('.item').dataset.id;
  const item = state.items.find((t) => t.id === id);
  if (!item) return;
  const act = btn.dataset.act;
  if (act === 'delete' && !confirm(`Delete "${item.title}"? This removes the photo and video.`)) return;
  state.busy = true;
  btn.disabled = true;
  try {
    if (state.mode === 'test') {
      await testStore.remove(id);
    } else if (act === 'delete') {
      const files = await state.gh.listFolder(`${CONFIG.mediaDir}/${id}`);
      await state.gh.commit(`Delete AR pair: ${item.title}`, CONFIG.dataFile, EMPTY, (cur) => ({
        data: { ...cur, targets: (cur.targets || []).filter((t) => t.id !== id) },
        files: files.map((path) => ({ path, remove: true })),
      }));
    } else {
      await state.gh.commit(`${item.active === false ? 'Show' : 'Hide'} AR pair: ${item.title}`, CONFIG.dataFile, EMPTY, (cur) => ({
        data: { ...cur, targets: (cur.targets || []).map((t) => (t.id === id ? { ...t, active: t.active === false } : t)) },
        files: [],
      }));
    }
    toast(state.mode === 'test' ? 'Done.' : 'Done. The public site updates in about a minute.', 'success');
  } catch (err) {
    toast(err.message, 'error', 8000);
  } finally {
    state.busy = false;
    refresh();
  }
};
$('btn-refresh').onclick = refresh;

// ------------------------------------------------------------------ start
if (localStorage.getItem('ar-admin-user') || sessionStorage.getItem('ar-admin-user')) enterApp();
else { $('gate').hidden = false; $('in-user').focus(); }
