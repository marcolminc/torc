// history-manager.js
const fs = require('fs').promises;
const path = require('path');

class HistoryEntry {
    constructor(url, title = '', metadata = {}) {
        this.id = Date.now() + '-' + Math.random().toString(36).substr(2, 9);
        this.url = url;
        this.title = title || this.extractTitleFromUrl(url);
        this.timestamp = Date.now();
        this.visitCount = 1;
        this.lastVisit = Date.now();
        this.favicon = this.generateFaviconUrl(url);
        this.tags = [];
        this.metadata = {
            referrer: metadata.referrer || null,
            securityLevel: metadata.securityLevel || 'medium',
            circuitId: metadata.circuitId || null,
            ...metadata
        };
    }

    extractTitleFromUrl(url) {
        try {
            const urlObj = new URL(url);
            const hostname = urlObj.hostname;

            // Clean up hostname for display
            if (hostname.startsWith('www.')) {
                return hostname.substring(4);
            }

            // For .onion sites, show the onion address
            if (hostname.endsWith('.onion')) {
                return hostname;
            }

            // For regular sites, show domain
            return hostname.split('.')[0];
        } catch {
            return url;
        }
    }

    generateFaviconUrl(url) {
        try {
            if (url.includes('.onion')) {
                // Return a local asset or a generic onion icon string
                // Do not attempt to fetch from clear-net resolvers
                return '🧅'; // Or a base64 encoded string of an onion logo
            }
            return `https://www.google.com/s2/favicons?domain=${new URL(url).hostname}`;
        } catch {
            return null;
        }
    }

    incrementVisit() {
        this.visitCount++;
        this.lastVisit = Date.now();
    }

    updateTitle(title) {
        if (title && title.trim()) {
            this.title = title.trim();
        }
    }

    addTag(tag) {
        if (!this.tags.includes(tag)) {
            this.tags.push(tag);
        }
    }

    removeTag(tag) {
        this.tags = this.tags.filter(t => t !== tag);
    }

    toJSON() {
        return {
            id: this.id,
            url: this.url,
            title: this.title,
            timestamp: this.timestamp,
            visitCount: this.visitCount,
            lastVisit: this.lastVisit,
            favicon: this.favicon,
            tags: [...this.tags],
            metadata: { ...this.metadata }
        };
    }
}

class HistoryManager {
    constructor(app) {
        this.app = app;
        this.historyFilePath = path.join(app.getPath('userData'), 'history.json');
        this.state = {
            navigation: {
                back: [],
                forward: [],
                current: null
            },
            recent: [],      // Last 10 visits (for dropdown)
            complete: [],    // Full history (persisted)
            settings: {
                maxRecent: 10,
                maxComplete: 1000, // Increased for better history retention
                retainDays: 30,    // Keep history for 30 days
                enabled: true
            }
        };
        this.isSaving = false;
        this.pendingSave = false;

        this.initialize();
    }

    async initialize() {
        try {
            await this.loadHistory();
            this.cleanOldEntries();
            console.log('✅ History Manager initialized');
        } catch (error) {
            console.error('❌ Failed to initialize History Manager:', error);
        }
    }

    async loadHistory() {
        try {
            const data = await fs.readFile(this.historyFilePath, 'utf8');
            const saved = JSON.parse(data);

            // Merge with current state
            this.state = {
                ...this.state,
                ...saved,
                settings: { ...this.state.settings, ...(saved.settings || {}) }
            };

            // Ensure arrays exist
            this.state.recent = this.state.recent || [];
            this.state.complete = this.state.complete || [];

            // Sort complete history by lastVisit (newest first)
            this.state.complete.sort((a, b) => b.lastVisit - a.lastVisit);

            // Ensure recent history is populated from complete
            this.state.recent = this.state.complete.slice(0, this.state.settings.maxRecent)
                .map(entry => ({
                    id: entry.id,
                    url: entry.url,
                    title: entry.title,
                    timestamp: entry.lastVisit,
                    favicon: entry.favicon
                }));

            console.log(`📚 Loaded ${this.state.complete.length} history entries`);
        } catch (error) {
            if (error.code !== 'ENOENT') {
                console.error('Failed to load history:', error);
            }
            // File doesn't exist yet, start fresh
            console.log('Starting with fresh history');
        }
    }

