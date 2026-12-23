const test = require('node:test');
const assert = require('node:assert/strict');
const { createSummaryUI } = require('../client/summary-ui');
const { canSummarize } = require('../client/summary-policy');
const { prepareRoom, recordRead, snapshotRange, selectRange } = require('../server/summary-range');
const { createSummaryHandler } = require('../server/summary');
const { hashAccessToken } = require('../server/auth');

const message = (sequence, userId = 'other', extra = {}) => ({ id: `m${sequence}`, sequence, userId, text: 'a', ...extra });
function client(device = async () => ({ hasToken: true, persistent: true })) {
  const elements = new Map();
  const document = { getElementById(id) {
    if (!elements.has(id)) elements.set(id, { hidden: true, value: '', textContent: '', focus() {}, addEventListener() {} });
    return elements.get(id);
  } };
  const context = { type: 'chat', userId: 'alice', roomId: 'r', server: 'https://mock.invalid', socket: { id: 's', connected: true } };
  const ui = createSummaryUI({ document, context: () => context, device, canSummarize });
  const enter = (messages, after = 0) => ui.enter({ summaryRange: { id: 'range', after, source: after ? 'reply' : 'available' }, messages });
  return { ui, context, enter, element: id => document.getElementById(id), hidden: () => document.getElementById('summarizeConversationBtn').hidden };
}

test('client shows one short other message, hides on reply, immediately returns on next other message', () => {
  const c = client();
  c.enter([message(1)]);
  assert.equal(c.hidden(), false);
  c.ui.update(); // Reading the current room does not move the boundary.
  assert.equal(c.hidden(), false);
  c.ui.add(message(2, 'alice'));
  assert.equal(c.hidden(), true);
  c.ui.remove('m2'); // Deleting own reply cannot restore old conversation.
  assert.equal(c.hidden(), true);
  c.ui.add(message(3, 'other', { type: 'system' }));
  c.ui.add(message(4, 'other', { type: 'join' }));
  assert.equal(c.hidden(), true);
  c.ui.add(message(5));
  assert.equal(c.hidden(), false);
  c.ui.remove('m5');
  assert.equal(c.hidden(), true);
  c.ui.add(message(6));
  c.ui.clear();
  assert.equal(c.hidden(), true);
  c.ui.add(message(7));
  assert.equal(c.hidden(), false);
  c.context.type = 'live';
  c.ui.update();
  assert.equal(c.hidden(), true);
});

test('client entry/reconnect derives latest reply and preserves deleted reply boundary from server', () => {
  const c = client();
  c.enter([message(1), message(2, 'alice')]);
  assert.equal(c.hidden(), true);
  c.enter([message(1), message(2, 'alice'), message(3)]);
  assert.equal(c.hidden(), false);
  c.enter([message(1)], 2);
  assert.equal(c.hidden(), true);
  c.enter([message(1), message(3)], 2);
  assert.equal(c.hidden(), false);
});

test('client discards pending result after own reply while allowing next other message', async () => {
  let finish;
  const c = client(async data => data.action === 'status' ? { hasToken: true, persistent: true } : new Promise(resolve => { finish = resolve; }));
  c.enter([message(1)]);
  const pending = c.ui.request();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof finish, 'function');
  c.ui.add(message(2, 'alice'));
  c.ui.add(message(3));
  finish({ ok: true, text: 'stale', count: 1 });
  await pending;
  assert.equal(c.element('conversationSummaryText').textContent, '');
  assert.equal(c.element('conversationSummaryPanel').hidden, true);
  assert.equal(c.hidden(), false);
});

function server(summarize) {
  const room = { messages: [message(1)], type: 'chat', users: new Set(['s']) };
  const user = { userId: 'alice', currentRoom: 'r', summaryRange: snapshotRange(room, 'alice') };
  const socket = { id: 's', connected: true, rooms: new Set(['r']) };
  let clock = 1;
  const handle = createSummaryHandler({ users: new Map([['s', user]]), rooms: new Map([['r', room]]), authorizedUsers: new Map([['alice', hashAccessToken('fixture')]]), configured: true, now: () => clock, summarize });
  async function request() {
    let response;
    await handle(socket, { roomId: 'r', rangeId: user.summaryRange.id, accessToken: 'fixture' }, data => { response = data; });
    clock += 60001;
    return response;
  }
  return { room, user, request };
}

test('server calls provider for one character, tracks reply live, ignores read and excludes notices', async () => {
  const transcripts = [];
  const s = server(async transcript => { transcripts.push(transcript); return 'mock'; });
  recordRead(s.room, 'alice', s.room.messages[0]);
  assert.equal((await s.request()).ok, true);
  assert.deepEqual(transcripts[0].messages, [{ author: 'other', text: 'a' }]);
  s.room.messages.push(message(2, 'alice'));
  assert.equal((await s.request()).code, 'NO_MESSAGES');
  s.room.messages.push(message(3, 'other', { type: 'system' }));
  assert.equal((await s.request()).code, 'NO_MESSAGES');
  s.room.messages.push(message(4));
  recordRead(s.room, 'alice', s.room.messages.at(-1));
  assert.equal((await s.request()).ok, true);
  assert.equal(transcripts[1].count, 1);
  s.room.messages.splice(1, 1); // Deleted own reply remains a stable boundary.
  const resumed = snapshotRange(s.room, 'alice', s.user.summaryRange.id);
  assert.equal(resumed.after, 2);
  assert.deepEqual(selectRange(s.room, resumed).map(m => m.sequence), [4]);
  s.room.messages = []; // Retention/clear never resets the stable sequence.
  prepareRoom(s.room);
  const next = ++s.room.nextSequence;
  assert.equal(next, 5);
  s.room.messages.push(message(next));
  assert.deepEqual(selectRange(s.room, snapshotRange(s.room, 'alice')).map(m => m.sequence), [5]);
});

test('server rejects in-flight reply, deletion, clear and retention changes', async () => {
  for (const mutation of ['reply', 'delete', 'clear', 'retention']) {
    let finish;
    const s = server(() => new Promise(resolve => { finish = resolve; }));
    const pending = s.request();
    if (mutation === 'reply') {
      s.room.messages.push(message(2, 'alice'));
      prepareRoom(s.room);
    } else if (mutation === 'delete' || mutation === 'retention') s.room.messages.shift();
    else s.room.messages = [];
    finish('stale');
    const result = await pending;
    assert.equal(result.code, 'RANGE_CHANGED', mutation);
    assert.equal(result.text, undefined);
  }
});
