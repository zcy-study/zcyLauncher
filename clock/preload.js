'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const arg = process.argv.find((a) => a.startsWith('--app-settings='));
let initial = {};
if (arg) {
  try {
    initial = JSON.parse(decodeURIComponent(arg.slice('--app-settings='.length)));
  } catch (e) {
    initial = {};
  }
}

contextBridge.exposeInMainWorld('clock', {
  initial,
  openMenu: () => ipcRenderer.send('open-menu'),
  onSettings: (cb) => ipcRenderer.on('settings', (_event, value) => cb(value))
});
