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
const { execFileSync, spawn } = require('child_process');

const MAGPIE_EXE = 'Magpie.exe';
const ROOT_DIR = path.resolve(__dirname, '..', '..');
const MAGPIE_VERSION = '0.13.0';
const MAGPIE_ZIP_NAME = 'Magpie-v' + MAGPIE_VERSION + '-x64.zip';
const CONFIG_DIR = 'config';
const CONFIG_FILE = 'config.json';
const WINPROBE = path.join(__dirname, 'winprobe.ps1');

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

/** 约定安装位置：<仓库>/tools/Magpie/<版本>/（已被 .gitignore 忽略） */
function installDir() {
  return path.join(ROOT_DIR, 'tools', 'Magpie', MAGPIE_VERSION);
}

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

  hit = check(installDir());
  if (hit) return { dir: hit, tried, source: 'repo' };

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
/** 数值倍数 → 枚举值（给界面显示用） */
function enumToFactorValue(en, custom) {
  const map = { 1: 1.25, 2: 1.5, 3: 1.75, 4: 2, 5: 3 };
  if (en === FACTOR_CUSTOM) return Number(custom || 0);
  return map[en] || 0;
}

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
    customModes: found.dir && config ? validateOurModes(found.dir, config) : [],
    customModes: found.dir && config ? validateOurModes(found.dir, config) : [],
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
        modeName: (config && config.scalingModes && config.scalingModes[hit.scalingMode]
          ? String(config.scalingModes[hit.scalingMode].name || '') : ''),
        factor: hit.initialWindowedScaleFactor,
        factorValue: enumToFactorValue(hit.initialWindowedScaleFactor, hit.customInitialWindowedScaleFactor)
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

