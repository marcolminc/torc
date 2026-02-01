// cookie-isolation.js - Updated version
const { session } = require('electron');
const MAX_ACTIVE_PARTITIONS = 10;
class CookieIsolation {
    constructor() {
        console.log('🍪 CookieIsolation initialized');
        this.currentPartition = null;
        this.partitionCache = new Map();
        this.activePartitions = new Map(); // Track active partition sessions
        this.mainWindow = null;
    }

    /**
     * Set main window reference
     */
    setMainWindow(window) {
        this.mainWindow = window;
        console.log('🍪 Main window reference set');
    }

    /**
     * Create or get partition for a URL
     */
    getPartitionForUrl(url) {
        try {
            const urlObj = new URL(url);
            const origin = urlObj.origin;

            // Check cache first
            if (this.partitionCache.has(origin)) {
                const partitionName = this.partitionCache.get(origin);
                // Also set as current when retrieving from cache
                this.setCurrentPartition(partitionName);
                return partitionName;
            }

            // Simple hash for partition name
            let hash = 0;
            for (let i = 0; i < origin.length; i++) {
                hash = ((hash << 5) - hash) + origin.charCodeAt(i);
                hash = hash & hash;
            }

            const partitionName = `persist:tor-${Math.abs(hash)}`;
            console.log(`🍪 Partition for ${origin}: ${partitionName}`);

            // Cache it
            this.partitionCache.set(origin, partitionName);

            // Set as current when creating new partition
            this.setCurrentPartition(partitionName);

            return partitionName;
        } catch (error) {
            console.error('🍪 Failed to create partition:', error);
            const defaultPartition = 'persist:tor-default';
            this.setCurrentPartition(defaultPartition);
            return defaultPartition;
        }
    }

    /**
     * Set current partition
     */
    setCurrentPartition(partitionName) {
        this.currentPartition = partitionName;
        console.log(`🍪 Current partition set to: ${partitionName}`);

        // Clean up old partitions if we have too many
        if (this.activePartitions.size > MAX_ACTIVE_PARTITIONS) {
            this.cleanupOldPartitions();
        }

        // Store the session for this partition
        if (!this.activePartitions.has(partitionName)) {
            try {
                const partitionSession = session.fromPartition(partitionName);
                this.activePartitions.set(partitionName, partitionSession);
            } catch (error) {
                console.error(`🍪 Failed to get session for partition ${partitionName}:`, error);
            }
        }
    }


    /**
     * Get current partition
     */
    getCurrentPartition() {
        return this.currentPartition;
    }

    /**
     * Get session for current partition
     */
    getCurrentSession() {
        if (!this.currentPartition) return null;
        return this.activePartitions.get(this.currentPartition) || null;
    }

    cleanupOldPartitions() {
        // Remove oldest partitions (simple LRU implementation)
        const keys = Array.from(this.activePartitions.keys());
        const toRemove = keys.slice(0, keys.length - MAX_ACTIVE_PARTITIONS + 5);

        toRemove.forEach(key => {
            if (key !== this.currentPartition) {
                this.activePartitions.delete(key);
                console.log(`🍪 Removed inactive partition from cache: ${key}`);
            }
        });
    }

    /**
     * Apply isolation based on security level
     */
    async apply(level, session) {
        console.log(`🍪 Applying cookie isolation level: ${level}`);

        // For now, just track the level
        // Real isolation happens in getPartitionForUrl() and setCurrentPartition()
        return true;
    }

    /**
     * Clear all partitions
     */
    async clearAllPartitions() {
        console.log('🍪 Clearing all partitions...');

        for (const [origin, partitionName] of this.partitionCache) {
            try {
                const partitionSession = session.fromPartition(partitionName);
                await partitionSession.clearStorageData({
                    storages: ['cookies', 'localstorage', 'indexdb', 'websql', 'shadercache', 'serviceworkers']
                });
                console.log(`🍪 Cleared partition: ${partitionName}`);
            } catch (error) {
                console.error(`🍪 Failed to clear partition ${partitionName}:`, error);
            }
        }

        this.partitionCache.clear();
        this.activePartitions.clear();
        this.currentPartition = null;
        console.log('🍪 All partitions cleared');
    }

    /**
     * Debug: List all partitions
     */
    listPartitions() {
        const partitions = [];
        for (const [origin, partition] of this.partitionCache) {
            partitions.push({ origin, partition });
        }
        return partitions;
    }
}

module.exports = CookieIsolation;