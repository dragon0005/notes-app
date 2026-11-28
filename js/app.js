import * as store from './store.js';
import { encryptSecret, decryptSecret, randomCode, formatCode, encryptInvite, decryptInvite } from './crypto.js';
import { GitHub } from './github.js';
import { Sync, setFolderOps, keptFolders } from './sync.js';
import { cleanDir, cleanName, parentDir, baseName, joinDir, isWithin, withAncestors, rebase, prettyDir } from './folders.js';
import { render, newId } from './markdown.js';
import { createRichEditor } from './editor.js';

const CONFIG_KEY = 'notes-app:config';
const MODE_KEY = 'notes-app:mode';
const SPLIT_KEY = 'notes-app:split';
const EXPANDED_KEY = 'notes-app:expanded';
const LOCAL_SAVE_MS = 500;
const PUSH_IDLE_MS = 10000;
const PULL_EVERY_MS = 60000;
const SNAPSHOT_EVERY_MS = 5 * 60000;
const INVITE_MS = 30 * 60000; // "Add a device" links work for 30 minutes
const CONTENT = ['title', 'body', 'tags', 'created', 'updated', 'version', 'folder', 'dir'];

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter(k => k != null));
  return e;
};
const pick = (o, keys) => Object.fromEntries(keys.map(k => [k, o[k]]));
const fmtDate = iso => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');

const state = {
  config: null,
  token: null,
  gh: null,
  sync: null,
  notes: new Map(),
  currentId: null,
  view: 'notes',
  query: '',
  pending: new Map(), // id -> local-save timer
  lastSnap: new Map(),
  pushTimer: null,
  status: 'synced',
  keepDirs: new Set(), // folders that exist as .keep files (see sync.js)
  expanded: new Set((() => { try { return JSON.parse(localStorage.getItem(EXPANDED_KEY)) || []; } catch { return []; } })()),
};

// ---------- config ----------
function loadConfig() {
  try { return JSON.parse(localStorage.getItem(CONFIG_KEY)); } catch { return null; }
}
function saveConfig(cfg) { localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg)); state.config = cfg; }

// ---------- screens ----------
function showScreen(name) {
  for (const s of ['setup', 'lock', 'join', 'app']) $(`#screen-${s}`).hidden = s !== name;
  if (name === 'lock') {
    $('#lock-repo').textContent = `${state.config.owner}/${state.config.repo}`;
    setTimeout(() => $('#lock-form [name=pass]').focus(), 0);
  }
  if (name === 'join') setTimeout(() => $('#join-form [name=code]').focus(), 0);
  if (name === 'setup' && state.config) {
    const f = $('#setup-form');
    f.owner.value = state.config.owner;
    f.repo.value = state.config.repo;
  }
}

function showError(id, msg) {
  const e = $(id);
  e.textContent = msg || '';
  e.hidden = !msg;
}

$('#setup-form').addEventListener('submit', async ev => {
  ev.preventDefault();
  const f = ev.target;
  const owner = f.owner.value.trim();
  const repo = f.repo.value.trim();
  const token = f.token.value.trim();
  if (f.pass.value !== f.pass2.value) return showError('#setup-error', 'Passphrases do not match.');
  showError('#setup-error', '');
  const btn = f.querySelector('button[type=submit]');
  btn.disabled = true;
  btn.textContent = 'Connecting…';
  try {
    const gh = new GitHub({ token, owner, repo });
    const info = await gh.getRepo();
    if (!info.private && !confirm(`${owner}/${repo} is PUBLIC — anyone could read your notes. Continue anyway?`)) return;
    const old = state.config;
    if (old && (old.owner !== owner || old.repo !== repo)) {
      const dirty = (await store.allNotes()).some(n => n.dirty);
      if (!confirm(`Switching repository clears the notes cached on this device${dirty ? ' (including UNSYNCED changes)' : ''}. Continue?`)) return;
      await store.clearAll();
    }
    const secret = await encryptSecret(token, f.pass.value);
    saveConfig({ owner, repo, branch: info.default_branch || 'main', secret });
    f.reset();
    await start(token);
  } catch (e) {
    showError('#setup-error', e.status === 404 || e.status === 401
      ? 'Repository not found or token has no access to it.'
      : e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Connect';
  }
});

$('#lock-form').addEventListener('submit', async ev => {
  ev.preventDefault();
  const f = ev.target;
  const btn = f.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    const token = await decryptSecret(state.config.secret, f.pass.value);
    f.reset();
    showError('#lock-error', '');
    await start(token);
  } catch (e) {
    showError('#lock-error', e.message);
    f.pass.select();
  } finally {
    btn.disabled = false;
  }
});

$('#forgot').addEventListener('click', () => showScreen('setup'));

// ---------- joining from an "Add a device" link ----------
const joinData = () => (location.hash.startsWith('#join=') ? location.hash.slice(6) : null);
const clearJoinHash = () => history.replaceState(null, '', location.pathname + location.search);

$('#join-form').addEventListener('submit', async ev => {
  ev.preventDefault();
  const f = ev.target;
  if (f.pass.value !== f.pass2.value) return showError('#join-error', 'Passphrases do not match.');
  showError('#join-error', '');
  const btn = f.querySelector('button[type=submit]');
  btn.disabled = true;
  btn.textContent = 'Connecting…';
  try {
    const { owner, repo, branch, token } = await decryptInvite(joinData() || '', f.code.value);
    await new GitHub({ token, owner, repo }).getRepo(); // the token still works?
    const old = state.config;
    if (old && (old.owner !== owner || old.repo !== repo)) {
      const dirty = (await store.allNotes()).some(n => n.dirty);
      if (!confirm(`This browser is connected to ${old.owner}/${old.repo}. Switching to ${owner}/${repo} clears the notes cached here${dirty ? ' (including UNSYNCED changes)' : ''}. Continue?`)) return;
      await store.clearAll();
    }
    saveConfig({ owner, repo, branch: branch || 'main', secret: await encryptSecret(token, f.pass.value) });
    f.reset();
    clearJoinHash();
    await start(token);
  } catch (e) {
    showError('#join-error', e.status === 404 || e.status === 401
      ? 'The token in this link no longer works. Replace it on your other device (Settings → Replace token), then make a new link.'
      : e.message);
    if (/code/i.test(e.message)) f.code.select();
  } finally {
    btn.disabled = false;
    btn.textContent = 'Connect';
  }
});

$('#join-manual').addEventListener('click', () => { clearJoinHash(); showScreen(state.config ? 'lock' : 'setup'); });

