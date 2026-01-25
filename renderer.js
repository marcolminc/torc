// Get DOM elements
const urlBar = document.getElementById('urlBar');
const backBtn = document.getElementById('backBtn');
const forwardBtn = document.getElementById('forwardBtn');
const reloadBtn = document.getElementById('reloadBtn');
const dashboardBtn = document.getElementById('dashboardBtn');
const status = document.getElementById('status');

// Handle URL input
urlBar.addEventListener('keypress', async (e) => {
    if (e.key === 'Enter') {
        const url = urlBar.value.trim();
        if (url) {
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

// Dashboard button (placeholder for Step 5)
dashboardBtn.addEventListener('click', () => {
    alert('Dashboard coming in Step 5!');
});

// Listen for URL changes
window.electronAPI.onUrlChanged((url) => {
    urlBar.value = url;
    // Update navigation button states (simplified for now)
});

// Initial status
status.textContent = '● Step 1: Basic Browser';
status.classList.remove('connected');