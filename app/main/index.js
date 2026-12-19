'use strict';

// ELECTRON_RUN_AS_NODE 只要“存在”就会生效（哪怕值是空字符串），Electron 会退化成纯 Node：
// require('electron') 要么抛「Electron failed to install correctly」，要么返回个路径字符串，
// 后面 app.getAppPath() 就崩成「reading 'getAppPath'」。那种报错看着像源码 bug，
// 实际只是环境变量，这里统一说人话。
let electronMod = null;
try {
  electronMod = require('electron');
} catch (err) {
  console.error('[zcyGal] 加载 Electron 失败：' + (err && err.message));
  console.error('          如果是从带 ELECTRON_RUN_AS_NODE 的终端启动的，先清掉它再试；');
  console.error('          否则检查 app/node_modules/electron 是否完整（可跑 setup-runtime.ps1）。');
  process.exit(1);
}

const { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, nativeImage, globalShortcut, desktopCapturer, screen, net } = electronMod || {};

if (!app) {
  console.error('[zcyGal] Electron 没有以 app 模式启动：环境变量 ELECTRON_RUN_AS_NODE 被设置了（值为空也算）。');
  console.error('          清掉再启动，例如：env -u ELECTRON_RUN_AS_NODE ./runtime/zcyGal.exe app');
  process.exit(1);
}

const path = require('path');
const fs = require('fs');
const { spawn, execFile } = require('child_process');
const { pathToFileURL } = require('url');

// 仓库根目录（app/main → app → 根）：内置桌面时钟就放在 <根>/clock
const ROOT_DIR = path.resolve(__dirname, '..', '..');
const CLOCK_DIR = path.join(ROOT_DIR, 'clock');

const { Store } = require('./store');
const { createSizeService } = require('./sizes');
const linkApps = require('./linkapps');
const { Tracker } = require('./tracker');
const metadata = require('./metadata');
const { buildIco, buildAvatar } = require('./icon');
const shots = require('./shots');
const mouseHook = require('./uiohook');
const upscale = require('./upscale');

/* ---------------- 路径 ---------------- */

const appPath = app.getAppPath();
const rootDir = path.basename(appPath).toLowerCase() === 'app' ? path.dirname(appPath) : appPath;

// 绿色化：Chromium 的缓存/配置也放进程序目录，不写 %APPDATA%
try {
  app.setPath('userData', path.join(rootDir, 'data', 'profile'));
} catch (_) { /* ignore */ }

const dataIdx = process.argv.indexOf('--data');
const dataOverride = dataIdx >= 0 ? process.argv[dataIdx + 1] : null;

const store = new Store(rootDir, dataOverride);
const tracker = new Tracker(store);

// 游戏目录大小（后台扫，结果推给渲染层画在封面右下角）
const sizeSvc = createSizeService({
  dataDir: store.dataDir,
  getGames: () => store.games,
  onChange: (map) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('sizes:updated', map);
  }
});

function logLine(message) {
  try {
    fs.appendFileSync(path.join(store.dataDir, 'launcher.log'), new Date().toISOString() + '  ' + message + '\n');
  } catch (_) { /* ignore */ }
}

logLine('启动 root=' + rootDir);

let mainWindow = null;
let tray = null;
let tickTimer = null;
let pendingRecovery = store.recoverSessions();

/* ---------------- 工具 ---------------- */

function toClient(game) {
  if (!game) return null;
  const coverUrl = game.cover
    ? pathToFileURL(store.coverFilePath(game.cover)).href + '?v=' + (game.coverVersion || 0)
    : null;
  return { ...game, coverUrl };
}

function statePayload() {
  return {
    games: store.games.map(toClient).sort((a, b) => (b.lastPlayedAt || b.addedAt) - (a.lastPlayedAt || a.addedAt)),
    settings: store.settings,
    running: tracker.getRuntime(),
    sessions: store.sessions.slice(-4000),
    dataDir: store.dataDir,
    version: app.getVersion()
  };
}

function pushState() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('state:changed', statePayload());
  }
  refreshTray();
}

function toast(message, type = 'info') {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('toast', { message, type });
  }
}

/* ---------------- 窗口 ---------------- */

function createWindow() {
  const saved = store.settings.windowBounds || {};
  mainWindow = new BrowserWindow({
    width: saved.width || 1320,
    height: saved.height || 860,
    x: saved.x,
    y: saved.y,
    minWidth: 1040,
    minHeight: 700,
    backgroundColor: '#0A0A0D',
    show: false,
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    icon: path.join(rootDir, 'assets', 'app-icon.ico'),
    webPreferences: {
      preload: path.join(appPath, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  });

  mainWindow.loadFile(path.join(appPath, 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.webContents.setZoomFactor(1);
    // 启动 1.5 秒后后台统计各游戏目录大小（有缓存就只补新的）
    setTimeout(() => { sizeSvc.refresh(); }, 1500);
    // 关联启动：勾了自启动的应用，等窗口起来后再拉起（CLI 模式不触发）
    if (!isCli) setTimeout(() => { autoStartLinkApps(); }, 2600);
    runScreenshotMode();
  });

  // 用户点回游戏后，就别再压在最上面了（刚弹出时的瞬时 blur 不算）
  mainWindow.on('blur', () => {
    if (topTimer && Date.now() - raisedAt > 700) releaseTop();
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  mainWindow.webContents.on('console-message', (event, level, message) => {
    if (typeof message === 'string' && (message.startsWith('scroll diag') || message.startsWith('[diag]'))) {
      console.log('[renderer]', message);
    }
  });

  mainWindow.on('close', (event) => {
    if (app.isQuitting) return;
    event.preventDefault();
    mainWindow.hide();
    showTrayNotice();
  });

  mainWindow.on('minimize', () => showTrayNotice());

  mainWindow.on('closed', () => { mainWindow = null; });
}

/* ---------------- 托盘 ---------------- */

function buildTrayIcon() {
  const ico = path.join(rootDir, 'assets', 'app-icon.ico');
  if (fs.existsSync(ico)) return nativeImage.createFromPath(ico);
  return nativeImage.createEmpty();
}

function refreshTray() {
  if (!tray) return;
  const running = tracker.getRuntime();
  const items = [
    { label: '打开 zcyGal 启动器', click: () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } else { createWindow(); } } }
  ];
  if (running.length) {
    items.push({ type: 'separator' });
    for (const r of running) {
      const g = store.findGame(r.gameId);
      items.push({ label: '正在游玩：' + (g ? g.name : r.gameId), enabled: false });
    }
  }
  items.push({ type: 'separator' });
  items.push({ label: '退出', click: () => { app.isQuitting = true; app.quit(); } });
  tray.setToolTip(running.length ? `${running.length} 个游戏正在计时` : 'zcyGal 启动器');
  tray.setContextMenu(Menu.buildFromTemplate(items));
}

function createTray() {
  try {
    tray = new Tray(buildTrayIcon());
    tray.on('double-click', () => {
      if (mainWindow) { mainWindow.show(); mainWindow.focus(); }
    });
    refreshTray();
  } catch (err) {
    console.warn('[tray] 创建失败', err.message);
  }
}

/* ---------------- IPC ---------------- */

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      console.error('[ipc]', channel, err);
      return { ok: false, error: err.message || String(err) };
    }
  });
}

