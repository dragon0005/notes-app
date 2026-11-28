// Pull/push engine between IndexedDB and the GitHub notes repository.
//
// Each local note keeps `baseSha`/`basePath`: the blob SHA and path of the
// version it was last synced with. That lets us tell "changed remotely",
// "changed locally" and "changed on both" (conflict) apart.

import * as store from './store.js';
import { serialize, parse, newId } from './markdown.js';
import { gitBlobSha } from './github.js';

const NOTE_RE = /^(notes|trash)\/([^/]+)\.md$/;
const FOLDERS = ['notes', 'trash'];
const README = `# Notes

Backup of my notes, managed by the notes app.

- \`notes/\` — active notes (one Markdown file per note)
- \`trash/\` — deleted notes (restorable from the app)

Every change is a commit, so any version can be recovered from history.
`;

const stamp = () => new Date().toISOString().slice(0, 16).replace('T', ' ');

function applyRemote(n, r, text) {
  const p = parse(text, n.id);
  Object.assign(n, {
    title: p.title, body: p.body, tags: p.tags, created: p.created, updated: p.updated,
    folder: r.folder, baseSha: r.sha, basePath: r.path,
    dirty: false, pendingDelete: false, version: (n.version || 0) + 1,
  });
  return n;
}

function commitMessage(summary) {
  if (!summary.length) return 'Update notes';
  const short = t => {
    const s = (t || 'Untitled').replace(/\s+/g, ' ').trim() || 'Untitled';
    return s.length > 50 ? `${s.slice(0, 47)}...` : s;
  };
  const parts = summary.slice(0, 4).map(([verb, title]) => `${verb} "${short(title)}"`);
  if (summary.length > 4) parts.push(`and ${summary.length - 4} more`);
  return parts.join(', ');
}