/* ---------------- P1：进程托管 / 窗口 / 写配置 ---------------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function magpiePids() {
  try {
    const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq Magpie.exe', '/FO', 'CSV', '/NH'],
      { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    return Array.from(out.matchAll(/"Magpie\.exe"\s*,\s*"?(\d+)"/gi)).map((m) => Number(m[1]));
  } catch (_) {
    return [];
  }
}

function isRunning() {
  return magpiePids().length > 0;
}

/** 调 winprobe.ps1，解析它输出的单行 JSON */
function runProbe(args, timeout) {
  try {
    const out = execFileSync('powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', WINPROBE, ...args],
      { encoding: 'utf8', windowsHide: true, timeout: timeout || 15000 });
    const i = out.indexOf('{');
    if (i < 0) return { ok: false, error: 'probe-no-json' };
    return JSON.parse(out.slice(i));
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/** 探测某进程的主窗口 */
function probeWindow(pid) {
  return runProbe(['-TargetPid', String(pid)]);
}

/** 按进程名探测（hide=true 顺手把它的窗口藏起来） */
function probeByExe(exeName, hide) {
  const args = ['-ExeName', exeName];
  if (hide) args.push('-Hide');
  return runProbe(args);
}

/** 对齐 Magpie 的缩放窗口，让渲染区落在 (0,0) */
function alignScalingWindow() {
  return runProbe(['-AlignScaling']);
}

/** 把游戏客户区改成指定尺寸（用于整数倍数吸附） */
function resizeClient(pid, w, h) {
  return runProbe(['-TargetPid', String(pid), '-ResizeW', String(w), '-ResizeH', String(h)]);
}

/**
 * 把源窗口吸到「屏幕 ÷ 整数倍」的标准 16:9 尺寸：
 *   3840 → 1920(2x) / 1280(3x) / 960(4x)
 * 只在不改变太多时做（±400px 内），失败就用原尺寸。
 */
function snapToInteger(pid, clientW, screenW) {
  const cands = [
    { w: 1920, h: 1080, factor: 2 },
    { w: 1280, h: 720, factor: 3 },
    { w: 960, h: 540, factor: 4 }
  ].filter((c) => Math.abs(screenW - c.w * c.factor) <= 2);
  if (!cands.length) return { ok: false, error: '没有可用的整数倍尺寸' };
  let best = null;
  for (const c of cands) {
    const d = Math.abs(c.w - clientW);
    if (d <= 400 && (!best || d < best.d)) best = { ...c, d };
  }
  if (!best) return { ok: false, error: '跨度太大，不吸附' };
  const r = resizeClient(pid, best.w, best.h);
  const after = r && r.clientAfter;
  if (r && r.ok && after && Math.abs(after.w - best.w) <= 2 && Math.abs(after.h - best.h) <= 2) {
    return { ok: true, client: after, factor: best.factor, target: { w: best.w, h: best.h } };
  }
  return { ok: false, error: '游戏不接受改尺寸', after };
}

/** 把某进程主窗口移到屏幕正中 */
function centerWindow(pid) {
  return runProbe(['-TargetPid', String(pid), '-Center']);
}

/** 拉起 Magpie（detached），并把它的窗口藏到托盘，免得每次启动抢焦点 */
async function ensureMagpie(dir) {
  if (!dir) return { started: false, error: '没有 Magpie 目录' };
  if (isRunning()) return { started: false };
  const exe = path.join(dir, MAGPIE_EXE);
  if (!isFile(exe)) return { started: false, error: '找不到 ' + exe };
  const child = spawn(exe, [], { cwd: dir, detached: true, stdio: 'ignore' });
  child.on('error', () => { /* ignore */ });
  try { child.unref(); } catch (_) { /* ignore */ }

  for (let i = 0; i < 30; i++) {
    await sleep(200);
    if (isRunning()) break;
  }
  await sleep(700); // 等它读完配置
  try { probeByExe('Magpie', true); } catch (_) { /* 藏窗口失败无所谓 */ }
  return { started: true };
}

/**
 * 还原系统光标速度。
 * Magpie 缩放时按倍数调低系统光标速度（SPI_SETMOUSESPEED，normal exit 会还原），
 * 被强杀就不会 —— 每启动一次再降一档，表现就是「鼠标越来越钝」。
 * 这里按注册表里的用户设置写回（注册表本身没被改，能当基准）。
 */
function restoreCursorSpeed() {
  const r = runProbe(['-RestoreCursorSpeed']);
  return r;
}

/** 启动器启动时自我修复：Magpie 没在跑就还原一次（救回上次强杀留下的残留） */
async function healCursorSpeed() {
  if (isRunning()) return { skipped: 'magpie-running' };
  return restoreCursorSpeed();
}

/** 停 Magpie：先礼貌关（让它存盘），2.5 秒不退再强杀 */
async function stopMagpie() {
  const pids = magpiePids();
  if (!pids.length) {
    restoreCursorSpeed();
    return { ok: true, stopped: 0 };
  }
  for (const pid of pids) {
    try { execFileSync('taskkill', ['/PID', String(pid)], { windowsHide: true, timeout: 5000 }); } catch (_) { /* ignore */ }
  }
  for (let i = 0; i < 8; i++) {
    await sleep(300);
    if (!isRunning()) return { ok: true, stopped: pids.length };
  }
  for (const pid of magpiePids()) {
    try { execFileSync('taskkill', ['/F', '/PID', String(pid)], { windowsHide: true, timeout: 5000 }); } catch (_) { /* ignore */ }
  }
  await sleep(400);
  // 强杀会让 Magpie 来不及还原系统光标速度 → 这里补一次
  restoreCursorSpeed();
  return { ok: !isRunning(), stopped: pids.length, forced: true };
}

async function restartMagpie(dir) {
  await stopMagpie();
  return ensureMagpie(dir);
}

/** 倍数 → 我们自建的档位（实测通过的链，见测试记录 §2.10-2.12） */
const PRESETS = [
  {
    name: 'zcy-2x-cunny',
    desc: '1080p→4K：CuNNy（视觉小说专用）+ 线条还原',
    effects: ['Deband', 'Anime4K\\Anime4K_Restore_VL', 'CuNNy2\\CuNNy-4x12-NVL']
  },
  {
    name: 'zcy-2x-anime4k-ul',
    desc: '1080p→4K：Anime4K 最高质量档（更锐，文字可能果冻）',
    effects: ['Deband', 'Anime4K\\Anime4K_Restore_VL', 'Anime4K\\Anime4K_Upscale_UL']
  },
  {
    name: 'zcy-3x-gan',
    desc: '720p→4K：GAN x3 原生三倍重建',
    effects: ['Deband', 'Anime4K\\Anime4K_Restore_VL', 'Anime4K\\Anime4K_Upscale_GAN_x3_L']
  },
  {
    name: 'zcy-any-ravu',
    desc: '非整数倍数：2x 重建 + RAVU 补足（实验）',
    effects: [
      'Deband',
      'Anime4K\\Anime4K_Restore_VL',
      'CuNNy2\\CuNNy-4x12-NVL',
      { name: 'RAVU\\RAVU_Zoom_R3', scalingType: 1, scale: { x: 1.21, y: 1.21 } }
    ]
  }
];

/** 把预设补进 Magpie 配置（缺哪条补哪条）。必须在 Magpie 停止时调用。 */
function ensurePresets(magpieDir, configPath) {
  if (!magpieDir || !configPath) return { ok: false, error: '缺参数' };
  const cfg = readConfig(configPath);
  if (!cfg || cfg.__parseError) return { ok: false, error: '配置解析失败' };
  if (!Array.isArray(cfg.scalingModes)) cfg.scalingModes = [];

  const have = new Set(cfg.scalingModes.map((m) => m && m.name));
  const added = [];
  for (const p of PRESETS) {
    if (have.has(p.name)) continue;
    cfg.scalingModes.push({
      name: p.name,
      effects: p.effects.map((e) => (typeof e === 'string' ? { name: e } : JSON.parse(JSON.stringify(e))))
    });
    added.push(p.name);
  }
  if (!added.length) return { ok: true, action: 'nochange', added };
  const backup = writeConfig(configPath, cfg);
  return { ok: true, action: 'added', added, backup };
}

/**
 * 按实际倍数选档。
 * 只有整数 2x/3x 才有精确的链；其它倍数用 2x 链 + Magpie 补最后一段（略软但稳）。
 */
function pickModeName(factorValue) {
  const v = Number(factorValue || 0);
  if (v >= 2.85 && v <= 3.15) return 'zcy-3x-gan';
  return 'zcy-2x-cunny';
}

/**
 * 档位解析（不再按引擎猜）：
 *   1. 游戏自己指定了（upscale 不是 auto/null）→ 用它
 *   2. 否则按本局实际倍数选：≈3 → zcy-3x-gan，≈2/其它 → zcy-2x-cunny
 */
function resolveModeName(game, defaultMode, factorValue, perGame) {
  const own = String((game && game.upscale) || '').toLowerCase();
  const explicit = perGame !== false && !!own && own !== 'auto';
  const pick = explicit ? own : String(defaultMode || 'auto').toLowerCase();

  if (!pick || pick === 'auto' || pick === 'off') return pickModeName(factorValue);

  // 把「选模型」当风格偏好：2x 专用档遇到 ≈3x 窗口时自动换 3x 档，
  // 否则 2x 链只能到 2560×1440，再由 Magpie 补 1.5 倍，反而更软
  const factor = Number(factorValue || 0);
  const is2xOnly = /2x/.test(pick) && !/3x/.test(pick);
  if (is2xOnly && factor >= 2.85) return 'zcy-3x-gan';

  return pick;
}

/** 数值倍数 → Magpie 枚举（对不上就用自定义） */
function enumForValue(value) {
  const v = Number(value || 0);
  for (const [fv, en] of FACTOR_ENUM) {
    if (Math.abs(v - fv) < 0.01) return { enum: en, value: fv, custom: null };
  }
  return { enum: FACTOR_CUSTOM, value: v, custom: v };
}

/**
 * 确保 config 里存在该游戏的 profile。已存在就原样保留（尊重手调）。
 * opts: { className, factor, modeName, magpiePath, configPath(测试用) }
 */
function syncProfile(game, opts) {
  const o = opts || {};
  const found = findMagpieDir(o.magpiePath);
  if (!found.dir) return { ok: false, error: '找不到 Magpie' };
  const cfgPath = o.configPath || resolveConfigPath(found.dir).path;
  if (!cfgPath) return { ok: false, error: 'Magpie 还没生成配置（先启动一次 Magpie）' };

  const cfg = readConfig(cfgPath);
  if (!cfg || cfg.__parseError) {
    return { ok: false, error: '配置解析失败' + (cfg && cfg.__parseError ? '：' + cfg.__parseError : '') };
  }

  const exePath = normPath(game.exePath);
  const exist = findProfile(cfg, exePath);
  const factor = o.factor || { enum: 0 };
  const dry = !!o.dry;

  const modeName = o.modeName || 'anime4k';
  const modeIdx = modeIndex(cfg, modeName);
  if (o.forceMode && modeIdx < 0) return { ok: false, error: 'Magpie 配置里没有档位 ' + modeName };

  if (exist) {
    // 已有 profile：默认保留用户手调的档位，只校正几何字段；
    // 但用户在详情页明确指定了模型（forceMode）时，按他选的覆盖 scalingMode
    const wantEnum = factor.enum;
    const wantCustom = factor.enum === FACTOR_CUSTOM ? Number(factor.custom || 0) : 0;
    const hasCustom = Number(exist.customInitialWindowedScaleFactor || 0);
    const wantClass = String(o.className || '').trim();
    const needFix = exist.autoScale !== 2 ||
      exist.initialWindowedScaleFactor !== wantEnum ||
      (wantEnum === FACTOR_CUSTOM && Math.abs(hasCustom - wantCustom) > 0.01) ||
      (o.forceMode && exist.scalingMode !== modeIdx) ||
      (!!wantClass && exist.classNameRule !== wantClass);

    if (!needFix) return { ok: true, action: 'exists', configPath: cfgPath, className: exist.classNameRule };
    if (dry) return { ok: true, action: 'updated', dry: true, configPath: cfgPath };

    exist.autoScale = 2;
    exist.initialWindowedScaleFactor = wantEnum;
    if (wantEnum === FACTOR_CUSTOM) exist.customInitialWindowedScaleFactor = wantCustom;
    if (o.forceMode) exist.scalingMode = modeIdx;
    if (wantClass) exist.classNameRule = wantClass;   // 类名写错/乱码时顺手修正（否则窗口永远匹配不上）
    const backupFix = writeConfig(cfgPath, cfg);
    return {
      ok: true,
      action: 'updated',
      configPath: cfgPath,
      backup: backupFix,
      factor: factor.value,
      scalingMode: o.forceMode ? modeIdx : exist.scalingMode
    };
  }

  if (modeIdx < 0) return { ok: false, error: 'Magpie 配置里没有档位 ' + modeName };

  if (dry) return { ok: true, action: 'added', dry: true, configPath: cfgPath, scalingMode: modeIdx };

  const base = Array.isArray(cfg.profiles) && cfg.profiles[0] ? cfg.profiles[0] : {};
  const prof = buildProfile(base, {
    name: 'zcygal:' + (game.id || 'game'),
    exePath,
    className: o.className,
    scalingMode: modeIdx,
    factor
  });
  cfg.profiles.push(prof);
  const backup = writeConfig(cfgPath, cfg);
  return { ok: true, action: 'added', configPath: cfgPath, backup, scalingMode: modeIdx, factor: factor.value };
}

/**
 * 开启/关闭某游戏在 Magpie 里的自动缩放。
 * 只改 autoScale（2=窗口 / 0=禁用），不动档位、名字、倍率。
 * opts: { magpiePath, configPath(测试用) }
 */
function setProfileEnabled(game, enabled, opts) {
  const o = opts || {};
  const found = findMagpieDir(o.magpiePath);
  if (!found.dir) return { ok: false, error: '找不到 Magpie' };
  const cfgPath = o.configPath || resolveConfigPath(found.dir).path;
  if (!cfgPath) return { ok: false, error: 'Magpie 还没生成配置' };

  const cfg = readConfig(cfgPath);
  if (!cfg || cfg.__parseError) return { ok: false, error: '配置解析失败' };

  const prof = findProfile(cfg, game.exePath);
  if (!prof) return { ok: true, action: 'absent' };

  const want = enabled ? 2 : 0;
  if (prof.autoScale === want) return { ok: true, action: 'nochange' };

  prof.autoScale = want;
  const backup = writeConfig(cfgPath, cfg);
  return { ok: true, action: enabled ? 'enabled' : 'disabled', enabled: !!enabled, backup };
}

/**
 * 校验某个缩放模式的每个效果是否真实存在。
 * Magpie 的效果名 = effects 目录下的相对路径（不含 .hlsl），例如：
 *   Deband                → effects\Deband.hlsl
 *   Anime4K\Anime4K_Upscale_VL → effects\Anime4K\Anime4K_Upscale_VL.hlsl
 * 少写目录前缀就会「缩放模式无效」（Magpie 只判「效果能否解析」，不报哪个）。
 */
function validateMode(magpieDir, config, modeName) {
  const list = scalingModes(config);
  const mode = list.find((m) => m.name === modeName);
  if (!mode) return { ok: false, error: '没有这个缩放模式：' + modeName };
  const root = path.join(magpieDir, 'effects');
  const missing = mode.effects
    .map((name) => String(name))
    .filter((name) => !isFile(path.join(root, name.replace(/\\/g, path.sep) + '.hlsl')));
  return missing.length
    ? { ok: false, error: '效果文件缺失：' + missing.join(', '), missing }
    : { ok: true, effects: mode.effects };
}

/** 把 config 里所有以 zcy 开头（我们加的）模式都校验一遍 */
function validateOurModes(magpieDir, config) {
  const out = [];
  for (const m of scalingModes(config)) {
    if (!/^zcy/i.test(m.name)) continue;
    const r = validateMode(magpieDir, config, m.name);
    out.push({ name: m.name, ok: r.ok, error: r.error || '' });
  }
  return out;
}

/**
 * 点「开始游戏」之后的一整套（异步，不挡游戏启动）
 * ctx: { magpiePath, screenWidth, modeDefault, enabled, saveGame(patch), notify(msg,kind), log(msg), probeTimeout }
 */
async function onLaunch(game, pid, ctx) {
  const c = ctx || {};
  const log = typeof c.log === 'function' ? c.log : () => {};
  const notify = typeof c.notify === 'function' ? c.notify : () => {};
  const closeNotice = typeof c.closeNotice === 'function' ? c.closeNotice : () => {};

  if (c.enabled === false) return { skipped: 'disabled' };

  if (c.perGame !== false && String((game && game.upscale) || '').toLowerCase() === 'off') {
    // 关掉这个游戏的超分时，绝不能把 Magpie 拉起来（否则等于「不超分却开了程序」）。
    // 只有在它本来就在跑时才需要停一下——否则退出存盘会把我们的禁用写回旧值。
    const running = isRunning();
    if (running) await stopMagpie();
    const dis = setProfileEnabled(game, false, { magpiePath: c.magpiePath });
    closeNotice();
    log('该游戏超分已关闭（' + (dis.ok ? dis.action : dis.error) + '）'
      + (running ? '，Magpie 已停' : '，未启动 Magpie'));
    return { skipped: 'game-off', magpieStarted: false };
  }

  const found = findMagpieDir(c.magpiePath);
  if (!found.dir) {
    closeNotice();
    notify('未安装 Magpie，本次不超分：到 高级 → 超分辨率 点「安装」即可（约 10MB）', 'warn');
    log('跳过：未安装 Magpie');
    return { skipped: 'no-magpie' };
  }
  log('Magpie 目录：' + found.dir);

  if (!resolveConfigPath(found.dir).path) {
    closeNotice();
    notify('Magpie 还没生成配置文件：到 高级 → 超分辨率 点一次「安装/选择」让它初始化', 'warn');
    log('跳过：Magpie 未生成配置');
    return { skipped: 'no-config' };
  }

  // Unity 游戏的开场小窗口常稳定存在几秒才切全屏，先多等一会儿再量
  if (String((game && game.engine) || '').toLowerCase() === 'unity') {
    log('Unity 引擎：先等 0.8s 再探测（窗口变了会有后台复核）');
    await sleep(800);
  }

  // 1) 等游戏窗口「稳定」：闪过场/开场动画/启动器壳窗口的尺寸都不是最终尺寸，
  //    必须连续两次采样一致（间隔 600ms）才认，否则会把 1886 宽当成最终客户区。
  const sig = (w) => (w && w.ok ? [w.className, w.client.w, w.client.h, w.win.w, w.win.h].join('/') : '');
  let win = null;
  let prevSig = '';
  let stableHit = 0;
  const deadline = Date.now() + (c.probeTimeout || 15000);
  while (Date.now() < deadline) {
    const cur = probeWindow(pid);
    const curSig = sig(cur);
    if (curSig && curSig === prevSig) {
      stableHit += 1;
      win = cur;
      if (stableHit >= 2) break;          // 连续 3 次一致（≈1.2s 稳定）才算定
    } else {
      stableHit = 0;
      if (cur && cur.ok) win = cur;
    }
    prevSig = curSig;
    await sleep(600);
  }
  // 收尾再采一次，防止正好卡在切换窗口的瞬间
  const last = probeWindow(pid);
  if (last && last.ok) win = last;

  if (!win || !win.ok) {
    notify('没识别到游戏窗口，本次不超分', 'warn');
    return { skipped: 'no-window', probe: win };
  }
  log('窗口：' + win.className + ' 客户区 ' + win.client.w + 'x' + win.client.h + ' @ ' + win.win.x + ',' + win.win.y);

  // 2) 倍数 = 屏宽 / 客户区宽
  const screenW = (win.screen && win.screen.w) || c.screenWidth || 0;
  const screenH = (win.screen && win.screen.h) || 0;
  let factor = planFactor(screenW, win.client.w);

  // 客户区已经和屏幕一样大（无边框全屏 / 启动器壳窗口全屏）→ 没有放大空间
  const fillsScreen = screenW && screenH
    && win.client.w >= screenW * 0.98 && win.client.h >= screenH * 0.98;
  if (fillsScreen) {
    closeNotice();
    log('跳过：窗口已铺满 ' + win.client.w + 'x' + win.client.h + '（屏幕 ' + screenW + 'x' + screenH + '）');
    notify('这个游戏是 ' + win.client.w + 'x' + win.client.h + ' 全屏运行，没有超分空间，已跳过', 'warn');
    if (isRunning()) await stopMagpie();
    const dis0 = setProfileEnabled(game, false, { magpiePath: c.magpiePath });
    log('已禁用该游戏的 Magpie 自动缩放：' + (dis0.ok ? dis0.action : dis0.error));
    if (typeof c.saveGame === 'function') {
      try { c.saveGame({ upscale: 'off', upscaleClassName: win.className, upscaleFactor: 1 }); } catch (_) { /* ignore */ }
    }
    return { skipped: 'fills-screen', client: win.client };
  }

  log('倍数：' + factor.value + '（enum ' + factor.enum + '）');

  // 源已经是屏幕分辨率（4K 全屏的 Unity 游戏等）：超分没意义，
  // 强行走窗口模式会让 Magpie 报「_CalcWindowedScalingWindowSize 失败 / 错误码 5」。
  // 自动把这个游戏标成 off，避免每次启动都白试一遍。
  if (factor.value <= 1.05) {
    log('跳过：源 ' + win.client.w + 'x' + win.client.h + ' ≈ 屏幕 ' + screenW + '，无超分空间');
    notify('这个游戏已经是 ' + win.client.w + 'x' + win.client.h + '（约等于屏幕分辨率），超分没有意义，已自动关闭它的超分', 'warn');
    if (isRunning()) await stopMagpie();
    const dis = setProfileEnabled(game, false, { magpiePath: c.magpiePath });
    log('已禁用该游戏的 Magpie 自动缩放：' + (dis.ok ? dis.action : dis.error));
    if (typeof c.saveGame === 'function') {
      try { c.saveGame({ upscale: 'off', upscaleClassName: win.className, upscaleFactor: factor.value }); } catch (_) { /* ignore */ }
    }
    return { skipped: 'native-resolution', client: win.client, screenW };
  }

  // 2.5) 非整数倍数时，把游戏窗口吸到整数倍的标准尺寸（只差 ±400px 才做）
  if (!fillsScreen && factor.auto === false && Math.abs(factor.value - Math.round(factor.value)) > 0.02) {
    const snap = snapToInteger(pid, win.client.w, screenW);
    if (snap.ok) {
      log('已把窗口吸到 ' + snap.target.w + 'x' + snap.target.h + ' → 倍数 ' + snap.factor + 'x（原 ' + factor.value + 'x）');
      factor = planFactor(screenW, snap.client.w);
    } else {
      log('保持原窗口尺寸：' + snap.error);
    }
  }

  // 3) 先把游戏窗口摆到正中（Magpie 的缩放窗口以源窗口中心为中心）。
  //    必须在 Magpie 开始缩放【之前】做：缩放中挪源窗口会被判「源窗口已挂起」而中止。
  const centered = centerWindow(pid);
  log('居中：' + (centered && centered.ok ? JSON.stringify(centered.moved) : (centered && centered.error) || '失败'));

  // 4) 选档：按本局实际倍数（≈3 → GAN x3，≈2/其它 → CuNNy 2x）
  const modeName = resolveModeName(game, c.modeDefault, factor.value, c.perGame);
  log('选档：' + modeName + '（倍数 ' + factor.value + '）');

  const cfgPath = resolveConfigPath(found.dir).path;
  const cfgNow = readConfig(cfgPath);
  const missingPresets = cfgNow
    ? PRESETS.map((p) => p.name).filter((n) => !scalingModes(cfgNow).some((m) => m.name === n))
    : [];

  const ownMode = String((game && game.upscale) || '').toLowerCase();
  const forceMode = c.perGame !== false && !!ownMode && ownMode !== 'auto' && ownMode !== 'off';
  const profileOpts = { className: win.className, factor, modeName, magpiePath: found.dir, forceMode };
  const preview = syncProfile(game, { ...profileOpts, dry: true });
  if (!preview.ok) {
    notify('写 Magpie 配置失败：' + preview.error, 'error');
    return preview;
  }

  // 5) 真要写：必须先停 Magpie —— 它退出时会把内存里的旧配置写回文件，覆盖我们的修改
  const mustWrite = preview.action !== 'exists' || missingPresets.length > 0;
  let wasRunning = isRunning();
  let sync = preview;
  if (mustWrite) {
    if (wasRunning) {
      await stopMagpie();
      wasRunning = false;
    }
    if (missingPresets.length) {
      const pr = ensurePresets(found.dir, cfgPath);
      log('补预设档：' + (pr.ok ? (pr.action === 'added' ? pr.added.join(',') : '无变化') : pr.error));
    }
    sync = syncProfile(game, profileOpts);
    if (!sync.ok) {
      notify('写 Magpie 配置失败：' + sync.error, 'error');
      await ensureMagpie(found.dir);
      return sync;
    }
    log('profile：' + sync.action + '（已先停 Magpie 再写）');
  } else {
    log('profile：exists（不动配置）');
  }

  // 6) 起 Magpie（它只在启动时读配置）
  if (!wasRunning) await ensureMagpie(found.dir);
  log('Magpie：' + (wasRunning ? '已在运行（配置未改）' : '已拉起'));

  // 6.5) 对齐缩放窗口：Magpie 以「源窗口矩形中心」为锚，源窗口有边框时渲染区会偏几像素，
  //      这里直接把缩放窗口摆到 (-(w-屏宽)/2, -(h-屏高)/2)，让渲染区精确落在 (0,0)
  for (let i = 0; i < 3; i++) {
    await sleep(900);
    const al = alignScalingWindow();
    if (al && al.ok) {
      log('缩放窗口已对齐：' + JSON.stringify(al.after || al.target));
      closeNotice();
      break;
    }
    if (al && al.error && al.error !== 'no-scaling-window' && al.error !== 'no-magpie') {
      log('缩放窗口对齐失败：' + al.error);
      break;
    }
  }



  // 7) 结果存回库，下次不再探测
  if (typeof c.saveGame === 'function') {
    try { c.saveGame({ upscaleClassName: win.className, upscaleFactor: factor.value }); } catch (_) { /* ignore */ }
  }

  // 8) 后台复核：Unity 等可能 3~8 秒后才切全屏/改尺寸
  verifyLater(game, pid, { client: win.client }, c)
    .then((r) => { if (r && r.action) log('复核结果：' + r.action); })
    .catch((err) => log('复核失败：' + err.message));

  return {
    ok: true,
    className: win.className,
    factor: factor.value,
    mode: modeName,
    sync: sync.action,
    centered: !!(centered && centered.ok && centered.centered)
  };
}

/**
 * 启动后复核窗口：Unity 这类游戏常先开一个稳定的小窗口，几秒后才切全屏，
 * 「启动前探测」量不到最终尺寸。所以在缩放开始后 4s / 9s 各看一次：
 *   - 变成铺满屏幕 → 关掉该游戏超分（标 off + 禁用 profile）
 *   - 尺寸变了但仍可超分 → 按新倍数重写 profile 并重启 Magpie 重缩
 */
async function verifyLater(game, pid, used, ctx) {
  const c = ctx || {};
  const log = typeof c.log === 'function' ? c.log : () => {};
  const notify = typeof c.notify === 'function' ? c.notify : () => {};

  const settle = async (ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) await sleep(Math.min(600, end - Date.now()));
  };

  let elapsed = 0;
  for (const step of [4000, 5000]) {
    await settle(step);
    elapsed += step;

    const w = probeWindow(pid);
    if (!w || !w.ok) return { skipped: 'no-window' };

    const sameW = Math.abs((w.client && w.client.w) - used.client.w) <= 2;
    const sameH = Math.abs((w.client && w.client.h) - used.client.h) <= 2;
    if (sameW && sameH) {
      if (elapsed >= 9000) return { skipped: 'unchanged' };
      continue;
    }

    const screenW = (w.screen && w.screen.w) || 0;
    const screenH = (w.screen && w.screen.h) || 0;
    const fills = screenW && screenH && w.client.w >= screenW * 0.98 && w.client.h >= screenH * 0.98;
    log('复核：窗口 ' + used.client.w + 'x' + used.client.h + ' → ' + w.client.w + 'x' + w.client.h + (fills ? '（全屏）' : ''));

    const dir = findMagpieDir(c.magpiePath).dir;
    if (fills) {
      if (isRunning()) await stopMagpie();
      setProfileEnabled(game, false, { magpiePath: c.magpiePath });
      if (typeof c.saveGame === 'function') {
        try { c.saveGame({ upscale: 'off', upscaleClassName: w.className, upscaleFactor: 1 }); } catch (_) { /* ignore */ }
      }
      notify('游戏切到全屏后无法超分，已自动关闭它的超分', 'warn');
      return { ok: true, action: 'disabled-fullscreen' };
    }

    const factor = planFactor(screenW, w.client.w);
    if (factor.value <= 1.05) {
      if (isRunning()) await stopMagpie();
      setProfileEnabled(game, false, { magpiePath: c.magpiePath });
      if (typeof c.saveGame === 'function') {
        try { c.saveGame({ upscale: 'off', upscaleClassName: w.className, upscaleFactor: 1 }); } catch (_) { /* ignore */ }
      }
      notify('窗口已接近屏幕分辨率，超分没有意义，已关闭', 'warn');
      return { ok: true, action: 'disabled-native' };
    }

    const modeName = resolveModeName(game, c.modeDefault, factor.value, c.perGame);
    if (isRunning()) await stopMagpie();
    const sync = syncProfile(game, { className: w.className, factor, modeName, magpiePath: c.magpiePath });
    if (dir) await ensureMagpie(dir);
    await sleep(1200);
    const al2 = alignScalingWindow();
    if (al2 && al2.ok) log('复核重缩后已对齐：' + JSON.stringify(al2.after || al2.target));
    if (typeof c.saveGame === 'function') {
      try { c.saveGame({ upscaleClassName: w.className, upscaleFactor: factor.value }); } catch (_) { /* ignore */ }
    }
    log('复核：已按新尺寸重写（' + factor.value + 'x / ' + modeName + ' / ' + (sync.ok ? sync.action : sync.error) + '）');
    notify('窗口尺寸变了，已按 ' + factor.value + 'x 重新超分', 'ok');
    return { ok: true, action: 'retuned', factor: factor.value, mode: modeName };
  }
  return { skipped: 'unchanged' };
}