// ---------- start / sync wiring ----------
let started = false;
async function start(token) {
  state.token = token;
  state.gh = new GitHub({ token, owner: state.config.owner, repo: state.config.repo });
  state.sync = new Sync(state.gh, state.config.branch);
  state.sync.beforeSync = flushAll;
  state.sync.addEventListener('status', e => setStatus(e.detail.state, e.detail.message));
  state.sync.addEventListener('changed', reloadNotes);
  state.sync.addEventListener('conflict', e => onConflicts(e.detail.conflicts));
  await reloadNotes();
  showScreen('app');
  setMode(localStorage.getItem(MODE_KEY));
  syncNow();
  if (!started) {
    started = true;
    setInterval(() => { if (navigator.onLine) syncNow(); }, PULL_EVERY_MS);
    window.addEventListener('focus', () => syncNow());
    window.addEventListener('online', () => syncNow());
    window.addEventListener('offline', () => setStatus('offline'));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') { flushAll().then(() => syncNow()); }
    });
    window.addEventListener('beforeunload', e => {
      if (state.pending.size) { flushAll(); e.preventDefault(); }
    });
  }
}

function syncNow() {
  if (!state.sync) return Promise.resolve();
  clearTimeout(state.pushTimer);
  return state.sync.sync().catch(err => console.warn('Sync failed:', err));
}

function schedulePush() {
  clearTimeout(state.pushTimer);
  state.pushTimer = setTimeout(syncNow, PUSH_IDLE_MS);
}

function setStatus(s, message) {
  if (s === 'synced' && state.pending.size) s = 'pending';
  state.status = s;
  const labels = { synced: 'Synced', pending: 'Unsynced changes', syncing: 'Syncing…', offline: 'Offline', error: 'Sync error' };
  const pill = $('#status');
  pill.textContent = labels[s] || s;
  pill.className = `pill ${s}`;
  pill.title = message || labels[s] || '';
}

// ---------- notes in memory ----------
async function reloadNotes() {
  const all = await store.allNotes();
  const next = new Map();
  for (const n of all) {
    const mem = state.notes.get(n.id);
    // Keep in-memory edits that haven't been written to IndexedDB yet.
    next.set(n.id, mem && state.pending.has(n.id) ? { ...n, ...pick(mem, CONTENT), dirty: true } : n);
  }
  for (const [id, mem] of state.notes) if (!next.has(id) && state.pending.has(id)) next.set(id, mem);
  state.notes = next;
  await refreshFolders();
  renderList();
  refreshEditorFromState();
}

const current = () => state.notes.get(state.currentId);

async function saveNow(id) {
  clearTimeout(state.pending.get(id));
  state.pending.delete(id);
  const m = state.notes.get(id);
  if (!m) return;
  await store.updateNote(id, n => {
    if (!n) n = { ...m, baseSha: null, basePath: null };
    Object.assign(n, pick(m, CONTENT));
    n.dirty = true;
    return n;
  });
  if (Date.now() - (state.lastSnap.get(id) || 0) > SNAPSHOT_EVERY_MS) {
    state.lastSnap.set(id, Date.now());
    await store.addRevision(id, { ...m, reason: 'Autosave' });
  }
}

function flushAll() { return Promise.all([...state.pending.keys()].map(saveNow)); }

function scheduleSave(id) {
  clearTimeout(state.pending.get(id));
  state.pending.set(id, setTimeout(() => saveNow(id), LOCAL_SAVE_MS));
  schedulePush();
}

// Applies content changes to a note in memory and queues save + push.
function touch(n, changes) {
  Object.assign(n, changes, { updated: new Date().toISOString(), version: (n.version || 0) + 1, dirty: true });
  scheduleSave(n.id);
  setStatus('pending');
}

// ---------- list ----------
function matchesQuery(n) {
  const q = state.query.toLowerCase();
  return !q || `${n.title}\n${n.body}\n${(n.tags || []).join(' ')}`.toLowerCase().includes(q);
}

function visibleNotes() {
  return [...state.notes.values()]
    .filter(n => !n.pendingDelete && n.folder === (state.view === 'trash' ? 'trash' : 'notes'))
    .filter(matchesQuery)
    .sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));
}

