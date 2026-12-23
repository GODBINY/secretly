const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { snapshotRange, recordRead, selectRange, prepareRoom } = require('../server/summary-range');
const { createSummaryVault } = require('../client/summary-vault');
const { createSummaryHandler } = require('../server/summary');
const { hashAccessToken } = require('../server/auth');
const messages = count => Array.from({ length: count }, (_, index) => ({ id: `m${index}`, userId: 'other', text: `message ${index}` }));

test('read state never changes reply baseline across deletion, retention, reconnect and fresh entry', () => {
  const room = { messages: messages(60) };
  prepareRoom(room);
  recordRead(room, 'alice', room.messages[19]);
  const range = snapshotRange(room, 'alice');
  assert.equal(range.source, 'available');
  assert.equal(selectRange(room, range).length, 60);
  recordRead(room, 'alice', room.messages.at(-1));
  room.messages.splice(19, 1);
  assert.equal(selectRange(room, range).length, 59);
  assert.equal(snapshotRange(room, 'alice', range.id), range);
  assert.equal(selectRange(room, snapshotRange(room, 'alice')).length, 59);
  room.messages = [];
  assert.equal(selectRange(room, range).length, 0);
  room.messages.push({ id: 'new', userId: 'other', sequence: ++room.nextSequence, text: 'new' });
  assert.equal(selectRange(room, range).length, 1);
});

test('fallback uses last own reply, then all retained messages without any baseline', () => {
  const room = { messages: messages(60) };
  room.messages[19].userId = 'alice';
  room.messages[19].readBy = { alice: 'alice' };
  assert.equal(snapshotRange(room, 'alice').source, 'reply');
  assert.equal(selectRange(room, snapshotRange(room, 'alice')).length, 40);
  assert.equal(snapshotRange(room, 'bob').source, 'available');
  assert.equal(selectRange(room, snapshotRange(room, 'bob')).length, 60);
  room.summaryReplies.set('alice', room.messages[19].sequence);
  room.messages.splice(19, 1);
  assert.equal(snapshotRange(room, 'alice').source, 'reply');
  assert.equal(selectRange(room, snapshotRange(room, 'alice')).length, 40);
});

test('provider completion cannot expose a deleted message or a superseded room visit', async () => {
  for (const mutation of ['delete', 'visit']) {
    const room = { messages: messages(30), type: 'chat', users: new Set(['s']) };
    const user = { userId: 'alice', currentRoom: 'r', summaryRange: snapshotRange(room, 'alice') };
    let finish;
    const handler = createSummaryHandler({ users: new Map([['s', user]]), rooms: new Map([['r', room]]), authorizedUsers: new Map([['alice', hashAccessToken('test-only')]]), configured: true, summarize: () => new Promise(resolve => { finish = resolve; }) });
    let result;
    const pending = handler({ id: 's', connected: true, rooms: new Set(['r']) }, { roomId: 'r', rangeId: user.summaryRange.id, accessToken: 'test-only' }, value => { result = value; });
    if (mutation === 'delete') room.messages.splice(0, 1);
    else user.summaryRange = snapshotRange(room, 'alice');
    finish('private old result');
    await pending;
    assert.equal(result.ok, false);
    assert.equal(result.code, mutation === 'delete' ? 'RANGE_CHANGED' : 'ACCESS_DENIED');
    assert.equal(result.text, undefined);
  }
});

test('server validates range ID, ignores reads, and returns short private output', async () => {
  const room = { messages: messages(60), type: 'chat', users: new Set(['s']) };
  prepareRoom(room);
  recordRead(room, 'alice', room.messages[29]);
  const user = { userId: 'alice', currentRoom: 'r', summaryRange: snapshotRange(room, 'alice') };
  const socket = { id: 's', connected: true, rooms: new Set(['r']) };
  let calls = 0;
  const handler = createSummaryHandler({ users: new Map([['s', user]]), rooms: new Map([['r', room]]), authorizedUsers: new Map([['alice', hashAccessToken('test-only')]]), configured: true, summarize: async transcript => {
    calls++;
    assert.equal(transcript.count, 60);
    assert.equal(transcript.messages[0].text, 'message 0');
    return Array(20).fill('x'.repeat(300)).join('\n');
  } });
  const request = async (data = {}) => { let result; await handler(socket, { roomId: 'r', accessToken: 'test-only', rangeId: user.summaryRange.id, ...data }, value => { result = value; }); return result; };
  assert.equal((await request({ rangeId: 'forged', after: 0, messages: messages(99) })).code, 'RANGE_CHANGED');
  const result = await request();
  assert.equal(result.ok, true);
  assert.ok(result.text.length <= 700);
  assert.ok(result.text.split('\n').length <= 5);
  user.summaryRange = snapshotRange(room, 'alice');
  room.messages.splice(-1);
  assert.equal((await request()).code, 'RATE_LIMIT');
  room.messages = [];
  assert.equal((await request()).code, 'NO_MESSAGES');
  assert.equal(calls, 1);
});

test('vault mock restart, identity separation, replacement, expiration and memory-only fallback', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'secretly-vault-test-'));
  let available = true;
  const safeStorage = { isEncryptionAvailable: () => available, encryptString: value => Buffer.from('encrypted:' + Buffer.from(value).toString('base64')), decryptString: value => Buffer.from(value.toString().slice(10), 'base64').toString() };
  let sent;
  let invalid = false;
  const make = () => createSummaryVault({ directory, safeStorage, send: async (origin, body) => { sent = { origin, body }; return invalid ? { ok: false, code: 'AUTH_REQUIRED' } : { ok: true, text: 'mock' }; } });
  const identity = { server: 'https://example.invalid', userId: 'alice' };
  try {
    let vault = make();
    assert.equal((await vault({ action: 'store', ...identity, token: 'fixture-token' })).persistent, true);
    assert.ok(!fs.readFileSync(path.join(directory, fs.readdirSync(directory)[0])).includes('fixture-token'));
    vault = make();
    assert.equal((await vault({ action: 'status', ...identity })).hasToken, true);
    assert.equal((await vault({ action: 'status', ...identity, userId: 'bob' })).hasToken, false);
    assert.equal((await vault({ action: 'status', ...identity, server: 'https://other.invalid' })).hasToken, false);
    await vault({ action: 'request', ...identity, roomId: 'r', rangeId: 'range', socketId: 's' });
    assert.equal(sent.body.accessToken, 'fixture-token');
    assert.equal((await vault({ action: 'status', ...identity })).accessToken, undefined);
    await vault({ action: 'store', ...identity, token: 'replacement' });
    invalid = true;
    await vault({ action: 'request', ...identity });
    assert.equal((await vault({ action: 'status', ...identity })).hasToken, false);
    available = false;
    assert.equal((await vault({ action: 'store', ...identity, token: 'memory-only' })).persistent, false);
    assert.equal(fs.readdirSync(directory).length, 0);
    assert.equal((await vault({ action: 'status', ...identity })).hasToken, true);
    assert.equal((await make()({ action: 'status', ...identity })).hasToken, false);
    await vault({ action: 'delete', ...identity });
    assert.equal((await vault({ action: 'status', ...identity })).hasToken, false);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
