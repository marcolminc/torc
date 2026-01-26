const net = require('net');

class CircuitManager {
    constructor(controlPort = 9051, controlHost = '127.0.0.1') {
        this.controlPort = controlPort;
        this.controlHost = controlHost;
        this.socket = null;
        this.authenticated = false;
        this.currentCircuit = null;
    }

    // Connect to Tor control port
    async connect() {
        return new Promise((resolve, reject) => {
            this.socket = new net.Socket();

            this.socket.connect(this.controlPort, this.controlHost, () => {
                console.log('✓ Connected to Tor control port');
                resolve();
            });

            this.socket.on('error', (err) => {
                console.error('Control port error:', err);
                reject(err);
            });
        });
    }

    // Send command to Tor
    async sendCommand(command) {
        return new Promise((resolve, reject) => {
            if (!this.socket) {
                reject(new Error('Not connected to control port'));
                return;
            }

            let response = '';

            const onData = (data) => {
                response += data.toString();

                // Check if response is complete (ends with "250 OK" or error)
                if (response.includes('250 OK') ||
                    response.includes('250-') ||
                    response.includes('251 ') ||
                    response.includes('551 ')) {

                    this.socket.removeListener('data', onData);
                    resolve(response);
                }
            };

            this.socket.on('data', onData);
            this.socket.write(command + '\r\n');

            // Timeout after 5 seconds
            setTimeout(() => {
                this.socket.removeListener('data', onData);
                if (response) {
                    resolve(response);
                } else {
                    reject(new Error('Command timeout'));
                }
            }, 5000);
        });
    }

    // Authenticate (no password needed for local connections by default)
    async authenticate() {
        try {
            const response = await this.sendCommand('AUTHENTICATE');
            if (response.includes('250 OK')) {
                this.authenticated = true;
                console.log('✓ Authenticated to Tor control port');
                return true;
            }
            return false;
        } catch (error) {
            console.error('Authentication failed:', error);
            return false;
        }
    }

    // Get current circuit information
    async getCircuitInfo() {
        try {
            const response = await this.sendCommand('GETINFO circuit-status');
            const circuits = this.parseCircuits(response);

            // Get the first built circuit
            const builtCircuit = circuits.find(c => c.status === 'BUILT');

            if (builtCircuit) {
                // Get detailed node info
                const nodesInfo = await this.getNodesInfo(builtCircuit.path);
                this.currentCircuit = {
                    id: builtCircuit.id,
                    status: builtCircuit.status,
                    path: builtCircuit.path,
                    nodes: nodesInfo
                };
                return this.currentCircuit;
            }

            return null;
        } catch (error) {
            console.error('Failed to get circuit info:', error);
            return null;
        }
    }

    // Parse circuit status response
    parseCircuits(response) {
        const circuits = [];
        const lines = response.split('\n');

        for (const line of lines) {
            if (line.startsWith('250-circuit-status=') || line.startsWith('250+circuit-status=')) {
                continue;
            }

            const match = line.match(/^(\d+)\s+(\w+)\s+(.+)/);
            if (match) {
                circuits.push({
                    id: match[1],
                    status: match[2],
                    path: match[3].split(',').map(p => p.split('~')[0].replace(/\$/g, ''))
                });
            }
        }

        return circuits;
    }

    // Get detailed information about nodes
    async getNodesInfo(nodeIds) {
        const nodes = [];

        for (const nodeId of nodeIds) {
            try {
                const response = await this.sendCommand(`GETINFO ns/id/${nodeId}`);
                const nodeInfo = this.parseNodeInfo(response, nodeId);
                nodes.push(nodeInfo);
            } catch (error) {
                // If detailed info fails, use basic info
                nodes.push({
                    id: nodeId,
                    nickname: 'Unknown',
                    ip: 'Unknown',
                    country: '🌐'
                });
            }
        }

        return nodes;
    }

    // Parse node information
    parseNodeInfo(response, nodeId) {
        const info = {
            id: nodeId,
            nickname: 'Unknown',
            ip: 'Unknown',
            country: '🌐'
        };

        // Extract nickname (r nickname ...)
        const nicknameMatch = response.match(/r\s+(\S+)/);
        if (nicknameMatch) {
            info.nickname = nicknameMatch[1];
        }

        // Extract IP address
        const ipMatch = response.match(/r\s+\S+\s+\S+\s+(\d+\.\d+\.\d+\.\d+)/);
        if (ipMatch) {
            info.ip = ipMatch[1];
            info.country = this.getCountryFlag(info.ip);
        }

        return info;
    }

    // Simple country detection based on IP (placeholder - we'll improve this)
    getCountryFlag(ip) {
        // This is a simple placeholder. In a real implementation,
        // you'd use a GeoIP database or API
        const firstOctet = parseInt(ip.split('.')[0]);

        if (firstOctet >= 1 && firstOctet <= 50) return '🇺🇸';
        if (firstOctet >= 51 && firstOctet <= 100) return '🇩🇪';
        if (firstOctet >= 101 && firstOctet <= 150) return '🇬🇧';
        if (firstOctet >= 151 && firstOctet <= 180) return '🇫🇷';
        if (firstOctet >= 181 && firstOctet <= 200) return '🇳🇱';
        return '🌐';
    }

    // Request a new Tor identity (new circuit)
    async newIdentity() {
        try {
            const response = await this.sendCommand('SIGNAL NEWNYM');
            if (response.includes('250 OK')) {
                console.log('✓ New Tor identity requested');

                // Wait a moment for new circuit to build
                await new Promise(resolve => setTimeout(resolve, 2000));

                // Get new circuit info
                return await this.getCircuitInfo();
            }
            return null;
        } catch (error) {
            console.error('Failed to get new identity:', error);
        }
    }

    // Close connection
    disconnect() {
        if (this.socket) {
            this.socket.destroy();
            this.socket = null;
            this.authenticated = false;
        }
    }
}

module.exports = CircuitManager;