const noteSnippet = n => (n.body || '').replace(/<[^>]*>/g, '').replace(/\\$/gm, '').replace(/[#>*_`~\-[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, 90);

// Short date for the compact Recent list: time today, "Nov 27" this year, else "Nov 27, 2025".
function shortDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(undefined, { timeStyle: 'short' });
  return d.toLocaleDateString(undefined, d.getFullYear() === now.getFullYear() ? { month: 'short', day: 'numeric' } : { dateStyle: 'medium' });
}

// Recent: one line per note (title + short date); folder, tags and full date in the tooltip.
function recentRow(n) {
  const details = [n.dir ? prettyDir(n.dir) : 'No folder', fmtDate(n.updated), (n.tags || []).join(', ')].filter(Boolean).join(' · ');
  const li = el('li', { className: `note-item compact${n.id === state.currentId ? ' active' : ''}`, tabIndex: 0, title: details },
    el('span', { className: 'note-name', textContent: n.title || 'Untitled' }),
    n.dirty ? el('span', { className: 'dot', title: 'Not yet on GitHub' }) : null,
    el('span', { className: 'note-when muted', textContent: shortDate(n.updated) }));
  li.dataset.id = n.id;
  li.addEventListener('click', () => openNote(n.id));
  li.addEventListener('keydown', e => { if (e.key === 'Enter') openNote(n.id); });
  makeDraggable(li, 'note', n.id);
  return li;
}

function noteRow(n) {
  if (state.view === 'notes') return recentRow(n);
  const meta = [n.dir ? prettyDir(n.dir) : '', fmtDate(n.updated), (n.tags || []).join(', ')].filter(Boolean).join(' · ');
  const li = el('li', { className: `note-item${n.id === state.currentId ? ' active' : ''}`, tabIndex: 0 },
    el('div', { className: 'note-title' },
      el('span', { textContent: n.title || 'Untitled' }),
      n.dirty ? el('span', { className: 'dot', title: 'Not yet on GitHub' }) : null),
    // Recent shows just the title and details; Trash also shows the start of the text.
    state.view === 'trash' ? el('div', { className: 'note-snippet muted', textContent: noteSnippet(n) || ' ' }) : null,
    el('div', { className: 'note-date muted small', textContent: meta }));
  li.dataset.id = n.id;
  li.addEventListener('click', () => openNote(n.id));
  li.addEventListener('keydown', e => { if (e.key === 'Enter') openNote(n.id); });
  if (n.folder === 'notes') makeDraggable(li, 'note', n.id);
  return li;
}

function renderList() {
  if (state.view === 'deleted') return; // rendered by loadDeleted()
  const ul = $('#note-list');
  ul.replaceChildren();
  const notes = visibleNotes();
  if (!notes.length) {
    ul.append(el('li', { className: 'empty-item muted', textContent: state.view === 'trash' ? 'Trash is empty.' : state.query ? 'No matches.' : 'No notes yet.' }));
  }
  for (const n of notes) ul.append(noteRow(n));
  if (state.view === 'notes') renderTree();
}

// ---------- folders ----------
const activeNotes = () => [...state.notes.values()].filter(n => !n.pendingDelete && n.folder === 'notes');

async function refreshFolders() {
  try { state.keepDirs = await keptFolders(); } catch { state.keepDirs = new Set(); }
}

/** Every folder: ones with a .keep file, ones holding notes, and all their parents. */
function allFolders() {
  const set = new Set();
  for (const d of state.keepDirs) withAncestors(d).forEach(x => set.add(x));
  for (const n of activeNotes()) if (n.dir) withAncestors(n.dir).forEach(x => set.add(x));
  return [...set].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
}

const saveExpanded = () => { try { localStorage.setItem(EXPANDED_KEY, JSON.stringify([...state.expanded])); } catch {} };
const expandTo = dir => { if (dir) withAncestors(dir).forEach(d => state.expanded.add(d)); saveExpanded(); };

function renderTree() {
  const ul = $('#folder-tree');
  ul.replaceChildren();
  const searching = !!state.query;
  const notes = activeNotes().filter(matchesQuery)
    .sort((a, b) => (a.title || 'Untitled').localeCompare(b.title || 'Untitled', undefined, { numeric: true, sensitivity: 'base' }));
  const folders = allFolders();
  const children = new Map();
  for (const d of folders) {
    const p = parentDir(d);
    if (!children.has(p)) children.set(p, []);
    children.get(p).push(d);
  }
  const byDir = new Map();
  for (const n of notes) {
    const d = n.dir || '';
    if (!byDir.has(d)) byDir.set(d, []);
    byDir.get(d).push(n);
  }
  const countIn = dir => notes.filter(n => n.dir && isWithin(n.dir, dir)).length;

  const addNotes = (dir, depth) => {
    for (const n of byDir.get(dir) || []) {
      const li = el('li', { className: `tree-note${n.id === state.currentId ? ' active' : ''}`, tabIndex: 0, role: 'treeitem' },
        el('span', { className: 'tree-icon', textContent: '📄' }),
        el('span', { className: 'tree-name', textContent: n.title || 'Untitled' }),
        n.dirty ? el('span', { className: 'dot', title: 'Not yet on GitHub' }) : null);
      li.style.setProperty('--depth', depth);
      li.dataset.id = n.id;
      li.dataset.dir = dir;
      li.addEventListener('click', () => openNote(n.id));
      li.addEventListener('keydown', e => { if (e.key === 'Enter') openNote(n.id); });
      makeDraggable(li, 'note', n.id);
      makeDropTarget(li, dir);
      ul.append(li);
    }
  };
  const addFolder = (dir, depth) => {
    const count = countIn(dir);
    if (searching && !count) return;
    const open = searching || state.expanded.has(dir);
    const more = el('button', { className: 'tree-more icon', textContent: '⋯', title: 'Folder actions', type: 'button' });
    more.setAttribute('aria-label', `Actions for folder ${baseName(dir)}`);
    const li = el('li', { className: 'tree-folder', tabIndex: 0, role: 'treeitem' },
      el('span', { className: 'tree-caret', textContent: open ? '▾' : '▸' }),
      el('span', { className: 'tree-icon', textContent: open ? '📂' : '📁' }),
      el('span', { className: 'tree-name', textContent: baseName(dir) }),
      el('span', { className: 'tree-count muted small', textContent: count ? String(count) : '' }),
      more);
    li.setAttribute('aria-expanded', String(open));
    li.style.setProperty('--depth', depth);
    li.dataset.dir = dir;
    const toggle = () => {
      if (state.expanded.has(dir)) state.expanded.delete(dir); else state.expanded.add(dir);
      saveExpanded();
      renderTree();
    };
    li.addEventListener('click', e => { if (!e.target.closest('.tree-more')) toggle(); });
    li.addEventListener('keydown', e => {
      if (e.target !== li) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
      if (e.key === 'ArrowRight' && !open) toggle();
      if (e.key === 'ArrowLeft' && open) toggle();
    });
    more.addEventListener('click', e => { e.stopPropagation(); openFolderMenu(dir, more); });
    makeDraggable(li, 'folder', dir);
    makeDropTarget(li, dir);
    ul.append(li);
    if (open) {
      for (const c of children.get(dir) || []) addFolder(c, depth + 1);
      addNotes(dir, depth + 1);
    }
  };

  for (const d of children.get('') || []) addFolder(d, 0);
  addNotes('', 0);
  if (!ul.children.length) {
    ul.append(el('li', { className: 'empty-item muted', textContent: searching ? 'No matches.' : 'No folders yet. Press + Folder to make one.' }));
  }
}

// Drag and drop: notes onto folders, folders into folders. The tree's empty space = no folder.
let dragging = null;
function makeDraggable(li, kind, value) {
  li.draggable = true;
  li.addEventListener('dragstart', e => {
    dragging = { kind, value };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', kind === 'note' ? (state.notes.get(value)?.title || 'Note') : value);
    li.classList.add('dragging');
  });
  li.addEventListener('dragend', () => {
    dragging = null;
    li.classList.remove('dragging');
    $$('.drop').forEach(x => x.classList.remove('drop'));
  });
}

function canDrop(dir) {
  if (!dragging) return false;
  if (dragging.kind === 'note') return (state.notes.get(dragging.value)?.dir || '') !== dir;
  const from = dragging.value;
  return !isWithin(dir, from) && parentDir(from) !== dir;
}

function makeDropTarget(node, dir) {
  node.addEventListener('dragover', e => {
    if (!canDrop(dir)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    $$('.drop').forEach(x => x !== node && x.classList.remove('drop'));
    node.classList.add('drop');
  });
  node.addEventListener('dragleave', e => { if (!node.contains(e.relatedTarget)) node.classList.remove('drop'); });
  node.addEventListener('drop', e => {
    if (!canDrop(dir)) return;
    e.preventDefault();
    e.stopPropagation();
    node.classList.remove('drop');
    const d = dragging;
    dragging = null;
    if (d.kind === 'note') moveNotesTo([d.value], dir);
    else moveFolder(d.value, joinDir(dir, baseName(d.value))).catch(err => alert(err.message));
  });
}
makeDropTarget($('#folder-tree'), '');

/** Moves notes to folder `dir` without changing their "updated" time. */
async function setNoteDir(n, dir, reason = 'Before move') {
  if ((n.dir || '') === dir) return;
  if (state.pending.has(n.id)) await saveNow(n.id);
  await store.addRevision(n.id, { ...n, reason });
  Object.assign(n, { dir, version: (n.version || 0) + 1, dirty: true });
  await saveNow(n.id);
}

async function moveNotesTo(ids, dir) {
  for (const id of ids) {
    const n = state.notes.get(id);
    if (n) await setNoteDir(n, dir);
  }
  expandTo(dir);
  afterFolderChange();
}

function afterFolderChange() {
  renderList();
  refreshEditorFromState();
  setStatus('pending');
  schedulePush();
}

async function createFolder(dir) {
  dir = cleanDir(dir);
  if (!dir) throw new Error('Folder name is empty.');
  if (!allFolders().includes(dir)) await setFolderOps({ [dir]: 'add' });
  await refreshFolders();
  expandTo(parentDir(dir));
  return dir;
}

/** Renames or moves a folder: every note and subfolder inside moves with it. */
async function moveFolder(from, to) {
  to = cleanDir(to);
  if (!to || to === from) return;
  if (isWithin(to, from)) throw new Error('A folder can’t be moved inside itself.');
  if (allFolders().includes(to)) throw new Error(`There is already a folder called "${prettyDir(to)}".`);
  for (const n of activeNotes()) if (n.dir && isWithin(n.dir, from)) await setNoteDir(n, rebase(n.dir, from, to));
  const ops = {};
  for (const k of state.keepDirs) if (isWithin(k, from)) { ops[k] = 'del'; ops[rebase(k, from, to)] = 'add'; }
  if (!Object.keys(ops).length) ops[to] = 'add'; // keep the folder even if it was only implied by notes
  await setFolderOps(ops);
  await refreshFolders();
  state.expanded = new Set([...state.expanded].map(d => (isWithin(d, from) ? rebase(d, from, to) : d)));
  expandTo(parentDir(to));
  afterFolderChange();
}

async function deleteFolder(dir) {
  const inside = activeNotes().filter(n => n.dir && isWithin(n.dir, dir));
  if (inside.length && !confirm(`Delete folder "${prettyDir(dir)}"?\n\nIts ${inside.length} note${inside.length > 1 ? 's' : ''} (including subfolders) will move to Trash, where you can restore them.`)) return;
  for (const n of inside) {
    if (state.pending.has(n.id)) await saveNow(n.id);
    await store.addRevision(n.id, { ...n, reason: 'Before delete' });
    Object.assign(n, { folder: 'trash', version: (n.version || 0) + 1, dirty: true });
    await saveNow(n.id);
    if (state.currentId === n.id) { state.currentId = null; closeEditor(); }
  }
  const ops = {};
  for (const k of state.keepDirs) if (isWithin(k, dir)) ops[k] = 'del';
  await setFolderOps(ops);
  await refreshFolders();
  afterFolderChange();
}

// Folder "⋯" menu
function openFolderMenu(dir, anchor) {
  const m = $('#folder-menu');
  m.dataset.dir = dir;
  m.hidden = false;
  const r = anchor.getBoundingClientRect();
  m.style.top = `${Math.max(8, Math.min(r.bottom + 4, innerHeight - m.offsetHeight - 8))}px`;
  m.style.left = `${Math.max(8, Math.min(r.right - m.offsetWidth, innerWidth - m.offsetWidth - 8))}px`;
  m.querySelector('button').focus();
}
const closeFolderMenu = () => { $('#folder-menu').hidden = true; };
document.addEventListener('pointerdown', e => {
  if (!$('#folder-menu').hidden && !e.target.closest('#folder-menu, .tree-more')) closeFolderMenu();
});
$('#folder-menu').addEventListener('keydown', e => { if (e.key === 'Escape') closeFolderMenu(); });
$$('#folder-menu [data-act]').forEach(b => b.addEventListener('click', async () => {
  const dir = $('#folder-menu').dataset.dir;
  closeFolderMenu();
  try {
    if (b.dataset.act === 'note') { expandTo(dir); await newNote(dir); }
    if (b.dataset.act === 'sub') {
      const name = prompt(`Name of the new folder inside "${prettyDir(dir)}":`);
      if (name != null) { const d = await createFolder(joinDir(dir, cleanName(name))); expandTo(d); afterFolderChange(); }
    }
    if (b.dataset.act === 'rename') {
      const name = prompt('New folder name:', baseName(dir));
      if (name != null) await moveFolder(dir, joinDir(parentDir(dir), cleanName(name)));
    }
    if (b.dataset.act === 'delete') await deleteFolder(dir);
  } catch (err) {
    alert(err.message);
  }
}));

$('#btn-new-folder').addEventListener('click', async () => {
  const name = prompt('New folder name (use / for a folder inside another, e.g. Work/Ideas):');
  if (name == null) return;
  try { await createFolder(name); afterFolderChange(); } catch (err) { alert(err.message); }
});

// Folder picker (📁 button in the note)
function openFolderPicker() {
  const n = current();
  if (!n || n.folder === 'trash') return;
  const ul = $('#folder-pick-list');
  ul.replaceChildren();
  const cur = n.dir || '';
  for (const d of ['', ...allFolders()]) {
    const depth = d ? d.split('/').length : 0;
    const b = el('button', { type: 'button', className: `pick${d === cur ? ' active' : ''}` },
      el('span', { textContent: d ? '📁' : '📄' }), el('span', { textContent: d ? baseName(d) : 'No folder' }));
    b.style.setProperty('--depth', Math.max(0, depth - 1));
    b.addEventListener('click', async () => {
      $('#dlg-folder').close();
      await moveNotesTo([n.id], d);
    });
    ul.append(el('li', {}, b));
  }
  $('#folder-new-form').reset();
  showError('#folder-pick-error', '');
  $('#dlg-folder').showModal();
}
$('#btn-folder').addEventListener('click', openFolderPicker);
$('#folder-new-form').addEventListener('submit', async ev => {
  ev.preventDefault();
  const n = current();
  try {
    const dir = await createFolder(ev.target.path.value);
    $('#dlg-folder').close();
    if (n) await moveNotesTo([n.id], dir); else afterFolderChange();
  } catch (err) {
    showError('#folder-pick-error', err.message);
  }
});

// Splitter between Recent and Folders
function applySplit(f) {
  f = Math.min(0.85, Math.max(0.15, f));
  $('#lists').style.setProperty('--split', String(f));
  return f;
}
applySplit(Number(localStorage.getItem(SPLIT_KEY)) || 0.5);
{
  const sp = $('#splitter');
  const save = f => { try { localStorage.setItem(SPLIT_KEY, String(f)); } catch {} };
  const fromY = y => { const r = $('#lists').getBoundingClientRect(); return (y - r.top) / r.height; };
  sp.addEventListener('pointerdown', e => {
    e.preventDefault();
    sp.setPointerCapture(e.pointerId);
    sp.classList.add('active');
  });
  sp.addEventListener('pointermove', e => { if (sp.hasPointerCapture(e.pointerId)) applySplit(fromY(e.clientY)); });
  const end = e => {
    if (!sp.hasPointerCapture(e.pointerId)) return;
    sp.releasePointerCapture(e.pointerId);
    sp.classList.remove('active');
    save(applySplit(fromY(e.clientY)));
  };
  sp.addEventListener('pointerup', end);
  sp.addEventListener('pointercancel', end);
  sp.addEventListener('dblclick', () => save(applySplit(0.5)));
  sp.addEventListener('keydown', e => {
    const f = Number($('#lists').style.getPropertyValue('--split')) || 0.5;
    if (e.key === 'ArrowUp') { e.preventDefault(); save(applySplit(f - 0.05)); }
    if (e.key === 'ArrowDown') { e.preventDefault(); save(applySplit(f + 0.05)); }
  });
}

function setView(view) {
  state.view = view;
  $$('#sidebar .tabs button').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  $('#btn-new').hidden = view !== 'notes';
  $('#search').hidden = view === 'deleted';
  $('#lists').classList.toggle('single', view !== 'notes');
  if (view === 'deleted') loadDeleted(); else renderList();
}

async function loadDeleted() {
  const ul = $('#note-list');
  ul.replaceChildren(el('li', { className: 'empty-item muted', textContent: 'Searching GitHub history…' }));
  try {
    const items = await state.sync.recentlyDeleted([...state.notes.keys()]);
    if (state.view !== 'deleted') return;
    ul.replaceChildren();
    if (!items.length) ul.append(el('li', { className: 'empty-item muted', textContent: 'No permanently deleted notes found in recent history.' }));
    for (const it of items) {
      const btn = el('button', { textContent: 'Recover', className: 'small-btn' });
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        const now = new Date().toISOString();
        const n = { id: it.id, ...it.note, folder: 'notes', dir: it.dir || '', updated: now, version: 1, dirty: true, baseSha: null, basePath: null };
        await store.putNote(n);
        state.notes.set(n.id, n);
        btn.textContent = 'Recovered';
        syncNow();
      });
      ul.append(el('li', { className: 'note-item' },
        el('div', { className: 'note-title' }, el('span', { textContent: it.note.title || 'Untitled' })),
        el('div', { className: 'note-snippet muted', textContent: (it.note.body || '').slice(0, 90) }),
        el('div', { className: 'note-date muted small' }, `Deleted ${fmtDate(it.deletedAt)} `, btn)));
    }
  } catch (e) {
    ul.replaceChildren(el('li', { className: 'empty-item error', textContent: `Could not load history: ${e.message}` }));
  }
}

