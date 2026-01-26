// Get DOM elements
const urlBar = document.getElementById('urlBar');
const backBtn = document.getElementById('backBtn');
const forwardBtn = document.getElementById('forwardBtn');
const reloadBtn = document.getElementById('reloadBtn');
const dashboardBtn = document.getElementById('dashboardBtn');
const status = document.getElementById('status');

// Window control elements
const minimizeBtn = document.getElementById('minimizeBtn');
const maximizeBtn = document.getElementById('maximizeBtn');
const closeBtn = document.getElementById('closeBtn');

// Initialize state
let torRunning = false;
let currentCircuit = null;
let currentSecurityLevel = 'medium';

// ==================== EVENT LISTENERS ====================

// Handle URL input
urlBar.addEventListener('keypress', async (e) => {
    if (e.key === 'Enter') {
        const url = urlBar.value.trim();
        if (url) {
            // Check if Tor is running for .onion sites
            if (url.includes('.onion') && !torRunning) {
                const startTor = confirm('This is a .onion site. Tor is not running. Start Tor?');
                if (startTor) {
                    await startTorDaemon();
                } else {
                    return;
                }
            }

            const result = await window.electronAPI.loadUrl(url);
            if (result.success) {
                urlBar.value = result.url;
            } else {
                alert('Failed to load: ' + result.error);
            }
        }
    }
});

// Navigation buttons
backBtn.addEventListener('click', () => {
    window.electronAPI.goBack();
});

forwardBtn.addEventListener('click', () => {
    window.electronAPI.goForward();
});

reloadBtn.addEventListener('click', () => {
    window.electronAPI.reload();
});

// Window control buttons
minimizeBtn.addEventListener('click', () => {
    window.electronAPI.windowMinimize();
});

maximizeBtn.addEventListener('click', () => {
    window.electronAPI.windowMaximize();
});

closeBtn.addEventListener('click', () => {
    window.electronAPI.windowClose();
});

// ==================== EVENT HANDLERS ====================

// Listen for URL changes
window.electronAPI.onUrlChanged((url) => {
    urlBar.value = url;
    updateNavButtons();
});

// Listen for Tor status changes
window.electronAPI.onTorStatusChanged(async (statusText) => {
    console.log('Tor status changed:', statusText);

    if (statusText === 'connected') {
        torRunning = true;
        status.textContent = 'Connected';
        status.classList.add('connected');

        // Get circuit info when Tor connects
        const circuit = await window.electronAPI.getCircuitInfo();
        updateCircuitDisplay(circuit);
        updateDashboardDisplay();

    } else if (statusText === 'disconnected') {
        torRunning = false;
        status.textContent = 'Disconnected';
        status.classList.remove('connected');
        currentCircuit = null;

        // Close popup if open
        const circuitPopup = document.getElementById('circuitPopup');
        if (circuitPopup) circuitPopup.classList.remove('active');

        updateDashboardDisplay();
    } else if (statusText === 'new_identity') {
        // Refresh circuit info after new identity
        const circuit = await window.electronAPI.getCircuitInfo();
        updateCircuitDisplay(circuit);
        updateDashboardDisplay();
        alert('New Tor identity created!');
    }
});

// Listen for circuit changes
window.electronAPI.onCircuitChanged((circuitData) => {
    updateCircuitDisplay({ success: true, circuit: circuitData });
    updateDashboardDisplay();
});

// Listen for page title changes
window.electronAPI.onPageTitleChanged((title) => {
    document.title = `${title} - Tor Browser`;
});

// ==================== TOR FUNCTIONS ====================

async function startTorDaemon() {
    status.textContent = '● Starting Tor...';

    try {
        const result = await window.electronAPI.startTor();
        if (result.success) {
            console.log('Tor started successfully:', result.message);
            updateDashboardDisplay();
        } else {
            alert('Failed to start Tor: ' + result.error);
            status.textContent = '● Tor Failed';
        }
    } catch (error) {
        console.error('Error starting Tor:', error);
        status.textContent = '● Error';
    }
}

async function stopTorDaemon() {
    status.textContent = '● Stopping Tor...';

    try {
        const result = await window.electronAPI.stopTor();
        if (result.success) {
            console.log('Tor stopped successfully');
            updateDashboardDisplay();
        } else {
            alert('Failed to stop Tor: ' + result.error);
        }
    } catch (error) {
        console.error('Error stopping Tor:', error);
    }
}

