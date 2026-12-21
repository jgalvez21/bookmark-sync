// Run: node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { stampLocal, mergeBookmarks, matchToRemote, applyRename, itemsEqual, removeDuplicates } from '../src/merge.js';
import { deriveKeys, seal, open, randomB64 } from '../src/crypto.js';

const bm = (guid, parent, title, index, url = `https://${title}.test/`) => ({ guid, parent, title, url, index });
const folder = (guid, parent, title, index) => ({ guid, parent, title, url: null, index });
const strip = (items) => Object.fromEntries(Object.entries(items).filter(([, v]) => !v.deleted).map(([k, v]) => [k, { parent: v.parent, title: v.title, url: v.url, index: v.index }]));

// A tiny simulated machine: its "browser" tree, plus base state after its last sync.
function machine(tree) { return { tree, base: null }; }
function syncMachine(m, remote, now) {
  let current = m.tree, base = m.base;
  if (!base) { const rn = matchToRemote(current, remote); current = applyRename(current, rn); base = {}; for (const g of Object.values(rn)) base[g] = remote[g]; }
  const merged = mergeBookmarks(base, stampLocal(base, current, now), remote, now);
  m.base = merged; m.tree = strip(merged);
  for (const [g, v] of Object.entries(m.tree)) m.tree[g] = { guid: g, ...v };
  return merged;
}

test('three machines converge, no duplicates on first sync', () => {
  const A = machine({ a: bm('a', 'toolbar', 'alpha', 0), f: folder('f', 'toolbar', 'Work', 1), z: bm('z', 'f', 'zed', 0) });
  const B = machine({ b1: bm('b1', 'toolbar', 'alpha', 0), b2: bm('b2', 'other', 'beta', 0) }); // alpha duplicated on purpose
  const C = machine({});
  let remote = {};
  remote = syncMachine(A, remote, 1000);
  remote = syncMachine(B, remote, 2000);
  remote = syncMachine(C, remote, 3000);
  remote = syncMachine(A, remote, 4000);
  for (const m of [A, B, C]) {
    const titles = Object.values(m.tree).map((i) => i.title).sort();
    assert.deepEqual(titles, ['Work', 'alpha', 'beta', 'zed']);
  }
  assert.deepEqual(strip(A.base), strip(B.base));
});

test('delete on one machine propagates; concurrent edit and delete -> newer wins', () => {
  const A = machine({ x: bm('x', 'toolbar', 'x', 0), y: bm('y', 'toolbar', 'y', 1) });
  const B = machine({});
  let remote = syncMachine(A, {}, 1);
  remote = syncMachine(B, remote, 2);
  delete B.tree.y;                               // B deletes y
  remote = syncMachine(B, remote, 10);
  remote = syncMachine(A, remote, 11);
  assert.ok(!Object.values(A.tree).some((i) => i.title === 'y'));
  // A renames x at t=20, B deletes x at t=30 -> delete wins (newer)
  A.tree.x = { ...A.tree.x, title: 'x2' };
  const fromA = syncMachine(A, remote, 20);
  delete B.tree.x;
  remote = syncMachine(B, fromA, 30);
  assert.ok(remote.x.deleted);
});

test('bookmark added into a folder another machine deleted is kept in Other bookmarks', () => {
  const A = machine({ f: folder('f', 'toolbar', 'F', 0) });
  const B = machine({});
  let remote = syncMachine(A, {}, 1);
  remote = syncMachine(B, remote, 2);
  delete A.tree.f; remote = syncMachine(A, remote, 3);
  B.tree.n = bm('n', 'f', 'new', 0);
  remote = syncMachine(B, remote, 4);
  assert.equal(remote.n.parent, 'other');
  assert.ok(!remote.n.deleted && remote.f.deleted);
});

test('folders moved into each other on two machines do not form a cycle', () => {
  const A = machine({ p: folder('p', 'toolbar', 'P', 0), q: folder('q', 'toolbar', 'Q', 1) });
  const B = machine({});
  let remote = syncMachine(A, {}, 1);
  remote = syncMachine(B, remote, 2);
  A.tree.p = { ...A.tree.p, parent: 'q', index: 0 };
  B.tree.q = { ...B.tree.q, parent: 'p', index: 0 };
  const ra = syncMachine(A, remote, 5);
  const rb = syncMachine(B, ra, 6);
  const parentsOK = (it) => { const seen = new Set(); let g = it.guid; while (!['toolbar', 'other', 'mobile'].includes(g)) { if (seen.has(g)) return false; seen.add(g); g = rb[g].parent; } return true; };
  assert.ok(parentsOK(rb.p) && parentsOK(rb.q));
});

test('unchanged sync produces identical items (so nothing is pushed)', () => {
  const A = machine({ x: bm('x', 'toolbar', 'x', 0) });
  const r1 = syncMachine(A, {}, 1);
  const r2 = syncMachine(A, r1, 99);
  assert.ok(itemsEqual(r1, r2));
});

test('crypto: same passphrase+salt gives same keys, wrong passphrase fails, keys differ per purpose', async () => {
  const salt = randomB64(16);
  const k1 = await deriveKeys('correct horse battery staple', salt, 1000);
  const k2 = await deriveKeys('correct horse battery staple', salt, 1000);
  const bad = await deriveKeys('wrong', salt, 1000);
  assert.equal(k1.vault, k2.vault);
  assert.notEqual(k1.vault, k1.bookmarks);
  const box = await seal(k1.vault, 'secret', 'v');
  assert.equal(await open(k2.vault, box, 'v'), 'secret');
  await assert.rejects(open(bad.vault, box, 'v'), /wrong passphrase/);
  await assert.rejects(open(k1.vault, box, 'bookmarks'), /wrong passphrase/); // purpose binding
  await assert.rejects(open(k1.bookmarks, box, 'v'));
});

test('duplicates: keeps the first copy you would see, others become deletions', () => {
  const items = {
    o: bm('o', 'other', 'x', 0, 'https://dup.test/'),
    f: folder('f', 'toolbar', 'F', 0),
    deep: bm('deep', 'f', 'x', 0, 'https://DUP.test'),     // same address, different case / no slash
    top: bm('top', 'toolbar', 'x', 1, 'https://dup.test/'),
    u: bm('u', 'toolbar', 'u', 2, 'https://dup.test/?q=1'), // different address: kept
  };
  assert.equal(removeDuplicates(items, 50), 2);
  assert.ok(!items.top.deleted && !items.u.deleted && items.deep.deleted && items.o.deleted);
});

test('duplicates created on different PCs are cleaned up and every PC keeps the same copy', () => {
  const sync = (m, remote, now) => { const opts = { dedupe: true }; const merged = mergeBookmarks(m.base || {}, stampLocal(m.base || {}, m.tree, now), remote, now, opts); m.base = merged; m.tree = Object.fromEntries(Object.entries(merged).filter(([, v]) => !v.deleted)); return merged; };
  const A = { tree: { a: bm('a', 'toolbar', 'news', 0, 'https://news.test/') } }, B = { tree: {} }, C = { tree: {} };
  let r = sync(A, {}, 1); r = sync(B, r, 2); r = sync(C, r, 3);
  B.tree.b = bm('b', 'other', 'news again', 0, 'https://news.test/');
  C.tree.c = bm('c', 'other', 'news 3', 1, 'https://news.test');
  r = sync(B, r, 10); r = sync(C, r, 11); r = sync(A, r, 12); r = sync(B, r, 13);
  for (const m of [A, B, C]) assert.deepEqual(Object.keys(m.tree), ['a']);
});