// ---------- editor ----------
function openNote(id) {
  state.currentId = id;
  renderList();
  refreshEditorFromState(true);
  document.body.classList.add('show-editor');
}

function closeEditor() {
  document.body.classList.remove('show-editor');
}

// Visual editor. `rich.noteId`/`rich.md` remember which note and which Markdown
// the editor currently holds, so background syncs don't reset the cursor.
const rich = {
  api: createRichEditor($('#rich'), $('#toolbar'), {
    placeholder: 'Start writing…',
    onShiftTabOut: () => $('#title').focus(),
    onChange: md => {
      const n = current();
      if (!n || n.folder === 'trash' || rich.noteId !== n.id) return;
      if (md === rich.md) return; // nothing actually changed
      rich.md = md;
      touch(n, { body: md });
      $('#saved-at').textContent = 'Not yet on GitHub';
      clearTimeout(rich.listTimer);
      rich.listTimer = setTimeout(renderList, 200);
    },
  }),
  noteId: null,
  md: null,
  listTimer: null,
};
const mode = () => ($('#panes').classList.contains('mode-markdown') ? 'markdown' : 'visual');

function loadRich(n, force) {
  if (!force && rich.noteId === n.id && rich.md === (n.body || '')) return;
  rich.api.setMarkdown(n.body || '');
  rich.noteId = n.id;
  rich.md = n.body || '';
}

