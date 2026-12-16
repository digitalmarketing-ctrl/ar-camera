// Minimal GitHub REST client for the admin page. Everything is saved as ONE commit
// (photo + video + updated data/targets.json), so the site never sees a half-saved pair.
// Uses the Git Data API (blobs/trees/commits), which accepts large files (GitHub's hard limit is 100 MB per file).

const API = 'https://api.github.com';

export class GitHubRepo {
  constructor({ owner, repo, branch, token }) {
    Object.assign(this, { owner, repo, branch, token });
  }

  get base() { return `${API}/repos/${this.owner}/${this.repo}`; }

  async api(path, { method = 'GET', body } = {}) {
    const res = await fetch(path.startsWith('http') ? path : `${this.base}${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${this.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    if (!res.ok) {
      let msg = `${res.status}`;
      try { msg = `${res.status} ${(await res.json()).message}`; } catch (_) {}
      const err = new Error(`GitHub: ${msg}`);
      err.status = res.status;
      throw err;
    }
    return res.status === 204 ? null : res.json();
  }

  /** Confirms the token can write to the repository. */
  async check() {
    const info = await this.api('');
    if (!info.permissions || !info.permissions.push) {
      throw new Error('This token can read the repository but cannot change it. Give it "Contents: Read and write".');
    }
    return info;
  }

  /** Reads a JSON file from the branch (latest commit, not the cached website). */
  async readJson(path, fallback) {
    try {
      const f = await this.api(`/contents/${path}?ref=${encodeURIComponent(this.branch)}`);
      const bytes = Uint8Array.from(atob(f.content.replace(/\n/g, '')), (c) => c.charCodeAt(0));
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch (e) {
      if (e.status === 404) return fallback;
      throw e;
    }
  }

  /** Uploads base64 content as a git blob, reporting upload progress (0..1). */
  createBlob(base64, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${this.base}/git/blobs`);
      xhr.setRequestHeader('Accept', 'application/vnd.github+json');
      xhr.setRequestHeader('Authorization', `Bearer ${this.token}`);
      xhr.setRequestHeader('X-GitHub-Api-Version', '2022-11-28');
      xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) return resolve(JSON.parse(xhr.responseText).sha);
        let msg = xhr.status;
        try { msg = `${xhr.status} ${JSON.parse(xhr.responseText).message}`; } catch (_) {}
        reject(new Error(`GitHub upload failed: ${msg}`));
      };
      xhr.onerror = () => reject(new Error('Upload failed: network error. Check your connection and try again.'));
      xhr.send(`{"encoding":"base64","content":"${base64}"}`);
    });
  }

  /**
   * Commits changes in one go.
   * `build(currentData)` returns { data, files:[{path, sha}|{path, remove:true}] } and is
   * re-run if someone else committed in between.
   */
  async commit(message, dataPath, emptyData, build) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const ref = await this.api(`/git/ref/heads/${encodeURIComponent(this.branch)}`);
      const head = ref.object.sha;
      const commit = await this.api(`/git/commits/${head}`);
      const current = await this.readJson(dataPath, emptyData);
      const { data, files } = await build(current);

      const dataSha = await this.createBlob(b64FromText(JSON.stringify(data, null, 2) + '\n'));
      const tree = files.map((f) => f.remove
        ? { path: f.path, mode: '100644', type: 'blob', sha: null }
        : { path: f.path, mode: '100644', type: 'blob', sha: f.sha });
      tree.push({ path: dataPath, mode: '100644', type: 'blob', sha: dataSha });

      const newTree = await this.api('/git/trees', { method: 'POST', body: { base_tree: commit.tree.sha, tree } });
      const newCommit = await this.api('/git/commits', {
        method: 'POST', body: { message, tree: newTree.sha, parents: [head] },
      });
      try {
        await this.api(`/git/refs/heads/${encodeURIComponent(this.branch)}`, {
          method: 'PATCH', body: { sha: newCommit.sha, force: false },
        });
        return { data, commit: newCommit.sha };
      } catch (e) {
        if (e.status !== 422 || attempt === 2) throw e; // 422 = branch moved on; retry on top of it
      }
    }
  }

  /** Lists files under a folder (for deleting a pair's media). */
  async listFolder(path) {
    try {
      const items = await this.api(`/contents/${path}?ref=${encodeURIComponent(this.branch)}`);
      return Array.isArray(items) ? items.map((i) => i.path) : [];
    } catch (e) {
      if (e.status === 404) return [];
      throw e;
    }
  }
}

export function b64FromText(text) {
  const bytes = new TextEncoder().encode(text);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Base64 of a File/Blob without the data: prefix (uses the browser's native encoder). */
export function b64FromBlob(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}
