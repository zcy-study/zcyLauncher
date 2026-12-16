'use strict';

// 游戏目录大小统计：扫 exePath 所在目录，结果缓存到 data/size-cache.json
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const TTL = 3 * 24 * 3600 * 1000;   // 缓存 3 天，过期后后台重扫

function createSizeService({ dataDir, getGames, onChange }) {
  const cacheFile = path.join(dataDir, 'size-cache.json');
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) || {}; } catch (_) { cache = {}; }

  let running = false;
  let again = false;

  function save() {
    try { fs.writeFileSync(cacheFile, JSON.stringify(cache), 'utf8'); } catch (_) { /* ignore */ }
  }

  function gameDir(g) {
    return g && g.exePath ? path.dirname(g.exePath) : '';
  }

  function snapshot() {
    const map = {};
    for (const g of getGames()) {
      const hit = cache[gameDir(g)];
      if (hit && Number.isFinite(hit.bytes)) map[g.id] = hit.bytes;
    }
    return map;
  }

  // 递归累加文件大小；不跟随符号链接/联接点，读不了的目录直接跳过
  async function dirSize(root) {
    let total = 0;
    async function walk(dir) {
      let entries;
      try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch (_) { return; }
      for (const e of entries) {
        const p = path.join(dir, e.name);
        if (e.isSymbolicLink()) continue;
        if (e.isDirectory()) {
          await walk(p);
        } else if (e.isFile()) {
          try { total += (await fsp.lstat(p)).size; } catch (_) { /* ignore */ }
        }
      }
    }
    await walk(root);
    return total;
  }

  async function refresh(opts = {}) {
    if (running) { again = true; return; }
    running = true;
    try {
      const now = Date.now();
      let changed = false;
      // 一次只扫一个目录，避免游戏多时把磁盘打满
      for (const g of getGames()) {
        const dir = gameDir(g);
        if (!dir) continue;
        const hit = cache[dir];
        const stale = opts.force || !hit || (now - (hit.at || 0)) > TTL;
        if (!stale) continue;
        try {
          const st = await fsp.stat(dir);
          if (!st.isDirectory()) continue;
        } catch (_) { continue; }
        const bytes = await dirSize(dir);
        cache[dir] = { bytes, at: Date.now() };
        changed = true;
        save();
        try { onChange(snapshot()); } catch (_) { /* ignore */ }
      }
      if (!changed) {
        try { onChange(snapshot()); } catch (_) { /* ignore */ }
      }
    } finally {
      running = false;
      if (again) {
        again = false;
        setTimeout(() => { refresh(); }, 1200);
      }
    }
  }

  return { snapshot, refresh };
}

module.exports = { createSizeService };
