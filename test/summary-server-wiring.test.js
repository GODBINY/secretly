const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { hashAccessToken } = require('../server/auth');

// Execute the real server event wiring with mocked network, certificates and Groq.
// This never loads .env, certificate/key files, or a real authorization file.
test('real server wiring ignores markAllRead and binds private HTTP requests to active socket identity', async () => {
  let io;
  const routes = new Map();
  const broadcasts = [];
  const express = () => ({ use() {}, post(route, handler) { routes.set(route, handler); } });
  express.json = express.static = () => () => {};
  class MockIO {
    constructor() { io = this; this.sockets = { sockets: new Map() }; }
    on(event, handler) { if (event === 'connection') this.connect = handler; }
    emit(event, data) { broadcasts.push([event, data]); }
    to() { return { emit: (event, data) => broadcasts.push([event, data]) }; }
  }
  let providerCalls = 0;
  const summary = require('../server/summary');
  const context = vm.createContext({
    __dirname: path.resolve(__dirname, '../server'),
    console: { log() {}, error() {} },
    process: { env: { SECRETLY_AUTH_USERS_FILE: 'mock-only' } },
    require(name) {
      if (name === './load-env') return {};
      if (name === 'express') return express;
      if (name === 'cors') return () => () => {};
      if (name === 'https') return { createServer: () => ({ listen() {} }) };
      if (name === 'fs') return { readFileSync: () => Buffer.from('mock-certificate') };
      if (name === 'socket.io') return { Server: MockIO };
      if (name === './auth') return { loadAuthorizedUsers: () => new Map([['alice', hashAccessToken('fixture-token')]]) };
      if (name === './summary') return { ...summary, summaryConfig: () => ({ apiKey: 'mock' }), createGroqSummarizer: () => async transcript => { providerCalls++; assert.equal(transcript.count, 40); return 'mock short summary'; } };
      if (name === './summary-range') return require('../server/summary-range');
      return require(name);
    }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../server/index.js'), 'utf8'), context);
  const makeSocket = id => {
    const events = new Map();
    const sent = [];
    const socket = { id, connected: true, rooms: new Set(), on: (event, handler) => events.set(event, handler), emit: (event, data) => sent.push([event, data]), join(room) { this.rooms.add(room); }, leave(room) { this.rooms.delete(room); }, to: () => ({ emit() {} }) };
    io.sockets.sockets.set(id, socket);
    io.connect(socket);
    return { socket, events, sent, roomData: () => sent.filter(([event]) => event === 'roomData').at(-1)[1] };
  };
  const other = makeSocket('other');
  other.events.get('join')({ userId: 'other' });
  for (let index = 0; index < 10; index++) other.events.get('message')({ text: 'before baseline' });
  const alice = makeSocket('alice');
  alice.events.get('join')({ userId: 'alice' });
  alice.events.get('markAllRead')();
  alice.events.get('changeRoom')({ roomId: 'elsewhere' });
  for (let index = 0; index < 30; index++) other.events.get('message')({ text: 'after baseline' });
  alice.events.get('changeRoom')({ roomId: 'general' });
  const data = alice.roomData();
  assert.equal(data.summaryRange.source, 'available');
  assert.equal(data.summaryRange.after, 0);
  assert.equal(new Set(data.messages.map(message => message.id)).size, 40);
  alice.events.get('markAllRead')();
  const endpoint = routes.get('/private-summary');
  async function request(body) {
    let response;
    const res = { status() { return this; }, json(value) { response = value; } };
    await endpoint({ body }, res);
    // The endpoint starts the asynchronous handler without awaiting it.
    await new Promise(resolve => setImmediate(resolve));
    return response;
  }
  const body = { socketId: 'alice', userId: 'alice', roomId: 'general', rangeId: data.summaryRange.id, accessToken: 'fixture-token' };
  assert.equal((await request({ ...body, socketId: 'other' })).code, 'ACCESS_DENIED');
  assert.equal((await request({ ...body, rangeId: 'forged' })).code, 'RANGE_CHANGED');
  assert.equal((await request({ ...body, roomId: 'elsewhere' })).code, 'ACCESS_DENIED');
  assert.equal((await request({ ...body, accessToken: 'wrong' })).code, 'AUTH_REQUIRED');
  assert.equal((await request(body)).ok, true);
  assert.equal(providerCalls, 1);
  assert.equal(broadcasts.some(([, payload]) => payload?.text === 'mock short summary'), false);
  assert.equal(vm.runInContext("rooms.get('general').messages.length", context), 40);
  alice.events.get('message')({ text: 'my reply' });
  assert.equal((await request(body)).code, 'NO_MESSAGES');
  other.events.get('message')({ text: 'a' });
  assert.equal(vm.runInContext("require('./summary-range').selectRange(rooms.get('general'), users.get('alice').summaryRange).length", context), 1);
  alice.events.get('markAllRead')();
  assert.equal(vm.runInContext("require('./summary-range').selectRange(rooms.get('general'), users.get('alice').summaryRange)[0].text", context), 'a');
  alice.events.get('disconnect')();
  alice.socket.connected = false;
  const reconnected = makeSocket('alice-again');
  reconnected.events.get('join')({ userId: 'alice', summaryRangeId: data.summaryRange.id });
  assert.equal(reconnected.roomData().summaryRange.id, data.summaryRange.id);
  assert.equal(reconnected.roomData().summaryRange.after, 41);
  reconnected.events.get('changeRoom')({ roomId: 'elsewhere' });
  reconnected.events.get('changeRoom')({ roomId: 'general' });
  assert.equal(reconnected.roomData().summaryRange.after, 41);
  for (let index = 0; index < 120; index++) other.events.get('message')({ text: 'retained' });
  assert.equal(vm.runInContext("rooms.get('general').messages.length", context), 100);
  assert.equal(vm.runInContext("rooms.get('general').nextSequence", context), 162);
  assert.equal(vm.runInContext("require('./summary-range').selectRange(rooms.get('general'), users.get('alice-again').summaryRange).length", context), 100);
});
