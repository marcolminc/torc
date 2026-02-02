const { applySecurityPolicy } = require('./security-policy');
const { app, BrowserWindow, BrowserView, ipcMain, session } = require('electron');
const path = require('path');
const TorManager = require('./tor-manager');
const CircuitManager = require('./circuit-manager');
const CookieSecurity = require('./cookie-security');
const CookieIsolation = require('./cookie-isolation');
const { TabManager } = require('./tab-manager');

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
let tabManager = null;
// Track tab creation to prevent duplicates
let creatingTab = false;
let lastTabCreationTime = 0;
let tabCreationQueue = new Map(); // Map<requestSignature, Promise>
let lastTabRequestTime = 0;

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

    // Initialize Tab Manager
    tabManager = new TabManager(mainWindow);

    // Create initial tab
    const initialTabId = tabManager.createTab({
        url: 'https://duckduckgo.com',
        active: true
    });

    // Setup IPC handlers AFTER creating the initial tab
    setupTabIPCHandlers();

    // Setup window resize handler
    mainWindow.on('resize', () => {
        if (tabManager) {
            tabManager.handleWindowResize();
        }
    });

    // Setup DevTools shortcut
    setupDevToolsShortcut();

    console.log('✅ Window created with tab system');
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

// ==================== TAB MANAGER HELPERS ====================

// Helper functions to safely access TabManager methods
function safeGetTab(tabId) {
    if (!tabManager) {
        console.warn('TabManager not initialized');
        return null;
    }

    try {
        // Check if getTab method exists
        if (typeof tabManager.getTab === 'function') {
            return tabManager.getTab(tabId);
        }

        // If getTab doesn't exist, try to access tabs directly
        console.warn('TabManager.getTab() not found, trying alternative approach');

        // If TabManager has a tabs Map or object
        if (tabManager.tabs) {
            if (tabManager.tabs instanceof Map) {
                return tabManager.tabs.get(tabId) || null;
            } else if (typeof tabManager.tabs === 'object') {
                return tabManager.tabs[tabId] || null;
            }
        }

        return null;
    } catch (error) {
        console.error('Error getting tab:', error);
        return null;
    }
}

function safeGetAllTabs() {
    if (!tabManager) {
        console.warn('TabManager not initialized');
        return [];
    }

    try {
        // Check if getAllTabs method exists
        if (typeof tabManager.getAllTabs === 'function') {
            return tabManager.getAllTabs();
        }

        console.warn('TabManager.getAllTabs() not found, trying alternative approach');

        // Try to get tabs from available methods
        if (tabManager.tabs) {
            if (tabManager.tabs instanceof Map) {
                return Array.from(tabManager.tabs.values());
            } else if (typeof tabManager.tabs === 'object') {
                return Object.values(tabManager.tabs);
            }
        }

        return [];
    } catch (error) {
        console.error('Error getting all tabs:', error);
        return [];
    }
}
function safeGetActiveTab() {
    if (!tabManager) {
        console.warn('TabManager not initialized');
        return null;
    }

    try {
        // Check if getActiveTab method exists
        if (typeof tabManager.getActiveTab === 'function') {
            return tabManager.getActiveTab();
        }

        // If getActiveTab doesn't exist, try alternative approach
        console.warn('TabManager.getActiveTab() not found, trying alternative approach');

        // If TabManager has activeTabId and getTab method
        if (tabManager.activeTabId && typeof tabManager.getTab === 'function') {
            return tabManager.getTab(tabManager.activeTabId);
        }

        return null;
    } catch (error) {
        console.error('Error getting active tab:', error);
        return null;
    }
}

// ==================== IPC HANDLERS ====================

