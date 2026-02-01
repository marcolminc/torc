const { contextBridge, ipcRenderer } = require('electron');

// Expose protected methods to renderer process
contextBridge.exposeInMainWorld('electronAPI', {
    // Browser navigation
    loadUrl: (url) => ipcRenderer.invoke('load-url', url),
    goBack: () => ipcRenderer.invoke('go-back'),
    goForward: () => ipcRenderer.invoke('go-forward'),
    reload: () => ipcRenderer.invoke('reload'),
    getUrl: () => ipcRenderer.invoke('get-url'),

    // URL change event
    onUrlChanged: (callback) => ipcRenderer.on('url-changed', (event, url) => callback(url)),

    // History management
    getHistoryState: () => ipcRenderer.invoke('get-history-state'),
    onHistoryUpdated: (callback) => ipcRenderer.on('history-updated', (event, state) => callback(state)),

    // Tor management
    startTor: () => ipcRenderer.invoke('start-tor'),
    stopTor: () => ipcRenderer.invoke('stop-tor'),
    restartTor: () => ipcRenderer.invoke('restart-tor'),
    getTorStatus: () => ipcRenderer.invoke('get-tor-status'),
    getTorVersion: () => ipcRenderer.invoke('get-tor-version'),
    getBootstrapProgress: () => ipcRenderer.invoke('get-bootstrap-progress'),
    testTorConnection: () => ipcRenderer.invoke('test-tor-connection'),
    getProxyInfo: () => ipcRenderer.invoke('get-proxy-info'),

    // Circuit management
    getCircuitInfo: () => ipcRenderer.invoke('get-circuit-info'),
    newIdentity: () => ipcRenderer.invoke('new-identity'),
    newCircuit: () => ipcRenderer.invoke('new-circuit'),
    setCircuitSettings: (settings) => ipcRenderer.invoke('set-circuit-settings', settings),

    // Security and privacy
    setSecurityLevel: (level) => ipcRenderer.invoke('set-security-level', level),
    getSecurityLevel: () => ipcRenderer.invoke('get-security-level'),
    clearCache: () => ipcRenderer.invoke('clear-cache'),
    clearCookies: () => ipcRenderer.invoke('clear-cookies'),

    // Event listeners
    onTorStatusChanged: (callback) => ipcRenderer.on('tor-status-changed', (event, status) => callback(status)),
    onBootstrapProgress: (callback) => ipcRenderer.on('bootstrap-progress', (event, progress) => callback(progress)),
    onCircuitChanged: (callback) => ipcRenderer.on('circuit-changed', (event, circuitInfo) => callback(circuitInfo)),
    onPageTitleChanged: (callback) => ipcRenderer.on('page-title-changed', (event, title) => callback(title)),
    onSecurityLevelChanged: (callback) => ipcRenderer.on('security-level-changed', (event, level) => callback(level)),
    onTorReady: (callback) => ipcRenderer.on('tor-ready', (event) => callback()),

    // Browser view visibility
    toggleViewVisibility: (isVisible) => ipcRenderer.invoke('toggle-view-visibility', isVisible),

    // Window controls
    windowMinimize: () => ipcRenderer.invoke('window-minimize'),
    windowMaximize: () => ipcRenderer.invoke('window-maximize'),
    windowClose: () => ipcRenderer.invoke('window-close'),
    isMaximized: () => ipcRenderer.invoke('is-maximized'),

    testPartition: (url) => ipcRenderer.invoke('test-partition', url),
    getCurrentPartition: () => ipcRenderer.invoke('get-current-partition'),
    clearPartition: (partitionName) => ipcRenderer.invoke('clear-partition', partitionName),
    // Add debug function
    listPartitions: () => ipcRenderer.invoke('list-partitions')
});

// Optional: Add debug logging for development
if (process.env.NODE_ENV === 'development') {
    console.log('[Preload] Electron API exposed to renderer');
}