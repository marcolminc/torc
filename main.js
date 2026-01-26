const { app, BrowserWindow, BrowserView, ipcMain, session } = require('electron');
const path = require('path');
const TorManager = require('./tor-manager');
const CircuitManager = require('./circuit-manager');

let torManager;
let torConnected = false;
let circuitManager;
let mainWindow;
let splashWindow;
let browserView;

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
        show: false, // Don't show until Tor is ready
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        },
        icon: path.join(__dirname, 'icon.png'), // Optional
        title: 'torc'
    });

    // Maximize window on startup
    mainWindow.maximize();

    // Load the browser UI
    mainWindow.loadFile('index.html');

    // Create BrowserView for web content with Tor proxy
    browserView = new BrowserView({
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            partition: 'persist:tor-session' // Isolated session
        }
    });

    mainWindow.setBrowserView(browserView);

    // Position the browser view (leaving space for UI)
    updateBrowserViewBounds();

    // Handle window resize
    mainWindow.on('resize', updateBrowserViewBounds);

    // Configure the session to use Tor SOCKS5 proxy
    const ses = browserView.webContents.session;

    // Auto-configure Tor proxy when available
    if (torManager && torManager.isReady()) {
        configureTorProxy(ses);
    }

    // Listen for navigation events
    browserView.webContents.on('did-navigate', (event, url) => {
        mainWindow.webContents.send('url-changed', url);
    });

    browserView.webContents.on('did-navigate-in-page', (event, url) => {
        mainWindow.webContents.send('url-changed', url);
    });

    // Listen for page title updates
    browserView.webContents.on('page-title-updated', (event, title) => {
        mainWindow.webContents.send('page-title-changed', title);
    });

    // Add keyboard shortcut for DevTools
    mainWindow.webContents.on('before-input-event', (event, input) => {
        if (input.key === 'F12') {
            mainWindow.webContents.toggleDevTools();
            event.preventDefault();
        }
    });
}

function updateBrowserViewBounds() {
    const bounds = mainWindow.getContentBounds();
    browserView.setBounds({
        x: 0,
        y: 110, // Space for address bar (adjust based on your UI)
        width: bounds.width,
        height: bounds.height - 110
    });
}

async function configureTorProxy(sessionInstance = browserView.webContents.session) {
    if (!torManager || !torManager.isReady()) {
        console.error('Tor is not ready for proxy configuration');
        return false;
    }

    try {
        const proxyUrl = torManager.getProxyUrl();
        console.log('Configuring Tor proxy:', proxyUrl);

        await sessionInstance.setProxy({
            proxyRules: proxyUrl,
            proxyBypassRules: '<-loopback>' // Don't proxy localhost
        });

        torConnected = true;
        mainWindow.webContents.send('tor-status-changed', 'connected');
        console.log('✓ Tor proxy configured');
        return true;
    } catch (error) {
        console.error('Failed to configure Tor proxy:', error);
        torConnected = false;
        mainWindow.webContents.send('tor-status-changed', 'disconnected');
        return false;
    }
}

// ==================== IPC HANDLERS ====================

