// Stores one encrypted JSON file in a private GitHub repo via the Contents API.
// The file's blob sha acts as a version: a write fails with Conflict if
// another machine wrote in between, and we just sync again.
import { toB64, fromB64 } from './crypto.js';

export class Conflict extends Error {}

export class GitHubStore {
  constructor({ owner, repo, token, path = 'bookmark-sync.json', branch = '', apiBase = 'https://api.github.com' }) {
    if (!owner || !repo || !token) throw new Error('GitHub owner, repo and token are required (Settings)');
    this.base = `${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    this.path = path.split('/').map(encodeURIComponent).join('/');
    this.branch = branch;
    this.headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
  }

  async req(method, url, body) {
    const res = await fetch(url, { method, headers: this.headers, cache: 'no-store', ...(body ? { body: JSON.stringify(body) } : {}) });
    if (method === 'PUT' && (res.status === 409 || res.status === 422)) throw new Conflict('Someone else wrote first');
    if (res.status === 401) throw new Error('GitHub rejected the token (401). Check it in Settings.');
    if (res.status === 403) throw new Error('GitHub refused access (403). The token needs Contents: read and write on this repo.');
    if (!res.ok && res.status !== 404) throw new Error(`GitHub error ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return res;
  }

  // -> { text, sha } or null if the file doesn't exist yet
  async read() {
    const q = this.branch ? `?ref=${encodeURIComponent(this.branch)}` : '';
    const res = await this.req('GET', `${this.base}/contents/${this.path}${q}`);
    if (res.status === 404) {
      const repo = await this.req('GET', this.base);
      if (repo.status === 404) throw new Error('Repo not found. Check owner/repo, and that the token can see it.');
      return null;
    }
    const j = await res.json();
    let b64 = j.content;
    if (!b64 && j.size > 0) { // files over 1 MB come via the blob API
      const blob = await (await this.req('GET', `${this.base}/git/blobs/${j.sha}`)).json();
      b64 = blob.content;
    }
    return { text: new TextDecoder().decode(fromB64((b64 || '').replace(/\s/g, ''))), sha: j.sha };
  }

  async write(text, sha, message) {
    const body = { message, content: toB64(new TextEncoder().encode(text)) };
    if (sha) body.sha = sha;
    if (this.branch) body.branch = this.branch;
    const res = await this.req('PUT', `${this.base}/contents/${this.path}`, body);
    const j = await res.json();
    return j.content.sha;
  }
}
