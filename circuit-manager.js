const net = require('net');

class CircuitManager {
    constructor(controlPort = 9051, controlHost = '127.0.0.1') {
        this.controlPort = controlPort;
        this.controlHost = controlHost;
        this.socket = null;
        this.authenticated = false;
        this.currentCircuit = null;
        this.commandTimeout = 5000; // 5 seconds
        this.reconnectAttempts = 0;
        this.maxReconnectAttempts = 3;
    }

    // ==================== CONNECTION MANAGEMENT ====================

    async connect() {
        return new Promise((resolve, reject) => {
            if (this.socket && !this.socket.destroyed) {
                console.log('Already connected to Tor control port');
                resolve();
                return;
            }

            this.socket = new net.Socket();

            // Set socket timeout
            this.socket.setTimeout(50000);

            this.socket.connect(this.controlPort, this.controlHost, () => {
                console.log('✓ Connected to Tor control port');
                this.reconnectAttempts = 0;
                resolve();
            });

            this.socket.on('error', (err) => {
                console.error('Control port connection error:', err.message);
                reject(err);
            });

            this.socket.on('timeout', () => {
                console.error('Control port connection timeout');
                this.socket.destroy();
                reject(new Error('Connection timeout'));
            });

            this.socket.on('close', (hadError) => {
                this.authenticated = false;
                this.currentCircuit = null;
                if (hadError) {
                    console.log('Control port connection closed with error');
                }
            });
        });
    }

    async disconnect() {
        if (this.socket) {
            this.socket.destroy();
            this.socket = null;
            this.authenticated = false;
            this.currentCircuit = null;
            console.log('Disconnected from Tor control port');
        }
    }

    async ensureConnected() {
        if (!this.socket || this.socket.destroyed) {
            await this.connect();
        }
        return this.socket;
    }

    // ==================== COMMAND HANDLING ====================

    async sendCommand(command) {
        return new Promise(async (resolve, reject) => {
            try {
                await this.ensureConnected();

                let response = '';
                let responseComplete = false;

                const onData = (data) => {
                    response += data.toString();

                    // Check if response is complete
                    if (this.isResponseComplete(response)) {
                        responseComplete = true;
                        if (this.socket && this.socket.removeListener)
                            this.socket.removeListener('data', onData);
                        clearTimeout(timeoutId);
                        resolve(response);
                    }
                };

                const onError = (err) => {
                    if (this.socket && this.socket.removeListener)
                        this.socket.removeListener('data', onData);
                    clearTimeout(timeoutId);
                    reject(new Error(`Socket error: ${err.message}`));
                };

                this.socket.on('data', onData);
                this.socket.once('error', onError);

                // Send the command
                this.socket.write(command + '\r\n');

                // Set timeout
                const timeoutId = setTimeout(() => {
                    if (!responseComplete) {
                        if (this.socket && this.socket.removeListener) {
                            this.socket.removeListener('data', onData);
                            this.socket.removeListener('error', onError);
                        }

                        if (response) {
                            resolve(response); // Return partial response
                        } else {
                            reject(new Error(`Command timeout: ${command}`));
                        }
                    }
                }, this.commandTimeout);

            } catch (error) {
                reject(error);
            }
        });
    }

    isResponseComplete(response) {
        // Check for various Tor control port response endings
        const completePatterns = [
            /\r\n250 OK\r\n$/,
            /\r\n250\r\n$/,
            /\r\n251 OK\r\n$/,
            /\r\n551 OK\r\n$/,
            /\r\n250\+/m, // Multi-line response start
            /\r\n\.\r\n250 OK\r\n$/ // End of multi-line response
        ];

        return completePatterns.some(pattern => pattern.test(response));
    }

    // ==================== AUTHENTICATION ====================

    async authenticate() {
        try {
            const response = await this.sendCommand('AUTHENTICATE');

            if (response.includes('250 OK')) {
                this.authenticated = true;
                console.log('✓ Authenticated to Tor control port');
                return true;
            } else if (response.includes('515 Authentication failed')) {
                console.error('Authentication failed: Invalid credentials');
                return false;
            }

            console.warn('Unexpected authentication response:', response.trim());
            return false;
        } catch (error) {
            console.error('Authentication failed:', error.message);
            return false;
        }
    }

