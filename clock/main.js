'use strict';

const { app, BrowserWindow, Menu, ipcMain, screen } = require('electron');
const path = require('path');
const fs = require('fs');

// 启动器拉起时会通过环境变量指明配置位置（放在启动器的 data 目录，仓库保持干净）；
// 单独运行时（开发调试）才落到本目录的 settings.json
const SETTINGS_FILE = process.env.ZCY_CLOCK_SETTINGS || path.join(__dirname, 'settings.json');

const CARD_W = 145;
const CARD_H = 56;
const MARGIN = 14;

const DEFAULTS = {
  x: null,
  y: null,
  theme: 'dark',
  seconds: true,
  topmost: true
};

let settings = Object.assign({}, DEFAULTS);
try {
  const raw = fs.readFileSync(SETTINGS_FILE, 'utf8').replace(/^\uFEFF/, '');   // 去 BOM，否则 JSON.parse 抛错→坐标丢失
  Object.assign(settings, JSON.parse(raw));
} catch (e) {
  // 首次运行，没有配置文件
}

let win = null;
let keepTopTimer = null;
let saveTimer = null;

function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2), 'utf8');
    } catch (e) {
      // 写不了就算了，不影响使用
    }
  }, 300);
}

function applyOption(key, value) {
  settings[key] = value;
  save();
  if (key === 'topmost' && win) {
    win.setAlwaysOnTop(!!value, 'screen-saver');
  }
  if (win) {
    win.webContents.send('settings', settings);
  }
}

function buildMenu() {
  const isLight = settings.theme === 'light';
  return Menu.buildFromTemplate([
    {
      label: '显示秒',
      type: 'checkbox',
      checked: settings.seconds !== false,
      click: (item) => applyOption('seconds', item.checked)
    },
    {
      label: '窗口置顶',
      type: 'checkbox',
      checked: settings.topmost !== false,
      click: (item) => applyOption('topmost', item.checked)
    },
    { type: 'separator' },
    {
      label: '外观',
      submenu: [
        { label: '深色玻璃', type: 'radio', checked: !isLight, click: () => applyOption('theme', 'dark') },
        { label: '浅色玻璃', type: 'radio', checked: isLight, click: () => applyOption('theme', 'light') }
      ]
    },
    { type: 'separator' },
    { label: '退出时钟', click: () => app.quit() }
  ]);
}


// 可见性兜底：用【整屏 bounds】而不是 workArea——
// workArea 不含任务栏，会把窗口顶到任务栏上面，用户就没法把时钟拖到屏幕最底端。
// force=true：分辨率/缩放变化后强制塞回屏幕内；
// force=false：只在“几乎完全离开屏幕”时拉回，不干扰用户摆放。
function ensureVisible(force) {
  if (!win || win.isDestroyed()) return;
  try {
    const b = win.getBounds();
    const d = screen.getDisplayMatching(b).bounds;
    const minVisible = 40;
    let x = b.x;
    let y = b.y;

    if (force) {
      x = Math.min(Math.max(x, d.x), d.x + d.width - b.width);
      y = Math.min(Math.max(y, d.y), d.y + d.height - b.height);
    } else {
      if (x + b.width < d.x + minVisible) x = d.x;
      else if (x > d.x + d.width - minVisible) x = d.x + d.width - b.width;
      if (y + b.height < d.y + minVisible) y = d.y;
      else if (y > d.y + d.height - minVisible) y = d.y + d.height - b.height;
    }

    if (x !== b.x || y !== b.y) {
      win.setPosition(Math.round(x), Math.round(y));
      settings.x = Math.round(x);
      settings.y = Math.round(y);
      save();
    }
  } catch (_) { /* ignore */ }
}

function createWindow() {
  const area = screen.getPrimaryDisplay().workArea;
  let x = settings.x;
  let y = settings.y;

  if (typeof x !== 'number' || typeof y !== 'number') {
    x = area.x + area.width - (CARD_W + MARGIN * 2) - 24;
    y = area.y + 16;
  }

  win = new BrowserWindow({
    width: CARD_W + MARGIN * 2,
    height: CARD_H + MARGIN * 2,
    x: Math.round(x),
    y: Math.round(y),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    alwaysOnTop: settings.topmost !== false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      additionalArguments: ['--app-settings=' + encodeURIComponent(JSON.stringify(settings))]
    }
  });

  ensureVisible(false);
  win.setAlwaysOnTop(settings.topmost !== false, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.loadFile(path.join(__dirname, 'index.html'));

  win.once('ready-to-show', () => {
    win.show();
    win.setAlwaysOnTop(settings.topmost !== false, 'screen-saver');
  });

  // Magpie 的缩放窗口同样是 topmost（screen-saver 级），且它在缩放开始时把自己提到最前，
  // 于是把时钟压到下面看不见。这里定时重新声明一次 topmost，始终浮在缩放窗口之上。
  // 只在 settings.topmost 打开时执行；掉到后台就顺手 showInactive 回来。
  keepTopTimer = setInterval(() => {
    if (!win || win.isDestroyed() || settings.topmost === false) return;
    try {
      if (!win.isVisible()) win.showInactive();
      ensureVisible(false);
      win.setAlwaysOnTop(true, 'screen-saver');
      win.moveTop();
    } catch (_) { /* 忽略偶发失败 */ }
  }, 2000);

  win.on('moved', () => {
    const [nx, ny] = win.getPosition();
    settings.x = nx;
    settings.y = ny;
    save();
  });

  win.on('closed', () => {
    win = null;
  });

  ipcMain.on('open-menu', () => {
    if (!win) return;
    buildMenu().popup({ window: win });
  });

  // 自检模式：截图后退出，用于开发时校验渲染效果
  if (process.argv.includes('--self-test')) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const info = await win.webContents.executeJavaScript(
            'JSON.stringify({' +
            '  hm: document.getElementById("hm").getBoundingClientRect().width,' +
            '  sec: document.getElementById("sec").getBoundingClientRect().width,' +
            '  time: document.getElementById("time").getBoundingClientRect(),' +
            '  card: document.getElementById("card").getBoundingClientRect(),' +
            '  win: [window.innerWidth, window.innerHeight]' +
            '})'
          );
          console.log('MEASURE ' + info);
        } catch (e) {
          console.log('MEASURE failed: ' + e.message);
        }
        try {
          // 让右上角按钮显形，便于在截图里确认它不会压到数字
          await win.webContents.executeJavaScript(
            'document.getElementById("more").style.opacity = "1"; true'
          );
          const img = await win.webContents.capturePage();
          fs.writeFileSync(path.join(__dirname, '_preview.png'), img.toPNG());
        } catch (e) {
          // 忽略
        }
        app.quit();
      }, 1200);
    });
  }
}

const isSelfTest = process.argv.includes('--self-test');

if (!isSelfTest && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      win.show();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('com.zcy.zcygal.clock');
    createWindow();
    // screen 模块只能在 ready 之后使用：分辨率/缩放变化时把时钟钳回可见区
    screen.on('display-metrics-changed', () => setTimeout(() => ensureVisible(true), 300));
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
