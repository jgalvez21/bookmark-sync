// Pure merge logic (no chrome.* calls) so it can be unit tested in Node.
//
// Bookmarks: every node gets a stable random "guid" shared by all machines.
// Items: { guid, parent, title, url|null, index, mtime, deleted? }
// We do a 3-way merge per item: base (state after this machine's last sync),
// local (now), remote (what's on GitHub). If only one side changed, take it;
// if both changed, the newer mtime wins. Deletions are kept as tombstones.

export const ROOT_BY_ID = { '1': 'toolbar', '2': 'other', '3': 'mobile' };
export const ROOT_BY_TYPE = { 'bookmarks-bar': 'toolbar', other: 'other', mobile: 'mobile' };
export const ROOT_GUIDS = new Set(['toolbar', 'other', 'mobile']);
const TOMBSTONE_TTL = 90 * 24 * 3600 * 1000;

export function sameContent(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  if (!!a.deleted !== !!b.deleted) return false;
  if (a.deleted) return true;
  return a.parent === b.parent && a.title === b.title && (a.url || null) === (b.url || null) && a.index === b.index;
}

// Give each current local item an mtime: keep the base mtime if unchanged, else now.
// Anything in base that disappeared locally becomes a tombstone.
export function stampLocal(base, current, now) {
  const out = {};
  for (const [g, c] of Object.entries(current)) {
    const b = base[g];
    out[g] = sameContent(b, c) ? { ...c, mtime: b.mtime } : { ...c, mtime: now };
  }
  for (const [g, b] of Object.entries(base)) {
    if (out[g]) continue;
    out[g] = b.deleted ? b : { guid: g, deleted: true, mtime: now };
  }
  return out;
}

// opts.dedupe: remove duplicate addresses; opts.removed is set to how many were removed.
export function mergeBookmarks(base, local, remote, now, opts = {}) {
  const out = {};
  for (const g of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    const b = base[g], l = local[g], r = remote[g];
    let pick;
    if (!l) pick = r;
    else if (!r) pick = l;
    else {
      const lc = !sameContent(l, b), rc = !sameContent(r, b);
      if (lc && !rc) pick = l;
      else if (rc && !lc) pick = r;
      else if (!lc && !rc) pick = l;
      else pick = l.mtime > r.mtime ? l : r; // tie -> remote, so all machines converge
    }
    out[g] = { ...pick };
  }
  repairTree(out);
  opts.removed = opts.dedupe ? removeDuplicates(out, now) : 0;
  normalizeIndexes(out);
  for (const [g, it] of Object.entries(out)) if (it.deleted && now - it.mtime > TOMBSTONE_TTL) delete out[g];
  return out;
}

export function normalizeUrl(url) {
  try { return new URL(url).href.replace(/\/+$/, ''); } catch { return String(url).trim(); }
}

// Same address bookmarked more than once: keep the copy you'd see first
// (Bookmarks bar before Other before Mobile, top to bottom, outer folders
// before inner ones), delete the rest. Every PC computes this on the same
// merged data, so they all keep the same copy, and the deletions sync like
// any other delete.
export function removeDuplicates(items, now) {
  const kids = new Map();
  for (const it of Object.values(items)) {
    if (it.deleted) continue;
    if (!kids.has(it.parent)) kids.set(it.parent, []);
    kids.get(it.parent).push(it);
  }
  for (const list of kids.values()) list.sort((a, b) => a.index - b.index || (a.guid < b.guid ? -1 : 1));
  const order = [];
  let level = ['toolbar', 'other', 'mobile'];
  while (level.length) { // breadth-first: shallower copies come first
    const next = [];
    for (const g of level) for (const k of kids.get(g) || []) { order.push(k); if (!k.url) next.push(k.guid); }
    level = next;
  }
  const seen = new Set();
  let removed = 0;
  for (const it of order) {
    if (!it.url) continue;
    const key = normalizeUrl(it.url);
    if (!seen.has(key)) { seen.add(key); continue; }
    items[it.guid] = { guid: it.guid, deleted: true, mtime: now };
    removed++;
  }
  return removed;
}

const isFolder = (items, g) => ROOT_GUIDS.has(g) || (items[g] && !items[g].deleted && !items[g].url);

// Orphans (parent deleted on another machine) and cycles (two machines moved
// folders into each other) get moved to "Other bookmarks" instead of lost.
function repairTree(items) {
  for (const it of Object.values(items)) {
    if (it.deleted) continue;
    if (!isFolder(items, it.parent)) { it.parent = 'other'; it.index = Number.MAX_SAFE_INTEGER; }
  }
  for (const it of Object.values(items)) {
    if (it.deleted) continue;
    const seen = new Set([it.guid]);
    let p = it.parent;
    while (!ROOT_GUIDS.has(p)) {
      if (seen.has(p)) { it.parent = 'other'; it.index = Number.MAX_SAFE_INTEGER; break; }
      seen.add(p);
      p = items[p].parent;
    }
  }
}

function normalizeIndexes(items) {
  const byParent = new Map();
  for (const it of Object.values(items)) {
    if (it.deleted) continue;
    if (!byParent.has(it.parent)) byParent.set(it.parent, []);
    byParent.get(it.parent).push(it);
  }
  for (const kids of byParent.values()) {
    kids.sort((a, b) => a.index - b.index || (a.guid < b.guid ? -1 : 1));
    kids.forEach((k, i) => { k.index = i; });
  }
}

// First sync on a machine that already has bookmarks: match local nodes to
// identical remote ones (same parent, title, url) so we don't duplicate them.
// Returns { localGuid: remoteGuid }.
export function matchToRemote(current, remote) {
  const key = (parent, it) => `${parent}\u0000${it.title}\u0000${it.url || ''}`;
  const pool = new Map();
  for (const r of Object.values(remote)) {
    if (r.deleted) continue;
    const k = key(r.parent, r);
    if (!pool.has(k)) pool.set(k, []);
    pool.get(k).push(r.guid);
  }
  for (const list of pool.values()) list.sort((a, b) => remote[a].index - remote[b].index);
  const depth = (g) => { let d = 0, p = current[g].parent; while (!ROOT_GUIDS.has(p) && current[p]) { d++; p = current[p].parent; } return d; };
  const order = Object.keys(current).sort((a, b) => depth(a) - depth(b) || current[a].index - current[b].index);
  const rename = {};
  for (const g of order) {
    const it = current[g];
    const list = pool.get(key(rename[it.parent] || it.parent, it));
    if (list && list.length) rename[g] = list.shift();
  }
  return rename;
}

export function applyRename(items, rename) {
  const out = {};
  for (const [g, it] of Object.entries(items)) {
    const ng = rename[g] || g;
    out[ng] = { ...it, guid: ng, parent: rename[it.parent] || it.parent };
  }
  return out;
}

export function itemsEqual(a, b) {
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!b[k] || !sameContent(a[k], b[k]) || a[k].mtime !== b[k].mtime) return false;
  return true;
}