    async authenticateWithPassword(password) {
        try {
            const response = await this.sendCommand(`AUTHENTICATE "${password}"`);

            if (response.includes('250 OK')) {
                this.authenticated = true;
                console.log('✓ Authenticated to Tor control port with password');
                return true;
            }

            return false;
        } catch (error) {
            console.error('Password authentication failed:', error.message);
            return false;
        }
    }

    // ==================== CIRCUIT MANAGEMENT ====================

    async getCircuitInfo() {
        try {
            if (!this.authenticated) {
                await this.authenticate();
            }

            const response = await this.sendCommand('GETINFO circuit-status');
            const circuits = this.parseCircuits(response);

            // Find the first built circuit
            const builtCircuit = circuits.find(c => c.status === 'BUILT');

            if (!builtCircuit) {
                console.log('No built circuits found');
                return null;
            }

            // Get detailed node info
            const nodesInfo = await this.getNodesInfo(builtCircuit.path);

            this.currentCircuit = {
                id: builtCircuit.id,
                status: builtCircuit.status,
                path: builtCircuit.path,
                nodes: nodesInfo,
                timestamp: Date.now()
            };

            return this.currentCircuit;
        } catch (error) {
            console.error('Failed to get circuit info:', error.message);
            return null;
        }
    }

    async getAllCircuits() {
        try {
            if (!this.authenticated) {
                await this.authenticate();
            }

            const response = await this.sendCommand('GETINFO circuit-status');
            const circuits = this.parseCircuits(response);

            // Get details for all circuits
            const detailedCircuits = [];
            for (const circuit of circuits) {
                const nodesInfo = await this.getNodesInfo(circuit.path);
                detailedCircuits.push({
                    id: circuit.id,
                    status: circuit.status,
                    path: circuit.path,
                    nodes: nodesInfo
                });
            }

            return detailedCircuits;
        } catch (error) {
            console.error('Failed to get all circuits:', error.message);
            return [];
        }
    }

    parseCircuits(response) {
        const circuits = [];
        const lines = response.split('\n');

        for (const line of lines) {
            // Skip header lines
            if (line.startsWith('250-circuit-status=') || line.startsWith('250+circuit-status=')) {
                continue;
            }

            // Parse circuit line: "5 BUILT $ABC123~Node1,$DEF456~Node2,$GHI789~Node3"
            const match = line.match(/^(\d+)\s+(\w+)\s+(.+)/);
            if (match) {
                const [, id, status, pathStr] = match;

                // Parse node IDs from path
                const path = pathStr.split(',').map(node => {
                    // Remove $ prefix and ~nickname suffix
                    return node.split('~')[0].replace(/^\$/, '');
                }).filter(id => id.length > 0);

                circuits.push({
                    id,
                    status,
                    path
                });
            }
        }

        return circuits;
    }

    // ==================== NODE INFORMATION ====================

    async getNodesInfo(nodeIds) {
        const nodes = [];

        if (!Array.isArray(nodeIds) || nodeIds.length === 0) {
            return nodes;
        }

        for (const nodeId of nodeIds) {
            try {
                const response = await this.sendCommand(`GETINFO ns/id/${nodeId}`);
                const nodeInfo = this.parseNodeInfo(response, nodeId);
                nodes.push(nodeInfo);
            } catch (error) {
                console.warn(`Failed to get info for node ${nodeId}:`, error.message);
                nodes.push(this.createDefaultNodeInfo(nodeId));
            }
        }

        return nodes;
    }

    parseNodeInfo(response, nodeId) {
        const info = {
            id: nodeId,
            nickname: 'Unknown',
            fingerprint: nodeId,
            ip: 'Unknown',
            country: '🌐',
            flags: [],
            bandwidth: null,
            uptime: null
        };

        // Parse router descriptor lines
        const lines = response.split('\n');

        for (const line of lines) {
            // Router line: "r Nickname Identity Digest Publication IP ORPort DirPort"
            if (line.startsWith('r ')) {
                const parts = line.split(/\s+/);
                if (parts.length >= 7) {
                    info.nickname = parts[1];
                    info.ip = parts[5];
                    info.country = this.getCountryFlag(info.ip);
                }
            }

            // Flags line: "s Running Stable Valid"
            else if (line.startsWith('s ')) {
                info.flags = line.substring(2).trim().split(/\s+/);
            }

            // Bandwidth line: "w Bandwidth=..."
            else if (line.startsWith('w ')) {
                const bwMatch = line.match(/Bandwidth=(\d+)/);
                if (bwMatch) {
                    info.bandwidth = parseInt(bwMatch[1]);
                }
            }

            // Uptime line: "p reject 1-65535" or similar
            else if (line.startsWith('p ')) {
                // Parse exit policy if available
                info.exitPolicy = line.substring(2).trim();
            }
        }

        return info;
    }

