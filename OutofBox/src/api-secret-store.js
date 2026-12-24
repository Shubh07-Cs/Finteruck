const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function dpapiProtect(text) {
  const script = `
Add-Type -AssemblyName System.Security
$entropy = [Text.Encoding]::UTF8.GetBytes('Finter API secret store')
$bytes = [Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd())
$protected = [Security.Cryptography.ProtectedData]::Protect($bytes, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Convert]::ToBase64String($protected))`;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: text,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0) throw new Error((result.stderr || '').trim() || 'Windows DPAPI protect failed');
  return result.stdout.trim();
}

function dpapiUnprotect(text) {
  const script = `
Add-Type -AssemblyName System.Security
$entropy = [Text.Encoding]::UTF8.GetBytes('Finter API secret store')
$protected = [Convert]::FromBase64String([Console]::In.ReadToEnd())
$bytes = [Security.Cryptography.ProtectedData]::Unprotect($protected, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Text.Encoding]::UTF8.GetString($bytes))`;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: text,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0) throw new Error((result.stderr || '').trim() || 'Windows DPAPI unprotect failed');
  return result.stdout;
}

class ApiSecretStore {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'api-secrets.dpapi');
  }

  load() {
    if (!fs.existsSync(this.file)) return {};
    return JSON.parse(dpapiUnprotect(fs.readFileSync(this.file, 'utf8').trim()));
  }

  save(secrets) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, dpapiProtect(JSON.stringify(secrets)));
  }
}

module.exports = ApiSecretStore;