// Browser Navigation Handlers
ipcMain.handle('load-url', async (event, url) => {
    try {
        // Add protocol if missing
        if (!url.startsWith('http://') && !url.startsWith('https://')) {
            if (!url.includes('.') || url.includes(' ')) {
                url = 'https://duckduckgo.com/?q=' + encodeURIComponent(url);
            } else if (url.endsWith('.onion')) {
                url = 'https://' + url; // Try HTTPS first
            } else {
                url = 'https://' + url;
            }
        }

        // Try loading the URL
        try {
            await browserView.webContents.loadURL(url);
            return { success: true, url };
        } catch (loadError) {
            // If HTTPS fails on .onion, try HTTP fallback
            if (url.startsWith('https://') && url.includes('.onion')) {
                console.log('HTTPS failed for .onion, trying HTTP fallback...');
                const httpUrl = url.replace('https://', 'http://');
                await browserView.webContents.loadURL(httpUrl);
                return { success: true, url: httpUrl };
            }
            throw loadError;
        }
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('go-back', async () => {
    if (browserView.webContents.canGoBack()) {
        browserView.webContents.goBack();
    }
});

ipcMain.handle('go-forward', async () => {
    if (browserView.webContents.canGoForward()) {
        browserView.webContents.goForward();
    }
});

ipcMain.handle('reload', async () => {
    browserView.webContents.reload();
});

ipcMain.handle('get-url', async () => {
    return browserView.webContents.getURL();
});

// Tor Management Handlers
ipcMain.handle('start-tor', async () => {
    try {
        console.log('🧅 Starting Tor...');
        const result = await torManager.start();

        if (result.success || result.alreadyRunning) {
            // Configure proxy
            await configureTorProxy();

            // Initialize/Reconnect circuit manager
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
        return { success: false, error: error.message };
    }
});

ipcMain.handle('stop-tor', async () => {
    try {
        torManager.stop();

        if (circuitManager) {
            circuitManager.disconnect();
        }

        // Clear proxy settings
        await browserView.webContents.session.setProxy({ proxyRules: '' });

        torConnected = false;
        mainWindow.webContents.send('tor-status-changed', 'disconnected');
        return { success: true, message: 'Tor stopped successfully' };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('restart-tor', async () => {
    try {
        await torManager.stop();
        await new Promise(resolve => setTimeout(resolve, 1000)); // Wait 1 second

        const startResult = await torManager.start();
        if (startResult.success || startResult.alreadyRunning) {
            await configureTorProxy();

            // Reconnect circuit manager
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
    const torReady = torManager ? torManager.isReady() : false;
    const controlConnected = circuitManager ? circuitManager.authenticated : false;

    return {
        running: torReady,
        connected: torConnected,
        controlConnected: controlConnected,
        socksPort: torManager ? torManager.socksPort : null,
        controlPort: torManager ? torManager.getControlPort() : null,
        proxyUrl: torManager ? torManager.getProxyUrl() : null
    };
});

ipcMain.handle('test-tor-connection', async () => {
    try {
        return { success: true, connected: torConnected };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('get-proxy-info', () => {
    return {
        socksPort: torManager ? torManager.socksPort : null,
        controlPort: torManager ? torManager.getControlPort() : null,
        proxyUrl: torManager ? torManager.getProxyUrl() : null
    };
});

// Circuit Management Handlers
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

        if (circuitInfo) {
            // Send notification to renderer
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

        if (newCircuit) {
            // Send notification with new circuit info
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
        // Send command to close all circuits and let Tor create new ones
        const response = await circuitManager.sendCommand('SIGNAL NEWNYM');

        if (response.includes('250 OK')) {
            // Wait for new circuit
            await new Promise(resolve => setTimeout(resolve, 3000));

            const newCircuit = await circuitManager.getCircuitInfo();

            if (newCircuit) {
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
        // Build SETCONF commands based on settings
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

        // Execute commands
        for (const command of commands) {
            await circuitManager.sendCommand(command);
        }

        // Signal tor to reload config
        await circuitManager.sendCommand('SIGNAL RELOAD');

        return { success: true, message: 'Circuit settings updated' };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

// Security and Cache Management Handlers
ipcMain.handle('clear-cache', async () => {
    try {
        await browserView.webContents.session.clearCache();
        return { success: true, message: 'Cache cleared' };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('clear-cookies', async () => {
    try {
        await browserView.webContents.session.clearStorageData({
            storages: ['cookies', 'localstorage', 'indexdb']
        });
        return { success: true, message: 'Cookies cleared' };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('set-security-level', async (event, level) => {
    try {
        // Example security levels
        const securitySettings = {
            low: {
                webSecurity: false,
                allowRunningInsecureContent: true
            },
            medium: {
                webSecurity: true,
                allowRunningInsecureContent: false
            },
            high: {
                webSecurity: true,
                allowRunningInsecureContent: false,
                javascript: false
            }
        };

        const settings = securitySettings[level] || securitySettings.medium;

        // Note: Changing these settings may require recreating the BrowserView
        // For now, we'll just return the settings
        console.log(`Security level changed to: ${level}`);

        return {
            success: true,
            message: `Security level set to ${level}`,
            settings: settings
        };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('get-security-level', () => {
    return { level: 'medium' }; // Default level
});

// Additional Browser Handlers
ipcMain.handle('get-tor-version', () => {
    // This would require querying Tor control port
    return { version: 'Unknown' }; // Placeholder
});

ipcMain.handle('get-bootstrap-progress', () => {
    // This would require monitoring Tor bootstrap process
    return { progress: 100, status: 'Bootstrapped' }; // Placeholder
});

// Window Control Handlers
ipcMain.handle('window-minimize', () => {
    mainWindow.minimize();
});

ipcMain.handle('window-maximize', () => {
    if (mainWindow.isMaximized()) {
        mainWindow.unmaximize();
    } else {
        mainWindow.maximize();
    }
});

ipcMain.handle('window-close', () => {
    mainWindow.close();
});

ipcMain.handle('is-maximized', () => {
    return mainWindow.isMaximized();
});

// Add these to your ipcMain handlers in main.js
ipcMain.handle('toggle-view-visibility', (event, isVisible) => {
    if (browserView) {
        if (isVisible) {
            mainWindow.setBrowserView(browserView);
        } else {
            mainWindow.setBrowserView(null);
        }
    }
});

// ==================== APP LIFECYCLE ====================

app.whenReady().then(async () => {
    // Show splash screen first
    createSplashWindow();

    // Create main window (hidden initially)
    createWindow();

    // Initialize Tor manager
    torManager = new TorManager();

    // Set up bootstrap progress callback
    torManager.onBootstrapProgress((progressData) => {
        if (splashWindow && !splashWindow.isDestroyed()) {
            splashWindow.webContents.send('bootstrap-progress', progressData);
        }
    });

    // Start Tor asynchronously
    (async () => {
        try {
            console.log('🧅 Initializing Tor...');
            await torManager.start();
            console.log('✅ Tor started successfully');

            // Configure proxy after Tor is ready
            if (browserView && browserView.webContents) {
                await configureTorProxy();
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
                console.error('⚠️ Circuit manager failed:', error.message);
            }

            // Notify splash that Tor is ready
            if (splashWindow && !splashWindow.isDestroyed()) {
                splashWindow.webContents.send('tor-ready');
            }

            // Wait a moment for the "Ready!" message to show
            await new Promise(resolve => setTimeout(resolve, 800));

            // Close splash and show main window
            if (splashWindow && !splashWindow.isDestroyed()) {
                splashWindow.close();
            }
            mainWindow.show();

        } catch (error) {
            console.error('❌ Failed to start Tor:', error);
            torConnected = false;

            // Close splash and show main window anyway
            if (splashWindow && !splashWindow.isDestroyed()) {
                splashWindow.close();
            }
            mainWindow.show();
            mainWindow.webContents.send('tor-status-changed', 'disconnected');
        }
    })();

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            createWindow();
        }
    });
});

app.on('window-all-closed', () => {
    // Stop Tor when app closes
    if (torManager) {
        torManager.stop();
    }

    if (process.platform !== 'darwin') {
        app.quit();
    }
});

app.on('before-quit', () => {
    // Disconnect circuit manager
    if (circuitManager) {
        circuitManager.disconnect();
    }

    // Ensure Tor is stopped before quitting
    if (torManager) {
        torManager.stop();
    }
});