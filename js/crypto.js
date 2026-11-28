// Passphrase-based encryption of the GitHub token (PBKDF2-SHA256 -> AES-GCM-256).

const enc = new TextEncoder();
const dec = new TextDecoder();
const ITERATIONS = 310000;

const toB64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function deriveKey(passphrase, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptSecret(secret, passphrase) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt, ITERATIONS);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(secret));
  return { v: 1, iterations: ITERATIONS, salt: toB64(salt), iv: toB64(iv), ct: toB64(ct) };
}

export async function decryptSecret(blob, passphrase) {
  const key = await deriveKey(passphrase, fromB64(blob.salt), blob.iterations);
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(blob.iv) }, key, fromB64(blob.ct));
    return dec.decode(pt);
  } catch {
    throw new Error('Wrong passphrase');
  }
}

// ---------- "Add a device" invites ----------
// The invite (repo + token + expiry) is encrypted with a random one-time code and
// packed into a URL-safe string: salt(16) | iv(12) | AES-GCM ciphertext.

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I look-alikes
const CODE_LEN = 12; // 32^12 = 60 bits

const toB64url = bytes => toB64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = s => fromB64(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));

/** Random code like "K7QM4XPA9TRD" (display it with formatCode). */
export function randomCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LEN));
  return [...bytes].map(b => CODE_ALPHABET[b % CODE_ALPHABET.length]).join(''); // 256 % 32 == 0: unbiased
}

export const formatCode = code => code.match(/.{1,4}/g).join('-');

/** Accepts what people type: any case, with or without dashes/spaces. */
export const normalizeCode = s => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

export async function encryptInvite(payload, code) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(normalizeCode(code), salt, ITERATIONS);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(payload))));
  const out = new Uint8Array(salt.length + iv.length + ct.length);
  out.set(salt, 0); out.set(iv, 16); out.set(ct, 28);
  return toB64url(out);
}

/** Throws 'Wrong code', 'This link is damaged…' or 'This link has expired…'. */
export async function decryptInvite(data, code) {
  let bytes;
  try { bytes = fromB64url(data); } catch { bytes = null; }
  if (!bytes || bytes.length < 28 + 16) throw new Error('This link is damaged. Copy it again from your other device.');
  const key = await deriveKey(normalizeCode(code), bytes.slice(0, 16), ITERATIONS);
  let payload;
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(16, 28) }, key, bytes.slice(28));
    payload = JSON.parse(dec.decode(pt));
  } catch {
    throw new Error('Wrong code. Check it and try again.');
  }
  if (!(payload.expires > Date.now())) throw new Error('This link has expired. Make a new one on your other device (Add a device → New code).');
  return payload;
}