function refreshEditorFromState(force = false) {
  const n = current();
  $('#editor').hidden = !n;
  $('#empty').hidden = !!n;
  if (!n) { state.currentId = null; rich.noteId = null; return; }
  const inTrash = n.folder === 'trash';
  const title = $('#title');
  const body = $('#body');
  const tags = $('#tags');
  const tagText = (n.tags || []).join(', ');
  // Only overwrite the inputs if content actually differs (e.g. updated from GitHub).
  if (force || title.value !== (n.title || '')) title.value = n.title || '';
  if (force || tags.value.split(',').map(t => t.trim()).filter(Boolean).join(', ') !== tagText) tags.value = tagText;
  if (mode() === 'visual') loadRich(n, force);
  else if (force || body.value !== (n.body || '')) {
    const pos = body.selectionStart;
    body.value = n.body || '';
    if (!force && document.activeElement === body) body.setSelectionRange(pos, pos);
  }
  [title, body, tags].forEach(i => { i.readOnly = inTrash; });
  rich.api.setEditable(!inTrash);
  $('#btn-trash').hidden = inTrash;
  $('#btn-restore').hidden = !inTrash;
  $('#btn-purge').hidden = !inTrash;
  $('#folder-label').textContent = prettyDir(n.dir || '');
  $('#btn-folder').disabled = inTrash;
  $('#btn-folder').title = inTrash ? `In folder ${prettyDir(n.dir || '')} (restore the note to move it)` : 'Move to a folder';
  $('#saved-at').textContent = n.dirty ? 'Not yet on GitHub' : `Saved ${fmtDate(n.updated)}`;
}