// Add new IPC handlers function
function setupTabIPCHandlers() {
    // Tab creation - FIXED: Use safeGetTab
    ipcMain.handle('create-tab', async (event, options) => {
        if (!tabManager) return {success: false, error: 'Tab manager not initialized'};

        // Create a signature for this request (same options = same signature)
        const requestSignature = JSON.stringify(options || {});

        // Check if this exact request is already in progress
        if (tabCreationQueue.has(requestSignature)) {
            console.log('📝 Duplicate tab request detected, returning existing promise');
            return tabCreationQueue.get(requestSignature);
        }

        // Rate limiting - prevent too many tab creations
        const now = Date.now();
        if (now - lastTabRequestTime < 300) { // 300ms cooldown
            console.warn('⏳ Tab creation rate limited');
            return {success: false, error: 'Too many tab requests'};
        }

        lastTabRequestTime = now;

        // Create a promise for this request and store it
        const tabPromise = (async () => {
            try {
                console.log('📝 Creating new tab with options:', options);

                if (typeof tabManager.createTab !== 'function') {
                    throw new Error('TabManager.createTab() method not found');
                }

                const tabId = await tabManager.createTab(options);
                console.log(`✅ Tab created with ID: ${tabId}`);

                // Wait a bit for the tab to be fully initialized
                await new Promise(resolve => setTimeout(resolve, 50));

                const tab = safeGetTab(tabId);

                if (!tab) {
                    console.warn('⚠️ Tab not found after creation, retrying...');
                    // Try one more time
                    await new Promise(resolve => setTimeout(resolve, 100));
                    const retryTab = safeGetTab(tabId);

                    if (!retryTab) {
                        throw new Error('Tab creation failed - tab not found');
                    }

                    return {
                        success: true,
                        tabId,
                        tab: retryTab
                    };
                }

                return {
                    success: true,
                    tabId,
                    tab
                };
            } catch (error) {
                console.error('❌ Error creating tab:', error);
                return {
                    success: false,
                    error: error.message
                };
            } finally {
                // Remove from queue after completion
                tabCreationQueue.delete(requestSignature);
            }
        })();

        // Store the promise in the queue
        tabCreationQueue.set(requestSignature, tabPromise);

        return tabPromise;
    });

    // Tab switching
    ipcMain.handle('switch-tab', async (event, tabId) => {
        if (!tabManager) return {success: false, error: 'Tab manager not initialized'};

        // Check if switchToTab method exists
        if (typeof tabManager.switchToTab === 'function') {
            const success = tabManager.switchToTab(tabId);
            return {success, tabId};
        } else {
            console.warn('TabManager.switchToTab() not found');
            // Try to set active tab directly
            if (tabManager.activeTabId !== undefined) {
                tabManager.activeTabId = tabId;
                return {success: true, tabId};
            }
            return {success: false, error: 'Method not available'};
        }
    });

    // Tab closing
    ipcMain.handle('close-tab', async (event, tabId) => {
        if (!tabManager) return {success: false, error: 'Tab manager not initialized'};

        if (typeof tabManager.closeTab === 'function') {
            const success = tabManager.closeTab(tabId);
            return {success, tabId};
        } else {
            console.warn('TabManager.closeTab() not found');
            return {success: false, error: 'Method not available'};
        }
    });

    // Tab duplication
    ipcMain.handle('duplicate-tab', async (event, tabId) => {
        if (!tabManager) return {success: false, error: 'Tab manager not initialized'};

        if (typeof tabManager.duplicateTab === 'function') {
            const newTabId = tabManager.duplicateTab(tabId);
            return {
                success: !!newTabId,
                originalTabId: tabId,
                newTabId
            };
        } else {
            console.warn('TabManager.duplicateTab() not found');
            return {success: false, error: 'Method not available'};
        }
    });

    // Tab pinning
    ipcMain.handle('pin-tab', async (event, tabId) => {
        if (!tabManager) return {success: false, error: 'Tab manager not initialized'};

        if (typeof tabManager.pinTab === 'function') {
            const success = tabManager.pinTab(tabId);
            return {success, tabId};
        } else {
            console.warn('TabManager.pinTab() not found');
            return {success: false, error: 'Method not available'};
        }
    });

    // tab unpin
    ipcMain.handle('unpin-tab', async (event, tabId) => {
        if (!tabManager) return {success: false, error: 'Tab manager not initialized'};

        if (typeof tabManager.unpinTab === 'function') {
            const success = tabManager.unpinTab(tabId);
            return {success, tabId};
        } else {
            console.warn('TabManager.unpinTab() not found');
            return {success: false, error: 'Method not available'};
        }
    });

    // Tab muting
    ipcMain.handle('mute-tab', async (event, tabId) => {
        if (!tabManager) return {success: false, error: 'Tab manager not initialized'};

        if (typeof tabManager.muteTab === 'function') {
            const success = tabManager.muteTab(tabId);
            return {success, tabId};
        } else {
            console.warn('TabManager.muteTab() not found');
            return {success: false, error: 'Method not available'};
        }
    });

    ipcMain.handle('unmute-tab', async (event, tabId) => {
        if (!tabManager) return {success: false, error: 'Tab manager not initialized'};

        if (typeof tabManager.unmuteTab === 'function') {
            const success = tabManager.unmuteTab(tabId);
            return {success, tabId};
        } else {
            console.warn('TabManager.unmuteTab() not found');
            return {success: false, error: 'Method not available'};
        }
    });

    // Tab reordering
    ipcMain.handle('move-tab', async (event, tabId, newPosition) => {
        if (!tabManager) return {success: false, error: 'Tab manager not initialized'};

        if (typeof tabManager.moveTab === 'function') {
            const success = tabManager.moveTab(tabId, newPosition);
            return {success, tabId, newPosition};
        } else {
            console.warn('TabManager.moveTab() not found');
            return {success: false, error: 'Method not available'};
        }
    })

    // Bulk tab operations
    ipcMain.handle('close-other-tabs', async (event, tabId) => {
        if (!tabManager) return {success: false, error: 'Tab manager not initialized'};

        if (typeof tabManager.closeOtherTabs === 'function') {
            const count = tabManager.closeOtherTabs(tabId);
            return {success: true, count};
        } else {
            console.warn('TabManager.closeOtherTabs() not found');
            return {success: false, error: 'Method not available'};
        }
    });

    ipcMain.handle('close-tabs-to-right', async (event, tabId) => {
        if (!tabManager) return {success: false, error: 'Tab manager not initialized'};

        if (typeof tabManager.closeTabsToTheRight === 'function') {
            const count = tabManager.closeTabsToTheRight(tabId);
            return {success: true, count};
        } else {
            console.warn('TabManager.closeTabsToTheRight() not found');
            return {success: false, error: 'Method not available'};
        }
    });

    ipcMain.handle('close-all-tabs', async (event) => {
        if (!tabManager) return {success: false, error: 'Tab manager not initialized'};

        if (typeof tabManager.closeAllTabs === 'function') {
            const count = tabManager.closeAllTabs();
            return {success: true, count};
        } else {
            console.warn('TabManager.closeAllTabs() not found');
            return {success: false, error: 'Method not available'};
        }
    });

    // Tab restoration
    ipcMain.handle('restore-tab', async (event, index = 0) => {
        if (!tabManager) return {success: false, error: 'Tab manager not initialized'};

        if (typeof tabManager.restoreTab === 'function') {
            const tabId = tabManager.restoreTab(index);
            return {
                success: !!tabId,
                tabId,
                tab: tabId ? safeGetTab(tabId) : null
            };
        } else {
            console.warn('TabManager.restoreTab() not found');
            return {success: false, error: 'Method not available'};
        }
    });

    ipcMain.handle('get-restorable-tabs', async () => {
        if (!tabManager) return {success: false, error: 'Tab manager not initialized'};

        if (typeof tabManager.getRestorableTabs === 'function') {
            const tabs = tabManager.getRestorableTabs();
            return {success: true, tabs};
        } else {
            console.warn('TabManager.getRestorableTabs() not found');
            return {success: false, error: 'Method not available'};
        }
    });

    // Tab queries - UPDATED WITH SAFE METHODS
    ipcMain.handle('get-all-tabs', async () => {
        if (!tabManager) return {success: false, error: 'Tab manager not initialized'};

        const tabs = safeGetAllTabs();
        const activeTab = safeGetActiveTab();
        return {
            success: true,
            tabs,
            activeTabId: tabManager.activeTabId || null,
            activeTab
        };
    });

    ipcMain.handle('get-tab', async (event, tabId) => {
        if (!tabManager) return {success: false, error: 'Tab manager not initialized'};

        const tab = safeGetTab(tabId);
        return {success: !!tab, tab};
    });

    ipcMain.handle('get-active-tab', async () => {
        if (!tabManager) return {success: false, error: 'Tab manager not initialized'};

        const tab = safeGetActiveTab();
        return {success: !!tab, tab};
    });

    // Tab navigation
    ipcMain.handle('load-url-in-tab', async (event, tabId, url) => {
        if (!tabManager) return {success: false, error: 'Tab manager not initialized'};

        const tab = tabManager.getTab(tabId)
        if (!tab) return { success: false, error: 'Tab not found' };

        const isOnion = url.includes('.onion')

        // Check if Tor is ready for .onion sites
        if (isOnion && (!torManager || !torManager.isReady())) {
            return {
                success: false,
                error: 'Tor not connected',
                isOnionSite: true,
                tabId
            };
        }
        // MANDATORY: Apply proxy to the tab's session
        try {
            const ses = tab.browserView.webContents.session;
            const proxyUrl = torManager.getProxyUrl(); // e.g., socks5://127.0.0.1:9050

            await ses.setProxy({
                proxyRules: proxyUrl,
                proxyBypassRules: '<-loopback>'
            });

            // Mark as configured so the check passes
            tab.proxyConfigured = true;
            console.log(`🌐 Proxy successfully applied to tab ${tabId}`);
        } catch (err) {
            console.error(`❌ Failed to apply proxy to tab ${tabId}:`, err);
        }
        await tab.browserView.webContents.loadURL(url);
        return { success: true };
    });

    ipcMain.handle('reload-tab', async (event, tabId, bypassCache = false) => {
        if (!tabManager) return {success: false, error: 'Tab manager not initialized'};

        if (typeof tabManager.reloadTab === 'function') {
            const success = tabManager.reloadTab(tabId, bypassCache);
            return {success, tabId};
        } else {
            console.warn('TabManager.reloadTab() not found');
            return {success: false, error: 'Method not available'};
        }
    });

    ipcMain.handle('go-back-in-tab', async (event, tabId) => {
        if (!tabManager) return {success: false, error: 'Tab manager not initialized'};

        if (typeof tabManager.goBackInTab === 'function') {
            const success = tabManager.goBackInTab(tabId);
            return {success, tabId};
        } else {
            console.warn('TabManager.goBackInTab() not found');
            return {success: false, error: 'Method not available'};
        }
    });

    ipcMain.handle('go-forward-in-tab', async (event, tabId) => {
        if (!tabManager) return {success: false, error: 'Tab manager not initialized'};

        if (typeof tabManager.goForwardInTab === 'function') {
            const success = tabManager.goForwardInTab(tabId);
            return {success, tabId};
        } else {
            console.warn('TabManager.goForwardInTab() not found');
            return {success: false, error: 'Method not available'};
        }
    });

    ipcMain.handle('stop-tab-loading', async (event, tabId) => {
        if (!tabManager) return {success: false, error: 'Tab manager not initialized'};

        if (typeof tabManager.stopTabLoading === 'function') {
            const success = tabManager.stopTabLoading(tabId);
            return {success, tabId};
        } else {
            console.warn('TabManager.stopTabLoading() not found');
            return {success: false, error: 'Method not available'};
        }
    });

    // Browser Navigation - UPDATED WITH SAFE METHODS
    ipcMain.handle('load-url', async (event, url) => {
        if (!tabManager) {
            return {success: false, error: 'Tab manager not initialized'};
        }

        const activeTab = safeGetActiveTab();
        if (!activeTab) {
            return {success: false, error: 'No active tab'};
        }

        if (typeof tabManager.loadUrlInTab === 'function') {
            const success = tabManager.loadUrlInTab(activeTab.id, url);
            return {
                success,
                tabId: activeTab.id,
                url: success ? url : null
            };
        } else {
            console.warn('TabManager.loadUrlInTab() not found');
            return {success: false, error: 'Method not available'};
        }
    });

    // Navigation handlers - UPDATED WITH SAFE METHODS
    ipcMain.handle('go-back', async () => {
        if (!tabManager) return;

        const activeTab = safeGetActiveTab();
        if (activeTab && typeof tabManager.goBackInTab === 'function') {
            tabManager.goBackInTab(activeTab.id);
        }
    });

    ipcMain.handle('go-forward', async () => {
        if (!tabManager) return;

        const activeTab = safeGetActiveTab();
        if (activeTab && typeof tabManager.goForwardInTab === 'function') {
            tabManager.goForwardInTab(activeTab.id);
        }
    });

    ipcMain.handle('reload', async () => {
        if (!tabManager) return;

        const activeTab = safeGetActiveTab();
        if (activeTab && typeof tabManager.reloadTab === 'function') {
            tabManager.reloadTab(activeTab.id);
        }
    });

    ipcMain.handle('get-url', async () => {
        if (!tabManager) return '';

        const activeTab = safeGetActiveTab();
        return activeTab ? activeTab.url : '';
    });

    ipcMain.handle('get-history-state', async () => {
        if (!tabManager) return {canGoBack: false, canGoForward: false, currentUrl: ''};

        const activeTab = safeGetActiveTab();
        return {
            canGoBack: activeTab ? activeTab.canGoBack : false,
            canGoForward: activeTab ? activeTab.canGoForward : false,
            currentUrl: activeTab ? activeTab.url : ''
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
}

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
    if (tabManager) {
        tabManager.destroy();
    }
    if (circuitManager) {
        circuitManager.disconnect();
    }

    if (torManager) {
        torManager.stop();
    }
});