async function requestNewIdentity() {
    if (!torRunning) {
        alert('Tor is not running. Start Tor first.');
        return;
    }

    try {
        const result = await window.electronAPI.newIdentity();
        if (result.success) {
            console.log('New identity created:', result.message);
        } else {
            alert('Failed to create new identity: ' + result.error);
        }
    } catch (error) {
        console.error('Error creating new identity:', error);
    }
}

// ==================== DASHBOARD FUNCTIONS ====================

function updateDashboardDisplay() {
    // Hide the website content so the modal is visible
    window.electronAPI.toggleViewVisibility(false);
    // Update Tor toggle button
    const torToggleBtn = document.getElementById('dashboardTorToggleBtn');
    const newIdentityBtn = document.getElementById('dashboardNewIdentityBtn');

    if (torToggleBtn) {
        if (torRunning) {
            torToggleBtn.textContent = 'Stop Tor';
            torToggleBtn.classList.remove('primary');
            torToggleBtn.classList.add('secondary');
            if (newIdentityBtn) newIdentityBtn.disabled = false;
        } else {
            torToggleBtn.textContent = 'Start Tor';
            torToggleBtn.classList.remove('secondary');
            torToggleBtn.classList.add('primary');
            if (newIdentityBtn) newIdentityBtn.disabled = true;
        }
    }

    // Update circuit display in dashboard
    const circuitInfo = document.getElementById('dashboardCircuitInfo');
    if (circuitInfo) {
        if (currentCircuit && currentCircuit.nodes) {
            const countries = currentCircuit.nodes.map(n => n.country || '🌐').join(' → ');
            const nodeCount = currentCircuit.nodes.length;
            circuitInfo.textContent = `Circuit: ${countries} (${nodeCount} hops)`;
            circuitInfo.title = `Circuit ID: ${currentCircuit.id || 'Unknown'}`;
        } else {
            circuitInfo.textContent = 'Circuit: Not connected';
            circuitInfo.title = 'Click for details';
        }
    }

    // Update circuit stats in dashboard
    const circuitId = document.getElementById('dashboardCircuitId');
    const circuitHops = document.getElementById('dashboardCircuitHops');
    const circuitStatus = document.getElementById('dashboardCircuitStatus');

    if (circuitId) circuitId.textContent = currentCircuit?.id || '-';
    if (circuitHops) circuitHops.textContent = currentCircuit?.nodes?.length || 0;
    if (circuitStatus) circuitStatus.textContent = currentCircuit?.status || 'Inactive';

    // Update circuit visualization in dashboard
    updateDashboardCircuitVisualization();

    // Update security level buttons
    const securityLow = document.getElementById('dashboardSecurityLow');
    const securityMedium = document.getElementById('dashboardSecurityMedium');
    const securityHigh = document.getElementById('dashboardSecurityHigh');

    if (securityLow && securityMedium && securityHigh) {
        securityLow.classList.toggle('active', currentSecurityLevel === 'low');
        securityMedium.classList.toggle('active', currentSecurityLevel === 'medium');
        securityHigh.classList.toggle('active', currentSecurityLevel === 'high');
    }
}

function updateDashboardCircuitVisualization() {
    const nodes = document.querySelectorAll('.circuit-node-dashboard');
    const flags = document.querySelectorAll('.node-flag-dashboard');
    const infos = document.querySelectorAll('.node-info-dashboard');

    if (currentCircuit && currentCircuit.nodes) {
        currentCircuit.nodes.forEach((node, index) => {
            if (flags[index]) {
                flags[index].textContent = node.country || '🌐';
            }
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

            if (flags[index]) flags[index].textContent = '🌐';
            if (infos[index]) {
                infos[index].textContent = nodeType;
                infos[index].title = '';
            }
        });
    }
}

// ==================== SECURITY FUNCTIONS ====================

async function setSecurityLevel(level) {
    try {
        const result = await window.electronAPI.setSecurityLevel(level);
        if (result.success) {
            currentSecurityLevel = level;
            updateDashboardDisplay();
            console.log(`Security level set to ${level}`);
        } else {
            alert('Failed to set security level: ' + result.error);
        }
    } catch (error) {
        console.error('Error setting security level:', error);
    }
}

async function clearCache() {
    try {
        const result = await window.electronAPI.clearCache();
        if (result.success) {
            console.log('Cache cleared');
            alert('Cache cleared successfully');
        } else {
            alert('Failed to clear cache: ' + result.error);
        }
    } catch (error) {
        console.error('Error clearing cache:', error);
    }
}