/* ---------------- 一键安装 Magpie ---------------- */

const https = require('https');

const DOWNLOAD_URLS = [
  'https://github.com/Blinue/Magpie/releases/download/v' + MAGPIE_VERSION + '/' + MAGPIE_ZIP_NAME,
  // 备用：GitHub API 的 asset 下载入口（同一份文件，直连更稳）
  'https://api.github.com/repos/Blinue/Magpie/releases/assets/649447862'
];

function downloadFile(url, dest, onProgress, redirects) {
  const left = typeof redirects === 'number' ? redirects : 5;
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: {
        'User-Agent': 'zcyGal-launcher',
        Accept: url.indexOf('/assets/') >= 0 ? 'application/octet-stream' : '*/*'
      },
      timeout: 60000
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (left <= 0) return reject(new Error('重定向过多'));
        return resolve(downloadFile(res.headers.location, dest, onProgress, left - 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode));
      }
      const total = Number(res.headers['content-length'] || 0);
      let got = 0;
      const out = fs.createWriteStream(dest);
      res.on('data', (chunk) => {
        got += chunk.length;
        if (typeof onProgress === 'function' && total) onProgress({ got, total });
      });
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve({ size: got, total })));
      out.on('error', reject);
      res.on('error', reject);
    });
    req.on('timeout', () => { req.destroy(new Error('下载超时')); });
    req.on('error', reject);
  });
}

