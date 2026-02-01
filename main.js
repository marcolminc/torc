const { applySecurityPolicy } = require('./security-policy');
const { app, BrowserWindow, BrowserView, ipcMain, session } = require('electron');
const path = require('path');
const TorManager = require('./tor-manager');
const CircuitManager = require('./circuit-manager');
const CookieSecurity = require('./cookie-security');
const CookieIsolation = require('./cookie-isolation');

// Application state
let torManager = null;
let torConnected = false;
let circuitManager = null;
let cookieSecurity = null;
let cookieIsolation = null;
let mainWindow = null;
let splashWindow = null;
let browserView = null;
let currentSecurityLevel = 'medium';
let browserViewCache = new Map();
let currentPartitionName = 'persist:tor-session'; // Track current partition

// Browser history state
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

    // Create initial BrowserView with default session
    createBrowserViewForPartition(currentPartitionName);

    // Load a default page
    setTimeout(() => {
        if (browserView && !browserView.webContents.isDestroyed()) {
            browserView.webContents.loadURL('https://duckduckgo.com')
                .then(() => console.log('✅ Default page loaded'))
                .catch(err => console.error('❌ Failed to load default page:', err));
        }
    }, 1000);

    setupDevToolsShortcut();

    // Set main window references for cookie managers
    if (cookieSecurity?.setMainWindow) {
        cookieSecurity.setMainWindow(mainWindow);
    }
    if (cookieIsolation?.setMainWindow) {
        cookieIsolation.setMainWindow(mainWindow);
    }
}

