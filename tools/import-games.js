#!/usr/bin/env node
'use strict';

/**
 * 把游戏批量导入 zcyGal 启动器的 data/library.json。
 *
 * 用法：
 *   node tools/import-games.js --list games.json
 *   node tools/import-games.js --list games.json --data "E:\gal\zcyGal启动器\data"
 *   node tools/import-games.js --name "千恋万花" --exe "E:\gal\...\senren_chs.exe" --cover "D:\covers\senren.jpg"
 *
 * games.json 每一项：
 *   {
 *     "name": "显示名（必填）",
 *     "exePath": "启动文件绝对路径（必填，必须真实存在）",
 *     "originalName": "原名，可空",
 *     "developer": "开发商，可空",
 *     "released": "2016-07-29，可空",
 *     "engine": "引擎名，可空",
 *     "coverFile": "本地封面图路径（jpg/png/webp），可空",
 *     "tags": ["KiriKiri"],
 *     "notes": "备注",
 *     "trackMode": "folder | process | original | name，默认 folder"
 *   }
 *
 * 参数：
 *   --data   数据目录，默认 <仓库>/data
 *   --list   批量清单 JSON
 *   --dry    只检查不写盘
 *   --force  检测到启动器正在运行也照样执行（不推荐）
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync } = require('child_process');

const COVER_EXT = ['.jpg', '.jpeg', '.png', '.webp'];
const TRACK_MODES = ['folder', 'process', 'original', 'name'];

function parseArgs(argv) {
  const out = { data: '', list: '', name: '', exe: '', cover: '', dry: false, force: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[i + 1];
    if (a === '--data') { out.data = next(); i += 1; }
    else if (a === '--list') { out.list = next(); i += 1; }
    else if (a === '--name') { out.name = next(); i += 1; }
    else if (a === '--exe') { out.exe = next(); i += 1; }
    else if (a === '--cover') { out.cover = next(); i += 1; }
    else if (a === '--dry') { out.dry = true; }
    else if (a === '--force') { out.force = true; }
  }
  return out;
}

function fail(msg) {
  console.error('✗ ' + msg);
  process.exit(1);
}

function launcherRunning() {
  if (process.platform !== 'win32') return false;
  try {
    const out = execSync('tasklist /FI "IMAGENAME eq zcyGal.exe" /NH', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return /zcyGal\.exe/i.test(out);
  } catch (_) {
    return false;
  }
}

function loadList(args) {
  if (args.list) {
    if (!fs.existsSync(args.list)) fail('找不到清单文件：' + args.list);
    const raw = JSON.parse(fs.readFileSync(args.list, 'utf8'));
    return Array.isArray(raw) ? raw : [raw];
  }
  if (!args.name || !args.exe) {
    fail('至少要给 --list，或者同时给 --name 和 --exe');
  }
  return [{ name: args.name, exePath: args.exe, coverFile: args.cover }];
}

function coverExt(file) {
  const ext = path.extname(file).toLowerCase();
  if (!COVER_EXT.includes(ext)) fail('封面格式不支持：' + file + '（只接受 jpg/jpeg/png/webp）');
  return ext === '.jpeg' ? '.jpg' : ext;
}

function buildGame(item, data, seenIds, seenExe) {
  if (!item || !item.name || !item.exePath) fail('清单里每一项都必须有 name 和 exePath');

  const exePath = path.resolve(item.exePath);
  if (!fs.existsSync(exePath)) fail('启动文件不存在：' + exePath);

  const dup = data.games.find((g) => g.exePath && path.resolve(g.exePath) === exePath);
  if (dup) return { skip: true, reason: `已存在同名路径的游戏「${dup.name}」` };
  if (seenExe.has(exePath)) return { skip: true, reason: '和清单里另一项指向同一个 exe' };
  seenExe.add(exePath);

  let id;
  do { id = 'g_' + crypto.randomBytes(6).toString('hex'); } while (seenIds.has(id) || data.games.some((g) => g.id === id));
  seenIds.add(id);

  const now = Date.now();
  const trackMode = TRACK_MODES.includes(item.trackMode) ? item.trackMode : 'folder';

  return {
    skip: false,
    game: {
      id,
      name: String(item.name).trim(),
      originalName: item.originalName || '',
      exePath,
      workDir: item.workDir ? path.resolve(item.workDir) : path.dirname(exePath),
      engine: item.engine || '',
      cover: null,
      coverVersion: 0,
      developer: item.developer || '',
      released: item.released || '',
      vndbId: item.vndbId || '',
      trackMode,
      trackValue: trackMode === 'name' ? (item.trackValue || '') : (item.trackValue || ''),
      initialDelay: Number.isFinite(item.initialDelay) ? item.initialDelay : 6000,
      totalSeconds: 0,
      launchCount: 0,
      firstPlayedAt: null,
      lastPlayedAt: null,
      status: item.status || 'unplayed',
      clearSave: item.clearSave || 'local',
      notes: item.notes || '',
      tags: Array.isArray(item.tags) ? item.tags : [],
      addedAt: now,
      updatedAt: now
    }
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const dataDir = path.resolve(args.data || path.join(__dirname, '..', 'data'));
  const libPath = path.join(dataDir, 'library.json');
  const coverDir = path.join(dataDir, 'covers');

  if (!fs.existsSync(libPath)) fail('数据目录不对，找不到 ' + libPath);

  if (launcherRunning() && !args.force) {
    fail('启动器正在运行。请先右键托盘图标 → 退出，再执行导入；\n  否则它内存里的旧数据会在下次存盘时覆盖本次改动。');
  }

  const data = JSON.parse(fs.readFileSync(libPath, 'utf8'));
  if (!Array.isArray(data.games)) fail('library.json 结构异常：缺少 games 数组');

  const items = loadList(args);
  const seenIds = new Set();
  const seenExe = new Set();
  const plan = [];
  const skipped = [];

  for (const item of items) {
    const res = buildGame(item, data, seenIds, seenExe);
    if (res.skip) { skipped.push(`${item.name}：${res.reason}`); continue; }
    plan.push({ item, game: res.game });
  }

  if (!plan.length) {
    console.log('没有需要新增的游戏。');
    skipped.forEach((s) => console.log('  · 跳过 ' + s));
    return;
  }

  // 封面先全部检查一遍，避免写到一半失败
  for (const { item } of plan) {
    if (item.coverFile && !fs.existsSync(item.coverFile)) fail('封面文件不存在：' + item.coverFile);
  }

  if (args.dry) {
    console.log('（dry run，不写盘）将新增 ' + plan.length + ' 个游戏：');
    plan.forEach(({ game }) => console.log('  + ' + game.name + '  ' + game.exePath));
    skipped.forEach((s) => console.log('  · 跳过 ' + s));
    return;
  }

  // 备份
  fs.mkdirSync(coverDir, { recursive: true });
  const backup = libPath + '.bak-' + new Date().toISOString().replace(/[:.]/g, '-');
  fs.copyFileSync(libPath, backup);

  for (const { item, game } of plan) {
    if (item.coverFile) {
      const ext = coverExt(item.coverFile);
      const name = game.id + ext;
      fs.copyFileSync(item.coverFile, path.join(coverDir, name));
      game.cover = name;
      game.coverVersion = Date.now();
    }
    data.games.push(game);
  }

  const tmp = libPath + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, libPath);

  // 校验
  const check = JSON.parse(fs.readFileSync(libPath, 'utf8'));
  const ids = check.games.map((g) => g.id);
  if (new Set(ids).size !== ids.length) fail('写回后 id 出现重复，已保留备份：' + backup);
  const badExe = check.games.filter((g) => !fs.existsSync(g.exePath));
  const badCover = check.games.filter((g) => g.cover && !fs.existsSync(path.join(coverDir, g.cover)));

  console.log('✓ 新增 ' + plan.length + ' 个游戏（总数 ' + check.games.length + '）');
  plan.forEach(({ game }) => console.log('  + ' + game.name + '   id=' + game.id + (game.cover ? '   封面=' + game.cover : '   无封面')));
  skipped.forEach((s) => console.log('  · 跳过 ' + s));
  console.log('  备份：' + backup);
  if (badExe.length) console.log('  ⚠ ' + badExe.length + ' 个游戏的启动文件已失效：' + badExe.map((g) => g.name).join('、'));
  if (badCover.length) console.log('  ⚠ ' + badCover.length + ' 个游戏的封面文件缺失：' + badCover.map((g) => g.name).join('、'));
  console.log('重启启动器即可看到新游戏。');
}

main();