function extractZip(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  // 用系统自带的 bsdtar（Windows 10+ 在 System32，能正确认盘符路径）；
  // 不要用 PATH 里的 GNU tar，它会把 "E://..." 当成远端主机
  const sysTar = path.join(process.env.SystemRoot || 'C:////Windows', 'System32', 'tar.exe');
  if (isFile(sysTar)) {
    execFileSync(sysTar, ['-xf', zipPath, '-C', destDir], { windowsHide: true, timeout: 180000 });
    return;
  }
  execFileSync('powershell.exe', [
    '-NoProfile', '-Command',
    'Expand-Archive -LiteralPath ' + JSON.stringify(zipPath) + ' -DestinationPath ' + JSON.stringify(destDir) + ' -Force'
  ], { windowsHide: true, timeout: 180000 });
}

/** 首次运行一次 Magpie，让它生成 %LOCALAPPDATA% 下的默认配置 */
async function ensureConfigGenerated(dir) {
  if (resolveConfigPath(dir).path) return { ok: true, existed: true };
  const exe = path.join(dir, MAGPIE_EXE);
  if (!isFile(exe)) return { ok: false, error: '找不到 Magpie.exe' };
  const child = spawn(exe, [], { cwd: dir, detached: true, stdio: 'ignore' });
  child.on('error', () => { /* ignore */ });
  try { child.unref(); } catch (_) { /* ignore */ }

  for (let i = 0; i < 40; i++) {
    await sleep(300);
    if (resolveConfigPath(dir).path) break;
  }
  await stopMagpie(); // 已顺手还原光标速度
  return { ok: !!resolveConfigPath(dir).path };
}

