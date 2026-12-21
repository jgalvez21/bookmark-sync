// Bridge between the browser's bookmark tree (chrome.bookmarks) and sync items.
import { ROOT_BY_ID, ROOT_BY_TYPE, ROOT_GUIDS } from './merge.js';

const newGuid = () => crypto.randomUUID();

async function rootIds() {
  const [root] = await chrome.bookmarks.getTree();
  const map = {}; // guid -> local id
  for (const top of root.children || []) {
    if (top.syncing) continue; // skip Google-account folders if a build ever has them
    const g = ROOT_BY_TYPE[top.folderType] || ROOT_BY_ID[top.id];
    if (g && !map[g]) map[g] = { id: top.id, node: top };
  }
  return map;
}

// idmap: { localId: guid } (mutated: new nodes get fresh guids, gone nodes are dropped)
export async function readLocal(idmap) {
  const roots = await rootIds();
  const items = {};
  const present = new Set();
  const walk = (node, parentGuid) => {
    (node.children || []).forEach((ch, i) => {
      present.add(ch.id);
      const g = idmap[ch.id] || (idmap[ch.id] = newGuid());
      items[g] = { guid: g, parent: parentGuid, title: ch.title || '', url: ch.url || null, index: i };
      if (!ch.url) walk(ch, g);
    });
  };
  for (const [g, { node }] of Object.entries(roots)) walk(node, g);
  for (const id of Object.keys(idmap)) if (!present.has(id)) delete idmap[id];
  return items;
}

function depthOf(items, g) {
  let d = 0, p = items[g].parent;
  while (!ROOT_GUIDS.has(p) && items[p]) { d++; p = items[p].parent; }
  return d;
}

// Make the local tree look exactly like `merged`.
export async function applyMerged(merged, idmap) {
  const roots = await rootIds();
  const g2id = {};
  for (const [id, g] of Object.entries(idmap)) g2id[g] = id;
  for (const [g, { id }] of Object.entries(roots)) g2id[g] = id;

  // 1. deletions
  for (const it of Object.values(merged)) {
    if (!it.deleted || !g2id[it.guid] || ROOT_GUIDS.has(it.guid)) continue;
    try { await chrome.bookmarks.removeTree(g2id[it.guid]); }
    catch { try { await chrome.bookmarks.remove(g2id[it.guid]); } catch { /* already gone */ } }
  }
  await readLocal(idmap); // prune ids removed above (incl. children of removed folders)
  for (const k of Object.keys(g2id)) delete g2id[k];
  for (const [id, g] of Object.entries(idmap)) g2id[g] = id;
  for (const [g, { id }] of Object.entries(roots)) g2id[g] = id;

  // 2. creates, renames and re-parenting, parents before children
  const alive = Object.values(merged).filter((it) => !it.deleted)
    .sort((a, b) => depthOf(merged, a.guid) - depthOf(merged, b.guid) || a.index - b.index);
  const nodes = new Map();
  if (alive.length) {
    const ids = alive.map((it) => g2id[it.guid]).filter(Boolean);
    if (ids.length) for (const n of await chrome.bookmarks.get(ids)) nodes.set(n.id, n);
  }
  for (const it of alive) {
    const parentId = g2id[it.parent];
    if (!parentId) continue;
    const id = g2id[it.guid];
    if (!id) {
      const created = await chrome.bookmarks.create({ parentId, title: it.title, ...(it.url ? { url: it.url } : {}) }); // position fixed in step 3
      idmap[created.id] = it.guid;
      g2id[it.guid] = created.id;
      continue;
    }
    const n = nodes.get(id);
    if (!n) continue;
    if ((n.title || '') !== it.title || (it.url && n.url !== it.url)) {
      await chrome.bookmarks.update(id, it.url ? { title: it.title, url: it.url } : { title: it.title });
    }
    if (n.parentId !== parentId) await chrome.bookmarks.move(id, { parentId });
  }

  // 3. ordering inside each folder
  const byParent = new Map();
  for (const it of alive) {
    if (!byParent.has(it.parent)) byParent.set(it.parent, []);
    byParent.get(it.parent).push(it);
  }
  for (const g of ROOT_GUIDS) if (!byParent.has(g)) byParent.set(g, []);
  for (const [pg, kids] of byParent) {
    const parentId = g2id[pg];
    if (!parentId) continue;
    const want = kids.sort((a, b) => a.index - b.index).map((k) => g2id[k.guid]).filter(Boolean);
    const cur = (await chrome.bookmarks.getChildren(parentId)).map((c) => c.id);
    for (let i = 0; i < want.length; i++) {
      if (cur[i] === want[i]) continue;
      await chrome.bookmarks.move(want[i], { parentId, index: i }); // only ever moves an item *up*, so no off-by-one quirk
      cur.splice(cur.indexOf(want[i]), 1);
      cur.splice(i, 0, want[i]);
    }
  }
}
