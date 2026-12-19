'use strict';

// 关联启动：把第三方应用接进来并唤起
// - MSIX 应用（Kazumi）：运行时查 PackageFamilyName → AUMID → explorer shell:AppsFolder，
//   不写死 WindowsApps 路径（升级换版本目录也能识别）
// - 普通桌面应用（WorkBuddy）：运行时探测 <exeName>（运行中进程 / 卸载注册表 / 常见安装目录）
// - 未安装时 list() 里 installed=false，界面据此显示「未安装」而不报错
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const PF = process.env.ProgramFiles || 'C:\\Program Files';
const PF86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';

const APPS = [
  {
    id: 'kazumi',
    name: 'Kazumi',
    desc: '番剧采集与弹幕播放器，支持 kazumi:// 深链',
    icon: 'app-icons/kazumi.png',
    pkg: 'com.flutter.kazumi',
    proc: 'kazumi',              // 进程名（自启动后最小化窗口用）
    appId: 'kazumi',             // AUMID = <PackageFamilyName>!<appId>
    pathPlaceholder: '自动（系统安装的 Kazumi）',
    autoHint: '留空 = 唤起系统安装的 Kazumi（MSIX / Microsoft Store）；用便携版或绿色版就点「选择」指定它的 exe。'
  },
  {
    id: 'workbuddy',
    name: 'WorkBuddy',
    desc: 'AI 助手桌面端，每日签到领积分',
    icon: 'app-icons/workbuddy.png',
    proc: 'WorkBuddy-app',       // 可见主窗口的进程名（WorkBuddy.exe 只是启动壳）
    exeName: 'WorkBuddy.exe',    // 自动探测目标（启动壳，升级后路径稳定）
    pathPlaceholder: '自动识别（本机安装的 WorkBuddy）',
    autoHint: '留空 = 自动识别本机安装的 WorkBuddy.exe（运行中的进程 / 卸载注册表 / 常见安装目录）；找不到或想用别的副本就点「选择」指定。'
  }
];

const CACHE_TTL = 60 * 1000;
let cache = { at: 0, families: {}, exes: {} };

function queryFamily(pkg) {
  return new Promise((resolve) => {
    const safe = String(pkg || '').replace(/[^A-Za-z0-9._-]/g, '');
    if (!safe) return resolve('');
    const script = "(Get-AppxPackage -Name '" + safe + "' | Select-Object -First 1).PackageFamilyName";
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      timeout: 15000
    }, (err, stdout) => {
      const fam = String(stdout || '').trim().split(/\r?\n/).pop().trim();
      resolve(/^[A-Za-z0-9._-]+_[a-z0-9]{8,}$/.test(fam) ? fam : '');
    });
  });
}

/** 查询 WorkBuddy 的线索：运行中进程路径 + 卸载注册表的 DisplayIcon */
function queryDesktopHints() {
  return new Promise((resolve) => {
    const script = [
      "$ErrorActionPreference='SilentlyContinue'",
      "$p = Get-Process -Name 'WorkBuddy-app','WorkBuddy' | Where-Object { $_.Path } | Select-Object -First 1 -ExpandProperty Path",
      "$roots = 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'",
      "$d = Get-ItemProperty $roots | Where-Object { $_.DisplayName -match 'WorkBuddy' -and $_.DisplayIcon } | Select-Object -First 1 -ExpandProperty DisplayIcon",
      "[pscustomobject]@{ proc = $p; icon = $d } | ConvertTo-Json -Compress"
    ].join('; ');
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      timeout: 15000
    }, (err, stdout) => {
      try { resolve(JSON.parse(String(stdout || '').trim().split(/\r?\n/).pop())); } catch (_) { resolve({}); }
    });
  });
}

/** 依据线索 + 常见目录，给出 WorkBuddy.exe 候选（按优先级） */
function desktopCandidates(info) {
  const out = [];
  const push = (p) => {
    if (!p) return;
    const n = path.normalize(String(p).trim());
    if (!out.includes(n)) out.push(n);
  };

  const proc = info && info.proc ? String(info.proc).trim() : '';
  if (proc) {
    // …\versions\<版本>\WorkBuddy-app.exe → 回到安装根目录的启动壳 WorkBuddy.exe（升级稳定）
    const m = proc.match(/^(.*)[\\/]versions[\\/][^\\/]+[\\/]WorkBuddy-app\.exe$/i);
    if (m) push(path.join(m[1], 'WorkBuddy.exe'));
    push(proc);
  }

  let icon = info && info.icon ? String(info.icon).trim() : '';
  if (icon) {
    icon = icon.replace(/^"+/, '').replace(/,\s*-?\d+\s*$/, '').replace(/"+$/, '').trim();
    push(icon);
  }

  push(path.join(LOCAL, 'Programs', 'WorkBuddy', 'WorkBuddy.exe'));
  push(path.join(PF, 'WorkBuddy', 'WorkBuddy.exe'));
  push(path.join(PF86, 'WorkBuddy', 'WorkBuddy.exe'));
  return out;
}