export class Sync extends EventTarget {
  constructor(gh, branch) {
    super();
    this.gh = gh;
    this.branch = branch;
    this.chain = Promise.resolve();
    this.beforeSync = async () => {};
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  // Serializes sync runs so pulls and pushes never overlap.
  run(fn) {
    const p = this.chain.then(fn, fn);
    this.chain = p.catch(() => {});
    return p;
  }

  sync() { return this.run(() => this._sync()); }

  async hasDirty() { return (await store.allNotes()).some(n => n.dirty); }

  async _sync() {
    this.emit('status', { state: 'syncing' });
    try {
      await this.beforeSync();
      await this._pull();
      for (let attempt = 0; ; attempt++) {
        try {
          await this._push();
          break;
        } catch (e) {
          // 422 = branch moved (another device pushed); pull and retry.
          if (e.status === 422 && attempt < 2) { await this._pull(); continue; }
          throw e;
        }
      }
      this.emit('changed');
      this.emit('status', { state: (await this.hasDirty()) ? 'pending' : 'synced' });
    } catch (e) {
      this.emit('changed');
      this.emit('status', { state: e.status === 0 ? 'offline' : 'error', message: e.message });
      throw e;
    }
  }

  async _pull() {
    let head = await this.gh.getHead(this.branch);
    if (!head) {
      await this.gh.putFile('README.md', README, 'Initialize notes repository');
      head = await this.gh.getHead(this.branch);
    }
    const meta = (await store.getMeta('remote')) || { commit: null, files: {} };
    if (head === meta.commit) return false;

    const commit = await this.gh.getCommit(head);
    const tree = await this.gh.getTree(commit.tree.sha);
    const files = {};
    const remote = new Map();
    for (const e of tree.tree) {
      if (e.type !== 'blob') continue;
      const m = NOTE_RE.exec(e.path);
      if (!m) continue;
      files[e.path] = e.sha;
      const prev = remote.get(m[2]);
      if (!prev || m[1] === 'notes') remote.set(m[2], { path: e.path, sha: e.sha, folder: m[1] });
    }

    const locals = new Map((await store.allNotes()).map(n => [n.id, n]));
    const conflicts = [];

    for (const [id, r] of remote) {
      const l = locals.get(id);
      if (!l) {
        const text = await this.gh.getBlobText(r.sha);
        await store.putNote(applyRemote({ id, version: 0 }, r, text));
        continue;
      }
      if (l.baseSha === r.sha) {
        // Content unchanged remotely; it may have moved (trash/restore on another device).
        if (l.basePath !== r.path) {
          await store.updateNote(id, n => {
            if (!n) return;
            n.basePath = r.path;
            if (!n.dirty) n.folder = r.folder;
            return n;
          });
        }
        continue;
      }

      const text = await this.gh.getBlobText(r.sha);
      if (!l.dirty || l.pendingDelete) {
        // Remote changed, local didn't (or local wanted to delete a note edited elsewhere:
        // keep the edit, cancel the delete).
        await store.addRevision(id, { ...l, reason: 'Before update from GitHub' });
        await store.updateNote(id, n => (n && n.version === l.version ? applyRemote(n, r, text) : undefined));
        continue;
      }
      if ((await gitBlobSha(serialize(l))) === r.sha) {
        await store.updateNote(id, n => {
          if (!n) return;
          n.baseSha = r.sha;
          n.basePath = r.path;
          if (n.version === l.version) n.dirty = false;
          return n;
        });
        continue;
      }
      // Conflict: changed here and elsewhere. Keep GitHub's version in place and
      // save the local edits as a separate note so nothing is lost.
      const copy = {
        ...l,
        id: newId(),
        title: `${l.title || 'Untitled'} (conflict ${stamp()})`,
        folder: 'notes',
        baseSha: null, basePath: null, dirty: true, pendingDelete: false, version: 1,
        created: new Date().toISOString(),
      };
      await store.putNote(copy);
      await store.updateNote(id, n => (n ? applyRemote(n, r, text) : undefined));
      conflicts.push({ originalId: id, copyId: copy.id, title: l.title });
    }

    // Local notes whose file disappeared remotely (permanently deleted on another device).
    for (const l of locals.values()) {
      if (remote.has(l.id) || !l.basePath) continue;
      if (!l.dirty || l.pendingDelete) {
        if (!l.pendingDelete) await store.addRevision(l.id, { ...l, reason: 'Before deletion on another device' });
        await store.updateNote(l.id, n => (n && n.version === l.version ? store.DELETE : undefined));
      } else {
        // Edited here after being deleted elsewhere: keep it, it will be re-created.
        await store.updateNote(l.id, n => (n ? Object.assign(n, { baseSha: null, basePath: null }) : undefined));
      }
    }

    await store.setMeta('remote', { commit: head, files });
    if (conflicts.length) this.emit('conflict', { conflicts });
    return true;
  }

  async _push() {
    const dirty = (await store.allNotes()).filter(n => n.dirty);
    if (!dirty.length) return false;
    const meta = await store.getMeta('remote');
    const head = meta.commit;
    const files = { ...meta.files };

    const entries = [];
    const results = [];
    const summary = [];
    const del = path => ({ path, mode: '100644', type: 'blob', sha: null });

    for (const n of dirty) {
      const path = `${n.folder}/${n.id}.md`;
      const existsRemote = n.basePath && files[n.basePath];
      if (n.pendingDelete) {
        if (existsRemote) { entries.push(del(n.basePath)); summary.push(['Delete', n.title]); }
        results.push({ n, deleted: true });
        continue;
      }
      const text = serialize(n);
      const sha = await gitBlobSha(text);
      if (existsRemote && n.basePath !== path) entries.push(del(n.basePath));
      if (sha !== files[path] || (existsRemote && n.basePath !== path)) {
        entries.push({ path, mode: '100644', type: 'blob', content: text });
        const verb = !existsRemote ? 'Create' : n.basePath !== path ? (n.folder === 'trash' ? 'Trash' : 'Restore') : 'Update';
        summary.push([verb, n.title]);
      }
      results.push({ n, sha, path });
    }

    if (entries.length) {
      const commit = await this.gh.getCommit(head);
      const tree = await this.gh.createTree(commit.tree.sha, entries);
      const c = await this.gh.createCommit(commitMessage(summary), tree.sha, [head]);
      await this.gh.updateRef(this.branch, c.sha);
      for (const e of entries) if (e.sha === null) delete files[e.path];
      for (const r of results) if (!r.deleted) files[r.path] = r.sha;
      await store.setMeta('remote', { commit: c.sha, files });
    }

    for (const r of results) {
      await store.updateNote(r.n.id, n => {
        if (!n) return;
        if (r.deleted) return n.pendingDelete ? store.DELETE : undefined;
        n.baseSha = r.sha;
        n.basePath = r.path;
        if (n.version === r.n.version) n.dirty = false;
        return n;
      });
    }
    return entries.length > 0;
  }

  // ---- History (read-only GitHub queries) ----

  async noteHistory(id) {
    const lists = await Promise.all(FOLDERS.map(f =>
      this.gh.listCommits({ path: `${f}/${id}.md`, perPage: 100 }).catch(() => [])));
    const seen = new Map();
    for (const c of lists.flat()) {
      if (!seen.has(c.sha)) {
        seen.set(c.sha, { sha: c.sha, message: c.commit.message, date: c.commit.author?.date || c.commit.committer?.date, url: c.html_url });
      }
    }
    return [...seen.values()].sort((a, b) => b.date.localeCompare(a.date));
  }

  // Note content at a commit, or null if the note didn't exist there.
  async versionAt(id, sha) {
    for (const f of FOLDERS) {
      const text = await this.gh.getFileAt(`${f}/${id}.md`, sha);
      if (text != null) return { ...parse(text, id), folder: f };
    }
    return null;
  }

  // Notes that were permanently deleted and are not present anymore.
  async recentlyDeleted(existingIds) {
    const meta = (await store.getMeta('remote')) || { files: {} };
    const present = new Set(existingIds);
    for (const p of Object.keys(meta.files)) present.add(NOTE_RE.exec(p)?.[2]);

    const lists = await Promise.all(FOLDERS.map(f => this.gh.listCommits({ path: f, perPage: 15 }).catch(() => [])));
    const commits = [...new Map(lists.flat().map(c => [c.sha, c])).values()]
      .sort((a, b) => (b.commit.author?.date || '').localeCompare(a.commit.author?.date || ''));

    const found = new Map();
    for (const c of commits) {
      const d = await this.gh.getCommitDetail(c.sha);
      const parent = d.parents?.[0]?.sha;
      if (!parent) continue;
      for (const f of d.files || []) {
        const m = NOTE_RE.exec(f.filename);
        if (f.status !== 'removed' || !m || present.has(m[2]) || found.has(m[2])) continue;
        found.set(m[2], { id: m[2], path: f.filename, parent, deletedAt: c.commit.author?.date });
      }
    }
    const items = [...found.values()].slice(0, 25);
    await Promise.all(items.map(async it => {
      const text = await this.gh.getFileAt(it.path, it.parent).catch(() => null);
      it.note = text != null ? parse(text, it.id) : null;
    }));
    return items.filter(it => it.note);
  }
}