    createDefaultNodeInfo(nodeId) {
        return {
            id: nodeId,
            nickname: 'Unknown',
            fingerprint: nodeId,
            ip: 'Hidden',
            country: '🌐',
            flags: [],
            bandwidth: null,
            uptime: null
        };
    }

    getCountryFlag(ip) {
        if (!ip || ip === 'Unknown' || ip === 'Hidden') {
            return '🌐';
        }

        try {
            // Simple country approximation based on IP range
            // Note: This is a placeholder. Use a proper GeoIP database in production.
            const octets = ip.split('.').map(Number);

            if (octets.length !== 4 || octets.some(isNaN)) {
                return '🌐';
            }

            const firstOctet = octets[0];

            // Common country approximations
            if (firstOctet >= 1 && firstOctet <= 9) return '🇺🇸'; // US
            if (firstOctet >= 10 && firstOctet <= 126) return '🇺🇸'; // US
            if (firstOctet >= 127 && firstOctet <= 127) return '🌐'; // Localhost
            if (firstOctet >= 128 && firstOctet <= 191) return '🇺🇸'; // US
            if (firstOctet >= 192 && firstOctet <= 223) return '🇺🇸'; // US
            if (firstOctet >= 224 && firstOctet <= 239) return '🌐'; // Multicast
            if (firstOctet >= 240 && firstOctet <= 255) return '🌐'; // Reserved

            // Additional country approximations
            if (ip.startsWith('5.')) return '🇩🇪'; // Germany
            if (ip.startsWith('77.')) return '🇫🇷'; // France
            if (ip.startsWith('78.')) return '🇮🇹'; // Italy
            if (ip.startsWith('79.')) return '🇬🇧'; // UK
            if (ip.startsWith('80.')) return '🇳🇱'; // Netherlands
            if (ip.startsWith('81.')) return '🇩🇪'; // Germany
            if (ip.startsWith('82.')) return '🇷🇺'; // Russia
            if (ip.startsWith('83.')) return '🇪🇸'; // Spain
            if (ip.startsWith('84.')) return '🇬🇧'; // UK
            if (ip.startsWith('85.')) return '🇸🇪'; // Sweden
            if (ip.startsWith('86.')) return '🇨🇦'; // Canada
            if (ip.startsWith('87.')) return '🇫🇷'; // France
            if (ip.startsWith('88.')) return '🇩🇪'; // Germany
            if (ip.startsWith('89.')) return '🇮🇹'; // Italy
            if (ip.startsWith('90.')) return '🇬🇧'; // UK
            if (ip.startsWith('91.')) return '🇩🇪'; // Germany
            if (ip.startsWith('92.')) return '🇫🇷'; // France
            if (ip.startsWith('93.')) return '🇮🇹'; // Italy
            if (ip.startsWith('94.')) return '🇬🇧'; // UK
            if (ip.startsWith('95.')) return '🇩🇪'; // Germany

            return '🌐';
        } catch (error) {
            console.warn('Error determining country for IP:', ip, error.message);
            return '🌐';
        }
    }

    // ==================== CIRCUIT OPERATIONS ====================

    async newIdentity() {
        try {
            if (!this.authenticated) {
                await this.authenticate();
            }

            console.log('Requesting new Tor identity...');
            const response = await this.sendCommand('SIGNAL NEWNYM');

            if (response.includes('250 OK')) {
                console.log('✓ New Tor identity requested');

                // Wait for circuits to rebuild
                await new Promise(resolve => setTimeout(resolve, 3000));

                // Get updated circuit info
                const newCircuit = await this.getCircuitInfo();

                if (newCircuit) {
                    this.currentCircuit = newCircuit;
                    return newCircuit;
                }
            } else {
                console.error('Failed to request new identity:', response);
            }

            return null;
        } catch (error) {
            console.error('Failed to create new identity:', error.message);
            return null;
        }
    }

