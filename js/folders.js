// Folder paths. A note's `dir` is its folder path ("Work/Projects"), "" for no folder.
// On GitHub a note lives at <folder>/<dir>/<id>.md, where <folder> is "notes" or "trash".

export const KEEP = '.keep'; // empty file that makes an (empty) folder exist in git

/** Repo path of a note. */
export const notePath = n => `${n.folder}/${n.dir ? n.dir + '/' : ''}${n.id}.md`;

/** Repo path of a folder's .keep file. */
export const keepPath = dir => `notes/${dir}/${KEEP}`;

export const parentDir = dir => (dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '');
export const baseName = dir => dir.slice(dir.lastIndexOf('/') + 1);
export const joinDir = (parent, name) => (parent ? `${parent}/${name}` : name);

/** True if `dir` is `root` or inside it. */
export const isWithin = (dir, root) => dir === root || dir.startsWith(root + '/');

/** `dir` and all its parent folders: "A/B/C" → ["A", "A/B", "A/B/C"]. */
export function withAncestors(dir) {
  const parts = dir.split('/');
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}

/** Moves `dir` from under `from` to under `to` (for folder renames/moves). */
export const rebase = (dir, from, to) => to + dir.slice(from.length);

/** Display form: "Work › Projects". */
export const prettyDir = dir => (dir ? dir.split('/').join(' › ') : 'No folder');

/** Validates one folder name. Returns the cleaned name or throws with a friendly message. */
export function cleanName(name) {
  const s = (name || '').replace(/\s+/g, ' ').trim();
  if (!s) throw new Error('Folder name is empty.');
  if (/[/\\]/.test(s)) throw new Error('A folder name can’t contain / or \\.');
  if (s.startsWith('.')) throw new Error('A folder name can’t start with a dot.');
  if (/[\u0000-\u001f]/.test(s)) throw new Error('A folder name can’t contain control characters.');
  if (s.length > 100) throw new Error('A folder name can be at most 100 characters.');
  return s;
}

/** Validates a folder path typed as "Work/Ideas". Returns the cleaned path ("" allowed for no folder). */
export function cleanDir(path) {
  const parts = (path || '').split('/').map(p => p.trim()).filter(Boolean);
  return parts.map(cleanName).join('/');
}
