// End-to-end encryption helpers (WebCrypto only, no dependencies).
// One sync passphrase -> PBKDF2 (600k, SHA-256) -> master bits -> HKDF into
// separate AES-256-GCM keys: one for bookmarks, one for the setup code.
// (A third, "vault", key is derived but unused; kept so existing sync files stay compatible.)

const enc = new TextEncoder();
const dec = new TextDecoder();
export const PBKDF2_ITERATIONS = 600000;

export function toB64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromB64(b64) {
  const s = atob(b64);
  const u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return u8;
}
export function randomB64(n) {
  return toB64(crypto.getRandomValues(new Uint8Array(n)));
}

// Returns { bookmarks, vault, setup }: raw AES keys (base64). setup encrypts the setup code for other PCs.
export async function deriveKeys(passphrase, saltB64, iterations = PBKDF2_ITERATIONS) {
  const pw = await crypto.subtle.importKey('raw', enc.encode(passphrase.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const master = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: fromB64(saltB64), iterations, hash: 'SHA-256' }, pw, 256);
  const hk = await crypto.subtle.importKey('raw', master, 'HKDF', false, ['deriveBits']);
  const sub = async (info) => toB64(new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode(info) }, hk, 256)));
  return { bookmarks: await sub('helium-sync/bookmarks/v1'), vault: await sub('helium-sync/vault/v1'), setup: await sub('helium-sync/setup/v1') };
}

async function importAes(rawB64) {
  return crypto.subtle.importKey('raw', fromB64(rawB64), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

// aad binds a ciphertext to its purpose so a ciphertext made for one purpose can't be passed off as another.
export async function seal(rawKeyB64, plaintext, aad) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await importAes(rawKeyB64);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, key, enc.encode(plaintext));
  return { iv: toB64(iv), ct: toB64(new Uint8Array(ct)) };
}

export async function open(rawKeyB64, box, aad) {
  const key = await importAes(rawKeyB64);
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(box.iv), additionalData: enc.encode(aad) }, key, fromB64(box.ct));
    return dec.decode(pt);
  } catch {
    throw new Error('Could not decrypt: wrong passphrase or damaged data');
  }
}