function setMode(m) {
  if (m !== 'markdown') m = 'visual';
  localStorage.setItem(MODE_KEY, m);
  $('#panes').className = `panes mode-${m}`;
  $('#toolbar').hidden = m !== 'visual';
  $$('[data-mode]').forEach(b => b.classList.toggle('active', b.dataset.mode === m));
  const n = current();
  if (n) {
    if (m === 'visual') loadRich(n, true);
    else $('#body').value = n.body || '';
  }
}

// Title and tags (the body is handled by the visual editor or the Markdown box).
function onMetaInput() {
  const n = current();
  if (!n || n.folder === 'trash') return;
  touch(n, {
    title: $('#title').value,
    tags: $('#tags').value.split(',').map(t => t.trim()).filter(Boolean),
  });
  $('#saved-at').textContent = 'Not yet on GitHub';
  renderList();
}

let listTimer;
$('#title').addEventListener('input', onMetaInput);
$('#tags').addEventListener('input', onMetaInput);
// Enter or Tab in the title jumps straight into the note text (skipping folder, tags and toolbar).
$('#title').addEventListener('keydown', e => {
  if (e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey)) {
    e.preventDefault();
    if (mode() === 'visual') rich.api.focus(); else $('#body').focus();
  }
});
$('#body').addEventListener('input', () => {
  const n = current();
  if (!n || n.folder === 'trash') return;
  touch(n, { body: $('#body').value });
  $('#saved-at').textContent = 'Not yet on GitHub';
  clearTimeout(listTimer);
  listTimer = setTimeout(renderList, 150);
});
$('#body').addEventListener('keydown', e => {
  if (e.key === 'Tab' && e.shiftKey && !e.metaKey && !e.ctrlKey) { e.preventDefault(); $('#title').focus(); return; }
  if (e.key === 'Tab' && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    document.execCommand('insertText', false, '  ');
  }
});

async function newNote(dir = '') {
  if (state.view !== 'notes') setView('notes');
  const now = new Date().toISOString();
  const n = { id: newId(), title: '', body: '', tags: [], created: now, updated: now, folder: 'notes', dir, version: 1, dirty: true, baseSha: null, basePath: null };
  await store.putNote(n);
  state.notes.set(n.id, n);
  state.query = '';
  $('#search').value = '';
  openNote(n.id);
  $('#title').focus();
  setStatus('pending');
  schedulePush();
}

async function moveNote(id, folder) {
  const n = state.notes.get(id);
  if (!n) return;
  await saveNow(id);
  await store.addRevision(id, { ...n, reason: folder === 'trash' ? 'Before delete' : 'Before restore' });
  touch(n, { folder });
  await saveNow(id);
  if (state.currentId === id) { state.currentId = null; closeEditor(); }
  renderList();
  refreshEditorFromState();
  syncNow();
}

async function purgeNote(id) {
  const n = state.notes.get(id);
  if (!n || !confirm(`Permanently delete "${n.title || 'Untitled'}"?\n\nIt can still be recovered later from the Recover tab (GitHub history).`)) return;
  clearTimeout(state.pending.get(id));
  state.pending.delete(id);
  await store.addRevision(id, { ...n, reason: 'Before permanent delete' });
  if (!n.basePath) {
    await store.deleteNote(id);
    state.notes.delete(id);
  } else {
    n.pendingDelete = true;
    n.dirty = true;
    await store.updateNote(id, r => (r ? Object.assign(r, { pendingDelete: true, dirty: true }) : undefined));
  }
  state.currentId = null;
  closeEditor();
  renderList();
  refreshEditorFromState();
  syncNow();
}

function onConflicts(conflicts) {
  const banner = $('#banner');
  const names = conflicts.map(c => `"${c.title || 'Untitled'}"`).join(', ');
  banner.replaceChildren(
    el('span', { textContent: `${names} changed on another device while you edited here. Your version was kept as a separate "(conflict …)" note — nothing was lost.` }),
    el('button', { className: 'icon', textContent: '✕', onclick: () => { banner.hidden = true; } }));
  banner.hidden = false;
  const mine = conflicts.find(c => c.originalId === state.currentId);
  if (mine) {
    // Keep the user in their own text.
    store.getNote(mine.copyId).then(copy => {
      if (!copy) return;
      state.notes.set(copy.id, copy);
      openNote(copy.id);
    });
  }
}

// ---------- history dialog ----------
const hist = { src: 'github', items: [], selected: null, view: 'content' };

async function openHistory() {
  const n = current();
  if (!n) return;
  await saveNow(n.id);
  hist.selected = null;
  $('#history-title').textContent = `History — ${n.title || 'Untitled'}`;
  $('#btn-restore-version').disabled = true;
  $('#history-content').replaceChildren('Pick a version on the left.');
  $('#history-content').className = 'history-content muted';
  $('#dlg-history').showModal();
  loadHistory(hist.src);
}

async function loadHistory(src) {
  hist.src = src;
  $$('#dlg-history .tabs button').forEach(b => b.classList.toggle('active', b.dataset.src === src));
  const ul = $('#history-items');
  const n = current();
  ul.replaceChildren(el('li', { className: 'empty-item muted', textContent: 'Loading…' }));
  try {
    if (src === 'github') {
      if (!n.basePath && !n.baseSha) {
        hist.items = [];
      } else {
        hist.items = (await state.sync.noteHistory(n.id, [n.basePath, ...(n.pastPaths || [])])).map(c => ({
          label: c.message.split('\n')[0], date: c.date, url: c.url,
          load: () => state.sync.versionAt(n.id, c.sha, [c.path, ...c.paths]),
        }));
      }
    } else {
      hist.items = (await store.getRevisions(n.id)).map(r => ({
        label: r.reason || 'Snapshot', date: r.at,
        load: async () => ({ title: r.title, body: r.body, tags: r.tags }),
      }));
    }
    if (hist.src !== src) return;
    ul.replaceChildren();
    if (!hist.items.length) ul.append(el('li', { className: 'empty-item muted', textContent: src === 'github' ? 'Not on GitHub yet.' : 'No local snapshots yet.' }));
    hist.items.forEach((it, i) => {
      const li = el('li', { className: 'note-item', tabIndex: 0 },
        el('div', { className: 'note-title' }, el('span', { textContent: it.label })),
        el('div', { className: 'note-date muted small', textContent: fmtDate(it.date) + (i === 0 && src === 'github' ? ' · latest' : '') }));
      li.addEventListener('click', () => selectVersion(it, li));
      li.addEventListener('keydown', e => { if (e.key === 'Enter') selectVersion(it, li); });
      ul.append(li);
    });
  } catch (e) {
    ul.replaceChildren(el('li', { className: 'empty-item error', textContent: e.message }));
  }
}

