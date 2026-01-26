const { contextBridge, ipcRenderer } = require('electron');

// Expose protected methods to renderer process
contextBridge.exposeInMainWorld('electronAPI', {
    // Browser navigation
    loadUrl: (url) => ipcRenderer.invoke('load-url', url),
    goBack: () => ipcRenderer.invoke('go-back'),
    goForward: () => ipcRenderer.invoke('go-forward'),
    reload: () => ipcRenderer.invoke('reload'),
    getUrl: () => ipcRenderer.invoke('get-url'),
    onUrlChanged: (callback) => ipcRenderer.on('url-changed', (event, url) => callback(url)),

    // Tor management
    startTor: () => ipcRenderer.invoke('start-tor'),
    stopTor: () => ipcRenderer.invoke('stop-tor'),
    restartTor: () => ipcRenderer.invoke('restart-tor'),
    getTorStatus: () => ipcRenderer.invoke('get-tor-status'),
    getTorVersion: () => ipcRenderer.invoke('get-tor-version'),
    getBootstrapProgress: () => ipcRenderer.invoke('get-bootstrap-progress'),
    testTorConnection: () => ipcRenderer.invoke('test-tor-connection'),

    // Circuit management
    getCircuitInfo: () => ipcRenderer.invoke('get-circuit-info'),
    newIdentity: () => ipcRenderer.invoke('new-identity'),
    newCircuit: () => ipcRenderer.invoke('new-circuit'),
    setCircuitSettings: (settings) => ipcRenderer.invoke('set-circuit-settings', settings),

    // Security settings
    setSecurityLevel: (level) => ipcRenderer.invoke('set-security-level', level),
    getSecurityLevel: () => ipcRenderer.invoke('get-security-level'),
    clearCache: () => ipcRenderer.invoke('clear-cache'),
    clearCookies: () => ipcRenderer.invoke('clear-cookies'),

    // Tor proxy info
    getProxyInfo: () => ipcRenderer.invoke('get-proxy-info'),

    // Events listeners
    onTorStatusChanged: (callback) => ipcRenderer.on('tor-status-changed', (event, status) => callback(status)),
    onBootstrapProgress: (callback) => ipcRenderer.on('bootstrap-progress', (event, progress) => callback(progress)),
    onCircuitChanged: (callback) => ipcRenderer.on('circuit-changed', (event, circuitInfo) => callback(circuitInfo)),
    onPageTitleChanged: (callback) => ipcRenderer.on('page-title-changed', (event, title) => callback(title)),
    onTorReady: (callback) => ipcRenderer.on('tor-ready', (event) => callback()),

    // Add to contextBridge.exposeInMainWorld in preload.js
    toggleViewVisibility: (isVisible) => ipcRenderer.invoke('toggle-view-visibility', isVisible),

    // Window controls
    windowMinimize: () => ipcRenderer.invoke('window-minimize'),
    windowMaximize: () => ipcRenderer.invoke('window-maximize'),
    windowClose: () => ipcRenderer.invoke('window-close'),
    isMaximized: () => ipcRenderer.invoke('is-maximized')
});
