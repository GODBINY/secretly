const fs = require('fs');
const path = require('path');

// Node 22+: existing environment variables take precedence over server/.env.
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  if (typeof process.loadEnvFile !== 'function') {
    throw new Error('Loading server/.env requires Node.js 22 or newer.');
  }
  process.loadEnvFile(envPath);
}
