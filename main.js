const { app, BrowserWindow, BrowserView, ipcMain } = require('electron');
const path = require('path');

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

    // Create BrowserView for web content
    browserView = new BrowserView({
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            // We'll add Tor proxy here in Step 2
        }
    });

    mainWindow.setBrowserView(browserView);

    // Position the browser view (leaving space for UI)
    updateBrowserViewBounds();

    // Handle window resize
    mainWindow.on('resize', updateBrowserViewBounds);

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
        // Add https if no protocol
        if (!url.startsWith('http://') && !url.startsWith('https://')) {
            if (!url.includes('.') || url.includes(' ')) {
                url = 'https://duckduckgo.com/?q=' + encodeURIComponent(url);
            } else {
                url = 'https://' + url;
            }
        }

        await browserView.webContents.loadURL(url);
        return { success: true, url };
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

// Listen for navigation
if (browserView && browserView.webContents) {
    browserView.webContents.on('did-navigate', (event, url) => {
        mainWindow.webContents.send('url-changed', url);
    });

    browserView.webContents.on('did-navigate-in-page', (event, url) => {
        mainWindow.webContents.send('url-changed', url);
    });
}

// App lifecycle
app.whenReady().then(() => {
    createWindow();

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            createWindow();
        }
    });
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit();
    }
});