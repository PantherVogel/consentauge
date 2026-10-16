const path = require('node:path');

function loadConfig(env = process.env) {
  const cloud = env.APP_CLOUD_MODE === '1';
  const port = Number(env.PORT || 4387);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT muss zwischen 1 und 65535 liegen.');

  const bindHost = env.BIND_HOST || (cloud ? '0.0.0.0' : '127.0.0.1');
  const localOrigins = [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
  if (!cloud && !['127.0.0.1', '::1', 'localhost'].includes(bindHost)) throw new Error('BIND_HOST darf ohne Cloud-Modus nur die lokale Schnittstelle verwenden.');
  let publicOrigin = null;
  let password = null;
  if (cloud) {
    password = env.APP_PASSWORD || '';
    if (password.length < 16) throw new Error('APP_PASSWORD muss im Cloud-Modus mindestens 16 Zeichen lang sein.');
    if (!env.PUBLIC_ORIGIN) throw new Error('PUBLIC_ORIGIN muss im Cloud-Modus gesetzt sein.');
    const parsed = new URL(env.PUBLIC_ORIGIN);
    if (parsed.origin !== env.PUBLIC_ORIGIN.replace(/\/$/, '') || parsed.username || parsed.password) throw new Error('PUBLIC_ORIGIN muss eine reine Origin ohne Pfad sein.');
    if (parsed.protocol !== 'https:' && !localOrigins.includes(parsed.origin)) throw new Error('PUBLIC_ORIGIN muss HTTPS verwenden.');
    if (parsed.protocol === 'http:' && !['127.0.0.1', '::1', 'localhost'].includes(bindHost)) throw new Error('HTTP ist nur mit lokaler BIND_HOST erlaubt.');
    publicOrigin = parsed.origin;
  }

  return {
    cloud, port, bindHost, publicOrigin, password,
    allowedOrigins: cloud ? [publicOrigin] : localOrigins,
    allowedHosts: cloud ? [new URL(publicOrigin).host] : [`127.0.0.1:${port}`, `localhost:${port}`],
    dataDir: path.resolve(env.DATA_DIR || path.join(__dirname, '..', 'data'))
  };
}

module.exports = { loadConfig };
