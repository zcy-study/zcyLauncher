'use strict';

/**
 * Magpie 超分接入：探测与配置读写（P0 只读阶段）
 *
 * 这套东西的结论全部来自实测（见 D:\dsFile\gal-launcher\测试记录-Magpie-20261213.md）：
 *   - 配置路径是 %LOCALAPPDATA%\Magpie\config\v5\config.json（多一层版本目录）
 *     若 Magpie 目录下已有 config\config.json 则为便携模式
 *   - profiles[0] 是默认配置（没有 name），我们的规则只能 append
 *   - pathRule / classNameRule 都是精确比较，没有通配符；classNameRule 不能空
 *   - autoScale 是数字枚举 0=禁用 1=全屏 2=窗口
 *   - scalingMode 是 scalingModes 数组的索引，不是名字
 *   - initialWindowedScaleFactor 是枚举（0=自动 1=1.25x 2=1.5x 3=1.75x 4=2x 5=3x 6=自定义）
 *
 * 本文件目前只做「读」和「算出该写什么」，写盘留给后续阶段。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const MAGPIE_EXE = 'Magpie.exe';
const CONFIG_DIR = 'config';
const CONFIG_FILE = 'config.json';

// Profile.h: enum class InitialWindowedScaleFactor { Auto, x1_25, x1_5, x1_75, x2, x3, Custom }
const FACTOR_ENUM = [
  [1.25, 1],
  [1.5, 2],
  [1.75, 3],
  [2, 4],
  [3, 5]
];
const FACTOR_CUSTOM = 6;

// 档位名 → config.scalingModes 里可能的名字（按优先级）
const MODE_ALIASES = {
  anime4k: ['Anime4K'],
  'anime4k-lite': ['Anime4K'],
  fsr: ['FSR'],
  lanczos: ['Lanczos']
};

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch (_) { return false; }
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch (_) { return false; }
}

/** 统一成 Windows 反斜杠形式（Magpie 配置里就是这种），比较时再忽略大小写 */
function normPath(p) {
  return String(p || '').replace(/\//g, '\\');
}

function readDir(p) {
  try { return fs.readdirSync(p); } catch (_) { return []; }
}

/** Magpie 目录判定：Magpie.exe + effects 目录同时在 */
function looksLikeMagpie(dir) {
  return isFile(path.join(dir, MAGPIE_EXE)) && isDir(path.join(dir, 'effects'));
}

function runningMagpiePath() {
  try {
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-Command', '(Get-Process -Name Magpie -ErrorAction SilentlyContinue | Select-Object -First 1).Path'],
      { encoding: 'utf8', timeout: 5000, windowsHide: true }
    ).trim();
    return out || '';
  } catch (_) {
    return '';
  }
}

/**
 * 找 Magpie 安装目录。
 * 顺序：设置里的路径 → 运行中的进程 → 常见目录 → 各盘符下的 gal\Magpie\*
 */
function findMagpieDir(configured) {
  const tried = [];

  const check = (p) => {
    if (!p) return '';
    const dir = isFile(p) ? path.dirname(p) : p;
    if (tried.includes(dir)) return '';
    tried.push(dir);
    return looksLikeMagpie(dir) ? dir : '';
  };

  let hit = check(configured);
  if (hit) return { dir: hit, tried, source: 'settings' };

  hit = check(runningMagpiePath());
  if (hit) return { dir: hit, tried, source: 'process' };

  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const drives = [];
  const sysDrive = (process.env.SystemDrive || 'C:').replace(/\\$/, '');
  for (const d of [sysDrive, path.parse(__dirname).root.replace(/\\$/, '')]) {
    if (d && !drives.includes(d)) drives.push(d);
  }

  const candidates = [
    path.join(local, 'Programs', 'Magpie'),
    path.join(local, 'Magpie'),
    path.join(os.homedir(), 'Magpie')
  ];
  for (const d of drives) {
    candidates.push(path.join(d + '\\', 'Magpie'));
    candidates.push(path.join(d + '\\', 'Program Files', 'Magpie'));
    candidates.push(path.join(d + '\\', 'Program Files (x86)', 'Magpie'));
    candidates.push(path.join(d + '\\', 'gal', 'Magpie'));

    // gal\Magpie\<版本目录>
    const galMagpie = path.join(d + '\\', 'gal', 'Magpie');
    for (const sub of readDir(galMagpie)) {
      candidates.push(path.join(galMagpie, sub));
    }
  }

  for (const c of candidates) {
    hit = check(c);
    if (hit) return { dir: hit, tried, source: 'scan' };
  }

  return { dir: '', tried, source: 'not-found' };
}