handle('state:get', () => {
  const recovery = pendingRecovery;
  pendingRecovery = [];
  return { ok: true, state: statePayload(), recovered: recovery.length };
});

handle('sizes:get', () => sizeSvc.snapshot());

handle('game:add', (input) => {
  if (!input || !input.exePath) return { ok: false, error: '请先选择启动文件' };
  if (!fs.existsSync(input.exePath)) return { ok: false, error: '启动文件不存在：' + input.exePath };
  const dup = store.games.find((g) => g.exePath.toLowerCase() === input.exePath.toLowerCase());
  if (dup) return { ok: false, error: '这个启动文件已经添加过了：' + dup.name };
  const game = store.addGame(input);
  if (!game.workDir || !fs.existsSync(game.workDir)) {
    store.updateGame(game.id, { workDir: path.dirname(game.exePath) });
  }
  pushState();
  return { ok: true, game: toClient(store.findGame(game.id)) };
  setTimeout(() => { sizeSvc.refresh(); }, 800);
});

handle('game:update', (id, patch) => {
  const game = store.updateGame(id, patch);
  if (!game) return { ok: false, error: '找不到这个游戏' };
  pushState();
  setTimeout(() => { sizeSvc.refresh(); }, 800);
  return { ok: true, game: toClient(game) };
});

handle('game:delete', (id) => {
  if (tracker.isRunning(id)) return { ok: false, error: '游戏正在计时中，先停止计时再删除' };
  const ok = store.removeGame(id);
  pushState();
  setTimeout(() => { sizeSvc.refresh(); }, 800);
  return ok ? { ok: true } : { ok: false, error: '找不到这个游戏' };
});

handle('game:pick-exe', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '选择游戏启动文件',
    properties: ['openFile'],
    filters: [{ name: '可执行文件', extensions: ['exe'] }]
  });
  if (res.canceled || !res.filePaths.length) return { ok: false, canceled: true };
  return { ok: true, exePath: res.filePaths[0] };
});

handle('game:pick-cover', async (id) => {
  const game = store.findGame(id);
  if (!game) return { ok: false, error: '找不到这个游戏' };
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '选择封面图片',
    properties: ['openFile'],
    filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp'] }]
  });
  if (res.canceled || !res.filePaths.length) return { ok: false, canceled: true };
  const fileName = await metadata.copyLocalCover(store, id, res.filePaths[0]);
  store.updateGame(id, { cover: fileName, coverVersion: Date.now() });
  pushState();
  return { ok: true, game: toClient(store.findGame(id)) };
});

handle('meta:search', async (query) => {
  if (!query || !query.trim()) return { ok: false, error: '请先填写游戏名称' };
  try {
    const results = await metadata.searchVndb(query.trim());
    return { ok: true, results };
  } catch (err) {
    return { ok: false, error: '联网搜索失败：' + err.message };
  }
});

handle('meta:apply', async (id, item) => {
  const game = store.findGame(id);
  if (!game) return { ok: false, error: '找不到这个游戏' };
  const updated = store.updateGame(id, {
    originalName: (item && item.original) || game.originalName,
    developer: (item && item.developer) || game.developer,
    released: (item && item.released) || game.released,
    vndbId: (item && item.id) || game.vndbId
  });
  pushState();

  if (item && item.image) {
    metadata.downloadCover(store, id, item.image)
      .then((fileName) => {
        store.updateGame(id, { cover: fileName, coverVersion: Date.now() });
        pushState();
        toast('封面已更新');
      })
      .catch((err) => {
        toast('封面下载失败：' + err.message + '，可以改用本地图片', 'error');
      });
  }
  return { ok: true, game: toClient(updated), pending: !!(item && item.image) };
});

let clockPids = [];

/** 当前所有 electron.exe 的进程号，用来「启动前 / 启动后」做差，精确拿到本次拉起的时钟 */
function listElectronPids() {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-Command',
      "(Get-Process -Name electron -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id) -join ','"
    ], { windowsHide: true, timeout: 10000 }, (err, stdout) => {
      const ids = String(stdout || '')
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
      resolve(ids);
    });
  });
}

/** 给定 pid 里还活着的那些（自测用；不依赖进程名，内置时钟和启动器同一 exe） */
function filterAlive(pids) {
  return new Promise((resolve) => {
    const ids = (pids || []).filter((n) => Number.isFinite(n));
    if (!ids.length) return resolve([]);
    const script = '& { param($ids) $ids | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue } } @(' +
      ids.join(',') + ')';
    execFile('powershell.exe', ['-NoProfile', '-Command', script], { windowsHide: true, timeout: 15000 }, (err, stdout) => {
      const out = String(stdout || '')
        .split(/\s+/)
        .map((s) => Number(s))
        .filter((n) => Number.isFinite(n) && n > 0);
      resolve(out);
    });
  });
}

/** 关联启动：取某个应用的自定义配置（path / withClock / autoStart） */
function linkAppCfg(id) {
  const all = (store.settings && store.settings.linkApps) || {};
  const c = all[id] || {};
  return { path: String(c.path || '').trim(), withClock: c.withClock === true, autoStart: c.autoStart === true, autoMinimize: c.autoMinimize !== false };
}

async function linkAppsListForClient() {
  const base = await linkApps.list();
  return base.map((a) => {
    const cfg = linkAppCfg(a.id);
    const customOk = !!(cfg.path && fs.existsSync(cfg.path));
    return Object.assign({}, a, {
      customPath: cfg.path,
      pathExists: customOk,
      installed: a.installed || customOk,
      withClock: cfg.withClock,
      autoStart: cfg.autoStart,
      autoMinimize: cfg.autoMinimize
    });
  });
}

/** 统一入口：启动关联应用（自定义路径优先；开了「启动时自动启动时钟」就顺带拉起时钟） */
async function launchLinkedApp(id) {
  const cfg = linkAppCfg(id);
  let r;
  try { r = await linkApps.launch(id, { exePath: cfg.path }); } catch (err) { r = { ok: false, error: err.message }; }
  if (r && r.ok) {
    logLine('linkapp launched id=' + id + ' via=' + (r.via || 'msix'));
    if (cfg.withClock) {
      try { await launchClock(); } catch (_) { /* 时钟失败不影响应用启动 */ }
    }
  } else if (r) {
    logLine('linkapp launch failed id=' + id + ' error=' + r.error);
  }
  return r;
}

const WINPROBE_PS1 = path.join(__dirname, 'winprobe.ps1');

/** 让某个进程的主窗口最小化（winprobe -Minimize → ShowWindow(SW_MINIMIZE)） */
function minimizeAppWindow(procName) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', WINPROBE_PS1, '-ExeName', procName, '-Minimize'], {
      windowsHide: true,
      timeout: 9000
    }, (err, stdout) => {
      try {
        const line = String(stdout || '').trim().split(/\r?\n/).pop();
        const j = JSON.parse(line);
        resolve(!!(j && j.ok));
      } catch (_) { resolve(false); }
    });
  });
}

