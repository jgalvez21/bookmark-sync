// Service worker: runs bookmark syncs through your private GitHub repo.
import { deriveKeys, seal, open, randomB64 } from './crypto.js';
import { stampLocal, mergeBookmarks, matchToRemote, applyRename, itemsEqual } from './merge.js';
import { readLocal, applyMerged } from './bookmarks.js';
import { GitHubStore, Conflict } from './github.js';

// These labels are part of the encryption format; changing them makes existing sync files unreadable.
const AAD_BM = 'helium-sync:bookmarks', AAD_SETUP = 'helium-sync:setup';
const DEFAULTS = { owner: '', repo: '', token: '', path: 'bookmark-sync.json', branch: '', device: '', intervalMin: 5, dedupe: true };
const local = chrome.storage.local;

async function getConfig() { return { ...DEFAULTS, ...((await local.get('config')).config || {}) }; }
async function getKeys() { return (await local.get('keys')).keys || {}; }
async function setStatus(patch) {
  const { status = {} } = await local.get('status');
  await local.set({ status: { ...status, ...patch } });
}
function parseDoc(text) {
  const doc = JSON.parse(text);
  if (doc.format !== 1 || !doc.salt) throw new Error('Sync file has an unknown format');
  return doc;
}

// Enter the passphrase once per PC. The derived keys (never the passphrase) are kept on this PC.
async function connect(passphrase) {
  if (!passphrase) throw new Error('Enter your sync passphrase');
  const config = await getConfig();
  const remote = await new GitHubStore(config).read();
  const doc = remote ? parseDoc(remote.text) : null;
  if (doc && config.salt && doc.salt !== config.salt) {
    throw new Error('The sync file was created with a different passphrase setup. Use "Reset this PC" in Settings to re-link.');
  }
  const salt = doc?.salt || config.salt || randomB64(16);
  const keys = await deriveKeys(passphrase, salt, doc?.iterations);
  if (doc?.bookmarks) await open(keys.bookmarks, doc.bookmarks, AAD_BM); // throws on wrong passphrase
  const device = config.device || `${navigator.userAgentData?.platform || 'PC'}-${randomB64(3).replace(/[^a-z0-9]/gi, '').slice(0, 4)}`;
  await local.set({ config: { ...config, salt, device }, keys: { bookmarks: keys.bookmarks, setup: keys.setup } });
  await setupAlarms();
  return sync('connect');
}

// ---------- sync ----------
let running = null;
function sync(reason) {
  if (!running) running = doSyncWithRetry(reason).finally(() => { running = null; });
  return running;
}

async function doSyncWithRetry(reason) {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await doSync(reason);
      await setStatus({ ok: true, error: '', lastSync: Date.now(), ...r });
      return { ok: true, ...r };
    } catch (e) {
      if (e instanceof Conflict && attempt < 3) continue;
      console.error('sync failed', e);
      await setStatus({ ok: false, error: String(e.message || e), lastTry: Date.now() });
      return { ok: false, error: String(e.message || e) };
    }
  }
}

async function doSync() {
  const config = await getConfig();
  const keys = await getKeys();
  if (!config.owner || !config.repo || !config.token) throw new Error('Not set up yet. Open Settings.');
  if (!keys.bookmarks) throw new Error('Enter your sync passphrase to start syncing.');
  const store = new GitHubStore(config);
  const now = Date.now();

  const remote = await store.read();
  const doc = remote ? parseDoc(remote.text) : null;
  if (doc && doc.salt !== config.salt) throw new Error('Sync file passphrase setup changed. Reset this PC in Settings.');
  const remoteBm = doc?.bookmarks ? JSON.parse(await open(keys.bookmarks, doc.bookmarks, AAD_BM)) : {};

  const st = await local.get(['bmBase', 'idmap']);
  const idmap = st.idmap || {};
  let base = st.bmBase;
  let current = await readLocal(idmap);
  if (!base) { // first sync on this PC: adopt matching remote bookmarks instead of duplicating
    const rename = matchToRemote(current, remoteBm);
    current = applyRename(current, rename);
    for (const [id, g] of Object.entries(idmap)) if (rename[g]) idmap[id] = rename[g];
    base = {};
    for (const g of Object.values(rename)) base[g] = remoteBm[g];
  }
  const opts = { dedupe: config.dedupe };
  const merged = mergeBookmarks(base, stampLocal(base, current, now), remoteBm, now, opts);
  await applyMerged(merged, idmap);
  await local.set({ bmBase: merged, idmap });

  const changed = !doc?.bookmarks || !itemsEqual(merged, remoteBm);
  if (changed) {
    const out = {
      format: 1, salt: config.salt, iterations: doc?.iterations || 600000,
      updatedAt: new Date(now).toISOString(), device: config.device || 'unnamed',
      bookmarks: await seal(keys.bookmarks, JSON.stringify(merged), AAD_BM),
    };
    await store.write(JSON.stringify(out), remote?.sha, `sync from ${config.device || 'unnamed'}`);
  }
  const { status = {} } = await local.get('status');
  const removedNow = opts.removed;
  return { bookmarkCount: Object.values(merged).filter((i) => !i.deleted).length, pushed: changed, duplicatesRemoved: (status.duplicatesRemoved || 0) + removedNow };
}

