// Thin GitHub REST API client for the notes repository.

const API = 'https://api.github.com';
const enc = new TextEncoder();
const dec = new TextDecoder();

export class GitHubError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const b64ToText = b64 => dec.decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), c => c.charCodeAt(0)));
const textToB64 = text => {
  const bytes = enc.encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
const encPath = p => p.split('/').map(encodeURIComponent).join('/');

// Same SHA git (and GitHub) assign to a blob with this exact content.
export async function gitBlobSha(text) {
  const body = enc.encode(text);
  const header = enc.encode(`blob ${body.length}\0`);
  const all = new Uint8Array(header.length + body.length);
  all.set(header);
  all.set(body, header.length);
  const hash = await crypto.subtle.digest('SHA-1', all);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

export class GitHub {
  constructor({ token, owner, repo }) {
    this.token = token;
    this.owner = owner;
    this.repo = repo;
  }

  get base() {
    return `/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}`;
  }

  async req(method, path, body) {
    let res;
    try {
      res = await fetch(API + path, {
        method,
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new GitHubError(0, 'Network error (offline?)');
    }
    if (res.status === 204) return null;
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new GitHubError(res.status, data?.message || res.statusText);
    return data;
  }

  getRepo() { return this.req('GET', this.base); }

  // Returns the branch head commit SHA, or null when the repository is empty.
  async getHead(branch) {
    try {
      const ref = await this.req('GET', `${this.base}/git/ref/heads/${encodeURIComponent(branch)}`);
      return ref.object.sha;
    } catch (e) {
      if (e.status === 409 || e.status === 404) return null;
      throw e;
    }
  }

  getCommit(sha) { return this.req('GET', `${this.base}/git/commits/${sha}`); }
  getTree(sha) { return this.req('GET', `${this.base}/git/trees/${sha}?recursive=1`); }

  async getBlobText(sha) {
    const blob = await this.req('GET', `${this.base}/git/blobs/${sha}`);
    return b64ToText(blob.content);
  }

  createTree(baseTree, tree) { return this.req('POST', `${this.base}/git/trees`, { base_tree: baseTree, tree }); }

  createCommit(message, tree, parents) {
    return this.req('POST', `${this.base}/git/commits`, { message, tree, parents });
  }

  updateRef(branch, sha) {
    return this.req('PATCH', `${this.base}/git/refs/heads/${encodeURIComponent(branch)}`, { sha, force: false });
  }

  putFile(path, text, message) {
    return this.req('PUT', `${this.base}/contents/${encPath(path)}`, { message, content: textToB64(text) });
  }

  listCommits({ path, perPage = 30 }) {
    const q = new URLSearchParams({ per_page: String(perPage) });
    if (path) q.set('path', path);
    return this.req('GET', `${this.base}/commits?${q}`);
  }

  getCommitDetail(sha) { return this.req('GET', `${this.base}/commits/${sha}`); }

  // File text at a given commit, or null if it didn't exist there.
  async getFileAt(path, ref) {
    try {
      const f = await this.req('GET', `${this.base}/contents/${encPath(path)}?ref=${encodeURIComponent(ref)}`);
      return b64ToText(f.content);
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }
}
