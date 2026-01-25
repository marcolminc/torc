const { contextBridge, ipcRenderer } = require('electron');

// Expose protected methods to renderer process
contextBridge.exposeInMainWorld('electronAPI', {
    loadUrl: (url) => ipcRenderer.invoke('load-url', url),
    goBack: () => ipcRenderer.invoke('go-back'),
    goForward: () => ipcRenderer.invoke('go-forward'),
    reload: () => ipcRenderer.invoke('reload'),
    getUrl: () => ipcRenderer.invoke('get-url'),
    onUrlChanged: (callback) => ipcRenderer.on('url-changed', (event, url) => callback(url))
});