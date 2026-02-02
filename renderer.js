/**
 * Tor Browser - Renderer Process
 * Main UI controller for the Tor Browser application with tab support
 */

// ==================== MODULE PATTERN & STATE MANAGEMENT ====================

const TorBrowser = (() => {
    // Application state
    const state = {
        torRunning: false,
        currentCircuit: null,
        currentSecurityLevel: 'medium',
        circuitRefreshInterval: null,
        dashboardOpen: false,
        electronAPI: null,
        isChangingSecurityLevel: false,
        // Tab management
        tabs: new Map(),
        activeTabId: null,
        // Track previous state to detect changes
        previousState: {
            torRunning: false,
            currentCircuit: null,
            currentSecurityLevel: 'medium'
        }
    };

    // DOM Elements cache
    const elements = {
        urlBar: null,
        backBtn: null,
        forwardBtn: null,
        reloadBtn: null,
        dashboardBtn: null,
        status: null,
        minimizeBtn: null,
        maximizeBtn: null,
        closeBtn: null,
        dashboardModal: null,
        // Tab elements
        tabBar: null,
        newTabBtn: null,
        tabOverflowBtn: null
    };

    // Notification styles
    const notificationStyles = `
        @keyframes slideIn {
            from {
                transform: translateX(100%);
                opacity: 0;
            }
            to {
                transform: translateX(0);
                opacity: 1;
            }
        }

        @keyframes slideOut {
            from {
                transform: translateX(0);
                opacity: 1;
            }
            to {
                transform: translateX(100%);
                opacity: 0;
            }
        }

        .notification {
            position: fixed;
            top: 20px;
            right: 20px;
            padding: 12px 16px;
            color: white;
            border-radius: 6px;
            box-shadow: 0 4px 12px rgba(0,0,0,0.15);
            z-index: 10000;
            display: flex;
            align-items: center;
            gap: 10px;
            animation: slideIn 0.3s ease;
        }

        .notification-close {
            background: none;
            border: none;
            color: white;
            font-size: 20px;
            cursor: pointer;
            padding: 0;
            margin: 0;
            opacity: 0.8;
            transition: opacity 0.2s;
        }

        .notification-close:hover {
            opacity: 1;
        }

        /* Tab context menu styles */
        .tab-context-menu {
            position: fixed;
            background: white;
            border: 1px solid #ccc;
            border-radius: 4px;
            box-shadow: 0 2px 10px rgba(0,0,0,0.2);
            z-index: 1000;
            min-width: 180px;
            font-size: 12px;
        }

        .tab-context-item {
            padding: 8px 12px;
            cursor: pointer;
            display: flex;
            align-items: center;
            gap: 8px;
        }

        .tab-context-item:hover {
            background: #f0f0f0;
        }

        .tab-context-icon {
            width: 16px;
            text-align: center;
        }

        .tab-context-divider {
            height: 1px;
            background: #e0e0e0;
            margin: 4px 0;
        }
    `;

    // Security level descriptions
    const securityDescriptions = {
        low: 'Low: Maximum compatibility. Minimal protection.',
        medium: 'Medium: Balanced protection.',
        high: 'High: Maximum privacy. Risking restrictive/broken sites.'
    };

    // Security level button colors
    const securityButtonStyles = {
        low: {
            background: '#dcfce7',
            border: '2px solid #10b981',
            color: '#065f46'
        },
        medium: {
            background: '#fef3c7',
            border: '2px solid #f59e0b',
            color: '#92400e'
        },
        high: {
            background: '#fee2e2',
            border: '2px solid #ef4444',
            color: '#991b1b'
        }
    };

    // ==================== UTILITY FUNCTIONS ====================

    /**
     * Escape HTML to prevent XSS
     */
    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    /**
     * Check if string is a valid URL
     */
    function isValidUrl(string) {
        try {
            // Try to create a URL object
            const url = new URL(string);
            // Check if it has a valid protocol
            return url.protocol === 'http:' || url.protocol === 'https:';
        } catch (_) {
            // If URL constructor throws, it's not a valid URL
            return false;
        }
    }

    /**
     * Check if string could be a URL (has dots or looks like a domain)
     */
    function looksLikeUrl(string) {
        const str = string.trim().toLowerCase();

        // Common URL patterns
        const urlPatterns = [
            /^[a-z0-9]+([\-\.]{1}[a-z0-9]+)*\.[a-z]{2,}$/, // domain.com
            /^[a-z0-9]+([\-\.]{1}[a-z0-9]+)*\.[a-z]{2,}\/.*$/, // domain.com/path
            /^[a-z0-9]+\.onion(\/.*)?$/, // .onion sites
            /^localhost(\/.*)?$/, // localhost
            /^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}(\/.*)?$/ // IP address
        ];

        return urlPatterns.some(pattern => pattern.test(str));
    }

    /**
     * Convert input to proper URL
     */
    function normalizeUrl(input) {
        const trimmed = input.trim();

        // If it's already a valid URL, return it
        if (isValidUrl(trimmed)) {
            return trimmed;
        }

        // If it looks like a URL but missing protocol, add https://
        if (looksLikeUrl(trimmed)) {
            // Check if it already has a protocol
            if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
                return 'https://' + trimmed;
            }
            return trimmed;
        }

        // Otherwise, treat as search query
        const searchQuery = encodeURIComponent(trimmed);
        return `https://duckduckgo.com/?q=${searchQuery}&t=torc`;
    }

    /**
     * Setup URL bar event listeners
     */
    function setupUrlBarListeners() {
        if (!elements.urlBar || !state.electronAPI) return;

        elements.urlBar.addEventListener('keypress', async (e) => {
            if (e.key === 'Enter') {
                const input = elements.urlBar.value.trim();
                if (!input) return;

                try {
                    // Normalize the URL (convert search to DuckDuckGo)
                    const url = normalizeUrl(input);

                    // Update URL bar with normalized URL
                    if (elements.urlBar.value !== url) {
                        elements.urlBar.value = url;
                    }

                // Handle .onion sites
                if (input.includes('.onion') && !state.torRunning) {
                    const startTor = confirm('This is a .onion site. Tor is not running. Start Tor?');
                    if (!startTor) return;
                    await startTorDaemon();

                    // Wait a bit for Tor to start
                    await new Promise(resolve => setTimeout(resolve, 1000));
                }

                    // Load the URL in active tab
                    if (state.activeTabId) {
                        const result = await state.electronAPI.loadUrlInTab(state.activeTabId, url);
                        if (!result.success) {
                            showNotification('Failed to load: ' + (result.error || 'unknown error'), 'error');
                        }
                    } else {
                        showNotification('No active tab to load URL', 'error');
                    }
                } catch (error) {
                    console.error('Error loading URL:', error);
                    showNotification('Error: ' + error.message, 'error');
                }
            }
        });

        // Add URL bar focus shortcut
        elements.urlBar.addEventListener('focus', () => {
            elements.urlBar.select();
        });
    }

    /**
     * Check if state has changed significantly
     */
    function hasStateChanged() {
        // Check if torRunning changed
        if (state.torRunning !== state.previousState.torRunning) {
            return true;
        }

        // Check if security level changed
        if (state.currentSecurityLevel !== state.previousState.currentSecurityLevel) {
            return true;
        }

        // Check if circuit changed (simplified check)
        if (state.currentCircuit?.id !== state.previousState.currentCircuit?.id) {
            return true;
        }

        return false;
    }

    /**
     * Update previous state snapshot
     */
    function updatePreviousState() {
        state.previousState = {
            torRunning: state.torRunning,
            currentSecurityLevel: state.currentSecurityLevel,
            currentCircuit: state.currentCircuit ? { ...state.currentCircuit } : null
        };
    }

    /**
     * Initialize DOM element references
     */
    function initializeElements() {
        try {
            elements.urlBar = document.getElementById('urlBar');
            elements.backBtn = document.getElementById('backBtn');
            elements.forwardBtn = document.getElementById('forwardBtn');
            elements.reloadBtn = document.getElementById('reloadBtn');
            elements.dashboardBtn = document.getElementById('dashboardBtn');
            elements.status = document.getElementById('status');
            elements.minimizeBtn = document.getElementById('minimizeBtn');
            elements.maximizeBtn = document.getElementById('maximizeBtn');
            elements.closeBtn = document.getElementById('closeBtn');
            elements.dashboardModal = document.getElementById('dashboardModal');
            // Tab elements
            elements.tabBar = document.getElementById('tabBar');
            elements.newTabBtn = document.getElementById('newTabBtn');
            elements.tabOverflowBtn = document.getElementById('tabOverflowBtn');

            console.log('✅ DOM elements initialized');
        } catch (error) {
            console.error('❌ Error initializing DOM elements:', error);
        }
    }

    /**
     * Initialize Electron API with safe fallbacks
     */
    function initializeElectronAPI() {
        try {
            if (window.electronAPI) {
                state.electronAPI = window.electronAPI;
                console.log('✅ Electron API detected');
                return true;
            } else {
                console.warn('⚠️ Electron API not found, using mock API');
                state.electronAPI = createMockAPI();
                return false;
            }
        } catch (error) {
            console.error('❌ Error initializing Electron API:', error);
            state.electronAPI = createMockAPI();
            return false;
        }
    }

    /**
     * Create mock API for when Electron API is not available
     */
    function createMockAPI() {
        return {
            loadUrl: async () => ({ success: false, error: 'Electron API not available' }),
            goBack: async () => console.warn('Mock API: goBack called'),
            goForward: async () => console.warn('Mock API: goForward called'),
            reload: async () => console.warn('Mock API: reload called'),
            getUrl: async () => 'about:blank',
            getHistoryState: async () => ({ canGoBack: false, canGoForward: false, currentUrl: '' }),
            startTor: async () => ({ success: false, error: 'Tor not available' }),
            stopTor: async () => ({ success: false, error: 'Tor not available' }),
            getTorStatus: async () => ({ running: false, connected: false }),
            getCircuitInfo: async () => ({ success: false, error: 'Circuit not available' }),
            newIdentity: async () => ({ success: false, error: 'Tor not available' }),
            setSecurityLevel: async () => ({ success: false, error: 'Security API not available' }),
            getSecurityLevel: async () => ({ level: 'medium' }),
            clearCache: async () => ({ success: false, error: 'Cache API not available' }),
            clearCookies: async () => ({ success: false, error: 'Cookies API not available' }),
            windowMinimize: () => console.warn('Mock API: windowMinimize called'),
            windowMaximize: () => console.warn('Mock API: windowMaximize called'),
            windowClose: () => console.warn('Mock API: windowClose called'),
            isMaximized: async () => false,
            toggleViewVisibility: async () => console.warn('Mock API: toggleViewVisibility called'),
            // Tab APIs
            getAllTabs: async () => ({ success: false, tabs: [], activeTabId: null }),
            createTab: async () => ({ success: false, error: 'Tab API not available' }),
            switchTab: async () => ({ success: false, error: 'Tab API not available' }),
            closeTab: async () => ({ success: false, error: 'Tab API not available' }),
            loadUrlInTab: async () => ({ success: false, error: 'Tab API not available' }),
            goBackInTab: async () => ({ success: false, error: 'Tab API not available' }),
            goForwardInTab: async () => ({ success: false, error: 'Tab API not available' }),
            reloadTab: async () => ({ success: false, error: 'Tab API not available' }),
            closeOtherTabs: async () => ({ success: false, error: 'Tab API not available' }),
            closeTabsToRight: async () => ({ success: false, error: 'Tab API not available' }),
            duplicateTab: async () => ({ success: false, error: 'Tab API not available' }),
            pinTab: async () => ({ success: false, error: 'Tab API not available' }),
            unpinTab: async () => ({ success: false, error: 'Tab API not available' }),
            muteTab: async () => ({ success: false, error: 'Tab API not available' }),
            unmuteTab: async () => ({ success: false, error: 'Tab API not available' }),
            // Event listeners
            onUrlChanged: () => () => {},
            onHistoryUpdated: () => () => {},
            onTorStatusChanged: () => () => {},
            onCircuitChanged: () => () => {},
            onPageTitleChanged: () => () => {},
            onSecurityLevelChanged: () => () => {},
            onTorReady: () => () => {},
            onBootstrapProgress: () => () => {},
            // Tab events
            onTabCreated: () => () => {},
            onTabClosed: () => () => {},
            onTabSwitched: () => () => {},
            onTabUpdated: () => () => {}
        };
    }

    /**
     * Show notification toast
     */
    function showNotification(message, type = 'info') {
        const colors = {
            success: '#10b981',
            error: '#ef4444',
            warning: '#f59e0b',
            info: '#3b82f6'
        };

        const notification = document.createElement('div');
        notification.className = `notification notification-${type}`;
        notification.style.background = colors[type] || colors.info;

        notification.innerHTML = `
            <div class="notification-content">${message}</div>
            <button class="notification-close">×</button>
        `;

        document.body.appendChild(notification);

        // Add close handler
        notification.querySelector('.notification-close').addEventListener('click', () => {
            notification.style.animation = 'slideOut 0.3s ease';
            setTimeout(() => notification.remove(), 300);
        });

        // Auto remove after 3 seconds
        setTimeout(() => {
            if (notification.parentNode) {
                notification.style.animation = 'slideOut 0.3s ease';
                setTimeout(() => notification.remove(), 300);
            }
        }, 3000);
    }

    /**
     * Update navigation buttons state
     */
    function updateNavButtons(canGoBack, canGoForward) {
        if (!elements.backBtn || !elements.forwardBtn) return;

        elements.backBtn.disabled = !canGoBack;
        elements.forwardBtn.disabled = !canGoForward;

        const opacity = canGoBack ? '1' : '0.4';
        elements.backBtn.style.opacity = opacity;
        elements.forwardBtn.style.opacity = canGoForward ? '1' : '0.4';
    }

    /**
     * Update navigation buttons based on active tab
     */
    function updateNavigationButtons() {
        const activeTab = state.tabs.get(state.activeTabId);
        if (activeTab && elements.backBtn && elements.forwardBtn) {
            elements.backBtn.disabled = !activeTab.canGoBack;
            elements.forwardBtn.disabled = !activeTab.canGoForward;

            elements.backBtn.style.opacity = activeTab.canGoBack ? '1' : '0.4';
            elements.forwardBtn.style.opacity = activeTab.canGoForward ? '1' : '0.4';
        }
    }

    /**
     * Debounce function to prevent rapid repeated calls
     */
    function debounce(func, wait) {
        let timeout;
        return function executedFunction(...args) {
            const later = () => {
                clearTimeout(timeout);
                func(...args);
            };
            clearTimeout(timeout);
            timeout = setTimeout(later, wait);
        };
    }

    // ==================== TAB MANAGEMENT ====================

    /**
     * Create tab element in the UI
     */
    function createTabElement(tab) {
        const tabEl = document.createElement('div');
        tabEl.className = 'tab';
        tabEl.dataset.tabId = tab.id;

        if (tab.id === state.activeTabId) {
            tabEl.classList.add('active');
        }

        if (tab.pinned) {
            tabEl.classList.add('pinned');
        }

        if (tab.loading) {
            tabEl.classList.add('loading');
        }

        if (tab.muted) {
            tabEl.classList.add('muted');
        }

        tabEl.innerHTML = `
            <div class="tab-drag-handle">⋮</div>
            <div class="tab-content">
                <div class="tab-favicon">
                    ${tab.favicon ? `<img src="${tab.favicon}" alt="">` : '🌐'}
                </div>
                <div class="tab-title">${escapeHtml(tab.title || 'New Tab')}</div>
                ${tab.muted ?
            '<div class="tab-audio-indicator">🔇</div>' :
            (tab.audioPlaying ? '<div class="tab-audio-indicator">🔊</div>' : '')
        }
                <button class="tab-close" title="Close tab">×</button>
            </div>
        `;

        // Add event listeners
        tabEl.addEventListener('click', (e) => {
            if (!e.target.closest('.tab-close')) {
                switchToTab(tab.id);
            }
        });

        tabEl.querySelector('.tab-close').addEventListener('click', (e) => {
            e.stopPropagation();
            closeTab(tab.id);
        });

        // Context menu
        tabEl.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            showTabContextMenu(e, tab.id);
        });

        if (elements.tabBar) {
            elements.tabBar.appendChild(tabEl);
        }
        return tabEl;
    }

    /**
     * Switch to a specific tab
     */
    async function switchToTab(tabId) {
        if (!state.electronAPI) return;

        const response = await state.electronAPI.switchTab(tabId);
        if (response.success) {
            state.activeTabId = tabId;
            updateActiveTab();

            // Update URL bar
            const tab = state.tabs.get(tabId);
            if (tab && elements.urlBar) {
                elements.urlBar.value = tab.url;
            }

            // Update navigation buttons
            updateNavigationButtons();
        }
    }

    /**
     * Close a tab
     */
    async function closeTab(tabId) {
        console.log(`🔍 Attempting to close tab ${tabId}`);

        if (!state.electronAPI) return;

        if (!state.tabs.has(tabId)) {
            console.error(`❌ Tab ${tabId} not found in tabs map`);
            console.log(`Available tabs: ${Array.from(this.tabs.keys()).join(', ')}`);
            return false;
        }

        const response = await state.electronAPI.closeTab(tabId);
        if (response.success) {
            // Remove tab element
            const tabEl = elements.tabBar?.querySelector(`[data-tab-id="${tabId}"]`);
            if (tabEl) {
                tabEl.remove();
            }

            // Remove from map
            state.tabs.delete(tabId);

            // If this was the active tab and there's a new active tab
            if (response.newActiveTabId) {
                state.activeTabId = response.newActiveTabId;
                updateActiveTab();

                // Update URL bar
                const newActiveTab = state.tabs.get(state.activeTabId);
                if (newActiveTab && elements.urlBar) {
                    elements.urlBar.value = newActiveTab.url;
                }
            }
            return true
        }
        return false
    }

    /**
     * Update active tab styling
     */
    function updateActiveTab() {
        if (!elements.tabBar) return;

        // Remove active class from all tabs
        elements.tabBar.querySelectorAll('.tab').forEach(tabEl => {
            tabEl.classList.remove('active');
        });

        // Add active class to current tab
        const activeTabEl = elements.tabBar.querySelector(`[data-tab-id="${state.activeTabId}"]`);
        if (activeTabEl) {
            activeTabEl.classList.add('active');
        }
    }

    /**
     * Show tab context menu
     */
    function showTabContextMenu(e, tabId) {
        // Create context menu
        const menu = document.createElement('div');
        menu.className = 'tab-context-menu';
        menu.style.left = e.pageX + 'px';
        menu.style.top = e.pageY + 'px';

        const tab = state.tabs.get(tabId);

        menu.innerHTML = `
            <div class="tab-context-item" data-action="close">
                <span class="tab-context-icon">×</span>
                Close Tab
            </div>
            <div class="tab-context-item" data-action="close-other">
                <span class="tab-context-icon">🗙</span>
                Close Other Tabs
            </div>
            <div class="tab-context-item" data-action="close-right">
                <span class="tab-context-icon">→</span>
                Close Tabs to the Right
            </div>
            <div class="tab-context-divider"></div>
            <div class="tab-context-item" data-action="duplicate">
                <span class="tab-context-icon">⎘</span>
                Duplicate Tab
            </div>
            <div class="tab-context-divider"></div>
            <div class="tab-context-item" data-action="${tab?.pinned ? 'unpin' : 'pin'}">
                <span class="tab-context-icon">📌</span>
                ${tab?.pinned ? 'Unpin Tab' : 'Pin Tab'}
            </div>
            <div class="tab-context-item" data-action="${tab?.muted ? 'unmute' : 'mute'}">
                <span class="tab-context-icon">${tab?.muted ? '🔊' : '🔇'}</span>
                ${tab?.muted ? 'Unmute Tab' : 'Mute Tab'}
            </div>
        `;

        document.body.appendChild(menu);

        // Handle menu item clicks
        menu.querySelectorAll('.tab-context-item').forEach(item => {
            item.addEventListener('click', async () => {
                const action = item.dataset.action;

                switch (action) {
                    case 'close':
                        await closeTab(tabId);
                        break;
                    case 'close-other':
                        await state.electronAPI.closeOtherTabs(tabId);
                        break;
                    case 'close-right':
                        await state.electronAPI.closeTabsToRight(tabId);
                        break;
                    case 'duplicate':
                        await state.electronAPI.duplicateTab(tabId);
                        break;
                    case 'pin':
                        await state.electronAPI.pinTab(tabId);
                        break;
                    case 'unpin':
                        await state.electronAPI.unpinTab(tabId);
                        break;
                    case 'mute':
                        await state.electronAPI.muteTab(tabId);
                        break;
                    case 'unmute':
                        await state.electronAPI.unmuteTab(tabId);
                        break;
                }

                menu.remove();
            });
        });

        // Close menu when clicking outside
        const closeMenu = (event) => {
            if (!menu.contains(event.target)) {
                menu.remove();
                document.removeEventListener('click', closeMenu);
            }
        };

        setTimeout(() => {
            document.addEventListener('click', closeMenu);
        }, 10);
    }

    /**
     * Setup tab event listeners
     */
    function setupTabListeners() {
        // New tab button with debounce
        if (elements.newTabBtn) {
            // Use a proper debounce mechanism
            const debouncedCreateTab = debounce(async () => {
                if (!state.electronAPI) return;

                try {
                    const response = await state.electronAPI.createTab({
                        url: 'https://duckduckgo.com',
                        active: true
                    });

                    if (response.success) {
                        // Check if we already have this tab (prevent duplicates in UI)
                        if (!state.tabs.has(response.tabId)) {
                            state.tabs.set(response.tabId, response.tab);
                            createTabElement(response.tab);
                            state.activeTabId = response.tabId;
                            updateActiveTab();

                            // Update URL bar
                            if (elements.urlBar) {
                                elements.urlBar.value = response.tab.url;
                            }
                        } else {
                            console.warn('Duplicate tab ID received, ignoring:', response.tabId);
                        }
                    } else {
                        showNotification(`Failed to create tab: ${response.error}`, 'error');
                    }
                } catch (error) {
                    console.error('Error creating tab:', error);
                    showNotification(`Error creating tab: ${error.message}`, 'error');
                }
            }, 300); // 300ms debounce

            elements.newTabBtn.addEventListener('click', () => {
                debouncedCreateTab();
            });
        }


        // Navigation buttons with tab support
        if (elements.backBtn) {
            elements.backBtn.addEventListener('click', async () => {
                if (state.activeTabId && state.electronAPI) {
                    await state.electronAPI.goBackInTab(state.activeTabId);
                } else if (state.electronAPI) {
                    await state.electronAPI.goBack();
                }
            });
        }

        if (elements.forwardBtn) {
            elements.forwardBtn.addEventListener('click', async () => {
                if (state.activeTabId && state.electronAPI) {
                    await state.electronAPI.goForwardInTab(state.activeTabId);
                } else if (state.electronAPI) {
                    await state.electronAPI.goForward();
                }
            });
        }

        if (elements.reloadBtn) {
            elements.reloadBtn.addEventListener('click', async () => {
                if (state.activeTabId && state.electronAPI) {
                    await state.electronAPI.reloadTab(state.activeTabId);
                } else if (state.electronAPI) {
                    await state.electronAPI.reload();
                }
            });
        }
    }

    /**
     * Initialize tabs from main process
     */
    async function initializeTabs() {
        if (!state.electronAPI) return;

        try {
            const response = await state.electronAPI.getAllTabs();
            if (response.success) {
                response.tabs.forEach(tab => {
                    state.tabs.set(tab.id, tab);
                    createTabElement(tab);
                });

                state.activeTabId = response.activeTabId;
                updateActiveTab();

                // Update URL bar with active tab's URL
                const activeTab = state.tabs.get(state.activeTabId);
                if (activeTab && elements.urlBar) {
                    elements.urlBar.value = activeTab.url;
                }
            }
        } catch (error) {
            console.error('Error initializing tabs:', error);
        }
    }

    // ==================== TOR MANAGEMENT ====================

    /**
     * Start Tor daemon
     */
    async function startTorDaemon() {
        console.log('🔄 Starting Tor daemon...');

        if (!state.electronAPI) {
            showNotification('Electron API not available', 'error');
            return;
        }

        const originalText = elements.status?.innerHTML || 'Disconnected';
        if (elements.status) {
            elements.status.innerHTML = 'Starting Tor<span class="loading-dots"></span>';
            elements.status.classList.remove('connected');
        }

        const torToggleBtn = document.getElementById('dashboardTorToggleBtn');
        if (torToggleBtn) {
            torToggleBtn.disabled = true;
            torToggleBtn.innerHTML = 'Starting<span class="loading-dots"></span>';
        }

        try {
            const result = await state.electronAPI.startTor();

            if (result.success) {
                console.log('✅ Tor started successfully:', result.message);
                showNotification('Tor started successfully!', 'success');
            } else {
                console.error('❌ Failed to start Tor:', result.error);
                showNotification(`Failed to start Tor: ${result.error}`, 'error');

                if (elements.status) {
                    elements.status.textContent = originalText;
                }
            }
        } catch (error) {
            console.error('❌ Error starting Tor:', error);

            if (elements.status) {
                elements.status.textContent = '❌ Tor Failed';
            }

            showNotification(`Error starting Tor: ${error.message}`, 'error');
        } finally {
            setTimeout(() => {
                if (torToggleBtn) {
                    torToggleBtn.disabled = false;
                    torToggleBtn.textContent = state.torRunning ? 'Stop Tor' : 'Start Tor';
                }
                // Only update dashboard if it's open
                if (state.dashboardOpen) {
                    updateDashboardDisplay();
                }
            }, 1000);
        }
    }

    /**
     * Stop Tor daemon
     */
    async function stopTorDaemon() {
        console.log('🛑 Stopping Tor daemon...');

        if (!state.electronAPI) {
            showNotification('Electron API not available', 'error');
            return;
        }

        const originalText = elements.status?.textContent || 'Connected';
        if (elements.status) {
            elements.status.innerHTML = 'Stopping Tor<span class="loading-dots"></span>';
            elements.status.classList.remove('connected');
        }

        const torToggleBtn = document.getElementById('dashboardTorToggleBtn');
        if (torToggleBtn) {
            torToggleBtn.disabled = true;
            torToggleBtn.innerHTML = 'Stopping<span class="loading-dots"></span>';
        }

        try {
            const result = await state.electronAPI.stopTor();

            if (result.success) {
                console.log('✅ Tor stopped successfully');
                showNotification('Tor stopped successfully', 'success');
            } else {
                console.error('❌ Failed to stop Tor:', result.error);
                showNotification(`Failed to stop Tor: ${result.error}`, 'error');

                if (elements.status) {
                    elements.status.textContent = originalText;
                }
            }
        } catch (error) {
            console.error('❌ Error stopping Tor:', error);

            if (elements.status) {
                elements.status.textContent = '❌ Tor Error';
            }

            showNotification(`Error stopping Tor: ${error.message}`, 'error');
        } finally {
            setTimeout(() => {
                if (torToggleBtn) {
                    torToggleBtn.disabled = false;
                    torToggleBtn.textContent = 'Start Tor';
                }
                // Only update dashboard if it's open
                if (state.dashboardOpen) {
                    updateDashboardDisplay();
                }
            }, 1000);
        }
    }

    /**
     * Request new Tor identity
     */
    async function requestNewIdentity() {
        console.log('🆔 Requesting new Tor identity...');

        if (!state.electronAPI) {
            showNotification('Electron API not available', 'error');
            return;
        }

        if (!state.torRunning) {
            showNotification('Tor is not running. Start Tor first.', 'error');
            return;
        }

        const newIdentityBtn = document.getElementById('dashboardNewIdentityBtn');
        if (newIdentityBtn) {
            newIdentityBtn.disabled = true;
            newIdentityBtn.innerHTML = 'Creating<span class="loading-dots"></span>';
        }

        try {
            const result = await state.electronAPI.newIdentity();

            if (result.success) {
                console.log('✅ New identity created');
                showNotification('New Tor identity created!', 'success');
            } else {
                console.error('❌ Failed to create new identity:', result.error);
                showNotification(`Failed to create new identity: ${result.error}`, 'error');
            }
        } catch (error) {
            console.error('❌ Error creating new identity:', error);
            showNotification(`Error creating new identity: ${error.message}`, 'error');
        } finally {
            setTimeout(() => {
                const btn = document.getElementById('dashboardNewIdentityBtn');
                if (btn) {
                    btn.disabled = false;
                    btn.textContent = 'New Identity';
                }
            }, 2000);
        }
    }

    /**
     * Start circuit auto-refresh
     */
    function startCircuitRefresh() {
        if (state.circuitRefreshInterval) {
            clearInterval(state.circuitRefreshInterval);
        }

        state.circuitRefreshInterval = setInterval(async () => {
            if (state.torRunning && state.electronAPI) {
                try {
                    const circuit = await state.electronAPI.getCircuitInfo();
                    updateCircuitDisplay(circuit);
                    // Only update dashboard if it's open AND circuit changed
                    if (state.dashboardOpen && hasStateChanged()) {
                        updateDashboardDisplay();
                        updatePreviousState();
                    }
                } catch (error) {
                    console.log('Circuit refresh error:', error.message);
                }
            }
        }, 5000);
    }

    /**
     * Stop circuit auto-refresh
     */
    function stopCircuitRefresh() {
        if (state.circuitRefreshInterval) {
            clearInterval(state.circuitRefreshInterval);
            state.circuitRefreshInterval = null;
        }
    }

    // ==================== SECURITY MANAGEMENT ====================

    /**
     * Set security level
     */
    async function setSecurityLevel(level) {
        console.log(`🔒 UI: Setting security level to: ${level}`);
        console.log(`🔒 Current level: ${state.currentSecurityLevel}`);

        // Don't do anything if already at this level
        if (state.currentSecurityLevel === level) {
            console.log(`🔒 Already at security level: ${level}`);
            showNotification(`Already at ${level.toUpperCase()} security`, 'info');
            return true;
        }

        // Store current state for potential rollback
        const previousLevel = state.currentSecurityLevel;

        // Set a flag to prevent event handler from creating infinite loop
        state.isChangingSecurityLevel = true;

        // Show immediate feedback
        showNotification(`Changing security level to ${level.toUpperCase()}...`, 'info');

        try {
            if (!state.electronAPI) {
                console.error('❌ Electron API not available');
                throw new Error('Electron API not available');
            }

            console.log(`🔒 Calling electronAPI.setSecurityLevel('${level}')`);

            // Test if IPC channel exists by making a simpler call first
            console.log('🔒 Testing IPC connection with getSecurityLevel...');
            try {
                const testResult = await state.electronAPI.getSecurityLevel();
                console.log('🔒 IPC test successful:', testResult);
            } catch (testError) {
                console.error('❌ IPC test failed:', testError);
            }

            // Create a proper timeout that we can clear
            let timeoutId;
            const timeoutPromise = new Promise((_, reject) => {
                timeoutId = setTimeout(() => {
                    console.error('❌ IPC timeout - main process not responding');
                    reject(new Error('IPC timeout after 3 seconds'));
                }, 3000);
            });

            const ipcPromise = state.electronAPI.setSecurityLevel(level);
            console.log('🔒 IPC promise created, awaiting response...');

            // Use Promise.race but make sure to clear timeout if IPC resolves first
            const result = await Promise.race([ipcPromise, timeoutPromise]);

            // Clear the timeout since we got a response
            clearTimeout(timeoutId);

            console.log(`🔒 IPC Result received:`, result);

            if (result && result.success) {
                console.log(`✅ Security level change successful: ${level}`);

                // Update UI immediately
                state.currentSecurityLevel = level;
                updateSecurityButtons();

                const securityDesc = document.getElementById('securityDescription');
                if (securityDesc) {
                    securityDesc.textContent = securityDescriptions[level] || securityDescriptions.medium;
                    securityDesc.setAttribute('data-level', level);
                }

                // Show success notification
                showNotification(`Security level changed to ${level.toUpperCase()}!`, 'success');

                // Clear the flag
                state.isChangingSecurityLevel = false;
                return true;
            } else {
                // Handle failed result
                const errorMsg = result ? result.error : 'Unknown error';
                console.error(`❌ IPC returned failure: ${errorMsg}`);

                // Rollback on failure
                state.currentSecurityLevel = previousLevel;
                updateSecurityButtons();

                const securityDesc = document.getElementById('securityDescription');
                if (securityDesc) {
                    securityDesc.textContent = securityDescriptions[previousLevel] || securityDescriptions.medium;
                    securityDesc.setAttribute('data-level', previousLevel);
                }

                showNotification(`Failed to change security level: ${errorMsg}`, 'error');

                state.isChangingSecurityLevel = false;
                return false;
            }
        } catch (error) {
            console.error('❌ Error setting security level:', error);

            // Rollback on error
            state.currentSecurityLevel = previousLevel;
            updateSecurityButtons();

            const securityDesc = document.getElementById('securityDescription');
            if (securityDesc) {
                securityDesc.textContent = securityDescriptions[previousLevel] || securityDescriptions.medium;
                securityDesc.setAttribute('data-level', previousLevel);
            }

            showNotification(`Error changing security level: ${error.message}`, 'error');

            state.isChangingSecurityLevel = false;
            return false;
        }
    }

    /**
     * Clear browser cache
     */
    async function clearCache() {
        console.log('🗑️ Clearing cache...');

        if (!state.electronAPI) {
            showNotification('Electron API not available', 'error');
            return;
        }

        try {
            const result = await state.electronAPI.clearCache();

            if (result.success) {
                showNotification('Cache cleared successfully', 'success');
            } else {
                showNotification(`Failed to clear cache: ${result.error}`, 'error');
            }
        } catch (error) {
            console.error('❌ Error clearing cache:', error);
            showNotification(`Error clearing cache: ${error.message}`, 'error');
        }
    }

    /**
     * Clear browser cookies
     */
    async function clearCookies() {
        console.log('🍪 Clearing cookies...');

        if (!state.electronAPI) {
            showNotification('Electron API not available', 'error');
            return;
        }

        try {
            const result = await state.electronAPI.clearCookies();

            if (result.success) {
                showNotification('Cookies cleared successfully', 'success');
            } else {
                showNotification(`Failed to clear cookies: ${result.error}`, 'error');
            }
        } catch (error) {
            console.error('❌ Error clearing cookies:', error);
            showNotification(`Error clearing cookies: ${error.message}`, 'error');
        }
    }

    // ==================== CIRCUIT MANAGEMENT ====================

    /**
     * Update circuit display
     */
    function updateCircuitDisplay(circuitResult) {
        if (!circuitResult.success || !circuitResult.circuit) {
            state.currentCircuit = null;
            return;
        }
        state.currentCircuit = circuitResult.circuit;
    }

    // ==================== DASHBOARD MANAGEMENT ====================

    /**
     * Update dashboard display (only when dashboard is open and state changed)
     */
    function updateDashboardDisplay() {
        // Only update if dashboard is actually open
        if (!state.dashboardOpen) {
            return;
        }

        // Update Tor toggle button
        const torToggleBtn = document.getElementById('dashboardTorToggleBtn');
        const newIdentityBtn = document.getElementById('dashboardNewIdentityBtn');

        if (torToggleBtn) {
            if (state.torRunning) {
                torToggleBtn.textContent = 'Stop Tor';
                torToggleBtn.classList.remove('primary');
                torToggleBtn.classList.add('secondary');
                torToggleBtn.disabled = false;

                if (newIdentityBtn) {
                    newIdentityBtn.disabled = false;
                    newIdentityBtn.classList.remove('secondary');
                    newIdentityBtn.classList.add('primary');
                }
            } else {
                torToggleBtn.textContent = 'Start Tor';
                torToggleBtn.classList.remove('secondary');
                torToggleBtn.classList.add('primary');
                torToggleBtn.disabled = false;

                if (newIdentityBtn) {
                    newIdentityBtn.disabled = true;
                    newIdentityBtn.classList.add('secondary');
                    newIdentityBtn.classList.remove('primary');
                }
            }
        }

        // Update circuit display
        const circuitInfo = document.getElementById('dashboardCircuitInfo');
        if (circuitInfo) {
            if (state.currentCircuit && state.currentCircuit.nodes) {
                const countries = state.currentCircuit.nodes.map(n => n.country || '🌐').join(' → ');
                const nodeCount = state.currentCircuit.nodes.length;
                circuitInfo.textContent = `Circuit: ${countries} (${nodeCount} hops)`;
                circuitInfo.title = `Circuit ID: ${state.currentCircuit.id || 'Unknown'}`;
                circuitInfo.style.cursor = 'pointer';
                circuitInfo.style.opacity = '1';
            } else {
                circuitInfo.textContent = state.torRunning ? 'Circuit: Building...' : 'Circuit: Not connected';
                circuitInfo.title = state.torRunning ? 'Waiting for circuit to build...' : 'Start Tor to see circuit';
                circuitInfo.style.cursor = state.torRunning ? 'wait' : 'default';
                circuitInfo.style.opacity = state.torRunning ? '0.7' : '0.5';
            }
        }

        // Update circuit stats
        updateCircuitStats();

        // Update circuit visualization
        updateDashboardCircuitVisualization();

        // Update security level buttons
        updateSecurityButtons();

        // Update security description
        const descElement = document.getElementById('securityDescription');
        if (descElement) {
            descElement.textContent = securityDescriptions[state.currentSecurityLevel] || securityDescriptions.medium;
            descElement.style.color = state.currentSecurityLevel === 'high' ? '#f87171' :
                state.currentSecurityLevel === 'low' ? '#4ade80' :
                    '#60a5fa';
            descElement.setAttribute('data-level', state.currentSecurityLevel);
        }
    }

    /**
     * Update circuit statistics
     */
    function updateCircuitStats() {
        const circuitId = document.getElementById('dashboardCircuitId');
        const circuitHops = document.getElementById('dashboardCircuitHops');
        const circuitStatus = document.getElementById('dashboardCircuitStatus');

        if (circuitId) {
            circuitId.textContent = state.currentCircuit?.id || '-';
            circuitId.style.color = state.currentCircuit?.id ? '#a78bfa' : '#666';
        }

        if (circuitHops) {
            circuitHops.textContent = state.currentCircuit?.nodes?.length || '0';
            circuitHops.style.color = state.currentCircuit?.nodes?.length ? '#a78bfa' : '#666';
        }

        if (circuitStatus) {
            circuitStatus.innerHTML = state.torRunning ?
                (state.currentCircuit ? 'Active' : 'Building<span class="loading-dots"></span>') :
                'Inactive';
            circuitStatus.style.color = state.torRunning ?
                (state.currentCircuit ? '#10b981' : '#f59e0b') :
                '#666';
        }
    }

    /**
     * Update circuit visualization
     */
    function updateDashboardCircuitVisualization() {
        const nodes = document.querySelectorAll('.circuit-node-dashboard');
        const flags = document.querySelectorAll('.node-flag-dashboard');
        const infos = document.querySelectorAll('.node-info-dashboard');

        if (state.currentCircuit && state.currentCircuit.nodes) {
            state.currentCircuit.nodes.forEach((node, index) => {
                if (flags[index]) flags[index].textContent = node.country || '🌐';
                if (infos[index]) {
                    infos[index].textContent = node.nickname || `Node ${index + 1}`;
                    infos[index].title = `IP: ${node.ip || 'Hidden'}`;
                }
            });
        } else {
            nodes.forEach((node, index) => {
                let nodeType = 'Guard Node';
                if (index === 1) nodeType = 'Middle Node';
                if (index === 2) nodeType = 'Exit Node';

                if (flags[index]) flags[index].textContent = flags[index].flag;
                if (infos[index]) {
                    infos[index].textContent = nodeType;
                    infos[index].title = '';
                }
            });
        }
    }

    /**
     * Update security level buttons
     */
    function updateSecurityButtons() {
        const securityLow = document.getElementById('dashboardSecurityLow');
        const securityMedium = document.getElementById('dashboardSecurityMedium');
        const securityHigh = document.getElementById('dashboardSecurityHigh');

        if (securityLow && securityMedium && securityHigh) {
            // Remove active class from all
            securityLow.classList.remove('active');
            securityMedium.classList.remove('active');
            securityHigh.classList.remove('active');

            // Reset all button styles
            securityLow.style.backgroundColor = '';
            securityLow.style.border = '';
            securityLow.style.color = '';
            securityMedium.style.backgroundColor = '';
            securityMedium.style.border = '';
            securityMedium.style.color = '';
            securityHigh.style.backgroundColor = '';
            securityHigh.style.border = '';
            securityHigh.style.color = '';

            // Add active class and styles to current level
            const currentStyle = securityButtonStyles[state.currentSecurityLevel];
            if (state.currentSecurityLevel === 'low' && securityLow) {
                securityLow.classList.add('active');
                securityLow.style.backgroundColor = currentStyle.background;
                securityLow.style.border = currentStyle.border;
                securityLow.style.color = currentStyle.color;
                securityLow.style.fontWeight = 'bold';
                securityLow.setAttribute('data-level', 'low');
            } else if (state.currentSecurityLevel === 'medium' && securityMedium) {
                securityMedium.classList.add('active');
                securityMedium.style.backgroundColor = currentStyle.background;
                securityMedium.style.border = currentStyle.border;
                securityMedium.style.color = currentStyle.color;
                securityMedium.style.fontWeight = 'bold';
                securityMedium.setAttribute('data-level', 'medium');
            } else if (state.currentSecurityLevel === 'high' && securityHigh) {
                securityHigh.classList.add('active');
                securityHigh.style.backgroundColor = currentStyle.background;
                securityHigh.style.border = currentStyle.border;
                securityHigh.style.color = currentStyle.color;
                securityHigh.style.fontWeight = 'bold';
                securityHigh.setAttribute('data-level', 'high');
            }
        }
    }

    /**
     * Setup dashboard event listeners
     */
    function setupDashboardListeners() {
        const dashboardModal = elements.dashboardModal;
        const closeDashboardBtn = document.getElementById('closeDashboardBtn');
        const forceCloseBtn = document.getElementById('forceCloseDashboardBtn');
        const torToggleBtn = document.getElementById('dashboardTorToggleBtn');
        const newIdentityBtn = document.getElementById('dashboardNewIdentityBtn');
        const securityLow = document.getElementById('dashboardSecurityLow');
        const securityMedium = document.getElementById('dashboardSecurityMedium');
        const securityHigh = document.getElementById('dashboardSecurityHigh');
        const clearCacheBtn = document.getElementById('dashboardClearCacheBtn');
        const clearCookiesBtn = document.getElementById('dashboardClearCookiesBtn');

        // Dashboard button
        if (elements.dashboardBtn) {
            elements.dashboardBtn.addEventListener('click', async () => {
                console.log('📊 Opening dashboard...');

                // Store original button state
                const originalText = elements.dashboardBtn.textContent;
                const originalHTML = elements.dashboardBtn.innerHTML;

                // Show loading state on button
                elements.dashboardBtn.disabled = true;
                elements.dashboardBtn.innerHTML = 'Loading<span class="loading-dots"></span>'
                elements.dashboardBtn.style.opacity = '0.7';
                elements.dashboardBtn.style.cursor = 'wait';

                try {
                    // Fetch circuit info if Tor is running
                    if (state.torRunning && state.electronAPI) {
                        try {
                            const circuit = await state.electronAPI.getCircuitInfo();
                            updateCircuitDisplay(circuit);
                        } catch (error) {
                            console.error('Error getting circuit info:', error);
                        }
                    }

                    if (dashboardModal) {
                        elements.dashboardBtn.disabled = true;
                        elements.dashboardBtn.innerHTML = 'Opening<span class="loading-dots"></span>';

                        await state.electronAPI.toggleViewVisibility(false);
                        dashboardModal.classList.add('active');
                        state.dashboardOpen = true;
                        updateDashboardDisplay();
                        updatePreviousState(); // Set initial state snapshot
                        console.log('✅ Dashboard opened');
                    }
                } catch (error) {
                    console.error('❌ Error opening dashboard:', error);
                    showNotification('Failed to open dashboard', 'error');
                    // Try to restore BrowserView on error
                    try {
                        await state.electronAPI.toggleViewVisibility(true);
                    } catch (toggleError) {
                        console.error('Failed to restore BrowserView:', toggleError);
                    }
                } finally {
                    // Always restore button state
                    elements.dashboardBtn.disabled = false;
                    elements.dashboardBtn.innerHTML = originalHTML;
                    elements.dashboardBtn.textContent = originalText;
                    elements.dashboardBtn.style.opacity = '';
                    elements.dashboardBtn.style.cursor = '';
                }
            });
        }

        // Close dashboard buttons
        if (closeDashboardBtn) {
            closeDashboardBtn.addEventListener('click', () => {
                if (dashboardModal) {
                    dashboardModal.classList.remove('active');
                    state.dashboardOpen = false;
                    state.electronAPI.toggleViewVisibility(true);

                    // Ensure dashboard button is restored
                    if (elements.dashboardBtn) {
                        elements.dashboardBtn.disabled = false;
                        elements.dashboardBtn.textContent = '📊 Dashboard';
                    }
                }
            });
        }

        if (forceCloseBtn) {
            forceCloseBtn.addEventListener('click', () => {
                if (dashboardModal) {
                    dashboardModal.classList.remove('active');
                    state.dashboardOpen = false;
                    state.electronAPI.toggleViewVisibility(true);

                    // Ensure dashboard button is restored
                    if (elements.dashboardBtn) {
                        elements.dashboardBtn.disabled = false;
                        elements.dashboardBtn.textContent = '📊 Dashboard';
                    }
                }
            });
        }

        // Click outside to close
        if (dashboardModal) {
            dashboardModal.addEventListener('click', (e) => {
                if (e.target === dashboardModal) {
                    dashboardModal.classList.remove('active');
                    state.dashboardOpen = false;
                    state.electronAPI.toggleViewVisibility(true);

                    // Ensure dashboard button is restored
                    if (elements.dashboardBtn) {
                        elements.dashboardBtn.disabled = false;
                        elements.dashboardBtn.textContent = '📊 Dashboard';
                    }
                }
            });
        }

        // Tor toggle button
        if (torToggleBtn) {
            torToggleBtn.addEventListener('click', async () => {
                console.log('Tor toggle clicked, torRunning:', state.torRunning);
                if (state.torRunning) {
                    await stopTorDaemon();
                } else {
                    await startTorDaemon();
                }
            });
        }

        // New identity button
        if (newIdentityBtn) {
            newIdentityBtn.addEventListener('click', requestNewIdentity);
        }

        // Security level buttons with debounce
        if (securityLow) {
            securityLow.addEventListener('click', debounce(() => setSecurityLevel('low'), 300));
        }
        if (securityMedium) {
            securityMedium.addEventListener('click', debounce(() => setSecurityLevel('medium'), 300));
        }
        if (securityHigh) {
            securityHigh.addEventListener('click', debounce(() => setSecurityLevel('high'), 300));
        }

        // Clear cache button
        if (clearCacheBtn) {
            clearCacheBtn.addEventListener('click', clearCache);
        }

        // Clear cookies button
        if (clearCookiesBtn) {
            clearCookiesBtn.addEventListener('click', clearCookies);
        }
    }

    // ==================== INITIALIZATION FUNCTIONS ====================

    /**
     * Check initial Tor status
     */
    async function checkInitialTorStatus() {
        try {
            if (!state.electronAPI) {
                console.warn('Electron API not available, skipping Tor status check');
                state.torRunning = false;
                if (elements.status) {
                    elements.status.textContent = 'Disconnected';
                    elements.status.classList.remove('connected');
                }
                return;
            }

            const torStatus = await state.electronAPI.getTorStatus();
            console.log('Initial Tor status:', torStatus);

            if (torStatus.running && torStatus.connected) {
                state.torRunning = true;
                if (elements.status) {
                    elements.status.textContent = 'Tor Connected';
                    elements.status.classList.add('connected');
                }

                try {
                    const circuit = await state.electronAPI.getCircuitInfo();
                    updateCircuitDisplay(circuit);
                    startCircuitRefresh();
                } catch (error) {
                    console.error('Error getting initial circuit info:', error);
                }
                // Show notification if not already connected
                if (elements.status && !elements.status.classList.contains('connected')) {
                    showNotification('Tor connected automatically', 'success');
                }
            } else if (torStatus.running) {
                state.torRunning = true;
                if (elements.status) {
                    elements.status.innerHTML = 'Tor Starting<span class="loading-dots"></span>';
                }
            } else {
                state.torRunning = false;
                if (elements.status) {
                    elements.status.textContent = 'Disconnected';
                    elements.status.classList.remove('connected');
                }
            }
        } catch (error) {
            console.error('Error checking initial Tor status:', error);
            state.torRunning = false;
            if (elements.status) {
                elements.status.textContent = 'Error';
            }
        }
    }

    /**
     * Check initial security level
     */
    async function checkInitialSecurityLevel() {
        try {
            if (!state.electronAPI) {
                console.warn('Electron API not available, using default security level');
                state.currentSecurityLevel = 'medium';
                return;
            }

            const result = await state.electronAPI.getSecurityLevel();
            state.currentSecurityLevel = result.level;
            console.log('Initial security level:', state.currentSecurityLevel);
        } catch (error) {
            console.error('Error checking security level:', error);
        }
    }

    // ==================== EVENT LISTENERS ====================

    /**
     * Setup window control listeners
     */
    function setupWindowControlListeners() {
        if (!state.electronAPI) return;

        if (elements.minimizeBtn) {
            elements.minimizeBtn.addEventListener('click', () => state.electronAPI.windowMinimize());
        }
        if (elements.maximizeBtn) {
            elements.maximizeBtn.addEventListener('click', () => state.electronAPI.windowMaximize());
        }
        if (elements.closeBtn) {
            elements.closeBtn.addEventListener('click', () => state.electronAPI.windowClose());
        }
    }

    /**
     * Setup Electron API event handlers
     */
    function setupElectronEventHandlers() {
        if (!state.electronAPI) {
            console.warn('Cannot setup Electron event handlers: API not available');
            return;
        }

        // URL changed
        state.electronAPI.onUrlChanged((url) => {
            if (elements.urlBar) {
                elements.urlBar.value = url;
            }
        });

        // History updated (for non-tab mode)
        state.electronAPI.onHistoryUpdated((historyState) => {
            updateNavButtons(historyState.canGoBack, historyState.canGoForward);
        });

        // Tor status changed
        state.electronAPI.onTorStatusChanged(async (statusText) => {
            console.log('Tor status changed:', statusText);

            switch (statusText) {
                case 'connected':
                    state.torRunning = true;
                    if (elements.status) {
                        elements.status.textContent = 'Connected';
                        elements.status.classList.add('connected');
                    }

                    try {
                        const circuit = await state.electronAPI.getCircuitInfo();
                        updateCircuitDisplay(circuit);
                        // Only update dashboard if it's open
                        if (state.dashboardOpen) {
                            updateDashboardDisplay();
                            updatePreviousState();
                        }
                        showNotification('Tor connected successfully!', 'success');
                        startCircuitRefresh();
                    } catch (error) {
                        console.error('Error getting circuit after connection:', error);
                    }
                    break;

                case 'disconnected':
                    state.torRunning = false;
                    if (elements.status) {
                        elements.status.textContent = 'Disconnected';
                        elements.status.classList.remove('connected');
                    }
                    state.currentCircuit = null;
                    // Only update dashboard if it's open
                    if (state.dashboardOpen) {
                        updateDashboardDisplay();
                        updatePreviousState();
                    }
                    showNotification('Tor disconnected', 'warning');
                    stopCircuitRefresh();
                    break;

                case 'new_identity':
                    try {
                        const newCircuit = await state.electronAPI.getCircuitInfo();
                        updateCircuitDisplay(newCircuit);
                        // Only update dashboard if it's open
                        if (state.dashboardOpen) {
                            updateDashboardDisplay();
                            updatePreviousState();
                        }
                        showNotification('New Tor identity created!', 'success');
                    } catch (error) {
                        console.error('Error getting new identity circuit:', error);
                    }
                    break;

                case 'starting':
                    if (elements.status) {
                        elements.status.innerHTML = 'Starting Tor<span class="loading-dots"></span>';
                        elements.status.classList.remove('connected');
                    }
                    break;

                case 'stopping':
                    if (elements.status) {
                        elements.status.innerHTML = 'Stopping Tor<span class="loading-dots"></span>';
                        elements.status.classList.remove('connected');
                    }
                    break;

                case 'error':
                    if (elements.status) {
                        elements.status.textContent = 'Tor Error';
                        elements.status.classList.remove('connected');
                    }
                    showNotification('Tor encountered an error', 'error');
                    break;
            }
        });

        // Circuit changed
        state.electronAPI.onCircuitChanged((circuitData) => {
            updateCircuitDisplay({ success: true, circuit: circuitData });
            // Only update dashboard if it's open
            if (state.dashboardOpen) {
                updateDashboardDisplay();
                updatePreviousState();
            }
        });

        // Page title changed
        state.electronAPI.onPageTitleChanged((title) => {
            document.title = `${title} - Tor Browser`;
        });

        // Security level changed
        state.electronAPI.onSecurityLevelChanged((level) => {
            // Skip if we're in the middle of changing the level ourselves
            if (state.isChangingSecurityLevel) {
                console.log(`🔒 Skipping event handler (change in progress): ${level}`);
                return;
            }

            console.log('🎯 Security level changed event received:', level);

            // Update state
            state.currentSecurityLevel = level;

            // Only update UI if dashboard is open
            if (state.dashboardOpen) {
                updateSecurityButtons();

                // Update description
                const descElement = document.getElementById('securityDescription');
                if (descElement) {
                    descElement.textContent = securityDescriptions[level] || securityDescriptions.medium;
                    descElement.style.color = level === 'high' ? '#f87171' :
                        level === 'low' ? '#4ade80' :
                            '#60a5fa';
                    descElement.setAttribute('data-level', level);
                }
            }

            // Show success notification
            showNotification(`Security level changed to ${level.toUpperCase()}!`, 'success');

            console.log(`✅ UI updated to security level: ${level}`);

            // Update state snapshot
            updatePreviousState();
        });

        // ==================== TAB EVENT HANDLERS ====================

        // Tab created
        state.electronAPI.onTabCreated((tabData) => {
            if (!state.tabs.has(tabData.id)) {
                state.tabs.set(tabData.id, tabData);
                createTabElement(tabData);
            }
        });

        // Tab closed
        state.electronAPI.onTabClosed((data) => {
            const tabEl = elements.tabBar?.querySelector(`[data-tab-id="${data.tabId}"]`);
            if (tabEl) {
                tabEl.remove();
            }

            state.tabs.delete(data.tabId);

            if (data.newActiveTabId) {
                state.activeTabId = data.newActiveTabId;
                updateActiveTab();
                updateNavigationButtons();

                // Update URL bar
                const newActiveTab = state.tabs.get(state.activeTabId);
                if (newActiveTab && elements.urlBar) {
                    elements.urlBar.value = newActiveTab.url;
                }
            }
        });

        // Tab switched
        state.electronAPI.onTabSwitched((data) => {
            state.activeTabId = data.activeTabId;
            updateActiveTab();

            // Update URL bar with active tab's URL
            const tab = state.tabs.get(data.activeTabId);
            if (tab && elements.urlBar) {
                elements.urlBar.value = tab.url;
            }

            updateNavigationButtons();
        });

        // Tab updated
        state.electronAPI.onTabUpdated((tabData) => {
            const tab = state.tabs.get(tabData.id);
            if (tab) {
                // Update tab data
                Object.assign(tab, tabData);

                // Update tab element
                const tabEl = elements.tabBar?.querySelector(`[data-tab-id="${tabData.id}"]`);
                if (tabEl) {
                    // Update loading state
                    if (tabData.loading !== undefined) {
                        tabData.loading ?
                            tabEl.classList.add('loading') :
                            tabEl.classList.remove('loading');
                    }

                    // Update title
                    if (tabData.title !== undefined) {
                        const titleEl = tabEl.querySelector('.tab-title');
                        if (titleEl) {
                            titleEl.textContent = escapeHtml(tabData.title || 'New Tab');
                        }
                    }

                    // Update favicon
                    if (tabData.favicon !== undefined) {
                        const faviconEl = tabEl.querySelector('.tab-favicon');
                        if (faviconEl) {
                            faviconEl.innerHTML = tabData.favicon ?
                                `<img src="${tabData.favicon}" alt="">` : '🌐';
                        }
                    }

                    // Update mute state
                    if (tabData.muted !== undefined) {
                        tabData.muted ?
                            tabEl.classList.add('muted') :
                            tabEl.classList.remove('muted');
                    }

                    // Update navigation buttons if this is the active tab
                    if (tabData.id === state.activeTabId) {
                        if (tabData.canGoBack !== undefined || tabData.canGoForward !== undefined) {
                            updateNavigationButtons();
                        }

                        // Update URL bar if URL changed
                        if (tabData.url !== undefined && elements.urlBar) {
                            elements.urlBar.value = tabData.url;
                        }
                    }
                }
            }
        });

        // Tab error handler
        state.electronAPI.onTabError((errorData) => {
            console.error('Tab error:', errorData);

            if (errorData.isOnionSite) {
                showNotification('Failed to load .onion site. Make sure Tor is running and connected.', 'error');
            } else {
                showNotification(`Failed to load: ${errorData.error}`, 'error');
            }
        });

        console.log('✅ Electron event handlers setup complete');
    }

    /**
     * Setup keyboard shortcuts
     */
    function setupKeyboardShortcuts() {
        document.addEventListener('keydown', (e) => {
            // Ctrl/Cmd + L to focus URL bar
            if ((e.ctrlKey || e.metaKey) && e.key === 'l') {
                e.preventDefault();
                if (elements.urlBar) {
                    elements.urlBar.focus();
                    elements.urlBar.select();
                }
            }

            // Ctrl/Cmd + R to reload
            if ((e.ctrlKey || e.metaKey) && e.key === 'r') {
                e.preventDefault();
                if (state.electronAPI) {
                    if (state.activeTabId) {
                        state.electronAPI.reloadTab(state.activeTabId);
                    } else {
                        state.electronAPI.reload();
                    }
                }
            }

            // F5 to reload
            if (e.key === 'F5') {
                e.preventDefault();
                if (state.electronAPI) {
                    if (state.activeTabId) {
                        state.electronAPI.reloadTab(state.activeTabId);
                    } else {
                        state.electronAPI.reload();
                    }
                }
            }

            // Alt + Left/Right for navigation
            if (e.altKey) {
                if (e.key === 'ArrowLeft') {
                    e.preventDefault();
                    if (state.electronAPI) {
                        if (state.activeTabId) {
                            state.electronAPI.goBackInTab(state.activeTabId);
                        } else {
                            state.electronAPI.goBack();
                        }
                    }
                } else if (e.key === 'ArrowRight') {
                    e.preventDefault();
                    if (state.electronAPI) {
                        if (state.activeTabId) {
                            state.electronAPI.goForwardInTab(state.activeTabId);
                        } else {
                            state.electronAPI.goForward();
                        }
                    }
                }
            }

            // Ctrl/Cmd + T for new tab
            if ((e.ctrlKey || e.metaKey) && e.key === 't') {
                e.preventDefault();

                if (elements.newTabBtn && !elements.newTabBtn.disabled) {
                    // Trigger the debounced handler
                    elements.newTabBtn.click();
                }
            }

            // Ctrl/Cmd + W to close tab
            if ((e.ctrlKey || e.metaKey) && e.key === 'w') {
                e.preventDefault();
                if (state.activeTabId && state.electronAPI) {
                    closeTab(state.activeTabId);
                }
            }

            // Ctrl/Cmd + Shift + T for new identity
            if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 't') {
                e.preventDefault();
                if (state.torRunning && state.electronAPI) {
                    requestNewIdentity();
                }
            }

            // Escape to close dashboard
            if (e.key === 'Escape' && state.dashboardOpen) {
                e.preventDefault();
                if (elements.dashboardModal) {
                    elements.dashboardModal.classList.remove('active');
                    state.dashboardOpen = false;
                    if (state.electronAPI) {
                        state.electronAPI.toggleViewVisibility(true);
                    }
                }
            }
        });
    }

    // ==================== MAIN INITIALIZATION ====================

    /**
     * Initialize the application
     */
    async function initialize() {
        console.log('🚀 Initializing Tor Browser...');

        try {
            // Add notification styles
            const style = document.createElement('style');
            style.textContent = notificationStyles;
            document.head.appendChild(style);

            // Initialize DOM elements
            initializeElements();

            // Initialize Electron API
            initializeElectronAPI();

            // Set initial status
            if (elements.status) {
                elements.status.textContent = 'Basic Browser';
                elements.status.classList.remove('connected');
            }

            // Initialize tabs
            await initializeTabs();

            // Get initial history state (for non-tab mode)
            try {
                if (state.electronAPI && !state.activeTabId) {
                    const historyState = await state.electronAPI.getHistoryState();
                    updateNavButtons(historyState.canGoBack, historyState.canGoForward);
                }
            } catch (error) {
                console.error('Error getting history state:', error);
            }

            // Initialize state
            await checkInitialTorStatus();
            await checkInitialSecurityLevel();

            // Set initial state snapshot
            updatePreviousState();

            // Setup all event listeners
            setupUrlBarListeners();
            setupTabListeners();
            setupWindowControlListeners();
            setupDashboardListeners();
            setupElectronEventHandlers();
            setupKeyboardShortcuts();

            console.log('✅ Tor Browser initialized successfully');
        } catch (error) {
            console.error('❌ Failed to initialize Tor Browser:', error);
            showNotification(`Failed to initialize: ${error.message}`, 'error');
        }
    }

    // ==================== PUBLIC API ====================

    return {
        // Public methods
        initialize,
        startTorDaemon,
        stopTorDaemon,
        requestNewIdentity,
        setSecurityLevel,
        clearCache,
        clearCookies,
        showNotification,
        // Tab methods
        switchToTab,
        closeTab,
        createTabElement,
        updateActiveTab,
        updateNavigationButtons,

        // State getters (for debugging)
        getState: () => ({ ...state }),
        getElements: () => ({ ...elements })
    };
})();

// ==================== DOCUMENT READY ====================

document.addEventListener('DOMContentLoaded', () => {
    TorBrowser.initialize().catch(error => {
        console.error('Failed to initialize Tor Browser:', error);
    });
});

// Make TorBrowser available globally for debugging
window.TorBrowser = TorBrowser;