/** 自启动的应用窗口出现后把它最小化（先等窗口缓冲一下，再轮询几次） */
async function minimizeLinkedAppWhenReady(id) {
  const app = linkApps.APPS.find((a) => a.id === id);
  const cfg = linkAppCfg(id);
  const cands = [];
  const push = (p) => {
    const n = String(p || '').replace(/\.exe$/i, '').trim();
    if (n && !cands.includes(n)) cands.push(n);
  };
  if (cfg.path) push(path.basename(cfg.path));
  if (app && app.proc) push(app.proc);
  if (!cands.length) return;
  for (let i = 0; i < 9; i += 1) {
    await new Promise((r) => setTimeout(r, i === 0 ? 900 : 500));
    for (const proc of cands) {
      const ok = await minimizeAppWindow(proc);
      if (ok) { logLine('linkapp minimized id=' + id + ' proc=' + proc); return; }
    }
  }
}

/** 启动器就绪后：勾了「启动 zcyGal 启动器后自启动此应用」且总开关开着 → 后台自启 */
function autoStartLinkApps() {
  if (store.settings.linkLaunchEnabled !== true) return;
  const all = (store.settings && store.settings.linkApps) || {};
  for (const id of Object.keys(all)) {
    if (all[id] && all[id].autoStart) {
      launchLinkedApp(id).then((r) => {
        // 只有勾了「自启动后自动最小化」才收窗口；否则让它正常显示
        if (r && r.ok && linkAppCfg(id).autoMinimize) minimizeLinkedAppWhenReady(id).catch(() => {});
      }).catch(() => {});
    }
  }
}

async function launchClock() {
  const custom = String(store.settings.clockPath || '').trim();
  const useBuiltin = !custom || !fs.existsSync(custom);

  // 内置时钟：用启动器自己的 Electron runtime 直接拉起 <根>/clock，
  // 配置写到 data/clock.json，仓库里不留用户数据，也不需要单独下载
  if (useBuiltin) {
    if (!fs.existsSync(path.join(CLOCK_DIR, 'main.js'))) {
      toast('内置时钟缺失：' + CLOCK_DIR, 'error');
      return;
    }
    const env = Object.assign({}, process.env);
    // 这两个变量存在即生效，会让 Electron 退化成纯 Node 或对打包应用报错，别传给子进程
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    env.ZCY_CLOCK_SETTINGS = path.join(store.dataDir, 'clock.json');

    let child;
    try {
      child = spawn(process.execPath, [CLOCK_DIR], {
        cwd: CLOCK_DIR,
        env,
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
    } catch (err) {
      toast('内置时钟启动失败：' + err.message, 'error');
      return;
    }
    child.unref();
    clockPids = [child.pid];
    logLine('clock launched (builtin) pid=' + child.pid);
    return;
  }

  // 兼容自定义时钟：.vbs / .bat / .cmd / 目录 / exe
  let beforeSet = new Set();
  try { beforeSet = new Set(await listElectronPids()); } catch (_) { /* ignore */ }

  const ext = path.extname(custom).toLowerCase();
  try {
    let child;
    if (ext === '.vbs') {
      child = spawn('wscript.exe', [custom], { detached: true, stdio: 'ignore', windowsHide: true });
    } else if (ext === '.bat' || ext === '.cmd') {
      child = spawn('cmd.exe', ['/c', custom], { detached: true, stdio: 'ignore', windowsHide: true });
    } else if (fs.statSync(custom).isDirectory()) {
      child = spawn(process.execPath, [custom], { cwd: custom, detached: true, stdio: 'ignore', windowsHide: true });
    } else {
      child = spawn(custom, [], { cwd: path.dirname(custom), detached: true, stdio: 'ignore' });
    }
    child.unref();
  } catch (err) {
    toast('桌面时钟启动失败：' + err.message, 'error');
    return;
  }

  clockPids = [];
  setTimeout(async () => {
    try {
      const after = await listElectronPids();
      clockPids = after.filter((pid) => !beforeSet.has(pid));
      if (clockPids.length) logLine('clock launched pid=' + clockPids.join(','));
    } catch (_) { /* ignore */ }
  }, 2000);
}

function closeClock() {
  const pids = clockPids.filter((n) => Number.isFinite(n));
  clockPids = [];
  if (!pids.length) return;
  // 内置时钟和启动器是同一个 exe（runtime\zcyGal.exe），按当前 exe 名确认后再杀进程树
  const exeName = path.basename(process.execPath).replace(/\.exe$/i, '');
  const script = '$ids=@(' + pids.join(',') + '); foreach($procId in $ids){' +
    ' $p=Get-Process -Id $procId -ErrorAction SilentlyContinue;' +
    " if($p -and $p.ProcessName -eq '" + exeName + "'){ & taskkill.exe /PID $procId /T /F | Out-Null } }";
  execFile('powershell.exe', ['-NoProfile', '-Command', script], { windowsHide: true, timeout: 15000 }, () => {});
  logLine('clock closed pid=' + pids.join(','));
}

/* ---------------- 截图 ---------------- */

const pendingShots = new Map();
let lastShotAt = 0;

function setupHotkeys() {
  const s = store.settings;
  try { globalShortcut.unregisterAll(); } catch (_) { /* ignore */ }
  if (s.screenshotEnabled && s.screenshotKey) {
    try {
      const ok = globalShortcut.register(s.screenshotKey, () => triggerScreenshot('key'));
      if (!ok) logLine('screenshot hotkey register failed: ' + s.screenshotKey);
    } catch (err) {
      logLine('screenshot hotkey error: ' + err.message);
    }
  }
  mouseHook.configure(s.screenshotEnabled, s.screenshotMouse);
  mouseHook.start(triggerScreenshot);
}

let topTimer = null;
let raisedAt = 0;

function releaseTop() {
  if (topTimer) { clearTimeout(topTimer); topTimer = null; }
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try { mainWindow.setAlwaysOnTop(false); } catch (_) { /* ignore */ }
  try { mainWindow.flashFrame(false); } catch (_) { /* ignore */ }
}

/** 把主窗口强行提到最前（全屏游戏里 focus() 往往抢不到前台，用置顶压上去） */
function raiseWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  // 挪到光标所在的那块屏，避免弹在另一块屏上看着像没反应
  try {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const area = display.workArea;
    const b = mainWindow.getBounds();
    const inside = b.x < area.x + area.width && b.x + b.width > area.x &&
      b.y < area.y + area.height && b.y + b.height > area.y;
    if (!inside) {
      mainWindow.setBounds({
        x: Math.round(area.x + (area.width - b.width) / 2),
        y: Math.round(area.y + (area.height - b.height) / 2),
        width: b.width,
        height: b.height
      });
    }
  } catch (_) { /* ignore */ }

  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  try { mainWindow.setAlwaysOnTop(true, 'screen-saver'); } catch (_) { mainWindow.setAlwaysOnTop(true); }
  try { mainWindow.moveTop(); } catch (_) { /* ignore */ }
  mainWindow.focus();
  try { mainWindow.flashFrame(true); } catch (_) { /* ignore */ }

  raisedAt = Date.now();
  if (topTimer) clearTimeout(topTimer);
  topTimer = setTimeout(() => releaseTop(), 15000);
}

function restoreWindowState(pending) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  setTimeout(() => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (pending.wasHidden) mainWindow.hide();
    else if (pending.wasMinimized) {
      suppressNoticeUntil = Date.now() + 1500;
      mainWindow.minimize();
    }
  }, 260);
}

