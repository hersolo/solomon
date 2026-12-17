// Sign-in for the site: a normal login page and a session cookie.
//
// The site used to rely on HTTP Basic auth, where the browser shows its own
// username/password pop-up. Some browsers and in-app browser panels never show
// that pop-up, so there was no way to type the password. A login page works everywhere.
//
// How the cookie stays safe without a sessions table:
//   cookie value = "<expiry time>.<signature>"
//   signature    = HMAC-SHA256(expiry, key), where key is derived from APP_SECRET and APP_PASSWORD.
// Nobody can forge or extend a cookie without the key, and changing the password
// changes the key, which signs everyone out.
const crypto = require('crypto');

const COOKIE = 'coi_session';
const MAX_AGE_DAYS = 30;

const clean = (s) => String(s ?? '').trim(); // forgive stray spaces from copy-paste

function sameText(a, b) {
  const x = crypto.createHash('sha256').update(clean(a)).digest();
  const y = crypto.createHash('sha256').update(clean(b)).digest();
  return crypto.timingSafeEqual(x, y); // constant time, so timing can't leak the password
}

function signingKey(password, secret) {
  return crypto.createHash('sha256').update(`session:${clean(secret)}:${clean(password)}`).digest();
}

function sign(value, password, secret) {
  return crypto.createHmac('sha256', signingKey(password, secret)).update(value).digest('base64url');
}

function makeSessionCookie(password, secret, { secure = true } = {}) {
  const expires = Date.now() + MAX_AGE_DAYS * 864e5;
  const value = `${expires}.${sign(String(expires), password, secret)}`;
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE_DAYS * 86400}${secure ? '; Secure' : ''}`;
}

function clearSessionCookie() {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function readCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return '';
}

// True when the request carries a valid session cookie, or Basic auth with the
// right password (kept so scripts such as `npm run seed` can still sign in).
function isSignedIn({ cookie, authorization }, password, secret) {
  const session = readCookie(cookie, COOKIE);
  if (session) {
    const [expires, sig] = session.split('.');
    if (Number(expires) > Date.now() && sig && sameText(sig, sign(expires, password, secret))) return true;
  }
  const [scheme, b64] = String(authorization || '').split(' ');
  if (scheme === 'Basic' && b64) {
    const pass = Buffer.from(b64, 'base64').toString().split(':').slice(1).join(':');
    if (sameText(pass, password)) return true;
  }
  return false;
}

function loginPage(error = '') {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in · Solomon Insurance Tracker</title>
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f5f7;font:15px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2430}
  form{background:#fff;padding:32px;border-radius:10px;box-shadow:0 2px 12px rgba(0,0,0,.08);width:min(340px,90vw)}
  h1{font-size:20px;margin:0 0 4px} p{margin:0 0 20px;color:#5b6575}
  label{display:block;font-weight:600;margin-bottom:6px}
  input{width:100%;box-sizing:border-box;padding:10px;border:1px solid #c9ced6;border-radius:6px;font:inherit}
  button{margin-top:16px;width:100%;padding:10px;border:0;border-radius:6px;background:#1f2a37;color:#fff;font:inherit;font-weight:600;cursor:pointer}
  .err{color:#b42318;margin:12px 0 0}
</style></head>
<body><form method="post" action="/login">
  <h1>Solomon</h1><p>Insurance Tracker</p>
  <label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="current-password" autofocus required>
  ${error ? `<div class="err">${error}</div>` : ''}
  <button type="submit">Sign in</button>
</form></body></html>`;
}

module.exports = { isSignedIn, makeSessionCookie, clearSessionCookie, loginPage, sameText };
