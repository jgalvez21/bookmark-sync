import { api, $ } from './ui.js';
const fields = ['owner', 'repo', 'token', 'path', 'device', 'intervalMin'];
const msg = (t, cls = '') => { $('#msg').className = cls; $('#msg').textContent = t; };

const c = await api('getConfig');
for (const f of fields) $('#' + f).value = c[f] ?? '';
$('#dedupe').checked = c.dedupe !== false;

const read = () => ({
  owner: $('#owner').value.trim(), repo: $('#repo').value.trim(), token: $('#token').value.trim(),
  path: $('#path').value.trim() || 'bookmark-sync.json', device: $('#device').value.trim(),
  intervalMin: Number($('#intervalMin').value) || 5, dedupe: $('#dedupe').checked,
});
$('#form').onsubmit = async (e) => {
  e.preventDefault();
  try { await api('saveConfig', { config: read() }); msg('Saved. Click the toolbar icon and enter your sync passphrase to start syncing.', 'good'); }
  catch (err) { msg(err.message, 'bad'); }
};
$('#test').onclick = async () => {
  msg('Testing…');
  try { await api('saveConfig', { config: read() }); const r = await api('testConnection'); msg(r.exists ? 'Connected. Found existing sync data.' : 'Connected. The repo is empty; the first sync will create the file.', 'good'); }
  catch (err) { msg(err.message, 'bad'); }
};
$('#reset').onclick = async () => {
  if ($('#reset').textContent !== 'Click again to confirm') { $('#reset').textContent = 'Click again to confirm'; return; }
  await api('resetDevice'); $('#reset').textContent = 'Reset this PC'; msg('This PC was reset.', 'good');
};
$('#showCode').onclick = async () => {
  try { $('#code').value = await api('setupCode'); $('#code').classList.remove('hidden'); $('#copyCode').classList.remove('hidden'); $('#codeMsg').textContent = ''; }
  catch (err) { $('#codeMsg').textContent = err.message + ''; }
};
$('#copyCode').onclick = async () => { await navigator.clipboard.writeText($('#code').value); $('#copyCode').textContent = 'Copied'; };
