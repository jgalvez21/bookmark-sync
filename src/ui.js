export async function api(cmd, args = {}) {
  const r = await chrome.runtime.sendMessage({ cmd, ...args });
  if (!r) throw new Error('No response from background');
  if (!r.ok) throw new Error(r.error);
  return r.result;
}
export const $ = (s) => document.querySelector(s);
export function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (k === 'class') n.className = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n[k] = v; }
  for (const k of kids) n.append(k);
  return n;
}
export function ago(ts) {
  if (!ts) return 'never';
  const s = Math.round((Date.now() - ts) / 1000);
  return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : new Date(ts).toLocaleString();
}
