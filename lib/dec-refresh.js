'use strict';
// Keeps the "developers" part of the decentralization scores up to date by itself.
//
// Once a month (everyDays) it counts, for every scored coin that lists its node software's code
// repositories (devRepos in decentralization.json), how many different people made changes to the main
// branch in the last 90 days, the same way the hand counts were made. Bots are left out, and someone
// working on several of a coin's repositories counts once. GitHub and GitLab both work.
//
// Without a GitHub token GitHub allows 60 requests an hour, so it goes slowly (one request every
// pauseMs) and a full pass takes a few hours; with GITHUB_TOKEN set in Render it takes minutes.
// Results are kept in a file, so a restart picks up where it left off. If a repository can't be read
// (moved, private, rate limit), the coin keeps its last count rather than dropping to zero.
const fs = require('fs');

module.exports = function createDecRefresh({ fetchImpl, file, token, coins, cfg = {} }) {
  const everyMs = (cfg.everyDays || 30) * 864e5;
  const pauseMs = token ? (cfg.pauseMsWithToken || 1500) : (cfg.pauseMs || 65e3);
  const maxPages = cfg.maxPages || 20; // 100 changes a page
  let state = { counts: {}, repos: {} };
  try { state = { counts: {}, repos: {}, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { /* first run */ }
  const save = () => { try { fs.writeFileSync(file, JSON.stringify(state)); } catch { /* ignore */ } };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const BOT = /\[bot\]|github-actions|dependabot|renovate|gitlab-bot|^bot@|noreply@github\.com$/i;
  let running = false;

  async function getJson(url, headers) {
    const r = await fetchImpl(url, { headers: { 'user-agent': 'TrueCap (truecap.net)', ...headers } });
    if (!r.ok) { const e = new Error(`${r.status} ${url}`); e.status = r.status; throw e; }
    return r.json();
  }

  // One repository: the set of people who changed its main branch since `since`.
  async function authors(repo, since) {
    const set = new Set(); let capped = false;
    if (repo.startsWith('gitlab:')) { // gitlab:host/group/project
      const rest = repo.slice(7), host = rest.split('/')[0], proj = encodeURIComponent(rest.slice(host.length + 1));
      for (let p = 1; p <= maxPages; p++) {
        const j = await getJson(`https://${host}/api/v4/projects/${proj}/repository/commits?since=${since}&per_page=100&page=${p}`);
        for (const c of j) { const a = (c.author_email || c.author_name || '').toLowerCase(); if (a && !BOT.test(a) && !BOT.test(c.author_name || '')) set.add(a); }
        if (j.length < 100) break; if (p === maxPages) capped = true;
        await sleep(pauseMs);
      }
    } else { // github owner/repo
      const name = repo.replace(/^github:/, ''), h = token ? { authorization: `Bearer ${token}` } : {};
      for (let p = 1; p <= maxPages; p++) {
        const j = await getJson(`https://api.github.com/repos/${name}/commits?since=${since}&per_page=100&page=${p}`, h);
        for (const c of j) {
          const a = ((c.author && c.author.login) || (c.commit && c.commit.author && c.commit.author.email) || '').toLowerCase();
          if (a && !BOT.test(a)) set.add(a);
        }
        if (j.length < 100) break; if (p === maxPages) capped = true;
        await sleep(pauseMs);
      }
    }
    return { set, capped };
  }

  async function run() {
    if (running) return; running = true;
    try {
      const list = Object.entries(coins() || {}).filter(([, c]) => Array.isArray(c.devRepos) && c.devRepos.length);
      const seen = new Set();
      for (const [id, c] of list) {
        const key = c.devRepos.join(',');
        if (seen.has(key)) continue; seen.add(key); // aliases share one entry
        const prev = state.counts[key];
        if (prev && Date.now() - prev.at < everyMs) continue;
        const since = new Date(Date.now() - 90 * 864e5).toISOString();
        const all = new Set(); let capped = false, failed = null;
        for (const repo of c.devRepos) {
          try { const r = await authors(repo, since); r.set.forEach((a) => all.add(a)); capped = capped || r.capped; }
          catch (e) { failed = e.message; break; }
          await sleep(pauseMs);
        }
        if (failed) { console.log(`Developer count: couldn't read ${key} (${failed}); keeping the last count.`); state.counts[key] = { ...(prev || {}), error: failed, triedAt: Date.now() }; save(); if (/ 403 | 429 /.test(` ${failed} `)) break; continue; }
        state.counts[key] = { devs: all.size, capped, at: Date.now() };
        save();
        console.log(`Developer count: ${id} ${all.size}${capped ? '+' : ''} (${key})`);
      }
    } finally { running = false; }
  }

  // The count for a coin entry, if one was made: { devs, capped, at } or null.
  const get = (c) => { const r = c && Array.isArray(c.devRepos) && state.counts[c.devRepos.join(',')]; return r && r.at && r.devs != null ? r : null; };
  return { run, get };
};
