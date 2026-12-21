// Three-browser end-to-end test against a fake GitHub API. Needs Playwright: node test/e2e.cjs
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { chromium } = require('playwright');
const SRC = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(require('os').tmpdir(), 'hsync-'));
const EXT = path.join(TMP, 'ext');
fs.rmSync(EXT, { recursive: true, force: true });
fs.cpSync(SRC, EXT, { recursive: true, filter: (p) => !p.includes('/test') });
const man = JSON.parse(fs.readFileSync(EXT + '/manifest.json'));
man.host_permissions.push('http://127.0.0.1/*');
fs.writeFileSync(EXT + '/manifest.json', JSON.stringify(man));

// mock GitHub Contents API
let file = null, writes = 0;
const srv = http.createServer((req, res) => {
  let body = ''; req.on('data', (d) => body += d); req.on('end', () => {
    const send = (c, j) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    if (req.headers.authorization !== 'Bearer TOKEN') return send(401, {});
    const u = req.url.split('?')[0];
    if (u === '/repos/me/data') return send(200, {});
    if (u === '/repos/me/data/contents/bookmark-sync.json') {
      if (req.method === 'GET') return file ? send(200, { content: file.content, sha: file.sha, size: 1 }) : send(404, {});
      if (req.method === 'PUT') {
        const j = JSON.parse(body);
        if ((file && j.sha !== file.sha) || (!file && j.sha)) return send(409, {});
        file = { content: j.content, sha: crypto.createHash('sha1').update(j.content + Date.now()).digest('hex') };
        writes++; return send(200, { content: { sha: file.sha } });
      }
    }
    send(404, {});
  });
});

async function browser(name) {
  const ctx = await chromium.launchPersistentContext(path.join(TMP, 'prof-' + name), { channel: 'chromium', headless: true, args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] });
  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const id = sw.url().split('/')[2];
  const page = await ctx.newPage(); await page.goto(`chrome-extension://${id}/options.html`);
  const api = (cmd, args = {}) => page.evaluate(([cmd, args]) => chrome.runtime.sendMessage({ cmd, ...args }), [cmd, args]);
  const bm = (fn, ...a) => page.evaluate(fn, ...a);
  await bm(async (port) => chrome.storage.local.set({ config: { owner: 'me', repo: 'data', token: 'TOKEN', apiBase: `http://127.0.0.1:${port}`, device: 'x', intervalMin: 5, path: 'bookmark-sync.json' } }), srv.address().port);
  const titles = () => bm(async () => { const out = []; const walk = (n, p) => { for (const c of n.children || []) { out.push(p + '/' + c.title); walk(c, p + '/' + c.title); } }; walk((await chrome.bookmarks.getTree())[0], ''); return out.filter((t) => t.split('/').length > 2).sort(); });
  return { ctx, api, bm, titles, page };
}
const check = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) process.exitCode = 1; };