    async closeCircuit(circuitId) {
        try {
            if (!this.authenticated) {
                await this.authenticate();
            }

            const response = await this.sendCommand(`CLOSECIRCUIT ${circuitId}`);

            if (response.includes('250 OK')) {
                console.log(`✓ Closed circuit ${circuitId}`);
                return true;
            }

            return false;
        } catch (error) {
            console.error(`Failed to close circuit ${circuitId}:`, error.message);
            return false;
        }
    }

    async extendCircuit(circuitId, nodeId) {
        try {
            if (!this.authenticated) {
                await this.authenticate();
            }

            const response = await this.sendCommand(`EXTENDCIRCUIT ${circuitId} ${nodeId}`);

            if (response.includes('250 OK')) {
                console.log(`✓ Extended circuit ${circuitId} with node ${nodeId}`);
                return true;
            }

            return false;
        } catch (error) {
            console.error(`Failed to extend circuit ${circuitId}:`, error.message);
            return false;
        }
    }

    async attachStream(streamId, circuitId) {
        try {
            if (!this.authenticated) {
                await this.authenticate();
            }

            const response = await this.sendCommand(`ATTACHSTREAM ${streamId} ${circuitId}`);

            if (response.includes('250 OK')) {
                console.log(`✓ Attached stream ${streamId} to circuit ${circuitId}`);
                return true;
            }

            return false;
        } catch (error) {
            console.error(`Failed to attach stream ${streamId}:`, error.message);
            return false;
        }
    }

    // ==================== TOR CONFIGURATION ====================

    async setConfiguration(settings) {
        try {
            if (!this.authenticated) {
                await this.authenticate();
            }

            let commands = [];

            // Build SETCONF commands
            for (const [key, value] of Object.entries(settings)) {
                if (value !== null && value !== undefined) {
                    commands.push(`SETCONF ${key}=${value}`);
                } else {
                    commands.push(`SETCONF ${key}`);
                }
            }

            // Execute commands
            for (const command of commands) {
                await this.sendCommand(command);
            }

            // Signal tor to reload config if needed
            await this.sendCommand('SIGNAL RELOAD');

            console.log('✓ Tor configuration updated');
            return true;
        } catch (error) {
            console.error('Failed to set configuration:', error.message);
            return false;
        }
    }

    async getConfiguration(key) {
        try {
            if (!this.authenticated) {
                await this.authenticate();
            }

            const response = await this.sendCommand(`GETCONF ${key}`);

            // Parse response
            const lines = response.split('\n');
            for (const line of lines) {
                if (line.startsWith('250 ')) {
                    const match = line.match(/250\s+(\S+)=(.+)/);
                    if (match) {
                        return match[2];
                    }
                }
            }

            return null;
        } catch (error) {
            console.error(`Failed to get configuration ${key}:`, error.message);
            return null;
        }
    }

    // ==================== HEALTH CHECKS ====================

    async ping() {
        try {
            const response = await this.sendCommand('GETINFO version');
            return response.includes('250-version=');
        } catch (error) {
            return false;
        }
    }

    async getTorVersion() {
        try {
            const response = await this.sendCommand('GETINFO version');
            const match = response.match(/250-version=Tor\s+([\d.]+)/);
            return match ? match[1] : 'Unknown';
        } catch (error) {
            console.error('Failed to get Tor version:', error.message);
            return 'Unknown';
        }
    }

    // ==================== EVENT HANDLING ====================

    async enableEvents() {
        try {
            const response = await this.sendCommand('SETEVENTS CIRC');
            return response.includes('250 OK');
        } catch (error) {
            console.error('Failed to enable events:', error.message);
            return false;
        }
    }

    // ==================== UTILITY METHODS ====================

    getCircuitAge() {
        if (!this.currentCircuit || !this.currentCircuit.timestamp) {
            return null;
        }
        return Date.now() - this.currentCircuit.timestamp;
    }

    isCircuitStale(maxAge = 300000) { // 5 minutes default
        const age = this.getCircuitAge();
        return age !== null && age > maxAge;
    }

    getNodeCount() {
        return this.currentCircuit?.nodes?.length || 0;
    }

    getNodeCountries() {
        if (!this.currentCircuit?.nodes) {
            return [];
        }
        return this.currentCircuit.nodes.map(node => node.country).filter(Boolean);
    }
}

module.exports = CircuitManager;