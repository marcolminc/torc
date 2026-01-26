const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const net = require('net');

class TorManager {
    constructor() {
        this.torProcess = null;
        this.torReady = false;
        this.socksPort = 9050;
        this.controlPort = 9051;
        this.torDataDir = null;
        this.bootstrapCallback = null;
    }

    // Set callback for bootstrap progress updates
    onBootstrapProgress(callback) {
        this.bootstrapCallback = callback;
    }

    // Get platform-specific Tor executable path
    getTorPath() {
        const platform = process.platform;
        let torDir;

        if (platform === 'win32') {
            torDir = path.join(__dirname, 'tor', 'win');
            return path.join(torDir, 'tor.exe');
        } else if (platform === 'darwin') {
            torDir = path.join(__dirname, 'tor', 'mac');
            return path.join(torDir, 'tor');
        } else {
            torDir = path.join(__dirname, 'tor', 'linux');
            return path.join(torDir, 'tor');
        }
    }

    // Create Tor data directory
    createDataDir() {
        const { app } = require('electron');
        this.torDataDir = path.join(app.getPath('userData'), 'tor-data');

        if (!fs.existsSync(this.torDataDir)) {
            fs.mkdirSync(this.torDataDir, { recursive: true });
        }

        return this.torDataDir;
    }

    // Check if port is available
    async isPortAvailable(port) {
        return new Promise((resolve) => {
            const server = net.createServer();

            server.once('error', () => {
                resolve(false);
            });

            server.once('listening', () => {
                server.close();
                resolve(true);
            });

            server.listen(port, '127.0.0.1');
        });
    }

    // Start Tor daemon
    async start() {
        return new Promise(async (resolve, reject) => {
            try {
                const torPath = this.getTorPath();

                // Check if Tor executable exists
                if (!fs.existsSync(torPath)) {
                    reject(new Error(`Tor executable not found at: ${torPath}`));
                    return;
                }

                // Create data directory
                const dataDir = this.createDataDir();

                // Check if ports are available
                const socksAvailable = await this.isPortAvailable(this.socksPort);
                const controlAvailable = await this.isPortAvailable(this.controlPort);

                if (!socksAvailable || !controlAvailable) {
                    console.log('⚠️ Tor ports already in use, assuming Tor is already running');
                    this.torReady = true;
                    resolve({ alreadyRunning: true });
                    return;
                }

                console.log('🧅 Starting embedded Tor daemon...');

                // Tor configuration arguments
                const torArgs = [
                    '--SocksPort', `127.0.0.1:${this.socksPort}`,
                    '--ControlPort', `127.0.0.1:${this.controlPort}`,
                    '--DataDirectory', dataDir,
                    '--GeoIPFile', path.join(path.dirname(torPath), 'geoip'),
                    '--GeoIPv6File', path.join(path.dirname(torPath), 'geoip6')
                ];

                // Spawn Tor process
                this.torProcess = spawn(torPath, torArgs);

                // Handle Tor output
                this.torProcess.stdout.on('data', (data) => {
                    const output = data.toString();
                    console.log('Tor:', output);

                    // Parse bootstrap progress
                    const bootstrapMatch = output.match(/Bootstrapped (\d+)%(?:\s*\((.+?)\))?(?::\s*(.+))?/);
                    if (bootstrapMatch) {
                        const progress = parseInt(bootstrapMatch[1]);
                        const tag = bootstrapMatch[2] || '';
                        const summary = bootstrapMatch[3] || '';

                        // Emit progress update
                        if (this.bootstrapCallback) {
                            this.bootstrapCallback({
                                progress,
                                tag,
                                status: summary
                            });
                        }

                        // Check for bootstrap completion
                        if (progress === 100) {
                            console.log('✅ Tor is ready!');
                            this.torReady = true;
                            resolve({ success: true });
                        }
                    }
                });

                this.torProcess.stderr.on('data', (data) => {
                    console.error('Tor Error:', data.toString());
                });

                this.torProcess.on('error', (error) => {
                    console.error('Failed to start Tor:', error);
                    reject(error);
                });

                this.torProcess.on('close', (code) => {
                    console.log(`Tor process exited with code ${code}`);
                    this.torReady = false;
                });

                // Timeout after 60 seconds
                setTimeout(() => {
                    if (!this.torReady) {
                        reject(new Error('Tor failed to bootstrap within 60 seconds'));
                    }
                }, 60000);

            } catch (error) {
                reject(error);
            }
        });
    }

    // Stop Tor daemon
    stop() {
        if (this.torProcess) {
            console.log('🛑 Stopping Tor daemon...');
            this.torProcess.kill();
            this.torProcess = null;
            this.torReady = false;
        }
    }

    // Check if Tor is ready
    isReady() {
        return this.torReady;
    }

    // Get SOCKS proxy URL
    getProxyUrl() {
        return `socks5://127.0.0.1:${this.socksPort}`;
    }

    // Get control port
    getControlPort() {
        return this.controlPort;
    }
}

module.exports = TorManager;