async function selectVersion(it, li) {
  $$('#history-items .note-item').forEach(x => x.classList.toggle('active', x === li));
  const box = $('#history-content');
  box.className = 'history-content muted';
  box.textContent = 'Loading…';
  $('#btn-restore-version').disabled = true;
  try {
    const v = await it.load();
    hist.selected = v;
    $('#btn-restore-version').disabled = !v;
    renderVersion();
  } catch (e) {
    box.textContent = e.message;
  }
}

function renderVersion() {
  const box = $('#history-content');
  const v = hist.selected;
  $$('[data-hview]').forEach(b => b.classList.toggle('active', b.dataset.hview === hist.view));
  if (!v) { box.className = 'history-content muted'; box.textContent = 'The note did not exist in this version (deleted here).'; return; }
  box.className = 'history-content';
  if (hist.view === 'content') {
    box.replaceChildren(el('h2', { textContent: v.title || 'Untitled' }));
    box.append(el('article', { className: 'markdown', innerHTML: render(v.body) }));
  } else {
    const n = current();
    const oldText = `# ${v.title || ''}\n\n${v.body || ''}`;
    const curText = `# ${n.title || ''}\n\n${n.body || ''}`;
    const pre = el('pre', { className: 'diff' });
    const parts = window.Diff.diffLines(oldText, curText);
    if (parts.length === 1 && !parts[0].added && !parts[0].removed) pre.append('Identical to the current version.');
    for (const p of parts) pre.append(el('span', { className: p.added ? 'add' : p.removed ? 'del' : 'same', textContent: p.value }));
    box.replaceChildren(el('p', { className: 'muted small', textContent: 'Red = only in this old version · Green = only in the current note' }), pre);
  }
}

$('#btn-restore-version').addEventListener('click', async () => {
  const n = current();
  const v = hist.selected;
  if (!n || !v) return;
  await store.addRevision(n.id, { ...n, reason: 'Before restoring old version' });
  touch(n, { title: v.title, body: v.body, tags: v.tags || [] });
  await saveNow(n.id);
  $('#dlg-history').close();
  refreshEditorFromState(true);
  renderList();
  syncNow();
});

$$('#dlg-history .tabs button').forEach(b => b.addEventListener('click', () => loadHistory(b.dataset.src)));
$$('[data-hview]').forEach(b => b.addEventListener('click', () => { hist.view = b.dataset.hview; renderVersion(); }));
$$('dialog [data-close]').forEach(b => b.addEventListener('click', () => b.closest('dialog').close()));

// ---------- settings ----------
$('#btn-settings').addEventListener('click', () => {
  const { owner, repo } = state.config;
  const a = $('#repo-link');
  a.href = `https://github.com/${owner}/${repo}`;
  a.textContent = `${owner}/${repo}`;
  $('#pass-msg').textContent = '';
  $('#token-msg').textContent = '';
  $('#dlg-settings').showModal();
});

$('#btn-lock').addEventListener('click', async () => {
  await flushAll();
  await syncNow();
  location.reload();
});

$('#pass-form').addEventListener('submit', async ev => {
  ev.preventDefault();
  const f = ev.target;
  if (f.pass.value !== f.pass2.value) { $('#pass-msg').textContent = 'Passphrases do not match.'; return; }
  saveConfig({ ...state.config, secret: await encryptSecret(state.token, f.pass.value) });
  f.reset();
  $('#pass-msg').textContent = 'Passphrase changed.';
});

$('#token-form').addEventListener('submit', async ev => {
  ev.preventDefault();
  const f = ev.target;
  const token = f.token.value.trim();
  const msg = $('#token-msg');
  msg.textContent = 'Checking…';
  try {
    await new GitHub({ token, owner: state.config.owner, repo: state.config.repo }).getRepo();
  } catch (e) {
    msg.textContent = `Token rejected: ${e.message}`;
    return;
  }
  const pass = prompt('Enter your passphrase to encrypt the new token:');
  if (!pass) { msg.textContent = 'Cancelled.'; return; }
  try { await decryptSecret(state.config.secret, pass); } catch { msg.textContent = 'Wrong passphrase.'; return; }
  saveConfig({ ...state.config, secret: await encryptSecret(token, pass) });
  state.token = token;
  state.gh.token = token;
  f.reset();
  msg.textContent = 'Token replaced.';
  syncNow();
});

$('#btn-reset').addEventListener('click', async () => {
  const dirty = [...state.notes.values()].filter(n => n.dirty).length;
  const warn = dirty ? `\n\nWARNING: ${dirty} note(s) have changes that are NOT on GitHub yet and will be lost.` : '';
  if (!confirm(`Reset this device? Notes on GitHub stay safe.${warn}`)) return;
  await store.clearAll();
  localStorage.removeItem(CONFIG_KEY);
  location.reload();
});

// ---------- add a device ----------
const invite = { link: null, expires: 0, timer: null };

function showInviteExpiry() {
  const left = invite.expires - Date.now();
  const expired = left <= 0;
  $('.device').classList.toggle('expired', expired);
  $('#btn-device-copy').disabled = expired || !invite.link;
  const at = new Date(invite.expires).toLocaleTimeString(undefined, { timeStyle: 'short' });
  $('#device-expiry').textContent = !invite.link ? 'Making a code…'
    : expired ? 'This code has expired. Press New code.'
    : `Works until ${at} (${Math.ceil(left / 60000)} min left).`;
}

async function makeInvite() {
  const btn = $('#btn-device-new');
  btn.disabled = true;
  invite.link = null;
  $('#device-qr').replaceChildren();
  $('#device-code').textContent = '…';
  showInviteExpiry();
  try {
    const code = randomCode();
    const expires = Date.now() + INVITE_MS;
    const { owner, repo, branch } = state.config;
    const data = await encryptInvite({ owner, repo, branch, token: state.token, expires }, code);
    const link = `${location.origin}${location.pathname}#join=${data}`;
    const qr = qrcode(0, 'M');
    qr.addData(link);
    qr.make();
    $('#device-qr').innerHTML = qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
    $('#device-code').textContent = formatCode(code);
    Object.assign(invite, { link, expires });
  } finally {
    btn.disabled = false;
    showInviteExpiry();
  }
}

