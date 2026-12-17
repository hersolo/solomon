// Encrypts insurer API keys at rest (AES-256-GCM). Keys never go back to the browser.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// The encryption key comes from APP_SECRET when it's set (required on Cloudflare,
// which has no disk to keep a key file on); otherwise a random key file in dataDir.
function loadMasterKey(dataDir, secret = process.env.APP_SECRET) {
  if (secret) {
    return crypto.createHash('sha256').update(secret).digest();
  }
  if (!dataDir) throw new Error('APP_SECRET is required when there is no data folder');
  const file = path.join(dataDir, '.secret');
  if (!fs.existsSync(file)) {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  }
  return Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
}

function makeVault(dataDir, secret) {
  const key = loadMasterKey(dataDir, secret);
  return {
    encrypt(plain) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
      return [iv, cipher.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
    },
    decrypt(blob) {
      const [iv, tag, enc] = blob.split('.').map((s) => Buffer.from(s, 'base64'));
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
    },
  };
}

function mask(secret) {
  if (!secret) return '';
  const s = String(secret);
  return s.length <= 4 ? '••••' : '••••' + s.slice(-4);
}

module.exports = { makeVault, mask };
