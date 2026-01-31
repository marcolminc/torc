const { applySecurityPolicy } = require('./security-policy');

const { app, BrowserWindow, BrowserView, ipcMain, session } = require('electron');
const path = require('path');
const fs = require('fs');
const TorManager = require('./tor-manager');
const CircuitManager = require('./circuit-manager');
const CookieSecurity = require('./cookie-security')

// Application state
let torManager = null;
let torConnected = false;
let circuitManager = null;
let cookieSecurity = null
let mainWindow = null;
let splashWindow = null;
let browserView = null;
let currentSecurityLevel = 'medium';
let browserHistory = {
    back: [],
    forward: [],
    current: null
};

// ==================== WINDOW MANAGEMENT ====================

function createSplashWindow() {
    splashWindow = new BrowserWindow({
        width: 600,
        height: 400,
        frame: false,
        transparent: true,
        alwaysOnTop: true,
        resizable: false,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        }
    });

    splashWindow.loadFile('splash.html');
    splashWindow.center();
}

function createWindow() {
    // Create main window
    mainWindow = new BrowserWindow({
        width: 1920,
        height: 1080,
        frame: false,
        autoHideMenuBar: true,
        show: false,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        },
        icon: path.join(__dirname, 'icon.png'),
        title: 'torc'
    });

    mainWindow.maximize();
    mainWindow.loadFile('index.html');

    // Create BrowserView with default security settings (medium)
    browserView = new BrowserView({
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            partition: 'persist:tor-session',
            preload: path.join(__dirname, 'fingerprint-protection.js'),
            webSecurity: true,
            allowRunningInsecureContent: false,
            images: true,
            webgl: false,
            plugins: false
        }
    });

    mainWindow.setBrowserView(browserView);
    updateBrowserViewBounds();
    mainWindow.on('resize', updateBrowserViewBounds);

    // Configure Tor proxy when available
    if (torManager && torManager.isReady()) {
        configureTorProxy();
    }

    setupNavigationListeners();
    setupDevToolsShortcut();
}

function updateBrowserViewBounds() {
    if (!mainWindow || !browserView) return;

    const bounds = mainWindow.getContentBounds();
    browserView.setBounds({
        x: 0,
        y: 110,
        width: bounds.width,
        height: bounds.height - 110
    });
}

function setupNavigationListeners() {
    if (!browserView || !mainWindow) return;

    browserView.webContents.on('did-navigate', (event, url) => {
        mainWindow.webContents.send('url-changed', url);
        updateHistory(url);
    });

    browserView.webContents.on('did-navigate-in-page', (event, url) => {
        mainWindow.webContents.send('url-changed', url);
    });

    browserView.webContents.on('page-title-updated', (event, title) => {
        mainWindow.webContents.send('page-title-changed', title);
    });

    // Update history state after navigation
    browserView.webContents.on('did-navigate', () => {
        setTimeout(() => sendHistoryUpdate(), 100);
    });

    browserView.webContents.on('did-navigate-in-page', () => {
        setTimeout(() => sendHistoryUpdate(), 100);
    });
}

function setupDevToolsShortcut() {
    if (!mainWindow) return;

    mainWindow.webContents.on('before-input-event', (event, input) => {
        if (input.key === 'F12') {
            mainWindow.webContents.toggleDevTools();
            event.preventDefault();
        }
    });
}

// ==================== HISTORY MANAGEMENT ====================

function updateHistory(newUrl) {
    if (newUrl !== browserHistory.current) {
        if (browserHistory.current) {
            browserHistory.back.push(browserHistory.current);
        }
        browserHistory.current = newUrl;
        browserHistory.forward = [];
        sendHistoryUpdate();
    }
}

function sendHistoryUpdate() {
    if (!mainWindow || !browserView) return;

    mainWindow.webContents.send('history-updated', {
        canGoBack: browserHistory.back.length > 0 || browserView.webContents.canGoBack(),
        canGoForward: browserHistory.forward.length > 0 || browserView.webContents.canGoForward(),
        currentUrl: browserHistory.current
    });
}

// ==================== TOR PROXY MANAGEMENT ====================