/**
 * 解析配置文件路径。
 * 便携模式：<Magpie 目录>\config\config.json
 * 常规：%LOCALAPPDATA%\Magpie\config\v<N>\config.json（取版本号最大的）
 */
function resolveConfigPath(magpieDir) {
  if (!magpieDir) return { path: '', portable: false, versionDir: '', tried: [] };

  const tried = [];
  const portable = path.join(magpieDir, CONFIG_DIR, CONFIG_FILE);
  tried.push(portable);
  if (isFile(portable)) return { path: portable, portable: true, versionDir: 'portable', tried };

  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const base = path.join(local, 'Magpie', CONFIG_DIR);
  tried.push(base);

  const legacy = path.join(base, CONFIG_FILE);
  tried.push(legacy);
  if (isFile(legacy)) return { path: legacy, portable: false, versionDir: 'legacy', tried };

  const versions = readDir(base)
    .map((n) => {
      const m = /^v(\d+)$/i.exec(n);
      return m ? { name: n, num: Number(m[1]) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.num - a.num);

  for (const v of versions) {
    const p = path.join(base, v.name, CONFIG_FILE);
    tried.push(p);
    if (isFile(p)) return { path: p, portable: false, versionDir: v.name, tried };
  }

  return { path: '', portable: false, versionDir: '', tried, needFirstRun: true };
}

function readConfig(configPath) {
  if (!configPath || !isFile(configPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (err) {
    return { __parseError: err.message };
  }
}

function scalingModes(config) {
  const modes = config && Array.isArray(config.scalingModes) ? config.scalingModes : [];
  return modes.map((m, i) => ({
    index: i,
    name: String((m && m.name) || ''),
    effects: Array.isArray(m && m.effects) ? m.effects.map((e) => String((e && e.name) || '')) : []
  }));
}

/** 档位名 → scalingModes 索引（找不到返回 -1） */
function modeIndex(config, modeName) {
  const list = scalingModes(config);
  const names = MODE_ALIASES[String(modeName || '').toLowerCase()] || [String(modeName || '')];
  for (const want of names) {
    const lower = want.toLowerCase();
    const hit = list.find((m) => m.name.toLowerCase() === lower);
    if (hit) return hit.index;
  }
  return -1;
}

/** 按路径找已有 profile（Magpie 是精确比较，路径大小写在我们这边忽略，写入时用原始值） */
function findProfile(config, exePath) {
  const want = normPath(exePath).toLowerCase();
  if (!want || !config) return null;
  const profiles = Array.isArray(config.profiles) ? config.profiles : [];
  return profiles.find((p) => p && typeof p.pathRule === 'string' && p.pathRule.toLowerCase() === want) || null;
}

/**
 * 屏幕物理宽 / 游戏捕获宽 → 初始窗口化倍数
 * 例：3840 / 1920 = 2 → 枚举 4；不整除时用「自定义」
 */
function planFactor(screenWidth, captureWidth) {
  if (!screenWidth || !captureWidth) return { enum: 0, value: 0, custom: null, auto: true };
  const ratio = screenWidth / captureWidth;
  for (const [value, en] of FACTOR_ENUM) {
    if (Math.abs(ratio - value) < 0.02) return { enum: en, value, custom: null, auto: false, ratio };
  }
  return { enum: FACTOR_CUSTOM, value: Number(ratio.toFixed(3)), custom: Number(ratio.toFixed(3)), auto: false, ratio };
}

/**
 * 生成要追加的 profile：克隆 profiles[0]（默认档）再覆盖规则字段，
 * 这样不会漏掉 WriteProfile 需要的那一堆字段。
 */
function buildProfile(defaultProfile, opts) {
  const o = opts || {};
  if (!o.exePath) throw new Error('buildProfile 需要 exePath');
  if (!o.className) throw new Error('buildProfile 需要 className（classNameRule 不能为空）');
  const prof = JSON.parse(JSON.stringify(defaultProfile || {}));
  prof.name = o.name || 'zcygal';
  prof.packaged = false;
  prof.pathRule = normPath(o.exePath);
  prof.classNameRule = o.className;
  prof.launcherPath = '';
  prof.launchParameters = '';
  prof.autoScale = 2; // Windowed：galgame 基本都是窗口跑
  prof.scalingMode = Number.isFinite(o.scalingMode) ? o.scalingMode : 0;
  const factor = o.factor || { enum: 0 };
  prof.initialWindowedScaleFactor = factor.enum;
  if (factor.enum === FACTOR_CUSTOM) prof.customInitialWindowedScaleFactor = factor.value;
  return prof;
}

/** 只读诊断：给 --upscale-diag 用 */
function diagnose(opts) {
  const o = opts || {};
  const found = findMagpieDir(o.magpiePath);
  const cfgPath = resolveConfigPath(found.dir);
  const config = cfgPath.path ? readConfig(cfgPath.path) : null;
  const modes = scalingModes(config);
  const anime4k = modeIndex(config, 'anime4k');
  const fsr = modeIndex(config, 'fsr');

  const out = {
    magpie: {
      dir: found.dir || '(未找到)',
      source: found.source,
      tried: found.tried.slice(0, 8)
    },
    config: {
      path: cfgPath.path || '(未生成)',
      portable: cfgPath.portable,
      versionDir: cfgPath.versionDir,
      needFirstRun: !!cfgPath.needFirstRun,
      parseError: config && config.__parseError ? config.__parseError : ''
    },
    scalingModes: modes,
    modeIndex: { anime4k, fsr },
    profiles: (config && Array.isArray(config.profiles) ? config.profiles : []).map((p, i) => ({
      index: i,
      name: p && p.name ? p.name : '(默认)',
      pathRule: p && p.pathRule ? p.pathRule : '',
      classNameRule: p && p.classNameRule ? p.classNameRule : '',
      autoScale: p && typeof p.autoScale === 'number' ? p.autoScale : null,
      scalingMode: p && typeof p.scalingMode === 'number' ? p.scalingMode : null,
      factor: p && typeof p.initialWindowedScaleFactor === 'number' ? p.initialWindowedScaleFactor : null
    }))
  };

  if (o.exePath) {
    const hit = findProfile(config, o.exePath);
    out.target = {
      exePath: normPath(o.exePath),
      existingProfile: hit ? {
        name: hit.name,
        classNameRule: hit.classNameRule,
        autoScale: hit.autoScale,
        scalingMode: hit.scalingMode,
        factor: hit.initialWindowedScaleFactor
      } : null
    };
    if (o.screenWidth && o.captureWidth) {
      out.target.factorPlan = planFactor(o.screenWidth, o.captureWidth);
    }
    if (config && Array.isArray(config.profiles) && config.profiles[0] && !hit) {
      out.target.wouldAppend = buildProfile(config.profiles[0], {
        name: 'zcygal',
        exePath: o.exePath,
        className: o.className || '(未知，需探测)',
        scalingMode: anime4k >= 0 ? anime4k : 0,
        factor: o.screenWidth && o.captureWidth ? planFactor(o.screenWidth, o.captureWidth) : { enum: 0 }
      });
    }
  }

  return out;
}

/** 原子写 + 备份（P1 用，P0 不调用） */
function writeConfig(configPath, config) {
  if (!configPath) throw new Error('没有配置路径');
  const backup = configPath + '.zcybak-' + Date.now();
  if (isFile(configPath)) fs.copyFileSync(configPath, backup);
  const tmp = configPath + '.zcytmp';
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), 'utf8');
  fs.renameSync(tmp, configPath);
  return backup;
}

module.exports = {
  MODE_ALIASES,
  normPath,
  FACTOR_ENUM,
  FACTOR_CUSTOM,
  findMagpieDir,
  resolveConfigPath,
  readConfig,
  scalingModes,
  modeIndex,
  findProfile,
  planFactor,
  buildProfile,
  diagnose,
  writeConfig
};
