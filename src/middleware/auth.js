const crypto = require('crypto');
const config = require('../config/env');
const { getAdminUrl, isHttpsRequest } = require('../utils/adminHost');

function getConfiguredAdminCredentials() {
  const username = (config.admin.username || '').trim().toLowerCase();
  const password = config.admin.password || '';
  return { username, password };
}

function getExpectedToken() {
  const { username, password } = getConfiguredAdminCredentials();
  if (!username || !password) return '';
  const secret = config.server.sessionSecret;
  const passDigest = crypto.createHash('sha256').update(password).digest('hex');
  return crypto.createHmac('sha256', secret).update(`${username}:${passDigest}`).digest('hex');
}

function isValidAdminToken(token) {
  if (!token || typeof token !== 'string') return false;
  const expected = getExpectedToken();
  if (!expected || token.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected));
  } catch (e) {
    return false;
  }
}

function getAllValidTokens() {
  const token = getExpectedToken();
  return token ? [token] : [];
}

function requireAuth(req, res, next) {
  const token = req.cookies?.sr_admin_token;

  if (isValidAdminToken(token)) {
    req.isAdmin = true;
    res.locals.isAdmin = true;
    return next();
  }

  // If request is API or AJAX, return 401
  if (req.xhr || req.headers.accept?.indexOf('json') > -1) {
    return res.status(401).json({ error: 'Unauthorized: Admin authentication required' });
  }

  res.redirect(getAdminUrl(req, '/login'));
}

function setAuthCookie(res, req) {
  const token = getExpectedToken();
  if (!token) return;
  res.cookie('sr_admin_token', token, {
    httpOnly: true,
    secure: isHttpsRequest(req),
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    sameSite: 'lax',
    path: '/'
  });
}

function clearAuthCookie(res, req) {
  res.clearCookie('sr_admin_token', {
    httpOnly: true,
    secure: isHttpsRequest(req),
    sameSite: 'lax',
    path: '/'
  });
}

module.exports = {
  getAllValidTokens,
  isValidAdminToken,
  requireAuth,
  setAuthCookie,
  clearAuthCookie
};
