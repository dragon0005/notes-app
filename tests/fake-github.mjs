// In-memory fake of the GitHub REST endpoints the app uses, served to a puppeteer
// page through request interception. One FakeRepo can back several pages
// ("devices"). Blob SHAs are real git SHAs, so the app's change detection works.
import crypto from 'node:crypto';

const blobSha = text => {
  const body = Buffer.from(text, 'utf8');
  return crypto.createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${body.length}\0`), body])).digest('hex');
};
const rand = () => crypto.randomBytes(20).toString('hex');
const b64 = text => Buffer.from(text, 'utf8').toString('base64');
const unb64 = s => Buffer.from(s, 'base64').toString('utf8');
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PATCH,PUT,DELETE' };

export class FakeRepo {
  constructor({ owner = 'me', repo = 'notes-data', token } = {}) {
    Object.assign(this, { owner, repo, token });
    this.blobs = new Map();
    this.trees = new Map();
    this.commits = new Map();
    this.head = null;
    this.clock = Date.parse('2026-01-01T00:00:00Z');
  }

  /** Commits files ({path: text}) directly, e.g. to seed the repo. */
  seed(files, message = 'Seed') {
    const cur = { ...this.files() };
    for (const [p, text] of Object.entries(files)) { const s = blobSha(text); this.blobs.set(s, text); cur[p] = s; }
    const t = rand(); this.trees.set(t, cur);
    const c = rand(); this.commits.set(c, { tree: t, parents: this.head ? [this.head] : [], message, date: this.tick() });
    this.head = c;
  }

  tick() { this.clock += 1000; return new Date(this.clock).toISOString(); }
  files(commit = this.head) { return commit ? this.trees.get(this.commits.get(commit).tree) : {}; }
  text(path) { const s = this.files()[path]; return s == null ? undefined : this.blobs.get(s); }
  paths() { return Object.keys(this.files()).sort(); }
  log() { const out = []; for (let c = this.head; c; c = this.commits.get(c).parents[0]) out.push({ sha: c, ...this.commits.get(c) }); return out; }

  changes(sha) {
    const c = this.commits.get(sha);
    const p = c.parents[0] ? this.files(c.parents[0]) : {};
    const cur = this.trees.get(c.tree);
    let files = Object.keys({ ...p, ...cur }).filter(k => p[k] !== cur[k])
      .map(k => ({ filename: k, status: !cur[k] ? 'removed' : !p[k] ? 'added' : 'modified' }));
    const base = f => f.split('/').pop();
    for (const add of files.filter(f => f.status === 'added')) { // GitHub-style rename detection
      const rem = files.find(f => f.status === 'removed' && base(f.filename) === base(add.filename) && base(add.filename) !== '.keep');
      if (rem) { add.status = 'renamed'; add.previous_filename = rem.filename; files = files.filter(f => f !== rem); }
    }
    return files;
  }

  handle(method, url, body) {
    const u = new URL(url);
    const prefix = `/repos/${this.owner}/${this.repo}`;
    if (!u.pathname.startsWith(prefix)) return [404, { message: 'Not Found' }];
    const p = decodeURIComponent(u.pathname.slice(prefix.length));
    let m;
    if (method === 'GET' && p === '') return [200, { private: true, default_branch: 'main' }];
    if (method === 'GET' && p === '/git/ref/heads/main') return this.head ? [200, { object: { sha: this.head } }] : [409, { message: 'Git Repository is empty.' }];
    if (method === 'GET' && (m = p.match(/^\/git\/commits\/(\w+)$/))) return [200, { sha: m[1], tree: { sha: this.commits.get(m[1]).tree } }];
    if (method === 'GET' && (m = p.match(/^\/git\/trees\/(\w+)$/))) return [200, { tree: Object.entries(this.trees.get(m[1])).map(([path, sha]) => ({ path, sha, type: 'blob', mode: '100644' })) }];
    if (method === 'GET' && (m = p.match(/^\/git\/blobs\/(\w+)$/))) return [200, { content: b64(this.blobs.get(m[1])), encoding: 'base64' }];
    if (method === 'POST' && p === '/git/trees') {
      const files = { ...(this.trees.get(body.base_tree) || {}) };
      for (const e of body.tree) {
        if (e.sha === null) { if (!(e.path in files)) return [422, { message: `path ${e.path} not in tree` }]; delete files[e.path]; }
        else { const s = blobSha(e.content); this.blobs.set(s, e.content); files[e.path] = s; }
      }
      const t = rand(); this.trees.set(t, files); return [201, { sha: t }];
    }
    if (method === 'POST' && p === '/git/commits') {
      const c = rand(); this.commits.set(c, { tree: body.tree, parents: body.parents, message: body.message, date: this.tick() }); return [201, { sha: c }];
    }
    if (method === 'PATCH' && p === '/git/refs/heads/main') {
      if (this.commits.get(body.sha).parents[0] !== this.head) return [422, { message: 'Update is not a fast forward' }];
      this.head = body.sha; return [200, { object: { sha: body.sha } }];
    }
    if (method === 'PUT' && (m = p.match(/^\/contents\/(.+)$/))) { this.seed({ [m[1]]: unb64(body.content) }, body.message); return [201, {}]; }
    if (method === 'GET' && p === '/commits') {
      const path = u.searchParams.get('path');
      const list = this.log().filter(c => !path || this.changes(c.sha).some(f => f.filename === path || f.filename.startsWith(path + '/') || f.previous_filename === path));
      return [200, list.slice(0, Number(u.searchParams.get('per_page') || 30)).map(c => ({ sha: c.sha, commit: { message: c.message, author: { date: c.date } } }))];
    }
    if (method === 'GET' && (m = p.match(/^\/commits\/(\w+)$/))) {
      const c = this.commits.get(m[1]); return [200, { sha: m[1], parents: c.parents.map(sha => ({ sha })), files: this.changes(m[1]) }];
    }
    if (method === 'GET' && (m = p.match(/^\/contents\/(.+)$/))) {
      const s = this.files(u.searchParams.get('ref'))[m[1]];
      return s == null ? [404, { message: 'Not Found' }] : [200, { content: b64(this.blobs.get(s)), encoding: 'base64' }];
    }
    return [404, { message: `fake GitHub: no route for ${method} ${p}` }];
  }

  /** Routes the page's api.github.com requests to this repo. */
  async attach(page) {
    await page.setRequestInterception(true);
    page.on('request', r => {
      const url = r.url();
      if (!url.startsWith('https://api.github.com/')) return r.continue();
      if (r.method() === 'OPTIONS') return r.respond({ status: 204, headers: CORS });
      if (this.token && !r.headers().authorization?.includes(this.token)) return r.respond({ status: 401, headers: CORS, contentType: 'application/json', body: '{"message":"Bad credentials"}' });
      let status, data;
      try { [status, data] = this.handle(r.method(), url, r.postData() ? JSON.parse(r.postData()) : null); }
      catch (e) { [status, data] = [500, { message: e.message }]; }
      if (process.env.FAKE_GH_DEBUG) console.log('   [gh]', r.method(), url.replace(/^.*notes-data/, ''), status);
      r.respond({ status, headers: CORS, contentType: 'application/json', body: JSON.stringify(data) });
    });
  }
}

/** Connects a page to the app as an unlocked device using `repo`. */
export async function connectDevice(page, url, repo, passphrase = 'pass1234') {
  await repo.attach(page);
  await page.goto(url, { waitUntil: 'networkidle0' });
  await page.evaluate(async ({ owner, name, token, passphrase }) => {
    indexedDB.deleteDatabase('notes-app');
    localStorage.clear();
    const { encryptSecret } = await import('./js/crypto.js');
    localStorage.setItem('notes-app:config', JSON.stringify({ owner, repo: name, branch: 'main', secret: await encryptSecret(token, passphrase) }));
  }, { owner: repo.owner, name: repo.repo, token: repo.token, passphrase });
  await page.reload({ waitUntil: 'networkidle0' });
  await page.type('#lock-form [name=pass]', passphrase);
  await page.click('#lock-form button[type=submit]');
  await page.waitForFunction(() => !document.querySelector('#screen-app').hidden, { timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'Synced', { timeout: 15000 });
}
