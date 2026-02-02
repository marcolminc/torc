// cookie-security.js
/**
 * Cookie Security Levels - Controls cookie behavior based on security settings
 * Low: Allow all cookies
 * Medium: Block third-party cookies
 * High: Block all cookies
 */

const { session } = require('electron');

class CookieSecurity {
    constructor() {
        console.log('🍪 CookieSecurity initialized');
        this.activeListeners = new Map(); // Track active listeners by session
    }

    /**
     * Apply cookie security level
     * @param {string} level - 'low' | 'medium' | 'high'
     * @param {Session} session - Electron session
     */
    async apply(level, session) {
        console.log(`🍪 Applying cookie security level: ${level} to session:`, session ? 'exists' : 'missing');

        // Remove any existing listeners first
        this.removeListeners(session);

        switch (level) {
            case 'low':
                this.applyLowSecurity(session);
                break;
            case 'medium':
                this.applyMediumSecurity(session);
                break;
            case 'high':
                this.applyHighSecurity(session);
                break;
            default:
                this.applyMediumSecurity(session);
        }

        console.log(`✅ Cookie security level ${level} applied`);
        return true; // Explicit return
    }

    /**
     * Low security: No cookie restrictions
     */
    applyLowSecurity(session) {
        console.log('🍪 Low security: No cookie restrictions');
        // No listeners needed for low security
        return true;
    }

    /**
     * Medium security: Block third-party cookies
     */
    applyMediumSecurity(session) {
        console.log('🍪 Medium security: Blocking third-party cookies');

        if (!session || !session.webRequest) {
            console.warn('🍪 Session or webRequest API not available');
            return false;
        }

        // Block third-party cookies using webRequest API
        const listener = session.webRequest.onBeforeSendHeaders((details, callback) => {
            try {
                // Extract URLs
                const requestUrl = details.url;
                const firstPartyUrl = details.firstPartyUrl;

                // Skip if we don't have both URLs
                if (!requestUrl || !firstPartyUrl) {
                    callback({ cancel: false, requestHeaders: details.requestHeaders });
                    return;
                }

                // Parse URLs
                const requestHost = this.extractHostname(requestUrl);
                const firstPartyHost = this.extractHostname(firstPartyUrl);

                // Check if it's a third-party request
                if (requestHost && firstPartyHost &&
                    !this.isSameSite(requestHost, firstPartyHost)) {

                    // Remove cookie headers for third-party requests
                    const headers = { ...details.requestHeaders };
                    if (headers.cookie) {
                        console.log(`🍪 Blocking third-party cookie to ${requestHost} from ${firstPartyHost}`);
                        delete headers.cookie;
                    }

                    callback({ cancel: false, requestHeaders: headers });
                    return;
                }

                callback({ cancel: false, requestHeaders: details.requestHeaders });
            } catch (error) {
                console.error('🍪 Error in cookie blocking:', error);
                callback({ cancel: false, requestHeaders: details.requestHeaders });
            }
        });

        // Store listener for later removal
        this.activeListeners.set(session, { type: 'beforeSendHeaders', listener });
        return true;
    }

    /**
     * High security: Block all cookies (first-party and third-party)
     */
    applyHighSecurity(session) {
        console.log('🍪 High security: Blocking all cookies');

        if (!session || !session.webRequest) {
            console.warn('🍪 Session or webRequest API not available');
            return false;
        }

        // Block all cookies using webRequest API
        const beforeListener = session.webRequest.onBeforeSendHeaders((details, callback) => {
            try {
                const headers = { ...details.requestHeaders };
                if (headers.cookie) {
                    console.log(`🍪 Blocking all outgoing cookies to ${this.extractHostname(details.url)}`);
                    delete headers.cookie;
                }
                callback({ cancel: false, requestHeaders: headers });
            } catch (error) {
                console.error('🍪 Error blocking outgoing cookies:', error);
                callback({ cancel: false, requestHeaders: details.requestHeaders });
            }
        });

        // Also block incoming Set-Cookie headers
        const headersListener = session.webRequest.onHeadersReceived((details, callback) => {
            try {
                const headers = { ...details.responseHeaders };
                if (headers['set-cookie']) {
                    console.log(`🍪 Blocking incoming cookies from ${this.extractHostname(details.url)}`);
                    delete headers['set-cookie'];
                }
                callback({ cancel: false, responseHeaders: headers });
            } catch (error) {
                console.error('🍪 Error blocking incoming cookies:', error);
                callback({ cancel: false, responseHeaders: details.responseHeaders });
            }
        });

        // Store listeners for later removal
        this.activeListeners.set(session, {
            type: 'highSecurity',
            beforeListener,
            headersListener
        });
        return true;
    }

