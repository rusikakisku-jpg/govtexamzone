const crypto = require('crypto');
const dotenv = require('dotenv');

try {
  dotenv.config();
} catch (e) {}

let ephemeralSessionSecret = '';

function getEphemeralSessionSecret() {
  if (!ephemeralSessionSecret) {
    ephemeralSessionSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralSessionSecret;
}

function getEnv(key, fallback = '') {
  const cfEnv = globalThis.__CF_ENV__ || {};
  for (const source of [cfEnv, process.env]) {
    const val = source?.[key];
    if (val !== undefined && val !== null) {
      const str = String(val).trim();
      if (str) return str;
    }
  }
  return fallback;
}

const config = {
  server: {
    get port() {
      return parseInt(getEnv('PORT', '3000'), 10);
    },
    get nodeEnv() {
      return getEnv('NODE_ENV', 'development');
    },
    get sessionSecret() {
      const explicit = getEnv('SESSION_SECRET', '');
      if (explicit) return explicit;
      const adminPass = getEnv('ADMIN_PASSWORD', '');
      if (adminPass) {
        const adminId = (getEnv('ADMIN_USERNAME', '') || getEnv('ADMIN_EMAIL', '')).toLowerCase();
        const siteUrl = getEnv('PUBLIC_SITE_URL', 'https://govtexamzone.com').replace(/\/+$/, '');
        return crypto.createHmac('sha256', adminPass).update(`gez-session:${adminId}:${siteUrl}`).digest('hex');
      }
      return getEphemeralSessionSecret();
    },
    get hasSessionSecret() {
      return Boolean(getEnv('SESSION_SECRET', '') || getEnv('ADMIN_PASSWORD', ''));
    }
  },
  admin: {
    get username() {
      return getEnv('ADMIN_USERNAME', '') || getEnv('ADMIN_EMAIL', '');
    },
    get email() {
      return getEnv('ADMIN_EMAIL', '');
    },
    get password() {
      return getEnv('ADMIN_PASSWORD', '');
    },
    get subdomain() {
      return getEnv('ADMIN_SUBDOMAIN', 'setup.govtexamzone.com').toLowerCase();
    },
    get publicSiteUrl() {
      return getEnv('PUBLIC_SITE_URL', 'https://govtexamzone.com').replace(/\/+$/, '');
    }
  },
  cloudflare: {
    d1: {
      get accountId() {
        return getEnv('CF_ACCOUNT_ID', '');
      },
      get databaseId() {
        return getEnv('CF_D1_DATABASE_ID', '');
      },
      get apiToken() {
        return getEnv('CF_API_TOKEN', '');
      },
      get isConfigured() {
        return Boolean(this.accountId && this.databaseId && this.apiToken);
      }
    },
    r2: {
      get accountId() {
        return getEnv('R2_ACCOUNT_ID', '');
      },
      get accessKeyId() {
        return getEnv('R2_ACCESS_KEY_ID', '');
      },
      get secretAccessKey() {
        return getEnv('R2_SECRET_ACCESS_KEY', '');
      },
      get bucketName() {
        return getEnv('R2_BUCKET_NAME', 'govtexamzone-files');
      },
      get publicUrl() {
        return getEnv('R2_PUBLIC_URL', '').replace(/\/+$/, '');
      },
      get isConfigured() {
        return Boolean(this.accountId && this.accessKeyId && this.secretAccessKey && this.bucketName);
      }
    }
  }
};

module.exports = config;
