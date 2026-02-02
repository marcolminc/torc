const { BrowserView } = require('electron');
const { v4: uuidv4 } = require('uuid');
const path = require('path')
const { torManager } = require('./tor-manager')

class TabManager {
    constructor(mainWindow) {
        this.mainWindow = mainWindow;
        this.tabs = new Map();
        this.activeTabId = null;
        this.closedTabs = [];
        this.maxClosedTabs = 10; // Number of recently closed tabs to remember

        // creation tracking
        this.isCreatingTab = false;
        this.lastTabCreationTime = 0;
        this.pendingTabCreations = new Set();

        console.log('📁 TabManager initialized');
    }

    async createTab(options = {}) {
        const now = Date.now()
        if (this.isCreatingTab || (now - this.lastTabCreationTime < 200)) {
            console.warn('⏳ Tab creation throttled in TabManager');
            // Return existing active tab ID if available
            return this.activeTabId || null;
        }

        // Check if we're trying to create a duplicate of current tab
        const activeTab = this.getTab(this.activeTabId);
        if (activeTab &&
            activeTab.url === (options.url || 'https://duckduckgo.com') &&
            options.active !== false) {
            console.log('📝 Requested tab is same as active tab, returning active tab');
            return this.activeTabId;
        }

        this.isCreatingTab = true;
        this.lastTabCreationTime = now;

        try {
            const tabId = uuidv4();
            const tabData = {
                id: tabId,
                url: options.url || 'https://duckduckgo.com',
                title: options.title || 'New Tab',
                favicon: options.favicon || null,
                loading: false,
                muted: false,
                audioPlaying: false,
                pinned: false,
                canGoBack: false,
                canGoForward: false,
                browserView: null,
                partition: options.partition || `persist:tab-${tabId}`,
                session: null,
                createdAt: Date.now()
            };

            // Check if we already have this tab (shouldn't happen with UUID, but just in case)
            if (this.tabs.has(tabId)) {
                console.warn(`⚠️ Tab ${tabId} already exists (unlikely with UUID)`);
                return tabId;
            }

            // If this is the first tab, make it active
            if (this.tabs.size === 0 || options.active) {
                this.activeTabId = tabId;
            }

            this.tabs.set(tabId, tabData);

            console.log(`➕ Created tab ${tabId}: ${tabData.url}`);

            // Send event to renderer
            if (this.mainWindow && !this.mainWindow.isDestroyed()) {
                this.mainWindow.webContents.send('tab-created', tabData);
            }

            // If this tab should be active, switch to it
            if (options.active) {
                this.switchToTab(tabId);
            }

            // Force proxy immediately if Tor is ready
            if (torManager && torManager.isReady()) {
                await view.webContents.session.setProxy({
                    proxyRules: torManager.getProxyUrl(),
                    proxyBypassRules: '<-loopback>'
                });
            }

            return tabId;
        } finally {
            // Reset creation flag after a short delay
            setTimeout(() => {
                this.isCreatingTab = false;
            }, 100);
        }
    }

    switchToTab(tabId) {
        if (!this.tabs.has(tabId)) {
            console.error(`❌ Tab ${tabId} not found`);
            return false;
        }

        const previousActive = this.activeTabId;
        this.activeTabId = tabId;

        // Remove current BrowserView
        this.mainWindow.removeBrowserView();

        const tab = this.tabs.get(tabId);

        // Create or reuse BrowserView
        if (!tab.browserView || tab.browserView.webContents.isDestroyed()) {
            tab.browserView = this.createBrowserViewForTab(tab);
        }

        // Set the BrowserView
        this.mainWindow.setBrowserView(tab.browserView);
        this.updateBrowserViewBounds(tab.browserView);

        // Ensure Tor proxy is configured for this tab
        this.configureTorProxyForTab(tabId).then(success => {
            if (!success) {
                console.warn(`⚠️ Tor proxy may not be configured for active tab ${tabId}`);
            }
        });

        // Send event to renderer
        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
            this.mainWindow.webContents.send('tab-switched', {
                previousTabId: previousActive,
                activeTabId: tabId,
                tab: tab
            });
        }