/**
 * 一键安装：下载官方 zip → 解压到 <仓库>/tools/Magpie/<版本> → 首次运行生成配置 → 补预设档
 * opts: { onProgress(phase, detail) }
 */
async function installMagpie(opts) {
  const o = opts || {};
  const say = (phase, detail) => {
    if (typeof o.onProgress === 'function') {
      try { o.onProgress(phase, detail || {}); } catch (_) { /* ignore */ }
    }
  };

  const dir = installDir();
  if (looksLikeMagpie(dir)) {
    say('done', { dir, existed: true });
    return { ok: true, dir, existed: true };
  }

  const tmpDir = path.join(os.tmpdir(), 'zcygal-magpie');
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  const zipPath = path.join(tmpDir, MAGPIE_ZIP_NAME);

  let lastErr = null;
  for (const url of DOWNLOAD_URLS) {
    try {
      say('download', { url });
      await downloadFile(url, zipPath, (p) => say('progress', p));
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastErr) return { ok: false, error: '下载失败：' + lastErr.message };

  if (!isFile(zipPath) || fs.statSync(zipPath).size < 5 * 1024 * 1024) {
    return { ok: false, error: '下载的文件不完整（' + (isFile(zipPath) ? fs.statSync(zipPath).size : 0) + ' 字节）' };
  }

  try {
    say('extract', { dir });
    fs.rmSync(dir, { recursive: true, force: true });
    extractZip(zipPath, dir);
  } catch (err) {
    return { ok: false, error: '解压失败：' + err.message };
  }

  if (!looksLikeMagpie(dir)) {
    return { ok: false, error: '解压后没有找到 Magpie.exe / effects' };
  }

  say('config', { dir });
  const cfg = await ensureConfigGenerated(dir);

  let presets = null;
  const cfgPath = resolveConfigPath(dir).path;
  if (cfgPath) presets = ensurePresets(dir, cfgPath);

  fs.rmSync(tmpDir, { recursive: true, force: true });
  say('done', { dir, config: cfgPath, presets });

  return {
    ok: true,
    dir,
    exe: path.join(dir, MAGPIE_EXE),
    configPath: cfgPath || '',
    presets: presets || null,
    configGenerated: !!(cfg && cfg.ok)
  };
}

/** 会话都结束后停 Magpie */
async function maybeStop(autoStop, activeSessions) {
  if (autoStop === false) return { skipped: 'auto-stop-off' };
  if (activeSessions > 0) return { skipped: 'active-sessions' };
  return stopMagpie();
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
  writeConfig,
  magpiePids,
  isRunning,
  probeWindow,
  probeByExe,
  centerWindow,
  alignScalingWindow,
  ensureMagpie,
  stopMagpie,
  restartMagpie,
  restoreCursorSpeed,
  healCursorSpeed,
  installMagpie,
  installDir,
  PRESETS,
  ensurePresets,
  pickModeName,
  resolveModeName,
  enumForValue,
  enumToFactorValue,
  syncProfile,
  validateMode,
  validateOurModes,
  setProfileEnabled,
  onLaunch,
  verifyLater,
  maybeStop
};
