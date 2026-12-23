const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');

const TOKEN_HASH_PATTERN = /^[a-f0-9]{64}$/i;

function normalizeUserId(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function hashAccessToken(token) {
  if (typeof token !== 'string' || token.length === 0) return '';
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function loadAuthorizedUsers(filePath) {
  const resolvedPath = path.resolve(filePath);
  let parsed;

  try {
    parsed = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
  } catch (error) {
    throw new Error(`Failed to load authorized users from ${resolvedPath}: ${error.message}`);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Authorized users file must contain a JSON object: ${resolvedPath}`);
  }

  const users = new Map();
  for (const [rawUserId, rawTokenHash] of Object.entries(parsed)) {
    const userId = normalizeUserId(rawUserId);
    const tokenHash = typeof rawTokenHash === 'string' ? rawTokenHash.toLowerCase() : '';

    if (!userId || userId !== rawUserId || !TOKEN_HASH_PATTERN.test(tokenHash)) {
      throw new Error(`Invalid authorized user entry for ${JSON.stringify(rawUserId)}`);
    }
    users.set(userId, tokenHash);
  }

  if (users.size === 0) {
    throw new Error(`Authorized users file must contain at least one user: ${resolvedPath}`);
  }

  return users;
}

function authenticateUser(authorizedUsers, rawUserId, accessToken) {
  const userId = normalizeUserId(rawUserId);
  const expectedHash = authorizedUsers.get(userId);
  const actualHash = hashAccessToken(accessToken);

  if (!expectedHash || !actualHash) return null;

  const expected = Buffer.from(expectedHash, 'hex');
  const actual = Buffer.from(actualHash, 'hex');
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    return null;
  }

  return userId;
}

function normalizeRemoteAddress(address) {
  if (typeof address !== 'string') return '';
  const withoutZone = address.split('%')[0];
  return withoutZone.startsWith('::ffff:') ? withoutZone.slice(7) : withoutZone;
}

function createIpAllowList(rawRules) {
  const rules = typeof rawRules === 'string'
    ? rawRules.split(',').map((rule) => rule.trim()).filter(Boolean)
    : [];

  if (rules.length === 0) return null;

  const blockList = new net.BlockList();
  for (const rule of rules) {
    const [address, rawPrefix, ...rest] = rule.split('/');
    if (rest.length > 0) throw new Error(`Invalid IP allowlist rule: ${rule}`);

    const ipVersion = net.isIP(address);
    if (!ipVersion) throw new Error(`IP allowlist only accepts IP addresses or CIDR ranges: ${rule}`);
    const family = ipVersion === 4 ? 'ipv4' : 'ipv6';

    if (rawPrefix === undefined) {
      blockList.addAddress(address, family);
      continue;
    }

    const prefix = Number(rawPrefix);
    const maxPrefix = ipVersion === 4 ? 32 : 128;
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > maxPrefix) {
      throw new Error(`Invalid CIDR prefix in IP allowlist rule: ${rule}`);
    }
    blockList.addSubnet(address, prefix, family);
  }

  return {
    rules,
    has(address) {
      const normalized = normalizeRemoteAddress(address);
      const ipVersion = net.isIP(normalized);
      if (!ipVersion) return false;
      return blockList.check(normalized, ipVersion === 4 ? 'ipv4' : 'ipv6');
    }
  };
}

module.exports = {
  authenticateUser,
  createIpAllowList,
  hashAccessToken,
  loadAuthorizedUsers,
  normalizeRemoteAddress,
  normalizeUserId
};