$('#btn-add-device').addEventListener('click', () => {
  $('#dlg-device').showModal();
  clearInterval(invite.timer);
  invite.timer = setInterval(showInviteExpiry, 15000);
  makeInvite();
});
$('#btn-device-new').addEventListener('click', makeInvite);
$('#btn-device-copy').addEventListener('click', async () => {
  const btn = $('#btn-device-copy');
  try {
    await navigator.clipboard.writeText(invite.link);
    btn.textContent = 'Copied ✓';
    setTimeout(() => { btn.textContent = 'Copy link'; }, 2000);
  } catch {
    prompt('Copy this link:', invite.link);
  }
});
$('#dlg-device').addEventListener('close', () => {
  // Don't leave a working link lying around in the page.
  clearInterval(invite.timer);
  Object.assign(invite, { link: null, expires: 0 });
  $('#device-qr').replaceChildren();
  $('#device-code').textContent = '';
});

// ---------- formatting guide ----------
const GUIDE = [
  ['Bold', '**bold text**'],
  ['Italic', '*italic text*'],
  ['Bold + italic', '***bold and italic***'],
  ['Underline', '<u>underlined text</u>'],
  ['Strikethrough', '~~crossed out~~'],
  ['Highlight', '<mark>highlighted</mark>'],
  ['Headings', '# Big heading\n## Medium heading\n### Small heading'],
  ['Horizontal line', 'Above the line\n\n---\n\nBelow the line'],
  ['Bulleted list', '- Apples\n- Bananas\n  - Indent with 2 spaces'],
  ['Numbered list', '1. First\n2. Second\n3. Third'],
  ['Checklist', '- [ ] To do\n- [x] Done'],
  ['Quote', '> A quoted line'],
  ['Inline code', 'Run `npm install`'],
  ['Code block', '```\nconst x = 1;\n```'],
  ['Link', '[Google](https://google.com)'],
  ['Image', '![Alt text](https://picsum.photos/120/60)'],
  ['Table', '| Item | Qty |\n|------|-----|\n| Milk | 2   |\n| Eggs | 12  |'],
  ['New paragraph', 'Leave an empty line\n\nbetween paragraphs'],
];

const GUIDE_USERS = `
### Give someone their own private notes
Anyone can use this app. Each person keeps their notes in **their own** private GitHub repository, so nobody can see anyone else's notes.

**Each new user does this once, with their own GitHub account:**

1. **Create a GitHub account** at [github.com](https://github.com/signup) (if they don't have one).
2. **Create a private notes repository**: [github.com/new](https://github.com/new)
   - Name: \`notes-data\` (any name works)
   - Visibility: **Private**
   - Leave it empty, the app sets it up.
3. **Create a token** at [Fine-grained tokens → Generate new token](https://github.com/settings/personal-access-tokens/new):
   - *Repository access*: **Only select repositories** → their notes repo
   - *Permissions → Contents*: **Read and write**
   - Pick an expiration, click **Generate token** and copy it.
4. **Open the app**: [dragon0005.github.io/notes-app](https://dragon0005.github.io/notes-app/) and enter:
   - *their* GitHub username
   - their notes repository name
   - the token
   - a passphrase they'll remember (asked each time the app opens)

**On their other devices:** once the app works on one device, they press **📱 Add a device** (bottom left), scan the QR code (or open the link) on the new device, type the one-time code shown, and choose a passphrase there. No token to paste. The link works for 30 minutes. (Entering the token by hand, as in step 4, still works too.)

---

**Sharing a computer?** The app keeps one account per browser, so each person should use their own browser profile (or a different browser). To switch someone out, use **Settings → Reset device**; notes on GitHub are not affected.

**Forgot the passphrase?** On the unlock screen, choose *Forgot passphrase* and enter the token again (or create a new one).

**Token expired?** Create a new one (step 3) and use **Settings → Replace token**.
`;

function setGuideTab(tab) {
  $$('[data-gtab]').forEach(b => b.classList.toggle('active', b.dataset.gtab === tab));
  $('#guide-format').hidden = tab !== 'format';
  $('#guide-users').hidden = tab !== 'users';
}
$$('[data-gtab]').forEach(b => b.addEventListener('click', () => setGuideTab(b.dataset.gtab)));

function openGuide() {
  const dlg = $('#dlg-guide');
  const rows = $('#guide-rows');
  if (!rows.querySelector('.guide-row')) {
    $('#guide-users-text').innerHTML = render(GUIDE_USERS);
    for (const [name, md] of GUIDE) {
      rows.append(el('section', { className: 'guide-row' },
        el('h4', { textContent: name }),
        el('pre', { className: 'guide-src', textContent: md }),
        el('div', { className: 'guide-out markdown', innerHTML: render(md) })));
    }
  }
  if (dlg.open) dlg.close(); else dlg.show();
}

// ---------- misc wiring ----------
$('#btn-guide').addEventListener('click', openGuide);
$('#btn-guide-mobile').addEventListener('click', openGuide);
$('#dlg-guide').addEventListener('keydown', e => { if (e.key === 'Escape') $('#dlg-guide').close(); });
$('#btn-new').addEventListener('click', () => newNote());
$('#btn-sync').addEventListener('click', () => syncNow());
$('#btn-history').addEventListener('click', openHistory);
$('#btn-trash').addEventListener('click', () => moveNote(state.currentId, 'trash'));
$('#btn-restore').addEventListener('click', () => moveNote(state.currentId, 'notes'));
$('#btn-purge').addEventListener('click', () => purgeNote(state.currentId));
$('#btn-back').addEventListener('click', closeEditor);
$$('[data-mode]').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
$$('#sidebar .tabs button').forEach(b => b.addEventListener('click', () => setView(b.dataset.view)));
$('#search').addEventListener('input', e => { state.query = e.target.value; renderList(); });

document.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    flushAll().then(syncNow);
  }
});

// ---------- boot ----------
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(e => console.warn('SW registration failed', e));
  // When a new version takes over, reload once so all files come from the same version.
  // Skipped while there are unsaved edits; they'd be flushed by the next reload anyway.
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !state.pending.size) location.reload();
  });
}

state.config = loadConfig();
showScreen(joinData() ? 'join' : state.config ? 'lock' : 'setup');
