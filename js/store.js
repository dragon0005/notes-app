// IndexedDB persistence: notes, local revision snapshots, and sync metadata.

const DB_NAME = 'notes-app';
const MAX_REVISIONS_PER_NOTE = 50;
export const DELETE = Symbol('delete');

let dbPromise;
function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => {
        const db = r.result;
        db.createObjectStore('notes', { keyPath: 'id' });
        const rev = db.createObjectStore('revisions', { keyPath: 'rid', autoIncrement: true });
        rev.createIndex('noteId', 'noteId');
        db.createObjectStore('meta');
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return dbPromise;
}

// Runs fn(objectStore) inside one transaction; resolves with the last request's result.
async function run(name, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(name, mode);
    let result;
    const r = fn(t.objectStore(name), v => { result = v; });
    if (r) r.onsuccess = () => { result = r.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const getNote = id => run('notes', 'readonly', s => s.get(id));
export const allNotes = () => run('notes', 'readonly', s => s.getAll());
export const putNote = note => run('notes', 'readwrite', s => s.put(note));
export const deleteNote = id => run('notes', 'readwrite', s => s.delete(id));

// Atomic read-modify-write. fn(current|undefined) returns: a record to store,
// DELETE to remove it, or undefined to leave it unchanged.
export function updateNote(id, fn) {
  return run('notes', 'readwrite', (s, setResult) => {
    const g = s.get(id);
    g.onsuccess = () => {
      const cur = g.result ? structuredClone(g.result) : undefined;
      const next = fn(cur);
      if (next === DELETE) { s.delete(id); setResult(null); }
      else if (next) { s.put(next); setResult(next); }
      else setResult(g.result);
    };
  });
}

export const getMeta = key => run('meta', 'readonly', s => s.get(key));
export const setMeta = (key, value) => run('meta', 'readwrite', s => s.put(value, key));

export async function addRevision(noteId, { title, body, tags, reason }) {
  await run('revisions', 'readwrite', s =>
    s.add({ noteId, title, body, tags, reason, at: new Date().toISOString() }));
  const revs = await run('revisions', 'readonly', s => s.index('noteId').getAll(noteId));
  if (revs.length > MAX_REVISIONS_PER_NOTE) {
    const extra = revs.sort((a, b) => a.rid - b.rid).slice(0, revs.length - MAX_REVISIONS_PER_NOTE);
    await run('revisions', 'readwrite', s => { extra.forEach(r => s.delete(r.rid)); });
  }
}

export async function getRevisions(noteId) {
  const revs = await run('revisions', 'readonly', s => s.index('noteId').getAll(noteId));
  return revs.sort((a, b) => b.rid - a.rid);
}

export async function clearAll() {
  const db = await open();
  db.close();
  dbPromise = null;
  await new Promise((resolve, reject) => {
    const r = indexedDB.deleteDatabase(DB_NAME);
    r.onsuccess = resolve;
    r.onerror = () => reject(r.error);
    r.onblocked = resolve;
  });
}
