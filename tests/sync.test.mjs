// Sync-engine tests: two simulated devices (each with its own IndexedDB) syncing
// through an in-memory GitHub. Run: node sync.test.mjs
import { IDBFactory } from 'fake-indexeddb';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './helpers.mjs';

// Each device gets its own copy of the app's js/ folder, so the two have separate
// module instances (and so separate IndexedDB connections).
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-sync-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));
const devDir = name => {
  const d = path.join(TMP, name);
  fs.cpSync(path.join(ROOT, 'js'), d, { recursive: true });
  fs.writeFileSync(path.join(d, 'package.json'), '{"type":"module"}');
  return pathToFileURL(d).href;
};
const DEV = { devA: devDir('devA'), devB: devDir('devB') };

// ---- in-memory GitHub mock ----
const { gitBlobSha } = await import(`${DEV.devA}/github.js`);
const blobs = new Map(); const trees = new Map(); const commits = new Map();
let head = null; let n = 0;
const id = p => `${p}${(++n).toString(16).padStart(8, '0')}`;
const err = (status, m) => Object.assign(new Error(m), { status });
const treeFiles = t => trees.get(t) || {};
class MockGH {
  async getHead() { return head; }
  async getCommit(sha) { const c = commits.get(sha); return { sha, tree: { sha: c.tree } }; }
  async getTree(sha) { return { tree: Object.entries(treeFiles(sha)).map(([path, s]) => ({ path, sha: s, type: 'blob' })) }; }
  async getBlobText(sha) { return blobs.get(sha); }
  async createTree(base, entries) {
    const files = { ...treeFiles(trees.has(base) ? base : null) , ...(trees.get(base) || {}) };
    for (const e of entries) {
      if (e.sha === null) { if (!(e.path in files)) throw err(422, 'bad delete'); delete files[e.path]; }
      else { const s = await gitBlobSha(e.content); blobs.set(s, e.content); files[e.path] = s; }
    }
    const t = id('t'); trees.set(t, files); return { sha: t };
  }
  async createCommit(message, tree, parents) { const c = id('c'); commits.set(c, { message, tree, parents, date: new Date(Date.now() + n * 1000).toISOString() }); return { sha: c }; }
  async updateRef(branch, sha) { if (commits.get(sha).parents[0] !== head) throw err(422, 'not fast forward'); head = sha; }
  async putFile(path, text, message) {
    const files = { ...(head ? treeFiles(commits.get(head).tree) : {}) };
    const s = await gitBlobSha(text); blobs.set(s, text); files[path] = s;
    const t = id('t'); trees.set(t, files);
    const c = (await this.createCommit(message, t, head ? [head] : [])).sha; head = c;
  }
  log() { const out = []; for (let c = head; c; c = commits.get(c).parents[0]) out.push({ sha: c, ...commits.get(c) }); return out; }
  async listCommits({ path }) {
    return this.log().filter(c => {
      const p = c.parents[0] ? treeFiles(commits.get(c.parents[0]).tree) : {};
      const cur = treeFiles(c.tree);
      return Object.keys({ ...p, ...cur }).some(k => (k === path || k.startsWith(path + '/')) && p[k] !== cur[k]);
    }).map(c => ({ sha: c.sha, commit: { message: c.message, author: { date: c.date } } }));
  }
  async getCommitDetail(sha) {
    const c = commits.get(sha); const p = c.parents[0] ? treeFiles(commits.get(c.parents[0]).tree) : {}; const cur = treeFiles(c.tree);
    let files = Object.keys({ ...p, ...cur }).filter(k => p[k] !== cur[k]).map(k => ({ filename: k, status: !cur[k] ? 'removed' : !p[k] ? 'added' : 'modified' }));
    // Like GitHub: a file removed and added under the same name elsewhere is reported as one rename.
    const base = f => f.split('/').pop();
    for (const add of files.filter(f => f.status === 'added')) {
      const rem = files.find(f => f.status === 'removed' && base(f.filename) === base(add.filename) && base(add.filename) !== '.keep');
      if (rem) { add.status = 'renamed'; add.previous_filename = rem.filename; files = files.filter(f => f !== rem); }
    }
    return { parents: c.parents.map(s => ({ sha: s })), files };
  }
  async getFileAt(path, ref) { const s = treeFiles(commits.get(ref).tree)[path]; return s ? blobs.get(s) : null; }
}
const gh = new MockGH();
const repoFiles = () => treeFiles(commits.get(head).tree);
const repoText = p => blobs.get(repoFiles()[p]);

