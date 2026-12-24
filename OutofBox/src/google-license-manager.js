const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DAY_MS = 24 * 60 * 60 * 1000;

class GoogleLicenseManager {
  constructor({ serverUrl, dataDir, offlineGraceDays = 7 }) {
    this.serverUrl = serverUrl;
    this.dataDir = dataDir;
    this.offlineGraceDays = offlineGraceDays;
    fs.mkdirSync(dataDir, { recursive: true });
    this.deviceFile = path.join(dataDir, 'google-device-id');
    this.leaseFile = path.join(dataDir, 'google-license.json');
  }

  deviceId() {
    if (fs.existsSync(this.deviceFile)) return fs.readFileSync(this.deviceFile, 'utf8').trim();
    const id = crypto.randomUUID();
    fs.writeFileSync(this.deviceFile, id);
    return id;
  }

  readLease() {
    if (!fs.existsSync(this.leaseFile)) return null;
    try { return JSON.parse(fs.readFileSync(this.leaseFile, 'utf8')); } catch { return null; }
  }

  writeLease(value) {
    fs.writeFileSync(this.leaseFile, JSON.stringify(value, null, 2));
  }

  async request(params) {
    const url = new URL(this.serverUrl);
    Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, String(value)));
    const response = await fetch(url, { redirect: 'follow' });
    const text = await response.text();
    let value;
    try { value = JSON.parse(text); } catch { throw new Error('License server returned an invalid response'); }
    if (!response.ok) throw new Error(value.message || value.error || `License server returned ${response.status}`);
    return value;
  }

  normalize(result) {
    if (typeof result.valid === 'boolean') return result.valid;
    if (result.status === 'success') return result.valid !== false;
    return false;
  }

  offlineResult(lease, reason) {
    if (!lease) return { valid: false, reason };
    const offlineUntil = Number(lease.offlineUntil || 0);
    if (offlineUntil > Date.now()) return { valid: true, offline: true, offlineUntil, lease };
    return { valid: false, reason: 'Offline grace expired' };
  }

  async activate(code) {
    if (!code) throw new Error('Activation code required');
    const deviceId = this.deviceId();
    const result = await this.request({ action: 'activate', code, deviceId });
    if (!this.normalize(result)) throw new Error(result.message || result.error || 'Activation code invalid');
    const now = Date.now();
    const lease = {
      valid: true,
      deviceId,
      lastCheckedAt: now,
      offlineUntil: now + this.offlineGraceDays * DAY_MS,
    };
    this.writeLease(lease);
    return { valid: true, lease };
  }

  async checkLocalLease(force = true) {
    const lease = this.readLease();
    if (!force && lease && Date.now() - Number(lease.lastCheckedAt || 0) < DAY_MS) {
      return this.offlineResult(lease, 'No license server check is due');
    }

    try {
      const result = await this.request({ action: 'check', deviceId: this.deviceId() });
      if (!this.normalize(result)) {
        const revoked = { valid: false, reason: result.message || 'License is not valid' };
        if (lease) this.writeLease({ ...lease, valid: false, lastServerResult: revoked });
        return revoked;
      }
      const now = Date.now();
      const next = {
        valid: true,
        deviceId: this.deviceId(),
        lastCheckedAt: now,
        offlineUntil: now + this.offlineGraceDays * DAY_MS,
      };
      this.writeLease(next);
      return { valid: true, lease: next };
    } catch (error) {
      return this.offlineResult(lease, error.message);
    }
  }

  async renew() {
    return this.checkLocalLease(true);
  }
}

module.exports = GoogleLicenseManager;
