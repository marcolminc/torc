// fingerprint-protection.js
(function() {
    'use strict';

    // ==================== CONFIGURATION ====================

    // Security level configuration (will be set by main process)
    window.TORC_SECURITY_LEVEL = window.TORC_SECURITY_LEVEL || 'medium';

    console.log(`[Tor Browser] Security Level: ${window.TORC_SECURITY_LEVEL.toUpperCase()}`);

    const securityConfigs = {
        low: {
            // Minimal protection for maximum compatibility
            protectCanvas: false,
            protectWebGL: false,
            protectAudio: false,
            spoofScreen: false,
            spoofNavigator: false,
            spoofTimezone: false,
            blockWebRTC: false,
            spoofFonts: false
        },
        medium: {
            // Balanced protection (default)
            protectCanvas: true,
            protectWebGL: true,
            protectAudio: true,
            spoofScreen: true,
            spoofNavigator: true,
            spoofTimezone: true,
            blockWebRTC: true,
            spoofFonts: true
        },
        high: {
            // Maximum privacy protection
            protectCanvas: true,
            protectWebGL: true,
            protectAudio: true,
            spoofScreen: true,
            spoofNavigator: true,
            spoofTimezone: true,
            blockWebRTC: true,
            spoofFonts: true,
            strictMode: true,
            blockSensors: true,
            blockPlugins: true
        }
    };

    const config = securityConfigs[window.TORC_SECURITY_LEVEL] || securityConfigs.medium;

    // ==================== UTILITY FUNCTIONS ====================

    function addNoiseToArray(array, maxNoise = 2) {
        for (let i = 0; i < array.length; i++) {
            const noise = (Math.random() * 2 - 1) * maxNoise;
            array[i] = Math.min(255, Math.max(0, array[i] + noise));
        }
    }

    function getRandomSpoofedResolution() {
        const resolutions = [
            { width: 1920, height: 1080, dpr: 1 },
            { width: 1366, height: 768, dpr: 1 },
            { width: 1536, height: 864, dpr: 1 },
            { width: 1280, height: 720, dpr: 1 },
            { width: 1440, height: 900, dpr: 1 }
        ];
        return resolutions[Math.floor(Math.random() * resolutions.length)];
    }

    // ==================== CANVAS FINGERPRINTING PROTECTION ====================

    if (config.protectCanvas) {
        try {
            const originalGetContext = HTMLCanvasElement.prototype.getContext;

            HTMLCanvasElement.prototype.getContext = function(type, attributes) {
                if (type === '2d') {
                    const ctx = originalGetContext.call(this, type, attributes);

                    if (ctx) {
                        // Override toDataURL to prevent fingerprinting
                        const originalToDataURL = ctx.canvas.toDataURL;
                        ctx.canvas.toDataURL = function(format, quality) {
                            try {
                                const blankCanvas = document.createElement('canvas');
                                blankCanvas.width = this.width;
                                blankCanvas.height = this.height;
                                const blankCtx = blankCanvas.getContext('2d');
                                if (blankCtx) {
                                    blankCtx.fillStyle = '#ffffff';
                                    blankCtx.fillRect(0, 0, this.width, this.height);
                                    return blankCanvas.toDataURL(format, quality);
                                }
                            } catch (e) {
                                console.warn('[Tor Browser] Canvas protection error:', e);
                            }
                            return originalToDataURL.call(this, format, quality);
                        };

                        // Add minimal noise to getImageData
                        const originalGetImageData = ctx.getImageData;
                        ctx.getImageData = function(sx, sy, sw, sh) {
                            try {
                                const imageData = originalGetImageData.call(this, sx, sy, sw, sh);
                                addNoiseToArray(imageData.data, 2);
                                return imageData;
                            } catch (e) {
                                console.warn('[Tor Browser] getImageData protection error:', e);
                                return originalGetImageData.call(this, sx, sy, sw, sh);
                            }
                        };
                    }
                    return ctx;
                }

                // Block WebGL if configured
                if ((type === 'webgl' || type === 'experimental-webgl') && config.protectWebGL) {
                    console.log('[Tor Browser] WebGL blocked for privacy protection');
                    return null;
                }

                return originalGetContext.call(this, type, attributes);
            };
        } catch (error) {
            console.warn('[Tor Browser] Failed to apply canvas protection:', error);
        }
    }

    // ==================== WEBGL PROTECTION ====================

    if (config.protectWebGL) {
        try {
            if (window.WebGLRenderingContext) {
                const originalGetContext = HTMLCanvasElement.prototype.getContext;
                HTMLCanvasElement.prototype.getContext = function(type) {
                    if (type === 'webgl' || type === 'experimental-webgl') {
                        console.log('[Tor Browser] WebGL access blocked');
                        return null;
                    }
                    return originalGetContext.apply(this, arguments);
                };
            }

            // Remove WebGL contexts in strict mode
            if (config.strictMode) {
                delete window.WebGLRenderingContext;
                delete window.WebGL2RenderingContext;
            }
        } catch (error) {
            console.warn('[Tor Browser] Failed to apply WebGL protection:', error);
        }
    }

    // ==================== AUDIO FINGERPRINTING PROTECTION ====================

    if (config.protectAudio) {
        try {
            const AudioContext = window.AudioContext || window.webkitAudioContext;
            if (AudioContext) {
                const OriginalAudioContext = AudioContext;

                window.AudioContext = function() {
                    const audioCtx = new OriginalAudioContext();

                    const originalCreateAnalyser = audioCtx.createAnalyser;
                    audioCtx.createAnalyser = function() {
                        const analyser = originalCreateAnalyser.call(this);

                        // Add noise to audio fingerprinting methods
                        const originalGetByteFrequencyData = analyser.getByteFrequencyData;
                        analyser.getByteFrequencyData = function(array) {
                            originalGetByteFrequencyData.call(this, array);
                            addNoiseToArray(array, 4);
                        };

                        // Also add noise to time domain data
                        const originalGetByteTimeDomainData = analyser.getByteTimeDomainData;
                        analyser.getByteTimeDomainData = function(array) {
                            originalGetByteTimeDomainData.call(this, array);
                            addNoiseToArray(array, 2);
                        };

                        return analyser;
                    };

                    return audioCtx;
                };

                window.AudioContext.prototype = OriginalAudioContext.prototype;
            }
        } catch (error) {
            console.warn('[Tor Browser] Failed to apply audio protection:', error);
        }
    }

    // ==================== SCREEN RESOLUTION SPOOFING ====================

    if (config.spoofScreen) {
        try {
            const resolution = getRandomSpoofedResolution();

            // Override screen object properties
            Object.defineProperties(screen, {
                width: { get: () => resolution.width },
                height: { get: () => resolution.height },
                availWidth: { get: () => resolution.width - 40 }, // Account for window borders
                availHeight: { get: () => resolution.height - 80 }, // Account for taskbar/browser UI
                colorDepth: { get: () => 24 },
                pixelDepth: { get: () => 24 },
                availLeft: { get: () => 0 },
                availTop: { get: () => 0 }
            });

            // Override window dimensions
            Object.defineProperties(window, {
                innerWidth: { get: () => resolution.width - 20 }, // Account for scrollbars
                innerHeight: { get: () => resolution.height - 120 }, // Account for browser UI
                outerWidth: { get: () => resolution.width },
                outerHeight: { get: () => resolution.height },
                devicePixelRatio: { get: () => resolution.dpr }
            });

            // Override matchMedia to be consistent
            const originalMatchMedia = window.matchMedia;
            window.matchMedia = function(query) {
                const result = originalMatchMedia.call(this, query);

                // Don't modify the result object directly, instead override the matches getter
                const originalMatches = result.matches;
                Object.defineProperty(result, 'matches', {
                    get: () => {
                        // Return spoofed matches based on our resolution
                        if (query.includes('min-width') || query.includes('max-width')) {
                            // Simple spoofing logic
                            const widthMatch = query.match(/(min-width|max-width):\s*(\d+)px/);
                            if (widthMatch) {
                                const [_, type, value] = widthMatch;
                                const width = resolution.width;
                                if (type === 'min-width') return width >= parseInt(value);
                                if (type === 'max-width') return width <= parseInt(value);
                            }
                        }
                        return originalMatches;
                    },
                    configurable: true
                });

                return result;
            };
        } catch (error) {
            console.warn('[Tor Browser] Failed to apply screen spoofing:', error);
        }
    }

    // ==================== NAVIGATOR API SPOOFING ====================

    if (config.spoofNavigator) {
        try {
            // Common spoofed values (mimicking Firefox on Windows)
            const spoofedValues = {
                userAgent: 'Mozilla/5.0 (Windows NT 10.0; rv:91.0) Gecko/20100101 Firefox/91.0',
                platform: 'Win32',
                language: 'en-US',
                languages: ['en-US', 'en'],
                hardwareConcurrency: 4,
                deviceMemory: 8,
                maxTouchPoints: 0,
                vendor: '',
                vendorSub: '',
                product: 'Gecko',
                productSub: '20100101',
                appName: 'Netscape',
                appVersion: '5.0 (Windows)',
                appCodeName: 'Mozilla'
            };

            Object.defineProperties(navigator, {
                userAgent: { get: () => spoofedValues.userAgent, configurable: true },
                platform: { get: () => spoofedValues.platform, configurable: true },
                language: { get: () => spoofedValues.language, configurable: true },
                languages: { get: () => spoofedValues.languages.slice(), configurable: true },
                hardwareConcurrency: { get: () => spoofedValues.hardwareConcurrency, configurable: true },
                deviceMemory: { get: () => spoofedValues.deviceMemory, configurable: true },
                maxTouchPoints: { get: () => spoofedValues.maxTouchPoints, configurable: true },
                vendor: { get: () => spoofedValues.vendor, configurable: true },
                vendorSub: { get: () => spoofedValues.vendorSub, configurable: true },
                product: { get: () => spoofedValues.product, configurable: true },
                productSub: { get: () => spoofedValues.productSub, configurable: true },
                appName: { get: () => spoofedValues.appName, configurable: true },
                appVersion: { get: () => spoofedValues.appVersion, configurable: true },
                appCodeName: { get: () => spoofedValues.appCodeName, configurable: true }
            });

            // Override getBattery if it exists
            if (navigator.getBattery) {
                navigator.getBattery = () => Promise.resolve({
                    charging: true,
                    chargingTime: 0,
                    dischargingTime: Infinity,
                    level: 0.85 + (Math.random() * 0.15) // 85-100%
                });
            }

            // Spoof connection info
            if (navigator.connection) {
                Object.defineProperties(navigator.connection, {
                    downlink: { get: () => 10, configurable: true },
                    downlinkMax: { get: () => null, configurable: true },
                    effectiveType: { get: () => '4g', configurable: true },
                    rtt: { get: () => 50, configurable: true },
                    saveData: { get: () => false, configurable: true },
                    type: { get: () => 'wifi', configurable: true }
                });
            }
        } catch (error) {
            console.warn('[Tor Browser] Failed to apply navigator spoofing:', error);
        }
    }

    // ==================== TIMEZONE & LOCALE SPOOFING ====================

    if (config.spoofTimezone) {
        try {
            // Always return UTC
            const originalGetTimezoneOffset = Date.prototype.getTimezoneOffset;
            Date.prototype.getTimezoneOffset = function() {
                return 0; // UTC
            };

            // Spoof toLocaleString methods to use consistent locale
            const localeMethods = ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'];
            localeMethods.forEach(methodName => {
                const originalMethod = Date.prototype[methodName];
                if (originalMethod) {
                    Date.prototype[methodName] = function(locales, options) {
                        return originalMethod.call(this, 'en-US', options);
                    };
                }
            });

            // Spoof Intl.DateTimeFormat
            if (window.Intl && Intl.DateTimeFormat) {
                const OriginalDateTimeFormat = Intl.DateTimeFormat;
                Intl.DateTimeFormat = function(locales, options) {
                    return new OriginalDateTimeFormat('en-US', options);
                };
                Intl.DateTimeFormat.prototype = OriginalDateTimeFormat.prototype;
            }
        } catch (error) {
            console.warn('[Tor Browser] Failed to apply timezone spoofing:', error);
        }
    }

    // ==================== FONT FINGERPRINTING PROTECTION ====================

    if (config.spoofFonts) {
        try {
            // Spoof font availability checks
            if (document.fonts && document.fonts.check) {
                const originalCheck = document.fonts.check;
                document.fonts.check = function(font, text) {
                    const commonFonts = [
                        'Arial', 'Helvetica', 'Times New Roman', 'Times',
                        'Courier New', 'Courier', 'Verdana', 'Georgia',
                        'Palatino', 'Garamond', 'Bookman', 'Comic Sans MS',
                        'Trebuchet MS', 'Arial Black', 'Impact', 'Tahoma'
                    ];

                    for (const commonFont of commonFonts) {
                        if (font.includes(commonFont)) {
                            return true;
                        }
                    }

                    return originalCheck.call(this, font, text);
                };
            }
        } catch (error) {
            console.warn('[Tor Browser] Failed to apply font spoofing:', error);
        }
    }

    // ==================== WEBRTC IP LEAK PROTECTION ====================

    if (config.blockWebRTC) {
        try {
            if (window.RTCPeerConnection) {
                const OriginalRTCPeerConnection = window.RTCPeerConnection;

                window.RTCPeerConnection = function(configuration) {
                    // Filter out STUN/TURN servers that might leak IP
                    const filteredConfiguration = {
                        ...configuration,
                        iceServers: []
                    };

                    return new OriginalRTCPeerConnection(filteredConfiguration);
                };

                window.RTCPeerConnection.prototype = OriginalRTCPeerConnection.prototype;

                // Also block legacy WebRTC
                if (window.webkitRTCPeerConnection) {
                    delete window.webkitRTCPeerConnection;
                }
            }
        } catch (error) {
            console.warn('[Tor Browser] Failed to apply WebRTC protection:', error);
        }
    }

    // ==================== STRICT MODE PROTECTIONS ====================

    if (config.strictMode) {
        try {
            console.log('[Tor Browser] Strict privacy mode enabled');

            // Block sensor APIs
            if ('DeviceOrientationEvent' in window) {
                window.addEventListener('deviceorientation', (e) => {
                    e.stopImmediatePropagation();
                }, true);

                window.addEventListener('deviceorientationabsolute', (e) => {
                    e.stopImmediatePropagation();
                }, true);
            }

            if ('DeviceMotionEvent' in window) {
                window.addEventListener('devicemotion', (e) => {
                    e.stopImmediatePropagation();
                }, true);
            }

            // Block additional APIs in strict mode
            const blockedAPIs = [
                'BatteryManager',
                'Gamepad',
                'GamepadEvent',
                'Vibration',
                'Bluetooth',
                'USB',
                'HID',
                'Serial',
                'WakeLock',
                'Presentation',
                'PresentationRequest'
            ];

            blockedAPIs.forEach(api => {
                if (window[api]) {
                    delete window[api];
                }
            });

            // Block plugin enumeration
            if (navigator.plugins) {
                Object.defineProperty(navigator, 'plugins', {
                    get: () => [],
                    configurable: true
                });
            }

            if (navigator.mimeTypes) {
                Object.defineProperty(navigator, 'mimeTypes', {
                    get: () => [],
                    configurable: true
                });
            }

        } catch (error) {
            console.warn('[Tor Browser] Failed to apply strict mode protections:', error);
        }
    }

    // ==================== PUBLIC API ====================

    // Expose security level info for debugging
    window.torcGetSecurityLevel = function() {
        return window.TORC_SECURITY_LEVEL;
    };

    window.torcGetProtectionConfig = function() {
        return { ...config };
    };

    // ==================== INITIALIZATION LOG ====================

    console.log('[Tor Browser] Fingerprinting protection initialized for level:',
        window.TORC_SECURITY_LEVEL.toUpperCase());

})();