// Site settings. On GitHub Pages you normally do not need to change anything here:
// the owner and repository are read from the address (https://OWNER.github.io/REPO/).
export const CONFIG = {
  owner: '',          // e.g. 'your-github-name'  (leave blank to auto-detect)
  repo: '',           // e.g. 'ar-camera'         (leave blank to auto-detect)
  branch: 'main',     // the branch GitHub Pages publishes from
  dataFile: 'data/targets.json',
  lockFile: 'data/admin-lock.json', // admin login (encrypted); see js/lock.js
  mediaDir: 'media',
  maxVideoMB: 95,     // GitHub refuses single files over 100 MB
  photoMaxDim: 960,   // saved photos are resized to this (pixels on the long side)
};

/** Works out which GitHub repository this site belongs to. */
export function detectRepo() {
  let { owner, repo } = CONFIG;
  const host = location.hostname;
  if ((!owner || !repo) && host.endsWith('.github.io')) {
    owner = owner || host.split('.')[0];
    const first = location.pathname.split('/').filter(Boolean)[0];
    repo = repo || (first && !first.includes('.') ? first : `${owner}.github.io`);
  }
  const saved = JSON.parse(localStorage.getItem('ar-admin-repo') || 'null');
  if ((!owner || !repo) && saved) ({ owner, repo } = saved);
  return { owner, repo, branch: CONFIG.branch };
}