    /**
     * Extract hostname from URL
     */
    extractHostname(url) {
        try {
            const urlObj = new URL(url);
            return urlObj.hostname;
        } catch (error) {
            console.warn('🍪 Failed to parse URL:', url, error);
            return null;
        }
    }

    /**
     * Check if two hosts are same-site
     */
    isSameSite(host1, host2) {
        if (!host1 || !host2) return false;

        // Exact match
        if (host1 === host2) return true;

        // Subdomain check (e.g., blog.example.com and example.com)
        if (host1.endsWith('.' + host2) || host2.endsWith('.' + host1)) {
            return true;
        }

        // Localhost variations
        if ((host1 === 'localhost' || host1 === '127.0.0.1') &&
            (host2 === 'localhost' || host2 === '127.0.0.1')) {
            return true;
        }

        return false;
    }

    /**
     * Remove all listeners from a session
     */
    removeListeners(session) {
        if (!session) return false;

        const listenerInfo = this.activeListeners.get(session);
        if (!listenerInfo) return false;

        try {
            if (listenerInfo.type === 'beforeSendHeaders' && listenerInfo.listener) {
                session.webRequest.removeListener('onBeforeSendHeaders', listenerInfo.listener);
            } else if (listenerInfo.type === 'highSecurity') {
                if (listenerInfo.beforeListener) {
                    session.webRequest.removeListener('onBeforeSendHeaders', listenerInfo.beforeListener);
                }
                if (listenerInfo.headersListener) {
                    session.webRequest.removeListener('onHeadersReceived', listenerInfo.headersListener);
                }
            }
            console.log('🍪 Removed cookie security listeners');
            this.activeListeners.delete(session);
            return true;
        } catch (error) {
            console.warn('🍪 Error removing listeners:', error);
            return false;
        }
    }

    /**
     * Get current cookie security status
     */
    getStatus(session) {
        const listenerInfo = this.activeListeners.get(session);
        if (!listenerInfo) {
            return { level: 'low', active: false };
        }

        return {
            level: listenerInfo.type === 'highSecurity' ? 'high' : 'medium',
            active: true,
            type: listenerInfo.type
        };
    }

    /**
     * Test cookie blocking
     */
    async testCookieBlocking(session) {
        if (!session) {
            return { success: false, error: 'No session' };
        }

        const status = this.getStatus(session);
        const hasWebRequest = !!session.webRequest;

        // Try to get cookies to verify functionality
        let cookieCount = 0;
        try {
            const cookies = await session.cookies.get({});
            cookieCount = cookies.length;
        } catch (error) {
            console.log('🍪 Could not get cookies:', error.message);
        }

        return {
            success: true,
            status: status,
            hasWebRequest: hasWebRequest,
            cookieCount: cookieCount,
            description: this.getLevelDescription(status.level)
        };
    }

    /**
     * Get description for security level
     */
    getLevelDescription(level) {
        const descriptions = {
            low: 'All cookies allowed (maximum compatibility)',
            medium: 'Third-party cookies blocked (prevents cross-site tracking)',
            high: 'All cookies blocked (maximum privacy, breaks many sites)'
        };
        return descriptions[level] || 'Unknown security level';
    }

    /**
     * Clean up
     */
    destroy() {
        // Remove all listeners from all sessions
        for (const [session, listenerInfo] of this.activeListeners) {
            try {
                this.removeListeners(session);
            } catch (error) {
                // Ignore errors during cleanup
            }
        }
        this.activeListeners.clear();
        console.log('🍪 CookieSecurity destroyed');
    }
}

module.exports = CookieSecurity;