        console.log(`↔️ Switched to tab ${tabId}`);
        return true;
    }

    createBrowserViewForTab(tab) {
        console.log(`🔧 Creating BrowserView for tab ${tab.id} with partition: ${tab.partition}`);

        const browserView = new BrowserView({
            webPreferences: {
                contextIsolation: true,
                nodeIntegration: false,
                partition: tab.partition,
                preload: require('path').join(__dirname, 'fingerprint-protection.js'),
                webSecurity: true,
                allowRunningInsecureContent: false,
                images: true,
                webgl: false,
                plugins: false
            }
        });

        // IMPORTANT: Set up Tor proxy for this tab's session
        this.configureTorProxyForTab(tab.id).then(success => {
            if (success) {
                console.log(`✅ Tor proxy configured for tab ${tab.id}`);
            } else {
                console.warn(`⚠️ Could not configure Tor proxy for tab ${tab.id}`);
            }
        });

        // Set up navigation listeners
        this.setupBrowserViewListeners(browserView, tab.id);

        // Load initial URL
        if (tab.url && tab.url !== 'about:blank') {
            let loadUrl = tab.url;

            // Ensure URL has proper protocol
            if (!loadUrl.startsWith('http://') && !loadUrl.startsWith('https://')) {
                loadUrl = 'https://' + loadUrl;
            }

            browserView.webContents.loadURL(loadUrl).catch(err => {
                console.error(`❌ Failed to load ${loadUrl}:`, err);

                // If failed, try loading DuckDuckGo with search
                const searchQuery = encodeURIComponent(tab.url);
                const searchUrl = `https://duckduckgo.com/?q=${searchQuery}`;
                console.log(`🔄 Falling back to search: ${searchUrl}`);

                browserView.webContents.loadURL(searchUrl).catch(fallbackErr => {
                    console.error(`❌ Failed to load fallback:`, fallbackErr);
                });
            });
        }

        return browserView;
    }

    // Add this method to configure Tor proxy for a specific tab
    async configureTorProxyForTab(tabId) {
        const tab = this.getTab(tabId);
        if (!tab || !tab.browserView) {
            console.warn(`⚠️ Cannot configure proxy for tab ${tabId}: tab not found`);
            return false;
        }

        try {
            const session = tab.browserView.webContents.session;

            // Check if Tor is available
            if (!torManager || !torManager.isReady()) {
                console.warn(`⚠️ Tor not available for tab ${tabId}`);
                return false;
            }

            const proxyUrl = torManager.getProxyUrl();
            console.log(`🔧 Setting Tor proxy for tab ${tabId}: ${proxyUrl}`);

            await session.setProxy({
                proxyRules: proxyUrl,
                proxyBypassRules: '<-loopback>'
            });

            // Verify proxy is set
            const currentProxy = await session.resolveProxy('https://check.torproject.org');
            console.log(`📊 Tab ${tabId} proxy settings: ${currentProxy}`);

            return true;
        } catch (error) {
            console.error(`❌ Failed to configure proxy for tab ${tabId}:`, error);
            return false;
        }
    }

    setupBrowserViewListeners(browserView, tabId) {
        const webContents = browserView.webContents;
        const tab = this.tabs.get(tabId);
        if (!tab) return;

        // Navigation events
        webContents.on('did-start-loading', () => {
            tab.loading = true;
            this.updateTab(tabId, { loading: true });
        });

        webContents.on('did-stop-loading', () => {
            tab.loading = false;
            this.updateTab(tabId, { loading: false });
        });

        webContents.on('did-navigate', (event, url) => {
            tab.url = url;
            tab.canGoBack = webContents.canGoBack();
            tab.canGoForward = webContents.canGoForward();
            this.updateTab(tabId, {
                url: url,
                canGoBack: webContents.canGoBack(),
                canGoForward: webContents.canGoForward()
            });
        });

        webContents.on('did-navigate-in-page', (event, url) => {
            tab.url = url;
            tab.canGoBack = webContents.canGoBack();
            tab.canGoForward = webContents.canGoForward();
            this.updateTab(tabId, {
                url: url,
                canGoBack: webContents.canGoBack(),
                canGoForward: webContents.canGoForward()
            });
        });

        webContents.on('page-title-updated', (event, title) => {
            tab.title = title;
            this.updateTab(tabId, { title: title });
        });

        webContents.on('page-favicon-updated', (event, favicons) => {
            if (favicons.length > 0) {
                tab.favicon = favicons[0];
                this.updateTab(tabId, { favicon: favicons[0] });
            }
        });

        // Audio events
        webContents.on('audio-state-changed', (event, playing, muted) => {
            tab.audioPlaying = playing;
            tab.muted = muted;
            this.updateTab(tabId, {
                audioPlaying: playing,
                muted: muted
            });
        });

        // Error handling
        webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
            console.error(`❌ Tab ${tabId} failed to load ${validatedURL}: ${errorDescription}`);
        });
    }

    updateTab(tabId, updates) {
        const tab = this.tabs.get(tabId);
        if (!tab) return false;

        Object.assign(tab, updates);

        // Send update to renderer
        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
            this.mainWindow.webContents.send('tab-updated', {
                id: tabId,
                ...updates
            });
        }

        return true;
    }

    closeTab(tabId) {
        console.log(`🔍 Attempting to close tab ${tabId}`);

        const close_tab = this.tabs.get(tabId)

        if (!close_tab) {
            console.error(`❌ Tab ${tabId} not found in tabs map`);
            console.log(`Available tabs: ${Array.from(this.tabs.keys()).join(', ')}`);
            return false;
        }
        console.log(`🗑️ Closing tab: ${tabId} - ${close_tab.title}`);

        // Destroy BrowserView
        if (close_tab.browserView && !close_tab.browserView.webContents.isDestroyed()) {
            console.log(`💥 Destroying BrowserView for tab ${tabId}`);
            close_tab.browserView.webContents.destroy();
        }

        // Remove from active tabs first
        this.tabs.delete(tabId);
        console.log(`✅ Removed tab ${tabId} from tabs map`);

        // Store in recently closed (without BrowserView)
        const closedTab = { ...close_tab };
        delete closedTab.browserView;
        this.closedTabs.unshift(closedTab);

        // Keep only recent tabs
        if (this.closedTabs.length > this.maxClosedTabs) {
            this.closedTabs.pop();
        }

        // Find new active tab if needed
        let newActiveTabId = null;
        if (this.activeTabId === tabId) {
            const remainingTabs = Array.from(this.tabs.keys());
            console.log(`Remaining tabs after close: ${remainingTabs.join(', ')}`);

            if (remainingTabs.length > 0) {
                newActiveTabId = remainingTabs[0];
                console.log(`🔀 Switching to tab ${newActiveTabId}`);
                this.switchToTab(newActiveTabId);
            } else {
                this.activeTabId = null;
                this.mainWindow.removeBrowserView();
                console.log('🪟 No remaining tabs, removed BrowserView');
            }
        }

        // Send event to renderer
        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
            console.log(`📡 Sending tab-closed event for ${tabId}, new active: ${newActiveTabId}`);
            this.mainWindow.webContents.send('tab-closed', {
                tabId: tabId,
                newActiveTabId: newActiveTabId
            });
        }

        console.log(`✅ Successfully closed tab ${tabId}`);
        return true;
    }

    updateBrowserViewBounds(browserView) {
        if (!this.mainWindow || !browserView) return;

        const bounds = this.mainWindow.getContentBounds();
        browserView.setBounds({
            x: 0,
            y: 110, // Below header and nav bar
            width: bounds.width,
            height: bounds.height - 110
        });
    }

    handleWindowResize() {
        // Update bounds for all BrowserViews
        this.tabs.forEach(tab => {
            if (tab.browserView) {
                this.updateBrowserViewBounds(tab.browserView);
            }
        });
    }

    getTab(tabId) {
        return this.tabs.get(tabId);
    }

    destroy() {
        // Clean up all BrowserViews
        this.tabs.forEach(tab => {
            if (tab.browserView && !tab.browserView.webContents.isDestroyed()) {
                tab.browserView.webContents.destroy();
            }
        });
        this.tabs.clear();
        this.closedTabs = [];
        console.log('🧹 TabManager destroyed');
    }

    getAllTabs() {
        // Return array of all tab objects
        return Array.from(this.tabs.values());
    }

    getActiveTab() {
        // Return the active tab object
        return this.getTab(this.activeTabId);
    }

    // Add these to your TabManager class:

    // tab-manager.js - Update loadUrlInTab method:

    loadUrlInTab(tabId, url) {
        const tab = this.getTab(tabId);
        if (tab && tab.browserView) {
            // Check if this is a .onion site
            const isOnionSite = url.includes('.onion');

            // For .onion sites, ensure we use http:// not https://
            let normalizedUrl = url;
            if (isOnionSite) {
                // IMPORTANT: .onion sites ONLY work with http:// (not https://)
                normalizedUrl = url.replace('https://', 'http://');
                if (!normalizedUrl.startsWith('http://')) {
                    normalizedUrl = 'http://' + normalizedUrl;
                }

                console.log(`🧅 Loading .onion site in tab ${tabId}: ${normalizedUrl}`);

                // Ensure Tor proxy is configured before loading
                this.ensureTorProxyConfigured(tabId).then(isConfigured => {
                    if (!isConfigured) {
                        console.error(`❌ Cannot load .onion site: Tor proxy not configured for tab ${tabId}`);

                        // Send error to renderer
                        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
                            this.mainWindow.webContents.send('tab-error', {
                                tabId: tabId,
                                error: 'Tor proxy not configured',
                                url: normalizedUrl,
                                isOnionSite: true
                            });
                        }
                        return;
                    }

                    // Now load the URL
                    tab.browserView.webContents.loadURL(normalizedUrl).catch(err => {
                        console.error(`❌ Failed to load .onion site ${normalizedUrl}:`, err);
                        this.handleOnionLoadError(tabId, normalizedUrl, err);
                    });
                });

                return true;
            } else {
                // For regular sites
                if (!url.startsWith('http://') && !url.startsWith('https://')) {
                    normalizedUrl = 'https://' + url;
                }

                console.log(`🌐 Loading URL in tab ${tabId}: ${normalizedUrl}`);
                tab.browserView.webContents.loadURL(normalizedUrl).catch(err => {
                    console.error(`❌ Failed to load ${normalizedUrl}:`, err);
                });

                return true;
            }
        }
        return false;
    }

