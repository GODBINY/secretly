const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');

// No token getter is exposed over IPC. Only this main-process service can use it.
function createSummaryVault({ directory, safeStorage, send }) {
  const memory = new Map();
  const secure = () => safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== 'basic_text';
  function identity(server, userId) {
    const url = new URL(server);
    if (url.protocol !== 'https:' || url.username || url.password || !userId || userId.length > 128) throw new Error('INVALID_IDENTITY');
    const origin = url.origin;
    const key = createHash('sha256').update(JSON.stringify([origin, userId])).digest('hex');
    return { origin, key, file: path.join(directory, key + '.bin') };
  }
  function read(id) {
    if (memory.has(id.key)) return memory.get(id.key);
    if (!secure()) return null;
    try { return safeStorage.decryptString(fs.readFileSync(id.file)); } catch { return null; }
  }
  function remove(id) {
    memory.delete(id.key);
    try { fs.unlinkSync(id.file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return async function handle({ action, server, userId, token, roomId, rangeId, socketId }) {
    try {
      const id = identity(server, userId);
      if (action === 'delete') { remove(id); return { ok: true }; }
      if (action === 'store') {
        if (typeof token !== 'string' || !token.trim() || token.length > 512) return { ok: false, code: 'AUTH_REQUIRED' };
        remove(id);
        const value = token.trim();
        let persistent = false;
        if (secure()) {
          try {
            fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
            fs.writeFileSync(id.file, safeStorage.encryptString(value), { mode: 0o600 });
            persistent = true;
          } catch {
            // A failed secure write remains memory-only, including partial writes.
            try { fs.unlinkSync(id.file); } catch { /* No plaintext is ever written. */ }
          }
        }
        memory.set(id.key, value);
        return { ok: true, persistent };
      }
      const value = read(id);
      if (action === 'status') return { ok: true, hasToken: Boolean(value), persistent: Boolean(value) && secure() && fs.existsSync(id.file) };
      if (action !== 'request') return { ok: false, code: 'INVALID_REQUEST' };
      if (!value) return { ok: false, code: 'AUTH_REQUIRED' };
      const result = await send(id.origin, { userId, socketId, roomId, rangeId, accessToken: value });
      if (result.code === 'AUTH_REQUIRED') remove(id);
      return result;
    } catch { return { ok: false, code: 'DEVICE_ERROR' }; }
  };
}

function sendSummary(origin, body) {
  const https = require('https');
  return new Promise(resolve => {
    // Matches the application's existing self-signed chat-server connection.
    const request = https.request(new URL('/private-summary', origin), { method: 'POST', rejectUnauthorized: false, headers: { 'Content-Type': 'application/json' }, timeout: 32000 }, response => {
      let data = '';
      response.on('data', chunk => { data += chunk; if (data.length > 32000) request.destroy(); });
      response.on('end', () => { try { resolve(JSON.parse(data)); } catch { resolve({ ok: false, code: 'PROVIDER_ERROR' }); } });
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve({ ok: false, code: 'TIMEOUT' }));
    request.end(JSON.stringify(body));
  });
}
module.exports = { createSummaryVault, sendSummary };
