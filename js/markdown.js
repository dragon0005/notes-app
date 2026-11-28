// Note <-> Markdown file (YAML front matter) and safe Markdown rendering.

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

export function newId() {
  const rand = Array.from(crypto.getRandomValues(new Uint8Array(3)), b => b.toString(16).padStart(2, '0')).join('');
  return `${Date.now().toString(36)}-${rand}`;
}

export function serialize(note) {
  return [
    '---',
    `id: ${note.id}`,
    `title: ${JSON.stringify(note.title || '')}`,
    `created: ${note.created}`,
    `updated: ${note.updated}`,
    `tags: ${JSON.stringify(note.tags || [])}`,
    '---',
    '',
    note.body || '',
  ].join('\n');
}

function parseValue(raw) {
  const v = raw.trim();
  if (/^["[{]/.test(v)) {
    try { return JSON.parse(v); } catch { /* fall through */ }
    if (v.startsWith('[') && v.endsWith(']')) {
      return v.slice(1, -1).split(',').map(s => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
    }
    if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1);
  }
  return v;
}

// Parses a note file. Files without front matter (e.g. added on github.com) still work.
export function parse(text, fallbackId) {
  const now = new Date().toISOString();
  const m = FM_RE.exec(text);
  const fm = {};
  let body = text;
  if (m) {
    for (const line of m[1].split(/\r?\n/)) {
      const i = line.indexOf(':');
      if (i > 0) fm[line.slice(0, i).trim()] = parseValue(line.slice(i + 1));
    }
    body = text.slice(m[0].length).replace(/^\r?\n/, '');
  }
  let title = typeof fm.title === 'string' ? fm.title : '';
  if (!m) title = (/^#\s+(.+)$/m.exec(body) || [])[1] || fallbackId;
  let tags = fm.tags;
  if (typeof tags === 'string') tags = tags.split(',').map(t => t.trim()).filter(Boolean);
  return {
    title,
    body,
    tags: Array.isArray(tags) ? tags.map(String) : [],
    created: fm.created || now,
    updated: fm.updated || now,
  };
}

export function render(md) {
  const html = window.marked.parse(md || '', { gfm: true, breaks: true });
  return window.DOMPurify.sanitize(html);
}

if (typeof window !== 'undefined' && window.DOMPurify) {
  window.DOMPurify.addHook('afterSanitizeAttributes', node => {
    if (node.tagName === 'A' && node.getAttribute('href')) {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer');
    }
  });
}