const desktopCache = { at: 0, exe: '', checked: false };

async function resolveDesktopExe(app, force) {
  if (app.id !== 'workbuddy') return '';
  if (!force && desktopCache.checked && Date.now() - desktopCache.at < CACHE_TTL) return desktopCache.exe;
  const info = await queryDesktopHints();
  let hit = '';
  for (const c of desktopCandidates(info)) {
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) { hit = c; break; }
    } catch (_) { /* ignore */ }
  }
  desktopCache.at = Date.now();
  desktopCache.exe = hit;
  desktopCache.checked = true;
  return hit;
}

async function resolveState(force) {
  const now = Date.now();
  if (!force && now - cache.at < CACHE_TTL) return cache;
  const families = {};
  const exes = {};
  for (const app of APPS) {
    if (app.pkg) families[app.id] = await queryFamily(app.pkg);
    else if (app.exeName) exes[app.id] = await resolveDesktopExe(app, force);
  }
  cache = { at: now, families, exes };
  return cache;
}

/** 已接入应用列表（含是否已安装、自动识别到的路径；AUMID 不暴露给渲染层） */
async function list(force) {
  const st = await resolveState(force);
  return APPS.map((a) => ({
    id: a.id,
    name: a.name,
    desc: a.desc,
    icon: a.icon,
    installed: a.pkg ? !!st.families[a.id] : !!st.exes[a.id],
    pathPlaceholder: a.pathPlaceholder || '自动',
    autoHint: a.autoHint || ''
  }));
}

function spawnExe(exePath, app) {
  return new Promise((resolve) => {
    try {
      const child = spawn(exePath, [], {
        cwd: path.dirname(exePath),
        detached: true,
        stdio: 'ignore'
      });
      child.on('error', (err) => resolve({ ok: false, error: '启动失败：' + err.message }));
      child.unref();
      resolve({ ok: true, app: app.id, name: app.name, via: 'path' });
    } catch (err) {
      resolve({ ok: false, error: '启动失败：' + err.message });
    }
  });
}

/**
 * 唤起某个已接入应用
 * opts.exePath：用户自定义的启动路径（便携版/绿色版/换盘）→ 直接 spawn 它；
 * 否则 MSIX 走 shell:AppsFolder\<AUMID>，普通桌面应用走自动探测到的 exe
 */
async function launch(id, opts) {
  const app = APPS.find((a) => a.id === id);
  if (!app) return { ok: false, error: '未知的关联应用：' + id };
  const exePath = String((opts && opts.exePath) || '').trim();
  if (exePath) {
    if (!fs.existsSync(exePath)) return { ok: false, error: '找不到启动路径：' + exePath };
    return spawnExe(exePath, app);
  }

  if (!app.pkg) {
    // 普通桌面应用：重新探测一次（不依赖缓存），拿到装好的 exe
    const exe = await resolveDesktopExe(app, true);
    if (!exe) return { ok: false, error: '还没安装 ' + app.name };
    return spawnExe(exe, app);
  }

  let st = await resolveState(false);
  if (!st.families[id]) st = await resolveState(true);   // 可能刚装上，强制刷新一次
  const fam = st.families[id];
  if (!fam) return { ok: false, error: '还没安装 ' + app.name };

  const aumid = fam + '!' + app.appId;
  return new Promise((resolve) => {
    try {
      const child = spawn('explorer.exe', ['shell:AppsFolder\\' + aumid], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false
      });
      child.on('error', (err) => resolve({ ok: false, error: '启动失败：' + err.message }));
      child.unref();
      resolve({ ok: true, app: app.id, name: app.name });
    } catch (err) {
      resolve({ ok: false, error: '启动失败：' + err.message });
    }
  });
}

module.exports = { list, launch, APPS };
