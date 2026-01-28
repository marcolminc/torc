// security-policy.js
const { session } = require('electron');

/**
 * Apply security headers and Content Security Policy
 */
function applySecurityPolicy() {
    // Get default session
    const defaultSession = session.defaultSession;

    // Set Content Security Policy
    defaultSession.webRequest.onHeadersReceived((details, callback) => {
        callback({
            responseHeaders: {
                ...details.responseHeaders,
                'Content-Security-Policy': [
                    "default-src 'self'; " +
                    "script-src 'self' 'unsafe-inline'; " +
                    "style-src 'self' 'unsafe-inline'; " +
                    "img-src 'self' data: https: http:; " +
                    "font-src 'self'; " +
                    "connect-src 'self' https: http:; " +
                    "media-src 'self'; " +
                    "object-src 'none'; " +
                    "child-src 'self'; " +
                    "frame-ancestors 'none'; " +
                    "form-action 'self'; " +
                    "base-uri 'self';"
                ]
            }
        });
    });

    console.log('🔒 Security policies applied');
}

module.exports = { applySecurityPolicy };