const { spawn } = require('child_process');
const path = require('path');
const EventEmitter = require('events');

class BluetoothReceiver extends EventEmitter {
  constructor() {
    super();
    this.supported = process.platform === 'win32';
    this.proc = null;
    this.ready = false;
    this.pending = new Map();
    this.reqSeq = 1;
    this.buffer = '';
    this.state = {
      supported: this.supported,
      status: 'disconnected', // disconnected | connecting | connected | error
      deviceId: null,
      deviceName: null,
      error: null,
    };
    this.devices = [];
    this.pollTimer = null;
  }

  start() {
    if (!this.supported || this.proc) return;
    let scriptPath = path.join(__dirname, 'bt-worker.ps1');
    if (scriptPath.includes('app.asar') && !scriptPath.includes('app.asar.unpacked')) {
      scriptPath = scriptPath.replace('app.asar', 'app.asar.unpacked');
    }
    this.proc = spawn(
      'powershell.exe',
      ['-NoProfile', '-MTA', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
    );

    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => {
      this.buffer += chunk;
      let idx;
      while ((idx = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          this._handleMessage(msg);
        } catch {
          // Ignore non-JSON noise
        }
      }
    });

    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (err) => {
      const text = err.trim();
      if (text) console.warn('[BT worker stderr]', text);
    });

    this.proc.on('exit', () => {
      this.proc = null;
      this.ready = false;
      for (const [, p] of this.pending) p.reject(new Error('BT worker exited'));
      this.pending.clear();
      if (this.state.status === 'connected' || this.state.status === 'connecting') {
        this.state = { supported: this.supported, status: 'disconnected', deviceId: null, deviceName: null, error: null };
        this.emit('state', this.state);
      }
    });

    // Periodic health check while connected so UI updates if user turns off BT on phone
    if (!this.pollTimer) {
      this.pollTimer = setInterval(() => {
        if (this.ready && this.state.status === 'connected') {
          this._send({ cmd: 'status' }).catch(() => {});
        }
      }, 4000);
    }
  }

  _handleMessage(msg) {
    if (msg.event === 'ready') {
      this.ready = true;
      this.listDevices().catch(() => {});
      return;
    }

    if (msg.event === 'state') {
      this.state = {
        supported: this.supported,
        status: msg.status || 'disconnected',
        deviceId: msg.deviceId || null,
        deviceName: msg.deviceName || null,
        error: msg.error || null,
      };
      this.emit('state', this.state);
      return;
    }

    if (msg.reqId && this.pending.has(msg.reqId)) {
      const p = this.pending.get(msg.reqId);
      this.pending.delete(msg.reqId);
      if (msg.event === 'error') {
        p.reject(new Error(msg.error || 'Bluetooth error'));
      } else {
        p.resolve(msg);
      }
    }
  }

  _send(payload, timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      if (!this.supported) return reject(new Error('Bluetooth A2DP Sink доступен только в Windows 10/11'));
      if (!this.proc) this.start();

      const sendNow = () => {
        const reqId = this.reqSeq++;
        const timer = setTimeout(() => {
          this.pending.delete(reqId);
          reject(new Error('Превышено время ожидания Bluetooth'));
        }, timeoutMs);

        this.pending.set(reqId, {
          resolve: (v) => { clearTimeout(timer); resolve(v); },
          reject: (e) => { clearTimeout(timer); reject(e); },
        });
        this.proc.stdin.write(JSON.stringify({ ...payload, reqId }) + '\n');
      };

      if (this.ready) {
        sendNow();
      } else {
        const waitStart = Date.now();
        const check = setInterval(() => {
          if (this.ready) {
            clearInterval(check);
            sendNow();
          } else if (Date.now() - waitStart > 8000) {
            clearInterval(check);
            reject(new Error('Bluetooth-модуль не успел запуститься'));
          }
        }, 120);
      }
    });
  }

  async listDevices() {
    if (!this.supported) return [];
    const res = await this._send({ cmd: 'list' }, 10000);
    this.devices = Array.isArray(res.devices) ? res.devices : [];
    return this.devices;
  }

  async connect(id, name) {
    if (!this.supported) throw new Error('Не поддерживается на этой ОС');
    const dev = this.devices.find(d => d.id === id);
    const devName = name || dev?.name || 'Телефон';
    const res = await this._send({ cmd: 'connect', id, name: devName }, 25000);
    if (!res.ok) throw new Error(res.error || 'Не удалось подключиться по Bluetooth');
    return this.state;
  }

  async disconnect() {
    if (!this.supported || !this.proc) return this.state;
    await this._send({ cmd: 'disconnect' }, 8000);
    return this.state;
  }

  shutdown() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      this.ready = false;
      try { p.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n'); } catch {}
      try { p.stdin.end(); } catch {}
      setTimeout(() => {
        try { if (!p.killed) p.kill(); } catch {}
      }, 150);
    }
  }
}

module.exports = new BluetoothReceiver();
