const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT || 8787);
const DATA_DIR = process.env.LICENSE_DATA_DIR || __dirname;
const DATA_FILE = path.join(DATA_DIR, 'licenses.json');
const KEY_FILE = path.join(DATA_DIR, 'server-keys.json');
const APP_ID = process.env.LICENSE_APP_ID || 'finter';

function loadJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function saveJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

function ensureKeys() {
  let keys = loadJson(KEY_FILE, null);
  if (!keys) {
    const pair = crypto.generateKeyPairSync('ed25519');
    keys = {
      privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    };
    saveJson(KEY_FILE, keys);
  }
  return keys;
}

function ensureData() {
  const data = loadJson(DATA_FILE, null);
  if (data) return data;
  const initial = { codes: {}, licenses: {} };
  saveJson(DATA_FILE, initial);
  return initial;
}

const keys = ensureKeys();
const privateKey = crypto.createPrivateKey(keys.privateKey);
const publicKey = crypto.createPublicKey(keys.publicKey);
let data = ensureData();
const challenges = new Map();

function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
}

function sign(value) {
  return crypto.sign(null, Buffer.from(canonical(value)), privateKey).toString('base64');
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 64_000) req.destroy(); });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch (error) { reject(error); }
    });
  });
}

function send(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(value));
}

function validCode(code) {
  const record = data.codes[code];
  return record && !record.used && (!record.expiresAt || record.expiresAt > Date.now());
}

function verifySignature(publicKeyPem, nonce, signature) {
  try {
    return crypto.verify(null, Buffer.from(nonce), crypto.createPublicKey(publicKeyPem), Buffer.from(signature, 'base64'));
  } catch { return false; }
}

function issueLease(publicKeyPem, existingLicenseId) {
  const now = Date.now();
  const lease = {
    appId: APP_ID,
    licenseId: existingLicenseId || crypto.randomUUID(),
    publicKey: publicKeyPem,
    issuedAt: now,
    expiresAt: now + 24 * 60 * 60 * 1000,
    offlineUntil: now + 7 * 24 * 60 * 60 * 1000,
  };
  lease.signature = sign(lease);
  data.licenses[lease.licenseId] = { publicKey: publicKeyPem, expiresAt: lease.expiresAt };
  saveJson(DATA_FILE, data);
  return lease;
}

if (process.argv[2] === 'issue-code') {
  const code = process.argv[3] || crypto.randomBytes(12).toString('hex').toUpper();
  data.codes[code] = { used: false, createdAt: Date.now() };
  saveJson(DATA_FILE, data);
  console.log(code);
  process.exit(0);
}

const server = http.createServer(async (req, res) => {
  data = loadJson(DATA_FILE, data);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST,OPTIONS' });
    return res.end();
  }

  if (req.method === 'GET' && req.url === '/health') return send(res, 200, { ok: true });

  if (req.method === 'GET' && req.url === '/public-key') {
    const der = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    return send(res, 200, { publicKey: keys.publicKey, publicKeyBase64: der });
  }

  try {
    if (req.method === 'POST' && req.url === '/challenge') {
      const body = await readJson(req);
      if (!validCode(body.code)) return send(res, 403, { error: 'Invalid or already used activation code' });
      if (typeof body.publicKey !== 'string') return send(res, 400, { error: 'publicKey required' });
      const nonce = crypto.randomBytes(24).toString('base64');
      challenges.set(`activate:${body.code}:${body.publicKey}`, { nonce, expiresAt: Date.now() + 5 * 60 * 1000 });
      return send(res, 200, { nonce });
    }

    if (req.method === 'POST' && req.url === '/activate') {
      const body = await readJson(req);
      if (!validCode(body.code)) return send(res, 403, { error: 'Invalid or already used activation code' });
      const key = `activate:${body.code}:${body.publicKey}`;
      const challenge = challenges.get(key);
      if (!challenge || challenge.expiresAt < Date.now() || challenge.nonce !== body.nonce) return send(res, 400, { error: 'Challenge expired' });
      if (!verifySignature(body.publicKey, body.nonce, body.signature)) return send(res, 403, { error: 'Device signature invalid' });
      data.codes[body.code].used = true;
      data.codes[body.code].activatedAt = Date.now();
      const lease = issueLease(body.publicKey);
      challenges.delete(key);
      return send(res, 200, { lease });
    }

    if (req.method === 'POST' && req.url === '/renew-challenge') {
      const body = await readJson(req);
      const record = data.licenses[body.licenseId];
      if (!record || record.publicKey !== body.publicKey) return send(res, 403, { error: 'License/device mismatch' });
      const nonce = crypto.randomBytes(24).toString('base64');
      challenges.set(`renew:${body.licenseId}:${body.publicKey}`, { nonce, expiresAt: Date.now() + 5 * 60 * 1000 });
      return send(res, 200, { nonce });
    }

    if (req.method === 'POST' && req.url === '/renew') {
      const body = await readJson(req);
      const record = data.licenses[body.licenseId];
      if (!record || record.publicKey !== body.publicKey) return send(res, 403, { error: 'License/device mismatch' });
      const key = `renew:${body.licenseId}:${body.publicKey}`;
      const challenge = challenges.get(key);
      if (!challenge || challenge.expiresAt < Date.now() || challenge.nonce !== body.nonce) return send(res, 400, { error: 'Challenge expired' });
      if (!verifySignature(body.publicKey, body.nonce, body.signature)) return send(res, 403, { error: 'Device signature invalid' });
      const lease = issueLease(body.publicKey, body.licenseId);
      challenges.delete(key);
      return send(res, 200, { lease });
    }

    send(res, 404, { error: 'Not found' });
  } catch (error) {
    send(res, 500, { error: error.message });
  }
});

server.listen(PORT, () => console.log(`Finter license server listening on http://localhost:${PORT}`));