async function clearCookies() {
    try {
        const result = await window.electronAPI.clearCookies();
        if (result.success) {
            console.log('Cookies cleared');
            alert('Cookies cleared successfully');
        } else {
            alert('Failed to clear cookies: ' + result.error);
        }
    } catch (error) {
        console.error('Error clearing cookies:', error);
    }
}

// ==================== CIRCUIT FUNCTIONS ====================

function updateCircuitDisplay(circuitResult) {
    if (!circuitResult.success || !circuitResult.circuit) {
        currentCircuit = null;
        return;
    }
    currentCircuit = circuitResult.circuit;
}

function updateCircuitPopup() {
    if (!currentCircuit || !currentCircuit.nodes) {
        // Reset popup to default state
        const nodeElements = document.querySelectorAll('.circuit-node');
        nodeElements.forEach((nodeElement, index) => {
            const flagEl = nodeElement.querySelector('.node-flag');
            const nicknameEl = nodeElement.querySelector('.node-nickname');
            const ipEl = nodeElement.querySelector('.node-ip');

            let nodeType = 'Guard Node';
            if (index === 1) nodeType = 'Middle Node';
            if (index === 2) nodeType = 'Exit Node';

            if (flagEl) flagEl.textContent = '🌐';
            if (nicknameEl) nicknameEl.textContent = nodeType;
            if (ipEl) ipEl.textContent = 'Not connected';
        });

        // Reset stats
        const circuitId = document.getElementById('circuitId');
        const circuitHops = document.getElementById('circuitHops');
        const circuitStatus = document.getElementById('circuitStatus');
        if (circuitId) circuitId.textContent = '-';
        if (circuitHops) circuitHops.textContent = '3';
        if (circuitStatus) circuitStatus.textContent = 'Active';

        return;
    }

    const nodeElements = document.querySelectorAll('.circuit-node');

    // Update each node with circuit info
    currentCircuit.nodes.forEach((node, index) => {
        if (nodeElements[index]) {
            const flagEl = nodeElements[index].querySelector('.node-flag');
            const nicknameEl = nodeElements[index].querySelector('.node-nickname');
            const ipEl = nodeElements[index].querySelector('.node-ip');

            let nodeType = 'Guard Node';
            if (index === 1) nodeType = 'Middle Node';
            if (index === 2) nodeType = 'Exit Node';

            if (flagEl) flagEl.textContent = node.country || '🌐';
            if (nicknameEl) nicknameEl.textContent = node.nickname || nodeType;
            if (ipEl) ipEl.textContent = node.ip || 'IP hidden';
        }
    });

    // Update popup stats
    const circuitId = document.getElementById('circuitId');
    const circuitHops = document.getElementById('circuitHops');
    const circuitStatus = document.getElementById('circuitStatus');

    if (circuitId) circuitId.textContent = currentCircuit.id || '-';
    if (circuitHops) circuitHops.textContent = currentCircuit.nodes ? currentCircuit.nodes.length : 3;
    if (circuitStatus) circuitStatus.textContent = currentCircuit.status || 'Active';
}

// ==================== HELPER FUNCTIONS ====================

async function updateNavButtons() {
    // You could add logic here to enable/disable back/forward buttons
    // based on browser history (would need additional IPC methods)
    const url = await window.electronAPI.getUrl();
    console.log('Current URL:', url);
}

// Initial status
status.textContent = '● Basic Browser';
status.classList.remove('connected');

// Initial Tor check
async function checkInitialTorStatus() {
    try {
        const torStatus = await window.electronAPI.getTorStatus();
        if (torStatus.running) {
            torRunning = true;
            status.textContent = '● Tor Connected';
            status.classList.add('connected');

            // Get initial circuit info
            const circuit = await window.electronAPI.getCircuitInfo();
            updateCircuitDisplay(circuit);
        } else {
            torRunning = false;
        }

        // Get current security level
        const securityResult = await window.electronAPI.getSecurityLevel();
        currentSecurityLevel = securityResult.level;

        updateDashboardDisplay();

    } catch (error) {
        console.error('Error checking initial Tor status:', error);
    }
}

