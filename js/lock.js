// Admin login lock.
// The admin username + password are never stored. They are turned into an encryption key
// (PBKDF2-SHA256, many rounds) that decrypts data/admin-lock.json. That file holds the
// GitHub token (once connected), encrypted with AES-GCM. Wrong username or password = cannot
// decrypt = no access to the token. A stronger password makes the lock much harder to break.

const ITER = 310000;
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(username, password, salt, iter) {
  const material = await crypto.subtle.importKey(
    'raw', enc.encode(`${username.trim().toLowerCase()}\n${password}`), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** Encrypts `payload` (object) with the username + password. Returns the lock file object. */
export async function makeLock(username, password, payload) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(username, password, salt, ITER);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(payload)));
  return { version: 1, kdf: 'PBKDF2-SHA256', iterations: ITER, salt: b64(salt), iv: b64(iv), data: b64(data), updatedAt: Date.now() };
}

/** Decrypts a lock file. Throws Error('wrong-login') if the username or password is wrong. */
export async function openLock(lock, username, password) {
  try {
    const key = await deriveKey(username, password, unb64(lock.salt), lock.iterations || ITER);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(lock.iv) }, key, unb64(lock.data));
    return JSON.parse(dec.decode(plain));
  } catch (_) {
    throw new Error('wrong-login');
  }
}
