/*
Paste this into Apps Script attached to or authorized for the private Google Sheet.
Set SHEET_ID to the ID from:
https://docs.google.com/spreadsheets/d/<SHEET_ID>/edit

Licenses tab headers:
Code | Status | DeviceId | ExpiresAt | Revoked | LastSeen

Deploy as Web app: Execute as Me, Anyone.
After changing code: Deploy > Manage deployments > Edit > New version.
*/

const SHEET_ID = '1BghpASqhnyCegDYaEioXJeAOimzKrnRtw3bC5b8VyQ0';
const SHEET_NAME = 'Licenses';

function json(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}

function sheet_() {
  return SpreadsheetApp.openById(SHEET_ID).getSheetByName(SHEET_NAME);
}

function headers_(sheet) {
  const values = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const result = {};
  values.forEach((name, index) => { result[String(name).trim().toLowerCase().replace(/\s+/g, '')] = index; });
  return result;
}

function findCode_(sheet, code) {
  const h = headers_(sheet);
  const codeCol = h.code;
  if (codeCol === undefined) throw new Error('Code column missing');
  const values = sheet.getRange(2, codeCol + 1, Math.max(1, sheet.getLastRow() - 1), 1).getValues();
  for (let i = 0; i < values.length; i++) {
    if (String(values[i][0]).trim() === String(code).trim()) return { row: i + 2, h: h };
  }
  return null;
}

function doGet(e) {
  try {
    const p = (e && e.parameter) || {};
    const action = String(p.action || '').toLowerCase();
    if (!action) return json({ status: 'success', message: 'License API is running' });
    const sheet = sheet_();

    if (action === 'check') {
      const deviceId = String(p.deviceId || '').trim();
      if (!deviceId) return json({ valid: false, message: 'Device ID required' });
      const h = headers_(sheet);
      const values = sheet.getDataRange().getValues();
      for (let r = 1; r < values.length; r++) {
        if (String(values[r][h.deviceid] || '').trim() !== deviceId) continue;
        if (String(values[r][h.revoked] || '').toLowerCase() === 'true') return json({ valid: false, message: 'License revoked' });
        const expiry = values[r][h.expiresat];
        if (expiry && new Date(expiry).getTime() < Date.now()) return json({ valid: false, message: 'License expired' });
        sheet.getRange(r + 1, h.lastseen + 1).setValue(new Date());
        return json({ valid: true });
      }
      return json({ valid: false, message: 'Device not activated' });
    }

    if (action === 'activate') {
      const code = String(p.code || '').trim();
      const deviceId = String(p.deviceId || '').trim();
      if (!code || !deviceId) return json({ valid: false, message: 'Code and device ID required' });
      const found = findCode_(sheet, code);
      if (!found) return json({ valid: false, message: 'Invalid activation code' });
      const h = found.h;
      const row = found.row;
      const status = String(sheet.getRange(row, h.status + 1).getValue()).trim().toLowerCase();
      const revoked = String(sheet.getRange(row, h.revoked + 1).getValue()).trim().toLowerCase();
      const expiry = sheet.getRange(row, h.expiresat + 1).getValue();
      if (revoked === 'true') return json({ valid: false, message: 'License revoked' });
      if (expiry && new Date(expiry).getTime() < Date.now()) return json({ valid: false, message: 'License expired' });

      const existingDevice = String(sheet.getRange(row, h.deviceid + 1).getValue() || '').trim();
      if (existingDevice && existingDevice !== deviceId) return json({ valid: false, message: 'Activation code is already used on another device' });
      sheet.getRange(row, h.deviceid + 1).setValue(deviceId);
      sheet.getRange(row, h.status + 1).setValue('Active');
      sheet.getRange(row, h.lastseen + 1).setValue(new Date());
      return json({ valid: true });
    }

    return json({ valid: false, message: 'Unknown action' });
  } catch (error) {
    return json({ valid: false, message: error.message });
  }
}
