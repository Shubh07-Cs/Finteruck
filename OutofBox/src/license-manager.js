const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
}

function dpapi(mode, text) {
  if (process.platform !== 'win32') throw new Error('Device license keys require Windows');
  const script = `
Add-Type -AssemblyName System.Security
$mode = '${mode}'
$inputText = [Console]::In.ReadToEnd()
$entropy = [Text.Encoding]::UTF8.GetBytes('Finter device license key')
if ($mode -eq 'protect') {
  $bytes = [Text.Encoding]::UTF8.GetBytes($inputText)
  $protected = [Security.Cryptography.ProtectedData]::Protect($bytes, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
  [Console]::Out.Write([Convert]::ToBase64String($protected))
} else {
  $protected = [Convert]::FromBase64String($inputText)
  $bytes = [Security.Cryptography.ProtectedData]::Unprotect($protected, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
  [Console]::Out.Write([Text.Encoding]::UTF8.GetString($bytes))
}`;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: text,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0) throw new Error((result.stderr || '').trim() || 'Windows DPAPI operation failed');
  return result.stdout;
}

async function httpJson(url, body) {
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let value;
  try { value = JSON.parse(text); } catch { value = { error: text }; }
  if (!response.ok) throw new Error(value.error || `License server returned ${response.status}`);
  return value;
}

class LicenseManager {
  constructor({ serverUrl, serverPublicKeyBase64, appId, dataDir }) {
    this.serverUrl = (serverUrl || 'http://localhost:8787').replace(/\/$/, '');
    this.appId = appId || 'finter';
    this.dataDir = dataDir;
    fs.mkdirSync(dataDir, { recursive: true });
    this.privateFile = path.join(dataDir, 'device-private.dpapi');
    this.publicFile = path.join(dataDir, 'device-public.pem');
    this.leaseFile = path.join(dataDir, 'license.json');
    this.pinFile = path.join(dataDir, 'license-server-public.der');
    this.serverPublicKeyBase64 = serverPublicKeyBase64;
  }

  async serverPublicKey() {
    if (this.serverPublicKeyBase64) {
      return crypto.createPublicKey({
        key: Buffer.from(this.serverPublicKeyBase64, 'base64'),
        format: 'der',
        type: 'spki',
      });
    }
    const pinned = fs.existsSync(this.pinFile) ? fs.readFileSync(this.pinFile) : null;
    const response = await httpJson(`${this.serverUrl}/public-key`);
    const key = crypto.createPublicKey(response.publicKey);
    const der = key.export({ type: 'spki', format: 'der' });
    if (pinned && !pinned.equals(der)) throw new Error('License server public key changed');
    if (!pinned) fs.writeFileSync(this.pinFile, der);
    return key;
  }

  ensureDeviceIdentity() {
    if (fs.existsSync(this.privateFile) && fs.existsSync(this.publicFile)) {
      return {
        publicKeyPem: fs.readFileSync(this.publicFile, 'utf8'),
        privateKeyPem: dpapi('unprotect', fs.readFileSync(this.privateFile, 'utf8').trim()),
      };
    }
    const pair = crypto.generateKeyPairSync('ed25519');
    const privateKeyPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    fs.writeFileSync(this.privateFile, dpapi('protect', privateKeyPem));
    fs.writeFileSync(this.publicFile, publicKeyPem);
    return { publicKeyPem, privateKeyPem };
  }

  async checkLocalLease() {
    if (!fs.existsSync(this.leaseFile)) return { valid: false, reason: 'Not activated' };
    const lease = JSON.parse(fs.readFileSync(this.leaseFile, 'utf8'));
    const identity = this.ensureDeviceIdentity();
    if (lease.publicKey !== identity.publicKeyPem) return { valid: false, reason: 'License belongs to another device' };
    if (lease.appId !== this.appId) return { valid: false, reason: 'License is for another application' };
    const serverKey = await this.serverPublicKey();
    const { signature, ...payload } = lease;
    const validSignature = crypto.verify(null, Buffer.from(canonical(payload)), serverKey, Buffer.from(signature || '', 'base64'));
    if (!validSignature) return { valid: false, reason: 'License signature invalid' };
    const now = Date.now();
    if (now > lease.offlineUntil) return { valid: false, reason: 'License offline grace expired' };
    return { valid: true, lease, expiresAt: lease.expiresAt, offlineUntil: lease.offlineUntil };
  }

  async activate(code) {
    const identity = this.ensureDeviceIdentity();
    const challenge = await httpJson(`${this.serverUrl}/challenge`, { code: code.trim(), publicKey: identity.publicKeyPem });
    const privateKey = crypto.createPrivateKey(identity.privateKeyPem);
    const signature = crypto.sign(null, Buffer.from(challenge.nonce), privateKey).toString('base64');
    const result = await httpJson(`${this.serverUrl}/activate`, {
      code: code.trim(),
      publicKey: identity.publicKeyPem,
      nonce: challenge.nonce,
      signature,
    });
    fs.writeFileSync(this.leaseFile, JSON.stringify(result.lease, null, 2));
    return this.checkLocalLease();
  }

  async renew() {
    const identity = this.ensureDeviceIdentity();
    if (!fs.existsSync(this.leaseFile)) throw new Error('No license to renew');
    const lease = JSON.parse(fs.readFileSync(this.leaseFile, 'utf8'));
    const challenge = await httpJson(`${this.serverUrl}/renew-challenge`, { licenseId: lease.licenseId, publicKey: identity.publicKeyPem });
    const privateKey = crypto.createPrivateKey(identity.privateKeyPem);
    const signature = crypto.sign(null, Buffer.from(challenge.nonce), privateKey).toString('base64');
    const result = await httpJson(`${this.serverUrl}/renew`, {
      licenseId: lease.licenseId,
      publicKey: identity.publicKeyPem,
      nonce: challenge.nonce,
      signature,
    });
    fs.writeFileSync(this.leaseFile, JSON.stringify(result.lease, null, 2));
  }
}

module.exports = LicenseManager;