(async () => {
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const A = await browser('A'), B = await browser('B'), C = await browser('C');
  for (const m of [B, C]) await m.bm(() => chrome.storage.local.clear()); // B and C join with the setup code only
  await A.bm(async () => { await chrome.bookmarks.create({ parentId: '1', title: 'alpha', url: 'https://alpha.test/' }); const f = await chrome.bookmarks.create({ parentId: '1', title: 'Work' }); await chrome.bookmarks.create({ parentId: f.id, title: 'zed', url: 'https://zed.test/' }); });
  await B.bm(async () => { await chrome.bookmarks.create({ parentId: '1', title: 'alpha', url: 'https://alpha.test/' }); await chrome.bookmarks.create({ parentId: '2', title: 'beta', url: 'https://beta.test/' }); });
  await C.bm(() => chrome.bookmarks.create({ parentId: '2', title: 'gamma', url: 'https://gamma.test/' }));

  let r = await A.api('connect', { passphrase: 'my secret phrase' }); check(r.ok && r.result.ok, 'A first sync ' + JSON.stringify(r));
  check(!Buffer.from(file.content, 'base64').toString().includes('alpha'), 'GitHub file contains no plaintext bookmarks');
  const code = (await A.api('setupCode')).result;
  check(/^HSYNC1-/.test(code) && !Buffer.from(code.slice(7), 'base64').toString().includes('TOKEN'), 'setup code does not reveal the token');

  r = await B.api('joinWithCode', { code, passphrase: 'wrong' }); check(!r.ok, 'setup code rejects wrong passphrase');
  r = await B.api('joinWithCode', { code, passphrase: 'my secret phrase' }); check(r.ok && r.result.ok, 'B joined with code ' + JSON.stringify(r));
  r = await C.api('joinWithCode', { code, passphrase: 'my secret phrase' }); check(r.ok && r.result.ok, 'C joined with code');
  await A.api('sync'); await B.api('sync');
  const want = ['/Bookmarks bar/Work', '/Bookmarks bar/Work/zed', '/Bookmarks bar/alpha', '/Other bookmarks/beta', '/Other bookmarks/gamma'].sort();
  for (const [n, m] of [['A', A], ['B', B], ['C', C]]) { const t = await m.titles(); check(JSON.stringify(t) === JSON.stringify(want), `${n} has all bookmarks from all 3 PCs, no duplicate alpha: ${t.join(', ')}`); }

  const w1 = writes; await A.api('sync'); check(writes === w1, 'idle sync does not write to GitHub');

  await B.bm(async () => { const [w] = await chrome.bookmarks.search({ title: 'Work' }); await chrome.bookmarks.removeTree(w.id); const [a] = await chrome.bookmarks.search({ title: 'alpha' }); await chrome.bookmarks.update(a.id, { title: 'alpha renamed' }); });
  await C.bm(() => chrome.bookmarks.create({ parentId: '1', title: 'from C', url: 'https://c.test/' }));
  await B.api('sync'); await C.api('sync'); await A.api('sync'); await B.api('sync');
  const want2 = ['/Bookmarks bar/alpha renamed', '/Bookmarks bar/from C', '/Other bookmarks/beta', '/Other bookmarks/gamma'].sort();
  for (const [n, m] of [['A', A], ['B', B], ['C', C]]) { const t = await m.titles(); check(JSON.stringify(t) === JSON.stringify(want2), `${n} got delete, rename and new bookmark: ${t.join(', ')}`); }

  // duplicates made on two different PCs get removed everywhere, keeping the Bookmarks bar copy
  await A.bm(() => chrome.bookmarks.create({ parentId: '2', title: 'dup in other (A)', url: 'https://c.test/' }));
  await B.bm(async () => { const f = await chrome.bookmarks.create({ parentId: '2', title: 'Folder' }); await chrome.bookmarks.create({ parentId: f.id, title: 'dup in folder (B)', url: 'https://C.test' }); });
  await A.api('sync'); await B.api('sync'); await C.api('sync'); await A.api('sync');
  const want3 = ['/Bookmarks bar/alpha renamed', '/Bookmarks bar/from C', '/Other bookmarks/Folder', '/Other bookmarks/beta', '/Other bookmarks/gamma'].sort();
  for (const [n, m] of [['A', A], ['B', B], ['C', C]]) { const t = await m.titles(); check(JSON.stringify(t) === JSON.stringify(want3), `${n} duplicates removed, bar copy kept: ${t.join(', ')}`); }
  const st = await B.bm(async () => (await chrome.storage.local.get('status')).status);
  check(st.duplicatesRemoved >= 1, 'popup count of duplicates removed: ' + st.duplicatesRemoved);

  for (const p of ['popup.html', 'options.html']) {
    const pg = await C.ctx.newPage(); const errs = []; pg.on('pageerror', (e) => errs.push(e.message));
    await pg.goto(C.page.url().replace('options.html', p)); await pg.waitForTimeout(500);
    check(errs.length === 0, `${p} renders without errors ${errs.join(';')}`);
  }
  await A.ctx.close(); await B.ctx.close(); await C.ctx.close(); srv.close();
})().catch((e) => { console.error(e); process.exit(1); });