// Add ensureTorProxyConfigured method
    async ensureTorProxyConfigured(tabId) {
        const tab = this.getTab(tabId);
        if (!tab || !tab.browserView) {
            return false;
        }

        try {
            // Check current proxy configuration
            const session = tab.browserView.webContents.session;
            const currentProxy = await session.resolveProxy('http://example.com');

            if (!currentProxy.includes('SOCKS5') && !currentProxy.includes('PROXY')) {
                // Proxy not configured, configure it
                console.log(`🔧 Proxy not configured for tab ${tabId}, configuring now...`);
                return await this.configureTorProxyForTab(tabId);
            }

            return true;
        } catch (error) {
            console.error(`❌ Error checking proxy for tab ${tabId}:`, error);
            return false;
        }
    }

    goBackInTab(tabId) {
        const tab = this.getTab(tabId);
        if (tab && tab.view && tab.view.webContents.canGoBack()) {
            tab.view.webContents.goBack();
            return true;
        }
        return false;
    }

    goForwardInTab(tabId) {
        const tab = this.getTab(tabId);
        if (tab && tab.view && tab.view.webContents.canGoForward()) {
            tab.view.webContents.goForward();
            return true;
        }
        return false;
    }

    reloadTab(tabId, bypassCache = false) {
        const tab = this.getTab(tabId);
        if (tab && tab.view) {
            if (bypassCache) {
                tab.view.webContents.reloadIgnoringCache();
            } else {
                tab.view.webContents.reload();
            }
            return true;
        }
        return false;
    }

    duplicateTab(tabId) {
        const originalTab = this.getTab(tabId);
        if (!originalTab) return null;

        return this.createTab({
            url: originalTab.url,
            title: originalTab.title,
            favicon: originalTab.favicon,
            active: true
        });
    }

    pinTab(tabId) {
        const tab = this.getTab(tabId);
        if (tab) {
            tab.pinned = true;
            this.updateTab(tabId, { pinned: true });
            return true;
        }
        return false;
    }

    unpinTab(tabId) {
        const tab = this.getTab(tabId);
        if (tab) {
            tab.pinned = false;
            this.updateTab(tabId, { pinned: false });
            return true;
        }
        return false;
    }

    muteTab(tabId) {
        const tab = this.getTab(tabId);
        if (tab && tab.browserView) {
            tab.muted = true;
            tab.browserView.webContents.setAudioMuted(true);
            this.updateTab(tabId, { muted: true });
            return true;
        }
        return false;
    }

    unmuteTab(tabId) {
        const tab = this.getTab(tabId);
        if (tab && tab.browserView) {
            tab.muted = false;
            tab.browserView.webContents.setAudioMuted(false);
            this.updateTab(tabId, { muted: false });
            return true;
        }
        return false;
    }

    closeOtherTabs(keepTabId) {
        let closedCount = 0;

        for (const [tabId, tab] of this.tabs) {
            if (tabId !== keepTabId) {
                if (this.closeTab(tabId)) {
                    closedCount++;
                }
            }
        }

        return closedCount;
    }

    closeTabsToTheRight(tabId) {
        const tabIds = Array.from(this.tabs.keys());
        const index = tabIds.indexOf(tabId);
        let closedCount = 0;

        if (index !== -1) {
            for (let i = index + 1; i < tabIds.length; i++) {
                if (this.closeTab(tabIds[i])) {
                    closedCount++;
                }
            }
        }

        return closedCount;
    }

    stopTabLoading(tabId) {
        const tab = this.getTab(tabId);
        if (tab && tab.browserView) {
            tab.browserView.webContents.stop();
            this.updateTab(tabId, { loading: false });
            return true;
        }
        return false;
    }
}

module.exports = { TabManager };