function createBrowserViewForPartition(partitionName) {
    console.log(`🔧 Creating BrowserView for partition: ${partitionName}`);

    // Check cache first
    if (browserViewCache.has(partitionName)) {
        console.log(`📦 Using cached BrowserView for: ${partitionName}`);
        browserView = browserViewCache.get(partitionName);
    } else {
        // Create new BrowserView
        browserView = new BrowserView({
            webPreferences: {
                contextIsolation: true,
                nodeIntegration: false,
                partition: partitionName,
                preload: path.join(__dirname, 'fingerprint-protection.js'),
                webSecurity: true,
                allowRunningInsecureContent: false,
                images: true,
                webgl: false,
                plugins: false
            }
        });

        // Cache it
        browserViewCache.set(partitionName, browserView);
        console.log(`🆕 Created and cached new BrowserView for: ${partitionName}`);
    }

    // Set the BrowserView
    mainWindow.setBrowserView(browserView);
    updateBrowserViewBounds();

    // Setup navigation listeners
    setupNavigationListeners();

    // Update current partition tracking
    currentPartitionName = partitionName;

    return browserView;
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

    // Remove any existing listeners first
    const webContents = browserView.webContents;
    webContents.removeAllListeners('did-navigate');
    webContents.removeAllListeners('did-navigate-in-page');
    webContents.removeAllListeners('page-title-updated');

    // Setup new listeners
    browserView.webContents.on('did-navigate', (event, url) => {
        console.log(`🌐 Navigated to: ${url}`);
        mainWindow.webContents.send('url-changed', url);
        updateHistory(url);
    });

    browserView.webContents.on('did-navigate-in-page', (event, url) => {
        console.log(`🌐 Navigated in-page to: ${url}`);
        mainWindow.webContents.send('url-changed', url);
    });

    browserView.webContents.on('page-title-updated', (event, title) => {
        console.log(`📝 Page title updated: ${title}`);
        mainWindow.webContents.send('page-title-changed', title);
    });

    // Update history state
    browserView.webContents.on('did-navigate', () => {
        setTimeout(() => sendHistoryUpdate(), 100);
    });

    browserView.webContents.on('did-navigate-in-page', () => {
        setTimeout(() => sendHistoryUpdate(), 100);
    });

    console.log('✅ Navigation listeners setup for BrowserView');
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

async function configureTorProxy(sessionInstance = browserView?.webContents?.session, silent = false) {
    if (!torManager?.isReady() || !sessionInstance) {
        console.error('Tor is not ready for proxy configuration');
        return false;
    }

    try {
        const proxyUrl = torManager.getProxyUrl();
        console.log(`🔧 Configuring Tor proxy${silent ? ' (silent)' : ''}: ${proxyUrl}`);

        await sessionInstance.setProxy({
            proxyRules: proxyUrl,
            proxyBypassRules: '<-loopback>'
        });

        torConnected = true;

        if (!silent && mainWindow) {
            mainWindow.webContents.send('tor-status-changed', 'connected');
        }

        console.log('✅ Tor proxy configured' + (silent ? ' silently' : ''));
        return true;
    } catch (error) {
        console.error('❌ Failed to configure Tor proxy:', error);
        torConnected = false;

        if (!silent && mainWindow) {
            mainWindow.webContents.send('tor-status-changed', 'disconnected');
        }

        return false;
    }
}

function reconnectTorStatus() {
    if (mainWindow && torConnected) {
        mainWindow.webContents.send('tor-status-changed', 'connected');
        console.log('📡 Re-sent Tor connected status');
    }
}

// ==================== SECURITY LEVEL MANAGEMENT ====================

async function applySecurityLevel(level, session) {
    console.log(`🔒 Applying security level: ${level}`);

    try {
        // Validate level
        const validLevels = ['low', 'medium', 'high'];
        if (!validLevels.includes(level)) {
            throw new Error(`Invalid security level: ${level}`);
        }

        if (!session) {
            throw new Error('No session provided');
        }

        console.log(`🔧 Configuring session permissions for level: ${level}`);

        // Configure permissions
        switch (level) {
            case 'low':
                session.setPermissionRequestHandler((webContents, permission, callback) => {
                    const allowed = ['media', 'geolocation', 'notifications'];
                    callback(allowed.includes(permission));
                });
                break;

            case 'medium':
                session.setPermissionRequestHandler(null); // Default behavior
                break;

            case 'high':
                session.setPermissionRequestHandler(() => false); // Block all

                // Block fingerprinting scripts
                session.webRequest.onBeforeRequest((details, callback) => {
                    const url = details.url.toLowerCase();
                    const blockedPatterns = ['fingerprint', 'tracking', 'analytics'];

                    for (const pattern of blockedPatterns) {
                        if (url.includes(pattern)) {
                            console.log(`🚫 Blocked: ${details.url}`);
                            callback({ cancel: true });
                            return;
                        }
                    }
                    callback({ cancel: false });
                });
                break;
        }

        // Flush cookies
        session.cookies.flushStore().catch(console.error);

        // Apply cookie security and isolation
        if (cookieSecurity) {
            await cookieSecurity.apply(level, session);
        }
        if (cookieIsolation) {
            await cookieIsolation.apply(level, session);
        }

        // Update fingerprint protection in BrowserView
        if (browserView && !browserView.webContents.isDestroyed()) {
            try {
                await browserView.webContents.executeJavaScript(`
                    if (window.torcUpdateSecurityLevel) {
                        window.torcUpdateSecurityLevel('${level}');
                    }
                    window.TORC_SECURITY_LEVEL = '${level}';
                    console.log('[BrowserView] Security level: ${level}');
                `);
            } catch (jsError) {
                console.warn('⚠️ Failed to update BrowserView security level:', jsError.message);
            }
        }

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
        const originalUrl = url;
        if (!url.startsWith('http://') && !url.startsWith('https://')) {
            if (!url.includes('.') || url.includes(' ')) {
                url = 'https://duckduckgo.com/?q=' + encodeURIComponent(url);
            } else if (url.endsWith('.onion')) {
                url = 'https://' + url;
            } else {
                url = 'https://' + url;
            }
        }

        console.log(`🌐 Loading URL: ${url}`);

        // Get partition for this URL
        const partitionName = cookieIsolation?.getPartitionForUrl(url) || 'persist:tor-default';

        // Track current partition in cookie isolation
        if (cookieIsolation?.setCurrentPartition) {
            cookieIsolation.setCurrentPartition(partitionName);
        }

        // Check if we need to switch partitions
        if (currentPartitionName !== partitionName) {
            console.log(`🔄 Switching from ${currentPartitionName} to ${partitionName}`);

            // Create/switch to new BrowserView
            createBrowserViewForPartition(partitionName);

            // Configure Tor proxy for new session
            if (torManager?.isReady()) {
                await configureTorProxy(browserView.webContents.session, true);
            }

            // Reapply security settings
            await applySecurityLevel(currentSecurityLevel, browserView.webContents.session);

            // Reconnect Tor status
            reconnectTorStatus();

            // Reset history for new partition
            browserHistory = { back: [], forward: [], current: null };
        }

        // Load the URL
        await browserView.webContents.loadURL(url);

        // Update history
        if (browserHistory.current) {
            browserHistory.back.push(browserHistory.current);
        }
        browserHistory.current = url;
        browserHistory.forward = [];
        sendHistoryUpdate();

        console.log(`✅ Successfully loaded: ${url}`);
        return { success: true, url };

    } catch (loadError) {
        console.error(`❌ Failed to load URL: ${loadError.message}`);

        // HTTPS fallback for .onion sites
        if (url.startsWith('https://') && url.includes('.onion')) {
            console.log('🔄 HTTPS failed for .onion, trying HTTP fallback...');
            const httpUrl = url.replace('https://', 'http://');

            try {
                await browserView.webContents.loadURL(httpUrl);

                // Update history
                if (browserHistory.current) {
                    browserHistory.back.push(browserHistory.current);
                }
                browserHistory.current = httpUrl;
                browserHistory.forward = [];
                sendHistoryUpdate();

                return { success: true, url: httpUrl };
            } catch (httpError) {
                console.error(`❌ HTTP fallback also failed: ${httpError.message}`);
            }
        }

        return { success: false, error: loadError.message };
    }
});