// ---------- messages from the extension's own pages ----------
const handlers = {
  async status() {
    const [{ status = {} }, config, keys] = await Promise.all([local.get('status'), getConfig(), getKeys()]);
    return { status, configured: !!(config.owner && config.repo && config.token), connected: !!keys.bookmarks };
  },
  connect: ({ passphrase }) => connect(passphrase),
  sync: () => sync('manual'),
  async getConfig() { const c = await getConfig(); return { ...c, token: c.token ? '••••••••' : '' }; },
  async saveConfig({ config }) {
    const old = await getConfig();
    const next = { ...old, ...config };
    if (config.token === '••••••••') next.token = old.token;
    if (old.owner !== next.owner || old.repo !== next.repo || old.path !== next.path) { // new sync target: re-link
      delete next.salt;
      await local.remove(['bmBase', 'keys']);
    }
    await local.set({ config: next });
    await setupAlarms();
    return { ok: true };
  },
  async testConnection() { const r = await new GitHubStore(await getConfig()).read(); return { ok: true, exists: !!r }; },
  async resetDevice() {
    const config = await getConfig();
    delete config.salt;
    await local.set({ config });
    await local.remove(['bmBase', 'idmap', 'keys', 'status']);
    return { ok: true };
  },
  async setupCode() {
    const { setup } = await getKeys();
    if (!setup) throw new Error('Enter your sync passphrase first (click the toolbar icon)');
    const c = await getConfig();
    const box = await seal(setup, JSON.stringify({ owner: c.owner, repo: c.repo, token: c.token, path: c.path, branch: c.branch, ...(c.apiBase ? { apiBase: c.apiBase } : {}) }), AAD_SETUP);
    return 'HSYNC1-' + btoa(JSON.stringify({ s: c.salt, ...box })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  async joinWithCode({ code, passphrase }) {
    const m = /^HSYNC1-([A-Za-z0-9_-]+)$/.exec(String(code || '').replace(/\s+/g, ''));
    if (!m) throw new Error('That does not look like a setup code (it starts with HSYNC1-)');
    let payload;
    try { payload = JSON.parse(atob(m[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch { throw new Error('The setup code is incomplete. Copy it again.'); }
    const keys = await deriveKeys(passphrase || '', payload.s);
    const target = JSON.parse(await open(keys.setup, payload, AAD_SETUP)); // throws if passphrase is wrong
    const old = await getConfig();
    await local.set({ config: { ...old, ...target, salt: payload.s } });
    return connect(passphrase);
  },
};

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  // Only this extension's own pages may talk to the background.
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) return false;
  const h = handlers[msg?.cmd];
  if (!h) return false;
  Promise.resolve().then(() => h(msg)).then((r) => reply({ ok: true, result: r }), (e) => reply({ ok: false, error: String(e.message || e) }));
  return true;
});

// ---------- scheduling ----------
async function setupAlarms() {
  const { intervalMin } = await getConfig();
  chrome.alarms.create('periodic', { periodInMinutes: Math.max(1, Number(intervalMin) || 5) });
}
chrome.alarms.onAlarm.addListener((a) => sync(a.name));
for (const ev of ['onCreated', 'onRemoved', 'onChanged', 'onMoved', 'onChildrenReordered']) {
  chrome.bookmarks[ev].addListener(() => { if (!running) chrome.alarms.create('soon', { delayInMinutes: 0.5 }); });
}
chrome.runtime.onInstalled.addListener(setupAlarms);
chrome.runtime.onStartup.addListener(() => { setupAlarms(); sync('startup'); });
