const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { hashAccessToken, normalizeUserId } = require('./auth');

const usersFile = path.resolve(
  process.env.SECRETLY_AUTH_USERS_FILE || path.join(__dirname, 'authorized-users.json')
);

function loadUsers() {
  if (!fs.existsSync(usersFile)) return Object.create(null);
  const parsed = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Authorized users file must contain a JSON object.');
  }
  return Object.assign(Object.create(null), parsed);
}

function saveUsers(users) {
  fs.mkdirSync(path.dirname(usersFile), { recursive: true });
  const temporaryFile = `${usersFile}.tmp`;
  fs.writeFileSync(temporaryFile, `${JSON.stringify(users, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporaryFile, usersFile);
  try {
    fs.chmodSync(usersFile, 0o600);
  } catch (_) {
    // Windows permissions are managed through ACLs rather than POSIX modes.
  }
}

function printUsage() {
  console.log('Usage:');
  console.log('  npm run auth:add -- <userId>');
  console.log('  npm run auth:revoke -- <userId>');
  console.log('  npm run auth:list');
}

const command = process.argv[2];
const userId = normalizeUserId(process.argv[3]);

try {
  const users = loadUsers();

  if (command === 'add') {
    if (!userId) throw new Error('A non-empty userId is required.');
    if (['__proto__', 'constructor', 'prototype'].includes(userId)) {
      throw new Error('This userId is reserved and cannot be used.');
    }
    const accessToken = crypto.randomBytes(32).toString('base64url');
    users[userId] = hashAccessToken(accessToken);
    saveUsers(users);
    console.log(`Authorized user: ${userId}`);
    console.log(`Access token (shown once): ${accessToken}`);
    console.log(`Saved token hash to: ${usersFile}`);
  } else if (command === 'revoke') {
    if (!userId) throw new Error('A non-empty userId is required.');
    if (!Object.prototype.hasOwnProperty.call(users, userId)) {
      throw new Error(`Unknown user: ${userId}`);
    }
    delete users[userId];
    saveUsers(users);
    console.log(`Revoked user: ${userId}`);
  } else if (command === 'list') {
    const userIds = Object.keys(users).sort();
    console.log(userIds.length > 0 ? userIds.join('\n') : '(no authorized users)');
  } else {
    printUsage();
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