    async saveHistory() {
        // Don't save if already saving
        if (this.isSaving) {
            this.pendingSave = true;
            return;
        }

        this.isSaving = true;

        try {
            const data = {
                recent: this.state.recent.slice(0, this.state.settings.maxRecent),
                complete: this.state.complete.slice(0, this.state.settings.maxComplete),
                settings: this.state.settings,
                version: '1.1',
                lastSaved: Date.now()
            };

            // Write to temporary file first to prevent corruption
            const tempPath = this.historyFilePath + '.tmp';
            await fs.writeFile(tempPath, JSON.stringify(data, null, 2));

            // Move temp file to actual file (atomic operation)
            await fs.rename(tempPath, this.historyFilePath);

            console.log(`💾 Saved history (${this.state.complete.length} entries)`);
        } catch (error) {
            console.error('Failed to save history:', error);
        } finally {
            this.isSaving = false;

            // If there's a pending save, process it
            if (this.pendingSave) {
                this.pendingSave = false;
                setTimeout(() => this.saveHistory(), 100);
            }
        }
    }

    // ==================== CORE HISTORY MANAGEMENT ====================

    async addVisit(url, title = '', metadata = {}) {
        if (!this.state.settings.enabled) return null;

        // Skip certain URLs
        if (!url || url.startsWith('about:') || url.startsWith('chrome:')) {
            return null;
        }

        console.log(`📝 Adding to history: ${url}`);

        // Update navigation stack
        if (this.state.navigation.current && this.state.navigation.current !== url) {
            this.state.navigation.back.push(this.state.navigation.current);
        }
        this.state.navigation.current = url;
        this.state.navigation.forward = [];

        // Check if URL exists in complete history
        let entry = this.state.complete.find(e => e.url === url);

        if (entry) {
            // Update existing entry
            entry.incrementVisit();
            entry.updateTitle(title);
            entry.metadata = { ...entry.metadata, ...metadata };

            // Move to front (most recent)
            this.state.complete = this.state.complete.filter(e => e.url !== url);
            this.state.complete.unshift(entry);
        } else {
            // Create new entry
            entry = new HistoryEntry(url, title, metadata);
            this.state.complete.unshift(entry);

            // Trim if too many entries
            if (this.state.complete.length > this.state.settings.maxComplete) {
                this.state.complete = this.state.complete.slice(0, this.state.settings.maxComplete);
            }
        }

        // Update recent history (for dropdown)
        this.updateRecentHistory(entry);

        // Save immediately
        await this.saveHistory();

        return entry;
    }

    updateRecentHistory(entry) {
        // Remove if already exists in recent
        this.state.recent = this.state.recent.filter(e => e.url !== entry.url);

        // Add to beginning
        this.state.recent.unshift({
            id: entry.id,
            url: entry.url,
            title: entry.title,
            timestamp: entry.lastVisit,
            favicon: entry.favicon
        });

        // Keep only recent entries
        if (this.state.recent.length > this.state.settings.maxRecent) {
            this.state.recent = this.state.recent.slice(0, this.state.settings.maxRecent);
        }
    }

    // ==================== QUERY METHODS ====================

    getRecentHistory(limit = this.state.settings.maxRecent) {
        return this.state.recent.slice(0, limit).map(entry => ({
            id: entry.id,
            url: entry.url,
            title: entry.title,
            timestamp: entry.timestamp,
            favicon: entry.favicon,
            timeAgo: this.getTimeAgo(entry.timestamp)
        }));
    }

    getCompleteHistory(limit = 100) {
        return this.state.complete.slice(0, limit);
    }

    async searchHistory(query, options = {}) {
        const {
            limit = 50,
            fromDate = null,
            toDate = null,
            tags = [],
            sortBy = 'lastVisit',
            sortOrder = 'desc'
        } = options;

        let results = this.state.complete.filter(entry => {
            // Date filtering
            if (fromDate && entry.lastVisit < fromDate) return false;
            if (toDate && entry.lastVisit > toDate) return false;

            // Tag filtering
            if (tags.length > 0) {
                const hasAllTags = tags.every(tag => entry.tags.includes(tag));
                if (!hasAllTags) return false;
            }

            // Text search
            if (!query) return true;

            const searchText = query.toLowerCase();
            return entry.url.toLowerCase().includes(searchText) ||
                entry.title.toLowerCase().includes(searchText) ||
                entry.tags.some(tag => tag.toLowerCase().includes(searchText));
        });

        // Sorting
        results.sort((a, b) => {
            const multiplier = sortOrder === 'desc' ? -1 : 1;

            switch (sortBy) {
                case 'title':
                    return multiplier * a.title.localeCompare(b.title);
                case 'url':
                    return multiplier * a.url.localeCompare(b.url);
                case 'visitCount':
                    return multiplier * (a.visitCount - b.visitCount);
                case 'lastVisit':
                default:
                    return multiplier * (a.lastVisit - b.lastVisit);
            }
        });

        return results.slice(0, limit);
    }

