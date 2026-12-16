// Loading saved photo + video pairs.
//  - Published pairs live in data/targets.json plus media/<id>/... in the GitHub repository.
//  - Test pairs (admin "Test mode") live only in this browser, in IndexedDB.
import { CONFIG } from './config.js';

export async function loadPublishedTargets() {
  try {
    const res = await fetch(`${CONFIG.dataFile}?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return [];
    const json = await res.json();
    return (json.targets || []).map((t) => ({ ...t, source: 'published' }));
  } catch (e) {
    console.warn('Could not read', CONFIG.dataFile, e);
    return [];
  }
}

// ------------------------------------------------------------------ IndexedDB test store
const DB_NAME = 'ar-camera-test';
const STORE = 'targets';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx(mode, fn) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined);
    t.onerror = () => reject(t.error);
  }));
}

export const testStore = {
  save: (item) => tx('readwrite', (s) => s.put(item)),
  remove: (id) => tx('readwrite', (s) => s.delete(id)),
  list: () => tx('readonly', (s) => s.getAll()).then((a) => a || []),
};

/** Test pairs with object URLs for their photo and video, ready for the viewer. */
export async function loadTestTargets() {
  try {
    const items = await testStore.list();
    return items.map((t) => ({
      id: t.id, title: t.title, active: t.active !== false,
      width: t.width, height: t.height, createdAt: t.createdAt, thumb: t.thumb,
      image: URL.createObjectURL(t.photo),
      video: URL.createObjectURL(t.video),
      source: 'test',
    }));
  } catch (e) {
    return [];
  }
}

export function newId() {
  const d = new Date();
  const stamp = d.toISOString().slice(0, 10).replace(/-/g, '');
  return `${stamp}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Safe text for innerHTML. */
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