async function configureTorProxy(sessionInstance = browserView?.webContents?.session) {
    if (!torManager || !torManager.isReady() || !sessionInstance) {
        console.error('Tor is not ready for proxy configuration');
        return false;
    }

    try {
        const proxyUrl = torManager.getProxyUrl();
        console.log('Configuring Tor proxy:', proxyUrl);

        await sessionInstance.setProxy({
            proxyRules: proxyUrl,
            proxyBypassRules: '<-loopback>'
        });

        torConnected = true;
        if (mainWindow) {
            mainWindow.webContents.send('tor-status-changed', 'connected');
        }
        console.log('✓ Tor proxy configured');
        return true;
    } catch (error) {
        console.error('Failed to configure Tor proxy:', error);
        torConnected = false;
        if (mainWindow) {
            mainWindow.webContents.send('tor-status-changed', 'disconnected');
        }
        return false;
    }
}

// ==================== SECURITY LEVEL MANAGEMENT ====================

async function applySecurityLevel(level, session) {
    console.log(`🔒 [Main] Applying security level: ${level} to session:`, session ? 'valid' : 'invalid');

    try {
        // Basic validation
        if (!session) {
            throw new Error('No session provided');
        }

        // Validate level
        const validLevels = ['low', 'medium', 'high'];
        if (!validLevels.includes(level)) {
            throw new Error(`Invalid security level: ${level}`);
        }

        // Configure session permissions based on level
        console.log(`[MAIN] Configuring session permissions for level: ${level}`);

        switch (level) {
            case 'low':
                console.log('🟢 Low security: Allowing most permissions');
                session.setPermissionRequestHandler((webContents, permission, callback) => {
                    const allowed = ['media', 'geolocation', 'notifications'];
                    console.log(`[Low Security] Permission request: ${permission}`);
                    callback(allowed.includes(permission));
                });
                // No cookie isolation, standard behavior
                session.cookies.flushStore().catch(console.error)
                break;

            case 'medium':
                console.log('🟡 Medium security: Default permissions');
                session.setPermissionRequestHandler(null);
                // enable first-party isolation
                session.cookies.flushStore().catch(console.error)
                break;

            case 'high':
                console.log('🔴 High security: Blocking all permissions');
                session.setPermissionRequestHandler(() => {
                    console.log(`[High Security] Blocked permission request`);
                    return false;
                });

                // Block fingerprinting scripts
                session.webRequest.onBeforeRequest((details, callback) => {
                    const url = details.url.toLowerCase();
                    const blockedPatterns = ['fingerprint', 'tracking', 'analytics'];

                    for (const pattern of blockedPatterns) {
                        if (url.includes(pattern)) {
                            console.log(`[High Security] Blocked: ${details.url}`);
                            callback({ cancel: true });
                            return;
                        }
                    }
                    callback({ cancel: false });
                });
                // strict first-party isolation + block third-party cookies
                session.cookies.flushStore().catch(console.error)
                break;
        }

        // Update fingerprint protection in BrowserView if it exists
        if (browserView && !browserView.webContents.isDestroyed()) {
            try {
                await browserView.webContents.executeJavaScript(`
                    try {
                        if (window.torcUpdateSecurityLevel) {
                            window.torcUpdateSecurityLevel('${level}');
                            console.log('[Tor Browser] Security level updated to: ${level.toUpperCase()}');
                            true;
                        } else {
                            console.warn('[Tor Browser] torcUpdateSecurityLevel not found');
                            true;
                        }
                    } catch (error) {
                        console.error('[Tor Browser] Failed to update security level:', error);
                        false;
                    }
                `, true);
            } catch (jsError) {
                console.warn('[MAIN] Failed to execute JavaScript in BrowserView:', jsError.message);
                // Don't fail the entire operation if JS execution fails
            }
        }

        // apply partition-based cookie isolation
        await cookieSecurity.apply(level, session)

        console.log(`✅ Security level ${level} applied successfully`);
        return true;
    } catch (error) {
        console.error('❌ Error applying security level:', error);
        throw error;
    }
}

// ==================== IPC HANDLERS ====================