// ---- two devices, each with its own module graph + IndexedDB ----
async function device(dir) {
  globalThis.indexedDB = new IDBFactory();
  const store = await import(`${DEV[dir]}/store.js`);
  await store.allNotes(); // opens DB with this device's factory
  const { Sync } = await import(`${DEV[dir]}/sync.js`);
  const sync = new Sync(gh, 'main');
  const conflicts = [];
  sync.addEventListener('conflict', e => conflicts.push(...e.detail.conflicts));
  return { store, sync, conflicts };
}
const A = await device('devA');
const B = await device('devB');
const now = () => new Date().toISOString();
const mk = (id, title, body) => ({ id, title, body, tags: ['x'], created: now(), updated: now(), folder: 'notes', version: 1, dirty: true, baseSha: null, basePath: null });
const edit = (dev, id, changes) => dev.store.updateNote(id, n => Object.assign(n, changes, { version: n.version + 1, dirty: true, updated: now() }));

// 1. empty repo init + create two notes in one commit
await A.store.putNote(mk('n1', 'Groceries', 'milk'));
await A.store.putNote(mk('n2', 'Ideas', 'build app'));
await A.sync.sync();
assert.ok(repoFiles()['notes/n1.md'] && repoFiles()['notes/n2.md'], 'files pushed');
assert.equal(gh.log().length, 2, 'README init + one batched commit');
assert.match(gh.log()[0].message, /Create "Groceries", Create "Ideas"|Create "Ideas", Create "Groceries"/);
assert.ok((await A.store.allNotes()).every(n => !n.dirty), 'A clean after push');
// sha computed locally equals tree sha
assert.equal((await A.store.getNote('n1')).baseSha, repoFiles()['notes/n1.md']);
// git hash-object agrees with our blob sha
const gitSha = execSync('git hash-object --stdin', { input: repoText('notes/n1.md') }).toString().trim();
assert.equal(gitSha, repoFiles()['notes/n1.md'], 'gitBlobSha matches git');
console.log('ok 1 create + batched commit');

// 2. B pulls
await B.sync.sync();
assert.equal((await B.store.getNote('n1')).body, 'milk');
assert.deepEqual((await B.store.getNote('n1')).tags, ['x']);
console.log('ok 2 second device pulls');

// 3. no-op sync makes no commit
const before = gh.log().length; await A.sync.sync(); await B.sync.sync();
assert.equal(gh.log().length, before);
console.log('ok 3 no-op sync');

// 4. B edits, A pulls update
await edit(B, 'n1', { body: 'milk, eggs' });
await B.sync.sync();
assert.match(gh.log()[0].message, /^Update "Groceries"/);
await A.sync.sync();
assert.equal((await A.store.getNote('n1')).body, 'milk, eggs');
assert.ok((await A.store.getRevisions('n1')).some(r => r.body === 'milk'), 'A snapshot before overwrite');
console.log('ok 4 edit propagates, local snapshot kept');

// 5. conflict: both edit n1
await edit(A, 'n1', { body: 'A version' });
await edit(B, 'n1', { body: 'B version' });
await A.sync.sync();
await B.sync.sync();
assert.equal(B.conflicts.length, 1, 'B saw conflict');
const bNotes = await B.store.allNotes();
assert.equal(bNotes.find(x => x.id === 'n1').body, 'A version', 'original = remote');
const copy = bNotes.find(x => x.title.startsWith('Groceries (conflict'));
assert.equal(copy.body, 'B version', 'local edits kept as copy');
assert.ok(repoFiles()[`notes/${copy.id}.md`], 'copy pushed');
await A.sync.sync();
assert.ok(await A.store.getNote(copy.id), 'A gets conflict copy');
console.log('ok 5 conflict → nothing lost');

