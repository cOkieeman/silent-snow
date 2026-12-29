const { contextBridge, ipcRenderer } = require('electron');

let subCounter = 0;
let startupPipe = process.env.XUELUO_STARTUP_PIPE;

contextBridge.exposeInMainWorld('xueluoDesktop', {
  isElectron: true,
  platform: process.platform,
  startupReady: () => {
    if (process.platform !== 'win32' || !/^Xueluo\.Boot\.[a-f0-9]{32}$/.test(startupPipe)) return;
    const name = startupPipe;
    startupPipe = undefined;
    try {
      const socket = require('node:net').createConnection('\\\\.\\pipe\\' + name);
      socket.on('error', () => socket.destroy());
      socket.end();
    } catch { /* A missing launcher must never prevent play. */ }
  },

  health: () => ipcRenderer.invoke('xueluo:health'),

  rpc: (method, args = []) => ipcRenderer.invoke('xueluo:rpc', method, args),

  listModels: (input) => ipcRenderer.invoke('xueluo:list-models', input),

  getBuiltinModelStatus: () => ipcRenderer.invoke('xueluo:builtin-status'),

  activateBuiltinModel: (profileId) => ipcRenderer.invoke('xueluo:activate-builtin', profileId),

  clearPreservedBuiltinModel: () => ipcRenderer.invoke('xueluo:builtin-clear-preserved'),

  exportDiagnostics: (campaignId) => ipcRenderer.invoke('xueluo:diagnostics:export', campaignId),

  subscribeEvents: (campaignId, afterCursor, onEvent) => {
    const subId = `sub_${++subCounter}_${Date.now().toString(36)}`;
    const channel = `xueluo:event:${subId}`;
    const listener = (_evt, payload) => {
      try {
        onEvent(payload);
      } catch {
        // ignore listener exception
      }
    };
    ipcRenderer.on(channel, listener);
    void ipcRenderer.invoke('xueluo:subscribe', subId, campaignId, afterCursor);
    return () => {
      ipcRenderer.removeListener(channel, listener);
      void ipcRenderer.invoke('xueluo:unsubscribe', subId);
    };
  },

  windowControl: {
    minimize: () => ipcRenderer.invoke('xueluo:win:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('xueluo:win:toggle-maximize'),
    close: () => ipcRenderer.invoke('xueluo:win:close'),
    toggleAlwaysOnTop: () => ipcRenderer.invoke('xueluo:win:toggle-pin'),
    getWindowState: () => ipcRenderer.invoke('xueluo:win:state'),
    onWindowStateChange: (cb) => {
      const listener = (_evt, state) => cb(state);
      ipcRenderer.on('xueluo:win:state-changed', listener);
      return () => ipcRenderer.removeListener('xueluo:win:state-changed', listener);
    }
  },

  files: {
    saveText: (opts) => ipcRenderer.invoke('xueluo:fs:save-text', opts),
    saveBinary: (opts) => ipcRenderer.invoke('xueluo:fs:save-binary', opts),
    openText: (opts) => ipcRenderer.invoke('xueluo:fs:open-text', opts),
    openDataFolder: () => ipcRenderer.invoke('xueluo:fs:open-data-folder')
  },

  updater: {
    getStatus: () => ipcRenderer.invoke('xueluo:update:status'),
    check: () => ipcRenderer.invoke('xueluo:update:check'),
    download: () => ipcRenderer.invoke('xueluo:update:download'),
    cancel: () => ipcRenderer.invoke('xueluo:update:cancel'),
    apply: () => ipcRenderer.invoke('xueluo:update:apply'),
    openRelease: () => ipcRenderer.invoke('xueluo:update:open-release'),
    onStateChange: (cb) => {
      const listener = (_evt, state) => cb(state);
      ipcRenderer.on('xueluo:update:state', listener);
      return () => ipcRenderer.removeListener('xueluo:update:state', listener);
    }
  },

  storyOverride: {
    getStatus: () => ipcRenderer.invoke('xueluo:story-override:status'),
    pickFolder: () => ipcRenderer.invoke('xueluo:story-override:pick-folder'),
    exportStarter: () => ipcRenderer.invoke('xueluo:story-override:export-starter'),
    openFolder: () => ipcRenderer.invoke('xueluo:story-override:open-folder'),
    setFolder: (folderPath) => ipcRenderer.invoke('xueluo:story-override:set-folder', folderPath),
    setFiles: (filesMap) => ipcRenderer.invoke('xueluo:story-override:set-files', filesMap),
    readSupplement: () => ipcRenderer.invoke('xueluo:story-override:read-supplement'),
    saveSupplement: (text) => ipcRenderer.invoke('xueluo:story-override:save-supplement', text),
    readSection: (fileName, target) =>
      ipcRenderer.invoke('xueluo:story-override:read-section', fileName, target),
    listChapters: (fileName) =>
      ipcRenderer.invoke('xueluo:story-override:list-chapters', fileName),
    readWorldbook: () => ipcRenderer.invoke('xueluo:story-override:read-worldbook'),
    saveWorldbook: (doc) => ipcRenderer.invoke('xueluo:story-override:save-worldbook', doc),
    saveSection: (fileName, target, newBody) =>
      ipcRenderer.invoke('xueluo:story-override:save-section', fileName, target, newBody),
    saveDirectorNote: (fileName, target, noteText) =>
      ipcRenderer.invoke('xueluo:story-override:save-director-note', fileName, target, noteText),
    reload: () => ipcRenderer.invoke('xueluo:story-override:reload'),
    clear: () => ipcRenderer.invoke('xueluo:story-override:clear'),
    onChanged: (cb) => {
      const listener = (_evt, payload) => cb(payload);
      ipcRenderer.on('xueluo:story-override:changed', listener);
      return () => ipcRenderer.removeListener('xueluo:story-override:changed', listener);
    }
  }
});