/* ---------------- 托盘提示 ---------------- */

let noticeWin = null;
let noticeTimer = null;
let lastNoticeAt = 0;
let suppressNoticeUntil = 0;

function closeTrayNotice() {
  if (noticeTimer) { clearTimeout(noticeTimer); noticeTimer = null; }
  if (noticeWin && !noticeWin.isDestroyed()) noticeWin.close();
  noticeWin = null;
}

function showTrayNotice() {
  if (app.isQuitting) return;
  if (store.settings.trayNotice === false) return;
  const now = Date.now();
  if (now < suppressNoticeUntil) return;
  if (now - lastNoticeAt < 1500) return;
  lastNoticeAt = now;

  closeTrayNotice();

  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()) || screen.getPrimaryDisplay();
  const area = display.workArea;
  const w = 348;
  const h = 104;

  noticeWin = new BrowserWindow({
    width: w,
    height: h,
    x: Math.round(area.x + area.width - w - 8),
    y: Math.round(area.y + area.height - h - 8),
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    show: false,
    hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(appPath, 'preload-notify.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  noticeWin.setAlwaysOnTop(true, 'screen-saver');
  noticeWin.loadFile(path.join(appPath, 'renderer', 'notify.html'));
  noticeWin.once('ready-to-show', () => {
    if (noticeWin && !noticeWin.isDestroyed()) noticeWin.showInactive();
  });
  noticeWin.on('closed', () => { noticeWin = null; });

  // 渲染层 5 秒后自己关；这里多留一点兜底，防止页面卡住不关
  noticeTimer = setTimeout(() => closeTrayNotice(), 6500);
}

ipcMain.on('notice:close', () => closeTrayNotice());
ipcMain.on('notice:restore', () => {
  closeTrayNotice();
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

async function captureScreen() {
  // 跟着鼠标走：侧键按下时光标在哪个屏就抓哪个屏，单屏就是主屏
  let display = screen.getPrimaryDisplay();
  try {
    const point = screen.getCursorScreenPoint();
    display = screen.getDisplayNearestPoint(point) || display;
  } catch (_) { /* ignore */ }

  const sf = display.scaleFactor || 1;
  // 请求物理像素尺寸（DIP × 缩放），避免被降采样
  const want = {
    width: Math.round(display.size.width * sf),
    height: Math.round(display.size.height * sf)
  };

  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: want });
  if (!sources.length) throw new Error('没有可用的屏幕');

  let hit = sources.find((x) => x.display_id && String(x.display_id) === String(display.id));
  if (!hit) {
    const all = screen.getAllDisplays();
    const idx = all.findIndex((d) => d.id === display.id);
    hit = sources[idx] || sources[0];
  }
  return hit.thumbnail;
}

async function triggerScreenshot(source) {
  if (!store.settings.screenshotEnabled) return;
  const now = Date.now();
  if (now - lastShotAt < 800) return;
  lastShotAt = now;

  const running = tracker.getRuntime();
  if (!running.length) {
    toast('没有正在运行的游戏，截图已忽略', 'info');
    return;
  }
  const game = store.findGame(running[0].gameId);
  if (!game) return;

  try {
    const img = await captureScreen();
    const size = img.getSize();
    const tmp = path.join(app.getPath('temp'), 'zcygal-shot-' + now + '.png');
    fs.writeFileSync(tmp, img.toPNG());

    const id = 's' + now.toString(36);
    const alive = mainWindow && !mainWindow.isDestroyed();
    const wasHidden = alive ? !mainWindow.isVisible() : false;
    const wasMinimized = alive ? mainWindow.isMinimized() : false;
    pendingShots.set(id, { tmp, gameId: game.id, time: now, w: size.width, h: size.height, wasHidden, wasMinimized });

    if (mainWindow && !mainWindow.isDestroyed()) {
      raiseWindow();
      mainWindow.webContents.send('shot:preview', {
        id,
        gameId: game.id,
        gameName: game.name,
        time: now,
        w: size.width,
        h: size.height,
        url: pathToFileURL(tmp).href
      });
    }
  } catch (err) {
    toast('截图失败：' + err.message, 'error');
  }
}

handle('shot:save', (id) => {
  releaseTop();
  const pending = pendingShots.get(id);
  if (!pending) return { ok: false, error: '截图已失效' };
  pendingShots.delete(id);
  const game = store.findGame(pending.gameId);
  if (!game) {
    try { fs.unlinkSync(pending.tmp); } catch (_) { /* ignore */ }
    return { ok: false, error: '找不到游戏' };
  }
  try {
    const saved = shots.save(game, pending.tmp, pending.time);
    try { fs.unlinkSync(pending.tmp); } catch (_) { /* ignore */ }
    toast('✓ 已保存到「' + shots.FOLDER + '」', 'ok');
    pushState();
    restoreWindowState(pending);
    return { ok: true, file: saved.file, dir: saved.dir, time: saved.time };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

handle('shot:cancel', (id) => {
  releaseTop();
  const pending = pendingShots.get(id);
  if (pending) {
    pendingShots.delete(id);
    try { fs.unlinkSync(pending.tmp); } catch (_) { /* ignore */ }
    restoreWindowState(pending);
  }
  return { ok: true };
});

handle('shot:file', (payload) => {
  try {
    const src = payload || {};
    let file = null;

    if (src.pendingId) {
      const pending = pendingShots.get(src.pendingId);
      if (!pending) return { ok: false, error: '截图已失效' };
      file = pending.tmp;
    } else if (src.gameId && src.file) {
      const game = store.findGame(src.gameId);
      if (!game) return { ok: false, error: '找不到游戏' };
      const dir = shots.shotsDir(game);
      const full = path.join(dir, path.basename(src.file));
      if (!full.startsWith(dir) || !fs.existsSync(full)) return { ok: false, error: '图片不存在' };
      file = full;
    }

    if (!file) return { ok: false, error: '参数不对' };
    const buf = fs.readFileSync(file);
    return { ok: true, buf, bytes: buf.length };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

handle('shot:games', () => {
  const list = shots.scanAll(store.games).map((item) => {
    const cover = item.cover ? pathToFileURL(store.coverFilePath(item.cover)).href : null;
    return { ...item, coverUrl: cover };
  });
  return { ok: true, games: list };
});

handle('shot:list', (gameId) => {
  const game = store.findGame(gameId);
  if (!game) return { ok: false, error: '找不到游戏' };
  const res = shots.list(game);
  return {
    ok: true,
    dir: res.dir,
    game: { id: game.id, name: game.name },
    items: res.items.map((it) => ({
      file: it.file,
      time: it.time,
      size: it.size,
      url: pathToFileURL(it.path).href
    }))
  };
});

handle('shot:delete', (gameId, file) => {
  const game = store.findGame(gameId);
  if (!game) return { ok: false };
  return { ok: shots.remove(game, file) };
});

handle('shot:reveal', (gameId) => {
  const game = store.findGame(gameId);
  if (!game) return { ok: false };
  const dir = shots.shotsDir(game);
  try {
    fs.mkdirSync(dir, { recursive: true });
    shell.openPath(dir);
  } catch (_) { /* ignore */ }
  return { ok: true, dir };
});

/** 主屏物理宽度（Magpie 的超分倍数按物理像素算） */
function displayPhysicalWidth() {
  try {
    const d = screen.getPrimaryDisplay();
    return Math.round(d.size.width * d.scaleFactor);
  } catch (_) {
    return 0;
  }
}

/* ---------------- 屏幕中央浮层提示 ---------------- */

let centerNoticeWin = null;
let centerNoticeTimer = null;

function closeCenterNotice() {
  if (centerNoticeTimer) { clearTimeout(centerNoticeTimer); centerNoticeTimer = null; }
  if (centerNoticeWin && !centerNoticeWin.isDestroyed()) {
    try { centerNoticeWin.destroy(); } catch (_) { /* ignore */ }
  }
  centerNoticeWin = null;
}

/** 在屏幕正中弹一个不吃焦点、不挡鼠标的浮层，ms 毫秒后自动消失 */
function showCenterNotice(text, sub, ms) {
  if (app.isQuitting) return;
  if (typeof sub === 'number') { ms = sub; sub = ''; }
  closeCenterNotice();
  const display = screen.getPrimaryDisplay();
  const b = display.bounds;
  const w = 1120;
  const h = sub ? 200 : 150;
  centerNoticeWin = new BrowserWindow({
    width: w,
    height: h,
    x: Math.round(b.x + (b.width - w) / 2),
    y: Math.round(b.y + (b.height - h) / 2),
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    hasShadow: false,
    show: false,
    webPreferences: { backgroundThrottling: false }
  });
  centerNoticeWin.setAlwaysOnTop(true, 'screen-saver');
  try { centerNoticeWin.setIgnoreMouseEvents(true); } catch (_) { /* ignore */ }
  try { centerNoticeWin.setFocusable(false); } catch (_) { /* ignore */ }

  const subLine = sub ? `<div class="sub">${sub}</div>` : '';
  const html = `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:transparent;overflow:hidden}
.wrap{height:100%;display:flex;align-items:center;justify-content:center;
  font-family:"Microsoft YaHei UI","Microsoft YaHei",sans-serif}
.box{background:rgba(16,16,18,.9);border:1px solid rgba(232,179,76,.5);
  color:#f2e5c6;padding:20px 32px;border-radius:18px;max-width:1040px;
  box-shadow:0 16px 48px rgba(0,0,0,.55);animation:fade .2s ease-out both}
.row{display:flex;gap:14px;align-items:flex-start}
.dot{width:10px;height:10px;border-radius:50%;background:#e8b34c;box-shadow:0 0 14px #e8b34c;
  animation:pulse 1.05s ease-in-out infinite;flex:0 0 auto;margin-top:9px}
.main{font-size:19px;line-height:1.5;letter-spacing:.3px}
.sub{margin-top:10px;padding-top:9px;border-top:1px solid rgba(232,179,76,.18);
  font-size:13.5px;line-height:1.5;letter-spacing:.2px;color:rgba(242,229,198,.62);text-align:center}
@keyframes fade{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes pulse{0%,100%{opacity:.3}50%{opacity:1}}
</style><div class="wrap"><div class="box"><div class="row"><span class="dot"></span><span class="main">${text}</span></div>${subLine}</div></div>`;

  centerNoticeWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  centerNoticeWin.once('ready-to-show', () => {
    if (!centerNoticeWin) return;
    centerNoticeWin.showInactive();
  });
  centerNoticeWin.on('closed', () => { centerNoticeWin = null; });
  centerNoticeTimer = setTimeout(closeCenterNotice, ms || 4200);
}

handle('shot:status', () => ({  enabled: !!store.settings.screenshotEnabled,
  mouse: mouseHook.available(),
  mouseButton: store.settings.screenshotMouse,
  key: store.settings.screenshotKey,
  running: tracker.getRuntime().length > 0
}));

// 启动时自我修复：上次 Magpie 被强杀可能把系统光标速度按倍数调低后没还原
setTimeout(() => {
  upscale.healCursorSpeed()
    .then((r) => {
      if (r && r.ok && r.changed) logLine('[upscale] 已还原光标速度 ' + r.current + ' → ' + r.restored);
    })
    .catch((err) => logLine('[upscale] 光标速度还原失败：' + err.message));
}, 2500);

handle('game:launch', (id) => {
  const game = store.findGame(id);
  if (!game) return { ok: false, error: '找不到这个游戏' };
  const res = tracker.launch(game);
  if (res.ok) {
    pushState();
    toast('已启动：' + game.name);
    // 超分提示要“点下就出现”，所以放在最前面，不等探测
    const upOn = store.settings.upscaleEnabled !== false
      && !(store.settings.upscalePerGame !== false && String(game.upscale || '').toLowerCase() === 'off');
    if (upOn) {
      showCenterNotice(
        '已开启超分 · 正在识别游戏窗口 · 首次启动游戏耗时可能更长 · 后续启动约 3 秒后自动超分至 4K',
        '（期间弹出 Magpie 窗口为正常现象，马上会自动隐藏至托盘）',
        8000
      );
    }
    if (store.settings.launchClock) launchClock();
    // 超分：异步做，不挡游戏启动（整套流程见 main/upscale.js）
    upscale.onLaunch(game, res.pid, {
      magpiePath: store.settings.upscaleMagpiePath || '',
      screenWidth: displayPhysicalWidth(),
      modeDefault: store.settings.upscaleDefault || 'auto',
      perGame: store.settings.upscalePerGame !== false,
      enabled: store.settings.upscaleEnabled !== false,
      log: (m) => logLine('[upscale] ' + m),
      notify: (m, kind) => {
        // 启动器收进托盘时 toast 看不到，改用托盘气泡
        if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
          toast(m, kind || 'info');
        } else if (store.settings.trayNotice !== false && tray) {
          try { tray.displayBalloon({ title: 'zcyGal 超分', content: m }); } catch (_) { /* ignore */ }
        }
      },
      saveGame: (patch) => store.updateGame(game.id, patch),
      closeNotice: closeCenterNotice
    }).catch((err) => logLine('[upscale] 失败：' + err.message));

    if (store.settings.minimizeOnLaunch && mainWindow) {
      // 收进托盘，别让启动器挡着游戏；要不要提示由「启动之后」里的子开关决定
      const wantNotice = !!store.settings.minimizeOnLaunchNotice;
      if (!wantNotice) suppressNoticeUntil = Date.now() + 2000;
      mainWindow.hide();
      if (wantNotice) showTrayNotice();
    }
  } else {
    toast(res.error, 'error');
  }
  return res;
});

handle('clock:pick', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择桌面时钟的启动文件',
    properties: ['openFile'],
    filters: [
      { name: '启动脚本', extensions: ['vbs', 'exe', 'bat'] },
      { name: '所有文件', extensions: ['*'] }
    ]
  });
  if (result.canceled || !result.filePaths.length) return { ok: false };
  return { ok: true, path: result.filePaths[0] };
});

handle('game:stop', (id) => {
  const res = tracker.stop(id);
  if (!res.ok) toast(res.error, 'error');
  return res;
});

handle('session:list', (gameId) => {
  const list = store.sessions
    .filter((s) => s.gameId === gameId)
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, 200);
  return { ok: true, sessions: list };
});

handle('session:update', (id, seconds) => {
  const session = store.sessions.find((s) => s.id === id);
  if (!session) return { ok: false, error: '找不到这条记录' };
  const game = store.findGame(session.gameId);
  const next = Math.max(0, Math.round(Number(seconds) || 0));
  const prev = session.seconds || 0;
  if (game && session.counted) {
    store.updateGame(game.id, { totalSeconds: Math.max(0, (game.totalSeconds || 0) - prev + next) });
  }
  store.updateSession(id, { seconds: next, counted: next >= 10, reason: 'manual' });
  pushState();
  return { ok: true };
});

handle('session:delete', (id) => {
  const ok = store.deleteSession(id);
  pushState();
  return ok ? { ok: true } : { ok: false, error: '找不到这条记录' };
});

handle('game:open-folder', (id) => {
  const game = store.findGame(id);
  if (!game) return { ok: false, error: '找不到这个游戏' };
  const dir = fs.existsSync(game.workDir) ? game.workDir : path.dirname(game.exePath);
  shell.openPath(dir);
  return { ok: true };
});

handle('app:open-data', () => {
  shell.openPath(store.dataDir);
  return { ok: true };
});
handle('app:open-external', (url) => {
  const target = String(url || '');
  if (!/^https?:\/\//i.test(target)) return { ok: false, error: '只支持 http(s) 链接' };
  shell.openExternal(target);
  return { ok: true };
});
/* ---------------- 检查更新 ---------------- */

const REPO = 'zcy-study/zcyLauncher';

function compareVersion(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

/** 走 Chromium 的网络栈：会跟随系统代理、使用系统证书库，
 *  这样挂了加速器（可能做 TLS 中间人）时也能像浏览器一样正常访问 */
function githubFetch(url, headers, signal) {
  if (net && typeof net.fetch === 'function') return net.fetch(url, { headers, signal });
  return fetch(url, { headers, signal });
}

async function checkUpdate() {
  const current = app.getVersion();
  const headers = { 'User-Agent': 'zcyGalLauncher', Accept: 'application/vnd.github+json' };
  const signal = AbortSignal.timeout(9000);
  let latest = '';
  let url = `https://github.com/${REPO}/releases`;
  let publishedAt = '';

  try {
    // 先看有没有正式 Release，没有就退回 tags
    try {
      const res = await githubFetch(`https://api.github.com/repos/${REPO}/releases/latest`, headers, signal);
      if (res.ok) {
        const rel = await res.json();
        latest = String(rel.tag_name || '').replace(/^v/i, '');
        url = rel.html_url || url;
        publishedAt = rel.published_at || '';
      }
    } catch (err) { /* 404 / 网络问题都走下面的 tags */ }

    if (!latest) {
      const res = await githubFetch(`https://api.github.com/repos/${REPO}/tags?per_page=50`, headers, signal);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const tags = await res.json();
      const vers = (Array.isArray(tags) ? tags : [])
        .map((t) => String(t.name || '').replace(/^v/i, ''))
        .filter((v) => /^\d+(\.\d+)*$/.test(v))
        .sort(compareVersion);
      latest = vers[vers.length - 1] || '';
    }

    if (!latest) return { ok: false, error: 'empty', current };
    return { ok: true, current, latest, publishedAt, url, hasNew: compareVersion(latest, current) > 0 };
  } catch (err) {
    return { ok: false, error: 'network', current, message: String((err && err.message) || err) };
  }
}

handle('app:check-update', () => checkUpdate());

/* ---------------- 版本历史（读 CHANGELOG） ---------------- */

let changelogCache = null;

/** 把 CHANGELOG.md 解析成 [{ version, date, groups: [{ title, items }] }] */
function parseChangelog(text) {
  const out = [];
  let cur = null;
  let group = null;

  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trimEnd();

    if (/^##\s+\[未发布\]/.test(line)) { cur = null; group = null; continue; }

    const head = /^##\s+\[?([0-9][0-9.]*)\]?\s*(?:-\s*)?(\d{4}-\d{2}-\d{2})?/.exec(line);
    if (head) {
      cur = { version: head[1], date: head[2] || '', groups: [] };
      group = null;
      out.push(cur);
      continue;
    }
    if (!cur) continue;

    const sub = /^###\s+(.+)$/.exec(line);
    if (sub) {
      group = { title: sub[1].trim(), items: [] };
      cur.groups.push(group);
      continue;
    }

    const bullet = /^[-*]\s+(.+)$/.exec(line);
    if (bullet && group) { group.items.push(bullet[1].trim()); continue; }

    if (group && group.items.length && /^\s{2,}\S/.test(raw)) {
      group.items[group.items.length - 1] += ' ' + line.trim();
    }
  }

  return out.filter((v) => v.version && v.groups.length);
}

function readChangelog() {
  if (changelogCache) return changelogCache;
  const files = [
    path.join(__dirname, '..', '..', 'CHANGELOG.md'),
    path.join(process.resourcesPath || '', 'CHANGELOG.md')
  ];
  for (const file of files) {
    try {
      changelogCache = parseChangelog(fs.readFileSync(file, 'utf8'));
      if (changelogCache.length) return changelogCache;
    } catch (err) { /* 文件不存在就试下一个 */ }
  }
  changelogCache = [];
  return changelogCache;
}

handle('app:changelog', () => readChangelog());



handle('linkapps:list', () => linkAppsListForClient());

handle('linkapps:launch', (id) => launchLinkedApp(id));

handle('linkapps:pick-exe', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '选择关联应用的启动文件',
    properties: ['openFile'],
    filters: [{ name: '可执行文件', extensions: ['exe', 'bat', 'cmd', 'lnk'] }]
  });
  if (res.canceled || !res.filePaths.length) return { ok: false };
  return { ok: true, path: res.filePaths[0] };
});

handle('upscale:info', () => {
  try {
    return upscale.diagnose({ magpiePath: store.settings.upscaleMagpiePath || '' });
  } catch (err) {
    return { error: err.message };
  }
});

handle('upscale:game-info', (exePath) => {
  try {
    const d = upscale.diagnose({ magpiePath: store.settings.upscaleMagpiePath || '', exePath: exePath || '' });
    return { ok: true, target: d.target || null, magpie: d.magpie || null };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

handle('upscale:pick', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '选择 Magpie.exe',
    properties: ['openFile'],
    filters: [{ name: 'Magpie', extensions: ['exe'] }]
  });
  if (res.canceled || !res.filePaths.length) return { ok: false };
  store.updateSettings({ upscaleMagpiePath: res.filePaths[0] });
  pushState();
  return { ok: true, path: res.filePaths[0] };
});

handle('upscale:install', async () => {
  const send = (phase, detail) => {
    try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('upscale:install-progress', { phase, detail }); } catch (_) { /* ignore */ }
  };
  try {
    const r = await upscale.installMagpie({ onProgress: send });
    if (r && r.ok) {
      // 装好即默认打开总开关：用户装它就是为了用
      store.updateSettings({ upscaleMagpiePath: r.exe, upscaleEnabled: true });
      pushState();
    }
    return r;
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

handle('upscale:reset', () => {
  store.updateSettings({ upscaleMagpiePath: '' });
  pushState();
  return { ok: true };
});

handle('settings:update', (patch) => {
  const settings = store.updateSettings(patch);
  if (patch && ('screenshotEnabled' in patch || 'screenshotKey' in patch || 'screenshotMouse' in patch)) {
    setupHotkeys();
  }
  pushState();
  return { ok: true, settings };
});

handle('window:minimize', () => {
  if (mainWindow) mainWindow.minimize();
  showTrayNotice();
  return { ok: true };
});

handle('window:toggle-max', () => {
  if (!mainWindow) return { ok: false };
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
  return { ok: true, maximized: mainWindow.isMaximized() };
});

handle('window:close', () => {
  if (mainWindow) mainWindow.close();
  return { ok: true };
});

/* ---------------- 追踪事件 ---------------- */

tracker.on('started', () => pushState());
tracker.on('ended', (info) => {
  const game = store.findGame(info.gameId);
  if (info.reason === 'failed') {
    toast('没能检测到游戏进程，时长未记录', 'error');
  } else if (info.counted) {
    toast(`本次游玩 ${formatShort(info.seconds)}${game ? '：' + game.name : ''}`);
  } else if (info.seconds > 0) {
    toast('本次不足 10 秒，未计入统计');
  }
  // 进程真的没了才关时钟；手动停止或启动失败不动它
  const reallyOver = info.reason === 'exited' || info.reason === 'crash';
  if (reallyOver) closeCenterNotice();
  if (reallyOver && store.settings.closeClockOnExit) {
    closeClock();
  }
  // 没有活跃会话时停掉 Magpie：延迟 1.5s 复核，避开「壳程序退出但本体还在」的误判
  if (reallyOver) {
    setTimeout(() => {
      upscale.maybeStop(store.settings.upscaleAutoStop !== false, tracker.getRuntime().length)
        .then((r) => { if (r && r.stopped) logLine('[upscale] 已停 Magpie（' + r.stopped + ' 个进程）'); })
        .catch((err) => logLine('[upscale] 停止失败：' + err.message));
    }, 1500);
  }
  // 游戏结束后把启动器叫回来（和「启动后收进托盘」配套）
  if (reallyOver && store.settings.showOnGameExit && mainWindow && !mainWindow.isDestroyed()) {
    suppressNoticeUntil = Date.now() + 1500;
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  }
  pushState();
});
tracker.on('launch-error', (info) => toast('启动失败：' + info.message, 'error'));
tracker.on('error', (message) => toast(message, 'error'));

function makeShortcut(target) {
  const out = target || path.join(path.dirname(rootDir), 'zcyGal.lnk');
  const ok = shell.writeShortcutLink(out, 'create', {
    target: process.execPath,
    args: `"${appPath}"`,
    cwd: rootDir,
    icon: path.join(rootDir, 'assets', 'app-icon.ico'),
    iconIndex: 0,
    description: 'zcyGal 本地游戏库启动器'
  });
  console.log(ok ? '[shortcut] created: ' + out : '[shortcut] failed');
  app.isQuitting = true;
  app.quit();
}

function formatShort(seconds) {  if (seconds < 60) return seconds + ' 秒';
  const m = Math.floor(seconds / 60);
  if (m < 60) return m + ' 分钟';
  const h = Math.floor(m / 60);
  return `${h} 小时 ${m % 60} 分`;
}

function startTickLoop() {
  if (tickTimer) return;
  tickTimer = setInterval(() => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const runtime = tracker.getRuntime();
    if (runtime.length === 0) return;
    mainWindow.webContents.send('tracker:tick', runtime);
  }, 1000);
}

/* ---------------- 截图自检 ---------------- */

function runScreenshotMode() {
  const idx = process.argv.indexOf('--shot');
  if (idx < 0) return;
  const out = process.argv[idx + 1];
  const view = process.argv[idx + 2] || 'library';
  const delay = Number(process.argv[idx + 3] || 1200);
  const zoom = Number(process.argv[idx + 4] || 0);
  setTimeout(async () => {
    try {
      if (view !== 'library') {
        await mainWindow.webContents.executeJavaScript(
          `window.__shotView && window.__shotView(${JSON.stringify(view)})`
        );
        await new Promise((r) => setTimeout(r, 700));
      }
      if (zoom > 0) {
        mainWindow.webContents.setZoomFactor(zoom);
        await new Promise((r) => setTimeout(r, 500));
      }
      const image = await mainWindow.webContents.capturePage();
      fs.writeFileSync(out, image.toPNG());
      console.log('[shot] saved', out);
    } catch (err) {
      console.error('[shot] failed', err);
    }
    app.isQuitting = true;
    app.quit();
  }, delay);
}

/* ---------------- 生命周期 ---------------- */

// 注意：命令行工具的调用必须把 app 目录放在最前面，
// 例如 runtime\zcyGal.exe <仓库>\app --cropimg in.png out.png 0,0,100,100 1
// 否则 Electron 会把第一个非开关参数当成应用入口（把 png 当模块加载 → ERR_UNKNOWN_FILE_EXTENSION）。
const CLI_FLAGS = ['--mkshortcut', '--readshortcut', '--mkicon', '--mkavatar', '--cropimg', '--testclock', '--shot', '--upscale-diag', '--upscale-test', '--notice-test', '--test-linkapps'];
const isCli = CLI_FLAGS.some((flag) => process.argv.includes(flag));

if (isCli) {
  // 命令行工具模式：换一个独立的 profile，避免和正在运行的实例抢锁/抢缓存
  try { app.setPath('userData', path.join(rootDir, 'data', 'profile-cli')); } catch (_) { /* ignore */ }
}

function handleCli() {
  const mkIdx = process.argv.indexOf('--mkshortcut');
  if (mkIdx >= 0) {
    makeShortcut(process.argv[mkIdx + 1]);
    return true;
  }

  const rdIdx = process.argv.indexOf('--readshortcut');
  if (rdIdx >= 0) {
    try {
      console.log(JSON.stringify(shell.readShortcutLink(process.argv[rdIdx + 1]), null, 2));
    } catch (err) {
      console.log('read failed: ' + err.message);
    }
    app.quit();
    return true;
  }

  const icIdx = process.argv.indexOf('--mkicon');
  if (icIdx >= 0) {
    const src = process.argv[icIdx + 1];
    const out = process.argv[icIdx + 2];
    const crop = (process.argv[icIdx + 3] || '').split(',').map(Number);
    try {
      let img = nativeImage.createFromPath(src);
      const size = img.getSize();
      if (crop.length === 4 && crop.every((n) => Number.isFinite(n))) {
        img = img.crop({ x: crop[0], y: crop[1], width: crop[2], height: crop[3] });
      }
      console.log('source ' + JSON.stringify(size));
      console.log('sizes ' + buildIco(nativeImage, img, out, out.replace(/\.ico$/i, '')));
    } catch (err) {
      console.log('icon failed: ' + err.message);
    }
    app.isQuitting = true;
    app.quit();
    return true;
  }

  const avIdx = process.argv.indexOf('--mkavatar');
  if (avIdx >= 0) {
    const src = process.argv[avIdx + 1];
    const out = process.argv[avIdx + 2];
    const size = Number(process.argv[avIdx + 3] || 160);
    try {
      const img = nativeImage.createFromPath(src);
      console.log('avatar ' + JSON.stringify(img.getSize()) + ' -> ' + size + 'px, ' + buildAvatar(img, out, size) + ' bytes');
    } catch (err) {
      console.log('avatar failed: ' + err.message);
    }
    app.isQuitting = true;
    app.quit();
    return true;
  }

  const ciIdx = process.argv.indexOf('--cropimg');
  if (ciIdx >= 0) {
    const src = process.argv[ciIdx + 1];
    const out = process.argv[ciIdx + 2];
    const [x, y, w, h] = (process.argv[ciIdx + 3] || '').split(',').map(Number);
    const scale = Number(process.argv[ciIdx + 4] || 1);
    try {
      let img = nativeImage.createFromPath(src).crop({ x, y, width: w, height: h });
      if (scale > 1) img = img.resize({ width: Math.round(w * scale), height: Math.round(h * scale), quality: 'best' });
      fs.writeFileSync(out, img.toPNG());
      console.log('[crop] ' + out);
    } catch (err) {
      console.log('[crop] failed: ' + err.message);
    }
    app.quit();
    return true;
  }

  const tcIdx = process.argv.indexOf('--testclock');
  if (tcIdx >= 0) {
    const cycle = process.argv.includes('--cycle');
    (async () => {
      console.log('[clock] path=' + store.settings.clockPath + ' enabled=' + store.settings.launchClock + ' autoClose=' + store.settings.closeClockOnExit);
      if (store.settings.launchClock) await launchClock();
      if (cycle) {
        await new Promise((r) => setTimeout(r, 4500));
        const tracked = clockPids.slice();
        console.log('[clock] tracked pids=' + tracked.join(','));
        console.log('[clock] alive before close=' + (await filterAlive(tracked)).join(','));
        closeClock();
        await new Promise((r) => setTimeout(r, 3000));
        console.log('[clock] alive after close=' + (await filterAlive(tracked)).join(',') + ' (expect empty)');
      }
      app.quit();
    })();
    return true;
  }

  const udIdx = process.argv.indexOf('--upscale-diag');
  if (udIdx >= 0) {
    const exePath = process.argv[udIdx + 1] || '';
    const captureWidth = Number(process.argv[udIdx + 2] || 0);
    try {
      const display = screen.getPrimaryDisplay();
      const screenWidth = Math.round(display.size.width * display.scaleFactor);
      const out = require('./upscale').diagnose({
        magpiePath: store.settings.upscaleMagpiePath || '',
        exePath,
        captureWidth,
        screenWidth
      });
      console.log(JSON.stringify(out, null, 2));
    } catch (err) {
      console.log('[upscale-diag] 失败：' + err.message);
    }
    app.isQuitting = true;
    app.quit();
    return true;
  }

  const utIdx = process.argv.indexOf('--upscale-test');
  if (utIdx >= 0) {
    const key = process.argv[utIdx + 1] || '';
    process.on('unhandledRejection', (e) => console.log('[test] 未捕获异常 ' + (e && e.message)));
    (async () => {
      console.log('[test] 开始，key=' + key + ' 游戏数=' + store.games.length);
      const game = store.data.games.find((g) => g.id === key)
        || store.data.games.find((g) => String(g.name).includes(key));
      if (!game) { console.log('[test] 找不到游戏：' + key); app.quit(); return; }
      console.log('[test] 目标：' + game.name + '  ' + game.exePath);
      const res = tracker.launch(game);
      console.log('[test] launch => ' + JSON.stringify(res));
      if (!res.ok) { app.quit(); return; }
      const r = await upscale.onLaunch(game, res.pid, {
        magpiePath: store.settings.upscaleMagpiePath || '',
        screenWidth: 0,
        modeDefault: 'auto',
        enabled: true,
        log: (m) => console.log('  [up] ' + m),
        notify: (m, k) => console.log('  [toast:' + (k || 'info') + '] ' + m),
        saveGame: (patch) => console.log('  [save] ' + JSON.stringify(patch))
      });
      console.log('[test] onLaunch => ' + JSON.stringify(r));
      await new Promise((done) => setTimeout(done, 12000));
      const w = upscale.probeWindow(res.pid);
      console.log('[test] 12s 后窗口 => ' + JSON.stringify(w).slice(0, 320));
      console.log('[test] Magpie 在跑 => ' + upscale.isRunning());
      try { require('child_process').execFileSync('taskkill', ['/T', '/F', '/PID', String(res.pid)], { windowsHide: true, timeout: 8000 }); } catch (_) { /* ignore */ }
      app.isQuitting = true;
      app.quit();
    })();
    return true;
  }

  const lIdx = process.argv.indexOf('--test-linkapps');
  if (lIdx >= 0) {
    const want = process.argv[lIdx + 1] || '';
    (async () => {
      const list = await linkAppsListForClient();
      console.log('[linkapps] list=' + JSON.stringify(list));
      if (want) {
        const r = await launchLinkedApp(want);
        console.log('[linkapps] launch=' + JSON.stringify(r));
      }
      setTimeout(() => { app.isQuitting = true; app.quit(); }, 1200);
    })();
    return true;
  }

  const ntIdx = process.argv.indexOf('--notice-test');
  if (ntIdx >= 0) {
    const text = process.argv[ntIdx + 1] || '已开启超分 · 正在识别游戏窗口 · 首次启动游戏耗时可能更长 · 后续启动约 3 秒后自动超分至 4K';
    const sub = process.argv[ntIdx + 2] && !/^\d+$/.test(process.argv[ntIdx + 2])
      ? process.argv[ntIdx + 2]
      : '（期间弹出 Magpie 窗口为正常现象，马上会自动隐藏至托盘）';
    const ms = Number(process.argv[ntIdx + 3] || 6000);
    showCenterNotice(text, sub, ms);
    console.log('[notice-test] 已显示，' + ms + 'ms 后退出：' + text);
    setTimeout(() => { app.isQuitting = true; app.quit(); }, ms + 400);
    return true;
  }

  return false;
}

if (isCli) {
  app.whenReady().then(() => {
    if (!handleCli()) {
      createWindow();
    }
  });
} else {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
    });

    app.whenReady().then(() => {
      app.setAppUserModelId('com.zcy.gal.launcher');
      createWindow();
      createTray();
      startTickLoop();
      mouseHook.start(triggerScreenshot);
      setupHotkeys();
    });

    app.on('window-all-closed', () => {
      app.isQuitting = true;
      app.quit();
    });

    app.on('before-quit', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        try { store.updateSettings({ windowBounds: mainWindow.getBounds() }); } catch (_) { /* ignore */ }
      }
      store.save(true);
      if (tickTimer) clearInterval(tickTimer);
    });
  }
}
