// apps/api/services/settings.js
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'data', 'settings.json');
let _cache = null;

function ensureDir() {
  const dir = path.dirname(FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function readAll() {
  if (_cache) return _cache;
  try {
    if (!fs.existsSync(FILE)) { _cache = {}; return _cache; }
    const raw = fs.readFileSync(FILE, 'utf8');
    const parsed = JSON.parse(raw);
    _cache = parsed && typeof parsed === 'object' ? parsed : {};
    return _cache;
  } catch (e) {
    console.warn('[settings] read fail:', e.message);
    _cache = {};
    return _cache;
  }
}

function writeAll(data) {
  ensureDir();
  fs.writeFileSync(FILE, JSON.stringify(data, null, 2), { mode: 0o600 });
  try { fs.chmodSync(FILE, 0o600); } catch (_) { /* platform may not support POSIX file modes */ }
  _cache = data;
}

async function getSettings() { return readAll(); }

async function saveSettings(patch) {
  if (!patch || typeof patch !== 'object') {
    throw new Error('saveSettings: object gerekli');
  }
  const next = { ...readAll(), ...patch };
  writeAll(next);
  return next;
}

async function getSetting(key, fallback = null) {
  const all = readAll();
  return Object.prototype.hasOwnProperty.call(all, key) ? all[key] : fallback;
}

async function setSetting(key, value) {
  const all = readAll();
  all[key] = value;
  writeAll(all);
  return value;
}

module.exports = { getSettings, saveSettings, getSetting, setSetting };
