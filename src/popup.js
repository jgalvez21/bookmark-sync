import { api, $, el, ago } from './ui.js';

async function render() {
  const s = await api('status');
  const st = s.status;
  const parts = [];
  if (st.lastSync) parts.push(`Last sync ${ago(st.lastSync)}`);
  if (st.bookmarkCount !== undefined) parts.push(`${st.bookmarkCount} bookmarks`);
  if (st.duplicatesRemoved) parts.push(`${st.duplicatesRemoved} duplicates removed`);
  $('#statusLine').textContent = parts.join(' · ') || 'Not synced yet';
  if (st.error) $('#statusLine').append(el('div', { class: 'bad', textContent: st.error }));
  $('#setup').classList.toggle('hidden', s.configured);
  $('#connect').classList.toggle('hidden', !s.configured || s.connected);
  $('#sync').classList.toggle('hidden', !s.connected);
}

async function run(btn, errBox, fn) {
  btn.disabled = true; errBox.textContent = 'Working…';
  try { const r = await fn(); errBox.textContent = r.ok ? '' : r.error; await render(); }
  catch (e) { errBox.textContent = e.message; }
  finally { btn.disabled = false; }
}
$('#join').onclick = () => run($('#join'), $('#joinErr'), () => api('joinWithCode', { code: $('#code').value, passphrase: $('#joinPass').value }));
$('#go').onclick = () => run($('#go'), $('#connectErr'), () => api('connect', { passphrase: $('#pass').value }));
$('#pass').onkeydown = (e) => { if (e.key === 'Enter') $('#go').click(); };
$('#settings').onclick = () => chrome.runtime.openOptionsPage();
$('#sync').onclick = async () => { $('#sync').disabled = true; $('#sync').textContent = 'Syncing…'; await api('sync'); $('#sync').textContent = 'Sync now'; $('#sync').disabled = false; render(); };
render().catch((e) => { $('#statusLine').textContent = e.message; });