// 6. same edit on both → no false conflict
await edit(A, 'n2', { body: 'same' }); await edit(B, 'n2', { body: 'same' });
// make the serialized files identical
const a2 = await A.store.getNote('n2'); await B.store.updateNote('n2', n => Object.assign(n, { updated: a2.updated }));
await A.sync.sync(); B.conflicts.length = 0; await B.sync.sync();
assert.equal(B.conflicts.length, 0); assert.equal((await B.store.getNote('n2')).dirty, false);
console.log('ok 6 identical edits are not a conflict');

// 7. trash on A → moves on B; restore
await edit(A, 'n2', { folder: 'trash' });
await A.sync.sync();
assert.ok(repoFiles()['trash/n2.md'] && !repoFiles()['notes/n2.md']);
assert.match(gh.log()[0].message, /^Trash "Ideas"/);
await B.sync.sync();
assert.equal((await B.store.getNote('n2')).folder, 'trash');
await edit(B, 'n2', { folder: 'notes' }); await B.sync.sync(); await A.sync.sync();
assert.equal((await A.store.getNote('n2')).folder, 'notes');
assert.match(gh.log()[0].message, /^Restore "Ideas"/);
console.log('ok 7 trash/restore across devices');

// 8. permanent delete + recover from history
await edit(A, 'n2', { folder: 'trash' }); await A.sync.sync();
await A.store.updateNote('n2', n => Object.assign(n, { pendingDelete: true, dirty: true }));
await A.sync.sync();
assert.ok(!repoFiles()['trash/n2.md'] && !(await A.store.getNote('n2')));
assert.match(gh.log()[0].message, /^Delete "Ideas"/);
await B.sync.sync();
assert.ok(!(await B.store.getNote('n2')), 'deleted on B');
const del = await B.sync.recentlyDeleted((await B.store.allNotes()).map(x => x.id));
assert.equal(del.length, 1); assert.equal(del[0].id, 'n2'); assert.equal(del[0].note.title, 'Ideas');
console.log('ok 8 permanent delete, recoverable from history');

// 9. per-note history + version content
const hist = await A.sync.noteHistory('n1');
assert.ok(hist.length >= 3);
const old = await A.sync.versionAt('n1', hist[hist.length - 1].sha);
assert.equal(old.body, 'milk');
console.log('ok 9 note history', hist.map(h => h.message));

// 10. concurrent push race: B's ref update fails once → retries
await edit(A, 'n1', { body: 'race A' }); await edit(B, copy.id, { body: 'race B' });
const origUpdate = gh.updateRef.bind(gh); let raced = false;
gh.updateRef = async (br, sha) => { if (!raced) { raced = true; await A.sync.sync(); } return origUpdate(br, sha); };
await B.sync.sync(); gh.updateRef = origUpdate;
assert.ok(repoText('notes/n1.md').includes('race A') && repoText(`notes/${copy.id}.md`).includes('race B'));
console.log('ok 10 non-fast-forward retry');

// 11. edit during push stays dirty
await edit(A, 'n1', { body: 'v1' });
const origCommit = gh.createCommit.bind(gh);
gh.createCommit = async (...a) => { await edit(A, 'n1', { body: 'v2' }); return origCommit(...a); };
await A.sync.sync(); gh.createCommit = origCommit;
assert.equal((await A.store.getNote('n1')).dirty, true, 'still dirty');
await A.sync.sync();
assert.ok(repoText('notes/n1.md').endsWith('v2'));
console.log('ok 11 edits during push are not lost');