// Browser Navigation
ipcMain.handle('load-url', async (event, url) => {
    if (!browserView) {
        return { success: false, error: 'Browser not initialized' };
    }

    try {
        // Add protocol if missing
        if (!url.startsWith('http://') && !url.startsWith('https://')) {
            if (!url.includes('.') || url.includes(' ')) {
                url = 'https://duckduckgo.com/?q=' + encodeURIComponent(url);
            } else if (url.endsWith('.onion')) {
                url = 'https://' + url;
            } else {
                url = 'https://' + url;
            }
        }

        try {
            await browserView.webContents.loadURL(url);

            // Update history
            if (browserHistory.current) {
                browserHistory.back.push(browserHistory.current);
            }
            browserHistory.current = url;
            browserHistory.forward = [];
            sendHistoryUpdate();

            return { success: true, url };
        } catch (loadError) {
            // HTTPS fallback for .onion sites
            if (url.startsWith('https://') && url.includes('.onion')) {
                console.log('HTTPS failed for .onion, trying HTTP fallback...');
                const httpUrl = url.replace('https://', 'http://');
                await browserView.webContents.loadURL(httpUrl);

                if (browserHistory.current) {
                    browserHistory.back.push(browserHistory.current);
                }
                browserHistory.current = httpUrl;
                browserHistory.forward = [];
                sendHistoryUpdate();

                return { success: true, url: httpUrl };
            }
            throw loadError;
        }
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('go-back', async () => {
    if (!browserView) return;

    if (browserView.webContents.canGoBack()) {
        browserView.webContents.goBack();
    } else if (browserHistory.back.length > 0) {
        const previousUrl = browserHistory.back.pop();
        browserHistory.forward.push(browserHistory.current);
        browserHistory.current = previousUrl;

        await browserView.webContents.loadURL(previousUrl);
        sendHistoryUpdate();
    }
});

ipcMain.handle('go-forward', async () => {
    if (!browserView) return;

    if (browserView.webContents.canGoForward()) {
        browserView.webContents.goForward();
    } else if (browserHistory.forward.length > 0) {
        const nextUrl = browserHistory.forward.pop();
        browserHistory.back.push(browserHistory.current);
        browserHistory.current = nextUrl;

        await browserView.webContents.loadURL(nextUrl);
        sendHistoryUpdate();
    }
});

ipcMain.handle('reload', async () => {
    if (browserView) {
        browserView.webContents.reload();
    }
});

ipcMain.handle('get-url', async () => {
    return browserView?.webContents?.getURL() || '';
});

ipcMain.handle('get-history-state', async () => {
    return {
        canGoBack: browserHistory.back.length > 0 || (browserView?.webContents?.canGoBack() || false),
        canGoForward: browserHistory.forward.length > 0 || (browserView?.webContents?.canGoForward() || false),
        currentUrl: browserHistory.current
    };
});

// Tor Management
ipcMain.handle('start-tor', async () => {
    try {
        if (!torManager) {
            torManager = new TorManager();
        }

        console.log('🧅 Starting Tor...');
        if (mainWindow) {
            mainWindow.webContents.send('tor-status-changed', 'starting');
        }

        const result = await torManager.start();

        if (result.success || result.alreadyRunning) {
            await configureTorProxy();

            if (circuitManager) {
                circuitManager.disconnect();
            }

            circuitManager = new CircuitManager(
                torManager.getControlPort(),
                '127.0.0.1'
            );

            try {
                await circuitManager.connect();
                await circuitManager.authenticate();
                console.log('✅ Circuit manager connected');
            } catch (error) {
                console.warn('⚠️ Circuit manager failed to connect:', error.message);
            }

            return {
                success: true,
                message: 'Tor started successfully',
                alreadyRunning: result.alreadyRunning || false
            };
        }

        return { success: false, error: 'Failed to start Tor' };
    } catch (error) {
        console.error('Error starting Tor:', error);
        if (mainWindow) {
            mainWindow.webContents.send('tor-status-changed', 'error');
        }
        return { success: false, error: error.message };
    }
});

ipcMain.handle('stop-tor', async () => {
    try {
        if (mainWindow) {
            mainWindow.webContents.send('tor-status-changed', 'stopping');
        }

        if (torManager) {
            torManager.stop();
        }

        if (circuitManager) {
            circuitManager.disconnect();
        }

        if (browserView?.webContents?.session) {
            await browserView.webContents.session.setProxy({ proxyRules: '' });
        }

        torConnected = false;
        if (mainWindow) {
            mainWindow.webContents.send('tor-status-changed', 'disconnected');
        }
        return { success: true, message: 'Tor stopped successfully' };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('restart-tor', async () => {
    try {
        await torManager.stop();
        await new Promise(resolve => setTimeout(resolve, 1000));

        const startResult = await torManager.start();
        if (startResult.success || startResult.alreadyRunning) {
            await configureTorProxy();

            if (circuitManager) {
                circuitManager.disconnect();
            }

            circuitManager = new CircuitManager(
                torManager.getControlPort(),
                '127.0.0.1'
            );

            try {
                await circuitManager.connect();
                await circuitManager.authenticate();
                console.log('✅ Circuit manager reconnected');
            } catch (error) {
                console.warn('⚠️ Circuit manager failed to reconnect:', error.message);
            }

            return { success: true, message: 'Tor restarted successfully' };
        }

        return { success: false, error: 'Failed to restart Tor' };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('get-tor-status', async () => {
    return {
        running: torManager ? torManager.isReady() : false,
        connected: torConnected,
        controlConnected: circuitManager ? circuitManager.authenticated : false,
        socksPort: torManager ? torManager.socksPort : null,
        controlPort: torManager ? torManager.getControlPort() : null,
        proxyUrl: torManager ? torManager.getProxyUrl() : null
    };
});

ipcMain.handle('test-tor-connection', async () => {
    return { success: true, connected: torConnected };
});

ipcMain.handle('get-proxy-info', () => {
    return {
        socksPort: torManager ? torManager.socksPort : null,
        controlPort: torManager ? torManager.getControlPort() : null,
        proxyUrl: torManager ? torManager.getProxyUrl() : null
    };
});

// Circuit Management
ipcMain.handle('get-circuit-info', async () => {
    if (!circuitManager) {
        return {
            success: false,
            error: 'Circuit manager not initialized',
            status: 'Not initialized'
        };
    }

    try {
        const circuitInfo = await circuitManager.getCircuitInfo();

        if (circuitInfo && mainWindow) {
            mainWindow.webContents.send('circuit-changed', circuitInfo);
            return {
                success: true,
                circuit: circuitInfo,
                status: 'Circuit active'
            };
        } else {
            return {
                success: false,
                error: 'No active circuits found',
                status: 'No circuits'
            };
        }
    } catch (error) {
        console.error('Error getting circuit info:', error);
        return {
            success: false,
            error: error.message,
            status: 'Error'
        };
    }
});

ipcMain.handle('new-identity', async () => {
    if (!circuitManager) {
        return {
            success: false,
            error: 'Circuit manager not initialized'
        };
    }

    try {
        const newCircuit = await circuitManager.newIdentity();

        if (newCircuit && mainWindow) {
            mainWindow.webContents.send('circuit-changed', newCircuit);
            mainWindow.webContents.send('tor-status-changed', 'new_identity');
            return {
                success: true,
                message: 'New identity created',
                circuit: newCircuit
            };
        } else {
            return {
                success: false,
                error: 'Failed to create new identity'
            };
        }
    } catch (error) {
        console.error('Failed to create new identity:', error);
        return { success: false, error: error.message };
    }
});

ipcMain.handle('new-circuit', async () => {
    if (!circuitManager) {
        return { success: false, error: 'Circuit manager not initialized' };
    }

    try {
        const response = await circuitManager.sendCommand('SIGNAL NEWNYM');

        if (response.includes('250 OK')) {
            await new Promise(resolve => setTimeout(resolve, 3000));
            const newCircuit = await circuitManager.getCircuitInfo();

            if (newCircuit && mainWindow) {
                mainWindow.webContents.send('circuit-changed', newCircuit);
                return {
                    success: true,
                    message: 'New circuit created',
                    circuit: newCircuit
                };
            }
        }

        return { success: false, error: 'Failed to create new circuit' };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('set-circuit-settings', async (event, settings) => {
    if (!circuitManager) {
        return { success: false, error: 'Circuit manager not initialized' };
    }

    try {
        let commands = [];

        if (settings.EntryNodes) {
            commands.push(`SETCONF EntryNodes=${settings.EntryNodes}`);
        }

        if (settings.ExitNodes) {
            commands.push(`SETCONF ExitNodes=${settings.ExitNodes}`);
        }

        if (settings.StrictNodes !== undefined) {
            commands.push(`SETCONF StrictNodes=${settings.StrictNodes ? '1' : '0'}`);
        }

        for (const command of commands) {
            await circuitManager.sendCommand(command);
        }

        await circuitManager.sendCommand('SIGNAL RELOAD');
        return { success: true, message: 'Circuit settings updated' };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

// Security and Cache Management
ipcMain.handle('clear-cache', async () => {
    try {
        if (browserView?.webContents?.session) {
            await browserView.webContents.session.clearCache();
            return { success: true, message: 'Cache cleared' };
        }
        return { success: false, error: 'Browser session not available' };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('clear-cookies', async () => {
    try {
        if (browserView?.webContents?.session) {
            await browserView.webContents.session.clearStorageData({
                storages: ['cookies', 'localstorage', 'indexdb']
            });
            return { success: true, message: 'Cookies cleared' };
        }
        return { success: false, error: 'Browser session not available' };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

// Update the IPC handler to be more robust:
ipcMain.handle('set-security-level', async (event, level) => {
    console.log(`🎯 [MAIN] set-security-level called: ${level}`);

    // Immediate validation
    if (!['low', 'medium', 'high'].includes(level)) {
        return {
            success: false,
            error: `Invalid security level: ${level}`
        };
    }

    // Update the state immediately
    currentSecurityLevel = level;
    console.log(`[MAIN] Current security level updated to: ${level}`);

    try {
        // Get session - simplified
        const ses = browserView?.webContents?.session || session.defaultSession;

        if (!ses) {
            console.warn('[MAIN] No session available, but level was stored');
            // Still return success since we stored the level
        } else {
            // Apply basic session settings - minimal changes
            console.log(`[MAIN] Applying ${level} security to session`);

            switch (level) {
                case 'low':
                    ses.setPermissionRequestHandler((webContents, permission, callback) => {
                        const allowed = ['media'];
                        callback(allowed.includes(permission));
                    });
                    break;
                case 'medium':
                    ses.setPermissionRequestHandler(null); // Default behavior
                    break;
                case 'high':
                    ses.setPermissionRequestHandler(() => false); // Block all
                    break;
            }

            // Apply cookie isolation based on security level
            await cookieSecurity.apply(level, ses)
            console.log(`✅ Cookie isolation applied for level: ${level}`);

            // Update BrowserView if possible (non-blocking)
            if (browserView && !browserView.webContents.isDestroyed()) {
                // Don't await this - make it fire-and-forget
                browserView.webContents.executeJavaScript(`
                    if (window.torcUpdateSecurityLevel) {
                        window.torcUpdateSecurityLevel('${level}');
                    }
                    window.TORC_SECURITY_LEVEL = '${level}';
                    console.log('[BrowserView] Security level: ${level}');
                `).catch(e => {
                    // Ignore errors - it's okay if this fails
                    console.log('[MAIN] BrowserView JS update optional:', e.message);
                });
            }
        }

        // Send event to renderer (non-blocking)
        if (mainWindow && !mainWindow.isDestroyed()) {
            try {
                mainWindow.webContents.send('security-level-changed', level);
                console.log(`[MAIN] Event sent: security-level-changed -> ${level}`);
            } catch (e) {
                console.log('[MAIN] Could not send event (window might be closing)');
            }
        }

        console.log(`✅ [MAIN] Security level ${level} processed successfully`);

        return {
            success: true,
            message: `Security level set to ${level}`,
            level: level,
            timestamp: Date.now()
        };

    } catch (error) {
        console.error(`❌ [MAIN] Error in set-security-level:`, error);

        // Even if there's an error, we still stored the level
        return {
            success: false,
            error: error.message,
            level: level, // Still return the level we tried to set
            timestamp: Date.now()
        };
    }
});

// Add this function to test IPC from renderer
function testIPCDirectly() {
    console.log('\n🔧 DIRECT IPC TEST - Calling from renderer console:');
    console.log('window.electronAPI.testPing().then(console.log).catch(console.error)');
    console.log('window.electronAPI.testSecurity("low").then(console.log).catch(console.error)');
    console.log('window.electronAPI.setSecurityLevel("low").then(console.log).catch(console.error)\n');
}

// Call it when ready
setTimeout(testIPCDirectly, 2000);

// Also update get-security-level handler:
ipcMain.handle('get-security-level', () => {
    console.log(`[IPC get-security-level] Returning: ${currentSecurityLevel}`);
    return {
        level: currentSecurityLevel,
        timestamp: Date.now()
    };
});

// Additional Handlers
ipcMain.handle('get-tor-version', () => {
    return { version: 'Unknown' };
});

ipcMain.handle('get-bootstrap-progress', () => {
    return { progress: 100, status: 'Bootstrapped' };
});

// Window Controls
ipcMain.handle('window-minimize', () => {
    if (mainWindow) mainWindow.minimize();
});

ipcMain.handle('window-maximize', () => {
    if (mainWindow) {
        if (mainWindow.isMaximized()) {
            mainWindow.unmaximize();
        } else {
            mainWindow.maximize();
        }
    }
});

ipcMain.handle('window-close', () => {
    if (mainWindow) mainWindow.close();
});

ipcMain.handle('is-maximized', () => {
    return mainWindow ? mainWindow.isMaximized() : false;
});

ipcMain.handle('toggle-view-visibility', (event, isVisible) => {
    if (browserView && mainWindow) {
        if (isVisible) {
            mainWindow.setBrowserView(browserView);
        } else {
            mainWindow.setBrowserView(null);
        }
    }
});

// ==================== APP LIFECYCLE ====================

app.whenReady().then(async () => {
    cookieSecurity = new CookieSecurity()
    console.log('🚀 Application starting...');

    // Simple IPC registration logging
    console.log('📡 IPC handlers registered (counts will show when called)');

    // Track IPC calls
    const originalHandle = ipcMain.handle;
    ipcMain.handle = function(channel, listener) {
        console.log(`📡 Registering IPC handler: ${channel}`);
        return originalHandle.call(this, channel, async (event, ...args) => {
            console.log(`📡 IPC call: ${channel}`, args);
            try {
                const result = await listener(event, ...args);
                console.log(`📡 IPC success: ${channel}`);
                return result;
            } catch (error) {
                console.error(`📡 IPC error in ${channel}:`, error);
                throw error;
            }
        });
    };

    // Apply security policies
    applySecurityPolicy();

    createSplashWindow();
    createWindow();

    torManager = new TorManager();

    torManager.onBootstrapProgress((progressData) => {
        if (splashWindow && !splashWindow.isDestroyed()) {
            splashWindow.webContents.send('bootstrap-progress', progressData);
        }
    });

    // Initialize Tor in background
    await (async () => {
        try {
            console.log('🧅 Initializing Tor...');
            await torManager.start();
            console.log('✅ Tor started successfully');

            await configureTorProxy();

            circuitManager = new CircuitManager(
                torManager.getControlPort(),
                '127.0.0.1'
            );

            try {
                await circuitManager.connect();
                await circuitManager.authenticate();
                console.log('✅ Circuit manager connected');
            } catch (error) {
                console.error('⚠️ Circuit manager failed:', error.message);
            }

            if (splashWindow && !splashWindow.isDestroyed()) {
                splashWindow.webContents.send('tor-ready');
                await new Promise(resolve => setTimeout(resolve, 800));
                splashWindow.close();
            }

            if (mainWindow) {
                mainWindow.show();
            }

        } catch (error) {
            console.error('❌ Failed to start Tor:', error);
            torConnected = false;

            if (splashWindow && !splashWindow.isDestroyed()) {
                splashWindow.close();
            }

            if (mainWindow) {
                mainWindow.show();
                mainWindow.webContents.send('tor-status-changed', 'disconnected');
            }
        }
    })();

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            createWindow();
        }
    });
});

app.on('window-all-closed', () => {
    if (torManager) {
        torManager.stop();
    }

    if (process.platform !== 'darwin') {
        app.quit();
    }
});

app.on('before-quit', () => {
    if (circuitManager) {
        circuitManager.disconnect();
    }

    if (torManager) {
        torManager.stop();
    }
});