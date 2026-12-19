'use strict';

// 关联启动：把第三方应用（目前只有 Kazumi）接进来，用 AUMID 通过系统唤起
// - MSIX 应用路径带版本号（WindowsApps\..._2.5.0.0_x64__...），不能写死，运行时查 PackageFamilyName
// - 应用未安装时 list() 里 installed=false，界面据此显示「未安装」而不报错
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const APPS = [
  {
    id: 'kazumi',
    name: 'Kazumi',
    desc: '番剧采集与弹幕播放器，支持 kazumi:// 深链',
    icon: 'app-icons/kazumi.png',
    pkg: 'com.flutter.kazumi',
    proc: 'kazumi',              // 进程名（自启动后最小化窗口用）
    appId: 'kazumi'            // AUMID = <PackageFamilyName>!<appId>
  }
];

const CACHE_TTL = 60 * 1000;
let cache = { at: 0, families: {} };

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

async function resolveFamilies(force) {
  const now = Date.now();
  if (!force && now - cache.at < CACHE_TTL) return cache.families;
  const families = {};
  for (const app of APPS) {
    families[app.id] = await queryFamily(app.pkg);
  }
  cache = { at: now, families };
  return families;
}

/** 已接入应用列表（含是否已安装、AUMID 不暴露给渲染层） */
async function list(force) {
  const families = await resolveFamilies(force);
  return APPS.map((a) => ({
    id: a.id,
    name: a.name,
    desc: a.desc,
    icon: a.icon,
    installed: !!families[a.id]
  }));
}

/**
 * 唤起某个已接入应用
 * opts.exePath：用户自定义的启动路径（便携版/绿色版）→ 直接 spawn 它；
 * 否则走 shell:AppsFolder\<AUMID>（explorer 转发，支持 MSIX 单实例）
 */
async function launch(id, opts) {
  const app = APPS.find((a) => a.id === id);
  if (!app) return { ok: false, error: '未知的关联应用：' + id };
  const exePath = String((opts && opts.exePath) || '').trim();
  if (exePath) {
    if (!fs.existsSync(exePath)) return { ok: false, error: '找不到启动路径：' + exePath };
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
  let families = await resolveFamilies(false);
  if (!families[id]) families = await resolveFamilies(true);   // 可能刚装上，强制刷新一次
  const fam = families[id];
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