// Navigation handlers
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
            await torManager.stop();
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

// Circuit Management (keep existing)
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

// Security Management
ipcMain.handle('set-security-level', async (event, level) => {
    console.log(`🎯 Setting security level to: ${level}`);

    if (!['low', 'medium', 'high'].includes(level)) {
        return {
            success: false,
            error: `Invalid security level: ${level}`
        };
    }

    currentSecurityLevel = level;
    console.log(`🔧 Current security level updated to: ${level}`);

    try {
        const ses = browserView?.webContents?.session || session.defaultSession;

        if (ses) {
            await applySecurityLevel(level, ses);
        }

        // Send event to renderer
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('security-level-changed', level);
            console.log(`📡 Event sent: security-level-changed -> ${level}`);
        }

        return {
            success: true,
            message: `Security level set to ${level}`,
            level: level,
            timestamp: Date.now()
        };

    } catch (error) {
        console.error(`❌ Error setting security level:`, error);
        return {
            success: false,
            error: error.message,
            level: level,
            timestamp: Date.now()
        };
    }
});

ipcMain.handle('get-security-level', () => {
    console.log(`📡 Returning security level: ${currentSecurityLevel}`);
    return {
        level: currentSecurityLevel,
        timestamp: Date.now()
    };
});

// Cache Management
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

// Partition Management
ipcMain.handle('test-partition', async (event, url) => {
    try {
        const partition = cookieIsolation?.getPartitionForUrl(url) || 'persist:tor-default';
        return {
            success: true,
            url: url,
            partition: partition,
            currentPartition: cookieIsolation?.getCurrentPartition() || null
        };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('get-current-partition', async () => {
    return {
        success: true,
        partition: cookieIsolation?.getCurrentPartition() || currentPartitionName
    };
});

ipcMain.handle('clear-partition', async (event, partitionName) => {
    try {
        if (partitionName) {
            const partitionSession = session.fromPartition(partitionName);
            await partitionSession.clearStorageData();
            console.log(`🍪 Cleared partition: ${partitionName}`);
        } else if (cookieIsolation) {
            await cookieIsolation.clearAllPartitions();
        }
        return { success: true, message: 'Partition cleared' };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('list-partitions', async () => {
    return {
        success: true,
        partitions: cookieIsolation?.listPartitions() || [],
        currentPartition: cookieIsolation?.getCurrentPartition() || currentPartitionName,
        timestamp: Date.now()
    };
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
    // Initialize cookie managers
    cookieSecurity = new CookieSecurity();
    cookieIsolation = new CookieIsolation();
    console.log('🚀 Application starting...');

    // Apply security policies
    applySecurityPolicy();

    // Create windows
    createSplashWindow();
    createWindow();

    // Initialize Tor manager
    torManager = new TorManager();

    // Setup bootstrap progress listener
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

            // Configure proxy silently on startup
            if (browserView?.webContents?.session) {
                await configureTorProxy(browserView.webContents.session, true);
            }

            // Initialize circuit manager
            circuitManager = new CircuitManager(
                torManager.getControlPort(),
                '127.0.0.1'
            );

            try {
                await circuitManager.connect();
                await circuitManager.authenticate();
                console.log('✅ Circuit manager connected');
            } catch (error) {
                console.warn('⚠️ Circuit manager failed:', error.message);
            }

            // Send initial connected status
            if (mainWindow && !mainWindow.isDestroyed()) {
                setTimeout(() => {
                    mainWindow.webContents.send('tor-status-changed', 'connected');
                    console.log('📡 Sent initial "connected" status to renderer');
                }, 1000);
            }

            // Close splash and show main window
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