    getEntryById(id) {
        return this.state.complete.find(entry => entry.id === id);
    }

    getEntryByUrl(url) {
        return this.state.complete.find(entry => entry.url === url);
    }

    getStats() {
        const now = Date.now();
        const oneDayAgo = now - (24 * 60 * 60 * 1000);
        const oneWeekAgo = now - (7 * 24 * 60 * 60 * 1000);

        const todayVisits = this.state.complete.filter(e => e.lastVisit >= oneDayAgo).length;
        const weekVisits = this.state.complete.filter(e => e.lastVisit >= oneWeekAgo).length;

        const topSites = [...this.state.complete]
            .sort((a, b) => b.visitCount - a.visitCount)
            .slice(0, 5)
            .map(entry => ({
                url: entry.url,
                title: entry.title,
                visits: entry.visitCount,
                favicon: entry.favicon
            }));

        return {
            totalEntries: this.state.complete.length,
            recentEntries: this.state.recent.length,
            todayVisits,
            weekVisits,
            topSites,
            oldestEntry: this.state.complete.length > 0 ?
                new Date(this.state.complete[this.state.complete.length - 1].timestamp) : null,
            settings: { ...this.state.settings }
        };
    }

    getTimeAgo(timestamp) {
        const now = Date.now();
        const diff = now - timestamp;

        const minutes = Math.floor(diff / 60000);
        const hours = Math.floor(diff / 3600000);
        const days = Math.floor(diff / 86400000);

        if (minutes < 1) return 'just now';
        if (minutes < 60) return `${minutes}m ago`;
        if (hours < 24) return `${hours}h ago`;
        if (days < 7) return `${days}d ago`;

        return new Date(timestamp).toLocaleDateString();
    }

    // ==================== MAINTENANCE METHODS ====================

    cleanOldEntries() {
        if (!this.state.settings.retainDays) return;

        const cutoff = Date.now() - (this.state.settings.retainDays * 24 * 60 * 60 * 1000);
        const oldCount = this.state.complete.length;

        this.state.complete = this.state.complete.filter(entry => entry.lastVisit >= cutoff);

        // Also clean recent
        this.state.recent = this.state.recent.filter(entry => entry.timestamp >= cutoff);

        const removed = oldCount - this.state.complete.length;
        if (removed > 0) {
            console.log(`🧹 Cleaned ${removed} old history entries`);
            this.saveHistory(); // Save after cleaning
        }
    }

    async clearHistory(options = {}) {
        const { recent = false, complete = false, olderThan = null } = options;

        let clearedCount = 0;

        if (recent) {
            clearedCount += this.state.recent.length;
            this.state.recent = [];
        }

        if (complete) {
            if (olderThan) {
                const oldCount = this.state.complete.length;
                this.state.complete = this.state.complete.filter(
                    entry => entry.lastVisit >= olderThan
                );
                clearedCount += (oldCount - this.state.complete.length);
            } else {
                clearedCount += this.state.complete.length;
                this.state.complete = [];
            }
        }

        if (clearedCount > 0) {
            await this.saveHistory();
            return { success: true, clearedCount };
        }

        return { success: true, clearedCount: 0 };
    }

    // ==================== UTILITY METHODS ====================

    async updatePageTitle(url, title) {
        const entry = this.getEntryByUrl(url);
        if (entry) {
            entry.updateTitle(title);

            // Also update in recent if present
            const recentEntry = this.state.recent.find(e => e.url === url);
            if (recentEntry) {
                recentEntry.title = title;
            }
            // Save the updated title
            await this.saveHistory();
        }
    }

    canGoBack() {
        return this.state.navigation.back.length > 0 ||
            (this.state.navigation.current && this.state.complete.length > 1);
    }

    canGoForward() {
        return this.state.navigation.forward.length > 0;
    }

    async goBack() {
        if (this.state.navigation.back.length > 0) {
            const previous = this.state.navigation.back.pop();
            this.state.navigation.forward.unshift(this.state.navigation.current);
            this.state.navigation.current = previous;
            return previous;
        }
        return null;
    }

    async goForward() {
        if (this.state.navigation.forward.length > 0) {
            const next = this.state.navigation.forward.shift();
            this.state.navigation.back.push(this.state.navigation.current);
            this.state.navigation.current = next;
            return next;
        }
        return null;
    }

    // ==================== CLEANUP ====================

    async destroy() {
        // Save any pending changes
        if (this.pendingSave || this.state.complete.length > 0) {
            await this.saveHistory();
        }
        console.log('🗑️ History Manager destroyed');
    }
}

module.exports = HistoryManager;