// 12. crypto + markdown round trip
const { encryptSecret, decryptSecret } = await import(`${DEV.devA}/crypto.js`);
const blob = await encryptSecret('github_pat_abc', 'hunter22');
assert.equal(await decryptSecret(blob, 'hunter22'), 'github_pat_abc');
await assert.rejects(decryptSecret(blob, 'nope'), /Wrong passphrase/);
const { serialize, parse } = await import(`${DEV.devA}/markdown.js`);
const note = { id: 'z', title: 'He said "hi": ok', body: '\n# x\n\n---\nnot fm', tags: ['a b', 'c'], created: 'c1', updated: 'u1' };
const p = parse(serialize(note), 'z');
assert.deepEqual({ ...p }, { title: note.title, body: note.body, tags: note.tags, created: 'c1', updated: 'u1' });
assert.equal(parse('# Hello\nbody', 'f').title, 'Hello');
console.log('ok 12 crypto + markdown round trip');

// 13. "Add a device" invites
const inv = await import(`${DEV.devA}/crypto.js`);
const code = inv.randomCode();
assert.match(inv.formatCode(code), /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
const payload = { owner: 'me', repo: 'notes-data', branch: 'main', token: 'github_pat_xyz', expires: Date.now() + 60000 };
const data = await inv.encryptInvite(payload, code);
assert.match(data, /^[A-Za-z0-9_-]+$/, 'URL-safe');
assert.ok(!data.includes('github_pat'), 'token not readable');
assert.deepEqual(await inv.decryptInvite(data, inv.formatCode(code).toLowerCase()), payload);
await assert.rejects(inv.decryptInvite(data, inv.randomCode()), /Wrong code/);
await assert.rejects(inv.decryptInvite(await inv.encryptInvite({ ...payload, expires: Date.now() - 1 }, code), code), /expired/);
await assert.rejects(inv.decryptInvite('abc', code), /damaged/);
console.log('ok 13 add-a-device invite crypto');

// ---- folders ----
const move = (dev, id, changes) => dev.store.updateNote(id, n => Object.assign(n, changes, { version: n.version + 1, dirty: true }));
const lastMsg = () => gh.log()[0].message;

// 14. moving a note into a folder: one commit, new path, old path gone; other device follows
await A.store.putNote({ ...mk('f1', 'F1', 'first'), dir: '' });
await A.sync.sync();
let commitsBefore = gh.log().length;
await move(A, 'f1', { dir: 'Work/Projects' });
await A.sync.sync();
assert.equal(gh.log().length, commitsBefore + 1, 'one commit');
assert.ok(repoFiles()['notes/Work/Projects/f1.md'] && !repoFiles()['notes/f1.md']);
assert.match(lastMsg(), /^Move "F1" to Work\/Projects$/);
await B.sync.sync();
assert.equal((await B.store.getNote('f1')).dir, 'Work/Projects');
assert.equal((await B.store.getNote('f1')).dirty, false);
console.log('ok 14 move note into a folder');

// 15. empty folders sync through .keep files
await A.sync.setFolderOps({ 'Empty/Sub': 'add' });
assert.ok(await A.sync.hasDirty(), 'folder change counts as unsynced');
await A.sync.sync();
assert.equal(repoText('notes/Empty/Sub/.keep'), '');
assert.match(lastMsg(), /Create folder "Empty\/Sub"/);
assert.ok(!(await A.sync.hasDirty()), 'folder ops cleared after push');
await B.sync.sync();
assert.ok((await B.sync.keptFolders()).has('Empty/Sub'));
await B.sync.setFolderOps({ 'Empty/Sub': 'del' });
assert.ok(!(await B.sync.keptFolders()).has('Empty/Sub'), 'pending delete hides it locally');
await B.sync.sync();
assert.ok(!repoFiles()['notes/Empty/Sub/.keep']);
await A.sync.sync();
assert.ok(!(await A.sync.keptFolders()).has('Empty/Sub'));
console.log('ok 15 empty folders via .keep');

// 16. renaming a folder moves every note inside, in one commit
await B.store.putNote({ ...mk('f2', 'F2', 'second'), dir: 'Work/Projects/2026' });
await B.sync.setFolderOps({ 'Work/Plans': 'add' });
await B.sync.sync();
await A.sync.sync();
commitsBefore = gh.log().length;
for (const n of await A.store.allNotes()) if (n.dir === 'Work' || n.dir?.startsWith('Work/')) await move(A, n.id, { dir: 'Office' + n.dir.slice(4) });
await A.sync.setFolderOps({ 'Work/Plans': 'del', 'Office/Plans': 'add' });
await A.sync.sync();
assert.equal(gh.log().length, commitsBefore + 1, 'one commit');
const paths = Object.keys(repoFiles());
assert.ok(paths.includes('notes/Office/Projects/f1.md') && paths.includes('notes/Office/Projects/2026/f2.md') && paths.includes('notes/Office/Plans/.keep'), paths.join(' '));
assert.ok(!paths.some(p => p.startsWith('notes/Work/')), 'nothing left in Work');
await B.sync.sync();
assert.equal((await B.store.getNote('f2')).dir, 'Office/Projects/2026');
console.log('ok 16 rename folder');

// 17. trash keeps the folder; restore puts the note back
await move(A, 'f1', { folder: 'trash' });
await A.sync.sync();
assert.ok(repoFiles()['trash/Office/Projects/f1.md'] && !repoFiles()['notes/Office/Projects/f1.md']);
assert.match(lastMsg(), /^Trash "F1"/);
await move(A, 'f1', { folder: 'notes' });
await A.sync.sync();
assert.ok(repoFiles()['notes/Office/Projects/f1.md']);
assert.match(lastMsg(), /^Restore "F1"/);
console.log('ok 17 trash and restore keep the folder');

// 18. conflict copy stays in the same folder
await B.sync.sync();
await edit(A, 'f1', { body: 'A edit' });
await edit(B, 'f1', { body: 'B edit' });
await A.sync.sync();
B.conflicts.length = 0;
await B.sync.sync();
assert.equal(B.conflicts.length, 1);
const fcopy = await B.store.getNote(B.conflicts[0].copyId);
assert.equal(fcopy.dir, 'Office/Projects');
assert.ok(Object.keys(repoFiles()).includes(`notes/Office/Projects/${fcopy.id}.md`));
console.log('ok 18 conflict copy keeps the folder');

{
// 19. history follows the note across moves (renames), even from a device that never saw them
const cur = (await A.store.getNote('f1')).basePath;
const hist = await A.sync.noteHistory('f1', [cur]);
const msgs = hist.map(h => h.message);
assert.ok(msgs.some(m => /Create "F1"/.test(m)) && msgs.some(m => /Move "F1"/.test(m)) && msgs.some(m => /Trash "F1"/.test(m)), msgs.join(' | '));
const first = hist[hist.length - 1];
const v = await A.sync.versionAt('f1', first.sha, [first.path, ...first.paths]);
assert.equal(v.body, 'first'); assert.equal(v.dir, '');
console.log('ok 19 history follows moves');

// 20. a permanently deleted note in a folder is recovered into that folder
await A.sync.sync();
await A.store.updateNote('f2', n => Object.assign(n, { pendingDelete: true, dirty: true, version: n.version + 1 }));
await A.sync.sync();
assert.ok(!repoFiles()['notes/Office/Projects/2026/f2.md']);
const del = await A.sync.recentlyDeleted((await A.store.allNotes()).map(n => n.id));
const f2 = del.find(d => d.id === 'f2');
assert.ok(f2, 'found'); assert.equal(f2.dir, 'Office/Projects/2026'); assert.equal(f2.note.body, 'second');
console.log('ok 20 recover into its folder');
}

// 21. notes from before folders are untouched
const flat = (await B.store.allNotes()).filter(n => /^notes\/[^/]+\.md$/.test(n.basePath || ''));
assert.ok(flat.length > 0, 'some notes from earlier tests are at notes/<id>.md');
for (const n of flat) { assert.equal(n.dir, ''); assert.ok(repoFiles()[n.basePath]); }
console.log('ok 21 older notes unchanged');
console.log('ALL PASSED');
