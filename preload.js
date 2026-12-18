'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('classCompanion', {
  getBootstrap: () => ipcRenderer.invoke('app:bootstrap'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),

  startRecording: (payload) => ipcRenderer.invoke('recording:start', payload),
  appendChunk: (payload) => ipcRenderer.invoke('recording:append', payload),
  stopRecording: (payload) => ipcRenderer.invoke('recording:stop', payload),
  cancelRecording: (payload) => ipcRenderer.invoke('recording:cancel', payload),

  startProcessing: (payload) => ipcRenderer.invoke('processing:start', payload),
  cancelProcessing: () => ipcRenderer.invoke('processing:cancel'),
  onProcessingEvent: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('processing:event', listener);
    return () => ipcRenderer.removeListener('processing:event', listener);
  },

  readSummary: (dir) => ipcRenderer.invoke('classes:read-summary', dir),
  openPath: (targetPath) => ipcRenderer.invoke('app:open-path', targetPath),
  openUrl: (url) => ipcRenderer.invoke('app:open-url', url),
  restartApp: () => ipcRenderer.invoke('app:restart')
});