// Setup dashboard event listeners (called once on load)
function setupDashboardListeners() {
    // Dashboard button - toggle dashboard modal
    const dashboardBtn = document.getElementById('dashboardBtn');
    if (dashboardBtn) {
        dashboardBtn.addEventListener('click', () => {
            const dashboardModal = document.getElementById('dashboardModal');
            if (dashboardModal) {
                dashboardModal.classList.add('active');
                updateDashboardDisplay();
            }
        });
    }

    const dashboardModal = document.getElementById('dashboardModal');
    const closeDashboardBtn = document.getElementById('closeDashboardBtn');
    const torToggleBtn = document.getElementById('dashboardTorToggleBtn');
    const newIdentityBtn = document.getElementById('dashboardNewIdentityBtn');
    const securityLow = document.getElementById('dashboardSecurityLow');
    const securityMedium = document.getElementById('dashboardSecurityMedium');
    const securityHigh = document.getElementById('dashboardSecurityHigh');
    const clearCacheBtn = document.getElementById('dashboardClearCacheBtn');
    const clearCookiesBtn = document.getElementById('dashboardClearCookiesBtn');
    const circuitInfo = document.getElementById('dashboardCircuitInfo');

    // Close dashboard
    if (closeDashboardBtn) {
        closeDashboardBtn.addEventListener('click', () => {
            if (dashboardModal) {
                dashboardModal.classList.remove('active');
                // Restore the website content
                window.electronAPI.toggleViewVisibility(true);
            }
        });
    }

    // Close dashboard when clicking outside
    if (dashboardModal) {
        dashboardModal.addEventListener('click', (e) => {
            if (e.target === dashboardModal) {
                dashboardModal.classList.remove('active');
            }
        });
    }

    // Tor toggle
    if (torToggleBtn) {
        torToggleBtn.addEventListener('click', async () => {
            if (torRunning) {
                await stopTorDaemon();
            } else {
                await startTorDaemon();
            }
        });
    }

    // New identity
    if (newIdentityBtn) {
        newIdentityBtn.addEventListener('click', requestNewIdentity);
    }

    // Security levels
    if (securityLow) {
        securityLow.addEventListener('click', () => setSecurityLevel('low'));
    }
    if (securityMedium) {
        securityMedium.addEventListener('click', () => setSecurityLevel('medium'));
    }
    if (securityHigh) {
        securityHigh.addEventListener('click', () => setSecurityLevel('high'));
    }

    // Clear cache
    if (clearCacheBtn) {
        clearCacheBtn.addEventListener('click', clearCache);
    }

    // Clear cookies
    if (clearCookiesBtn) {
        clearCookiesBtn.addEventListener('click', clearCookies);
    }
}

// Run setup after DOM is fully loaded
document.addEventListener('DOMContentLoaded', () => {
    checkInitialTorStatus();
    setupDashboardListeners();

    // Initial dashboard update
    updateDashboardDisplay();
});

// Keyboard shortcuts
document.addEventListener('keydown', (e) => {
    // Ctrl/Cmd + L to focus URL bar
    if ((e.ctrlKey || e.metaKey) && e.key === 'l') {
        e.preventDefault();
        urlBar.focus();
        urlBar.select();
    }

    // Ctrl/Cmd + R to reload
    if ((e.ctrlKey || e.metaKey) && e.key === 'r') {
        e.preventDefault();
        window.electronAPI.reload();
    }

    // F5 to reload
    if (e.key === 'F5') {
        e.preventDefault();
        window.electronAPI.reload();
    }

    // Alt + Left/Right for navigation
    if (e.altKey) {
        if (e.key === 'ArrowLeft') {
            e.preventDefault();
            window.electronAPI.goBack();
        } else if (e.key === 'ArrowRight') {
            e.preventDefault();
            window.electronAPI.goForward();
        }
    }

    // Ctrl/Cmd + T for new identity (Tor shortcut)
    if ((e.ctrlKey || e.metaKey) && e.key === 't') {
        e.preventDefault();
        if (torRunning) {
            requestNewIdentity();
        }
    }

    // Escape to close modals
    if (e.key === 'Escape') {
        const circuitPopup = document.getElementById('circuitPopup');
        const dashboardModal = document.getElementById('dashboardModal');

        if (circuitPopup && circuitPopup.classList.contains('active')) {
            e.preventDefault();
            circuitPopup.classList.remove('active');
        }

        if (dashboardModal && dashboardModal.classList.contains('active')) {
            e.preventDefault();
            dashboardModal.classList.remove('active');
        }
    }
});