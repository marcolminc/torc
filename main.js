const { app, BrowserWindow, BrowserView, ipcMain } = require('electron');
const path = require('path');
const TorManager = require('./tor-manager');

let torManager;
let torConnected = false;
let mainWindow;
let browserView;

function createWindow() {
    // Create main window
    mainWindow = new BrowserWindow({
        width: 1400,
        height: 900,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        },
        icon: path.join(__dirname, 'icon.png'), // Optional
        title: 'Tor Browser'
    });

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

    ses.setProxy({
        proxyRules: torManager ? torManager.getProxyUrl() : 'socks5://127.0.0.1:9050',
        proxyBypassRules: '<-loopback>' // Don't proxy localhost
    }).then(() => {
        console.log('✓ Tor proxy configured');
        torConnected = true;
        mainWindow.webContents.send('tor-status', { connected: true });
    }).catch(err => {
        console.error('✗ Tor proxy failed:', err);
        torConnected = false;
        mainWindow.webContents.send('tor-status', { connected: false });
    });

    // Listen for navigation events
    browserView.webContents.on('did-navigate', (event, url) => {
        mainWindow.webContents.send('url-changed', url);
    });

    browserView.webContents.on('did-navigate-in-page', (event, url) => {
        mainWindow.webContents.send('url-changed', url);
    });

    // Open DevTools (for debugging - remove in production)
    // mainWindow.webContents.openDevTools();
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

// IPC Handlers for communication with renderer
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

ipcMain.handle('get-tor-status', async () => {
    return { connected: torConnected };
});

ipcMain.handle('test-tor-connection', async () => {
    try {
        return { success: true, connected: torConnected };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

// App lifecycle
app.whenReady().then(async () => {
    // Initialize and start Tor
    torManager = new TorManager();

    try {
        console.log('🧅 Initializing Tor...');
        await torManager.start();
        console.log('✅ Tor started successfully');
        torConnected = true;
    } catch (error) {
        console.error('❌ Failed to start Tor:', error);
        torConnected = false;
    }

    createWindow();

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
    // Ensure Tor is stopped before quitting
    if (torManager) {
        torManager.stop();
    }
});