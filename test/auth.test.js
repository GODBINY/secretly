const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  authenticateUser,
  createIpAllowList,
  hashAccessToken,
  loadAuthorizedUsers,
  normalizeRemoteAddress
} = require('../server/auth');

test('authenticates only the configured user and token pair', () => {
  const users = new Map([['alice', hashAccessToken('correct horse battery staple')]]);

  assert.equal(authenticateUser(users, 'alice', 'correct horse battery staple'), 'alice');
  assert.equal(authenticateUser(users, 'alice', 'wrong'), null);
  assert.equal(authenticateUser(users, 'bob', 'correct horse battery staple'), null);
});

test('loads hashed users and rejects an empty user database', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'secretly-auth-'));
  const validFile = path.join(tempDir, 'valid.json');
  const emptyFile = path.join(tempDir, 'empty.json');
  fs.writeFileSync(validFile, JSON.stringify({ alice: hashAccessToken('token') }));
  fs.writeFileSync(emptyFile, '{}');

  assert.equal(loadAuthorizedUsers(validFile).has('alice'), true);
  assert.throws(() => loadAuthorizedUsers(emptyFile), /at least one user/);
});

test('matches exact IP addresses and CIDR ranges', () => {
  const allowList = createIpAllowList('127.0.0.1,192.168.10.0/24,::1');

  assert.equal(allowList.has('127.0.0.1'), true);
  assert.equal(allowList.has('::ffff:127.0.0.1'), true);
  assert.equal(allowList.has('192.168.10.42'), true);
  assert.equal(allowList.has('192.168.11.42'), false);
  assert.equal(allowList.has('::1'), true);
  assert.equal(normalizeRemoteAddress('fe80::1%7'), 'fe80::1');
});

test('rejects invalid IP allowlist rules', () => {
  assert.throws(() => createIpAllowList('example.com'), /only accepts IP/);
  assert.throws(() => createIpAllowList('192.168.1.0/99'), /Invalid CIDR prefix/);
});
