const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

test('real main IPC keeps repeated background notifications passive and clears on user focus', async () => {
  const calls = [];
  const ipcMain = new EventEmitter();
  let win;
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super(); win = this; this.options = options; this.focused = false;
      this.webContents = new EventEmitter();
    }
    loadFile() {}
    isFocused() { return this.focused; }
    getNativeWindowHandle() { const handle = Buffer.alloc(8); handle.writeBigUInt64LE(123n); return handle; }
    setTitle(title) { calls.push(['title', title]); }
    focus() { calls.push(['focus']); }
    show() { calls.push(['show']); }
    restore() { calls.push(['restore']); }
    setAlwaysOnTop(value) { calls.push(['alwaysOnTop', value]); }
    flashFrame(value) { calls.push(['flashFrame', value]); }
    minimize() { calls.push(['minimize']); }
    maximize() { calls.push(['maximize']); }
    isMaximized() { return false; }
    setSize(...size) { calls.push(['size', ...size]); }
    close() { calls.push(['close']); }
    static getAllWindows() { return [win]; }
  }
  class Notification {
    constructor(options) { this.options = options; }
    static isSupported() { return true; }
    show() { calls.push(['notification', this.options]); }
  }
  const app = new EventEmitter();
  app.commandLine = { appendSwitch() {} };
  app.whenReady = () => Promise.resolve();
  app.getPath = () => 'mock-profile';
  const context = vm.createContext({
    __dirname: path.resolve(__dirname, '../client'), process, console,
    require(name) {
      if (name === 'electron') return { app, ipcMain, BrowserWindow, Notification };
      if (name === './summary-vault') return { createSummaryVault: () => () => {}, sendSummary() {} };
      if (name === './taskbar-attention') return { createTaskbarAttention: () => require('../client/taskbar-attention').createTaskbarAttention({
        platform: 'win32', launch() { calls.push(['taskbar']); const child = new EventEmitter(); child.kill = () => calls.push(['cancelTaskbar']); return child; }
      }) };
      return require(name);
    }
  });
  ipcMain.handle = () => {};
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../client/main.js'), 'utf8'), context);
  await new Promise(resolve => setImmediate(resolve));
  // Existing explicit launch focus remains available; no actual OS window exists.
  win.webContents.emit('did-finish-load');
  assert.deepEqual(calls.splice(0), [['focus']]);
  for (let i = 0; i < 50; i++) ipcMain.emit('show-notification');
  assert.deepEqual(calls, [['taskbar'], ['title', '● 🤔']]);
  for (let i = 0; i < 5; i++) ipcMain.emit('show-mention');
  ipcMain.emit('show-notification');
  assert.equal(calls.filter(([type]) => type === 'title').length, 2);
  assert.equal(calls.filter(([type]) => type === 'title').at(-1)[1], '🔵 🤔');
  assert.equal(calls.filter(([type]) => type === 'notification').length, 5);
  assert.ok(calls.filter(([type]) => type === 'notification').every(([, options]) => options.silent));
  assert.equal(calls.some(([type]) => ['focus', 'show', 'restore', 'alwaysOnTop', 'flashFrame'].includes(type)), false);
  win.focused = true;
  win.emit('focus');
  assert.deepEqual(calls.at(-1), ['title', '🤔']);
  calls.length = 0;
  ipcMain.emit('show-notification');
  ipcMain.emit('show-mention');
  assert.deepEqual(calls.map(([type]) => type), ['notification']);
  calls.length = 0;
  win.focused = false;
  ipcMain.emit('show-notification');
  assert.deepEqual(calls, [['taskbar'], ['title', '● 🤔']]);
  calls.length = 0;
  ipcMain.emit('window-minimize');
  ipcMain.emit('window-maximize');
  ipcMain.emit('set-mini-mode', null, true);
  ipcMain.emit('set-mini-mode', null, false);
  ipcMain.emit('window-close');
  assert.deepEqual(calls.map(([type]) => type), ['minimize', 'maximize', 'size', 'size', 'close']);
});

test('Windows helper requests only taskbar flashing with a hidden process and cancels on focus', () => {
  const { createTaskbarAttention } = require('../client/taskbar-attention');
  const launches = [];
  let killed = 0;
  const stopped = [];
  const controller = createTaskbarAttention({ platform: 'win32', ownerPid: 1234, launch(executable, args, options) {
    launches.push({ executable, args, options });
    const child = new EventEmitter(); child.kill = () => killed++;
    return child;
  } });
  const win = { isFocused: () => false, getNativeWindowHandle: () => Buffer.from([123, 0, 0, 0]), flashFrame: value => stopped.push(value) };
  controller.start(win);
  controller.start(win);
  assert.equal(launches.length, 1);
  assert.equal(launches[0].options.windowsHide, true);
  assert.equal(launches[0].args.includes('Hidden'), true);
  const script = Buffer.from(launches[0].args.at(-1), 'base64').toString('utf16le');
  assert.match(script, /info.dwFlags = 2;/);
  assert.match(script, /GetForegroundWindow\(\) == hwnd/);
  assert.match(script, /ownerPid != expectedPid/);
  assert.match(script, /::Notify\(123, 1234\)/);
  assert.doesNotMatch(script, /SetForegroundWindow|ShowWindow|SetWindowPos/);
  controller.stop(win);
  assert.equal(killed, 1);
  assert.deepEqual(stopped, [false]);
  let warnings = 0;
  const unavailable = createTaskbarAttention({ platform: 'win32', launch() { throw new Error('blocked'); }, warn() { warnings++; } });
  unavailable.start(win);
  assert.equal(warnings, 1);
  createTaskbarAttention({ platform: 'linux', launch() { assert.fail('Windows helper on Linux'); } }).start(win);
});

test('real server preserves notify ON/OFF, targeted mentions and typing without attention events', () => {
  let io;
  const sent = [];
  const express = () => ({ use() {}, post() {} });
  express.json = express.static = () => () => {};
  class MockIO {
    constructor() { io = this; this.sockets = { sockets: new Map() }; }
    on(event, handler) { if (event === 'connection') this.connect = handler; }
    emit(event, data) { sent.push(['all', event, data]); }
    to(target) { return { emit: (event, data) => sent.push([target, event, data]) }; }
  }
  const context = vm.createContext({
    __dirname: path.resolve(__dirname, '../server'),
    console: { log() {}, error() {} }, process: { env: {} },
    require(name) {
      if (name === './load-env') return {};
      if (name === 'express') return express;
      if (name === 'cors') return () => () => {};
      if (name === 'https') return { createServer: () => ({ listen() {} }) };
      if (name === 'fs') return { readFileSync: () => Buffer.from('mock-certificate') };
      if (name === 'socket.io') return { Server: MockIO };
      if (name === './auth') return { loadAuthorizedUsers: () => new Map() };
      if (name === './summary') return { ...require('../server/summary'), summaryConfig: () => ({}), createGroqSummarizer: () => () => { throw new Error('No provider calls allowed'); } };
      if (name === './summary-range') return require('../server/summary-range');
      return require(name);
    }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../server/index.js'), 'utf8'), context);
  const connect = id => {
    const handlers = new Map();
    const socket = { id, on: (event, handler) => handlers.set(event, handler), emit() {}, join() {}, leave() {},
      to: target => ({ emit: (event, data) => sent.push([target, event, data]) }) };
    io.sockets.sockets.set(id, socket);
    io.connect(socket);
    handlers.get('join')({ userId: id });
    return handlers;
  };
  const sender = connect('sender');
  connect('recipient');
  const attention = () => sent.filter(([, event]) => ['messageNotification', 'mentioned'].includes(event));
  for (const notify of [false, true, false, true]) {
    sent.length = 0;
    for (let i = 0; i < 10; i++) sender.get('message')({ text: 'fixture', notify });
    assert.equal(sent.filter(([, event]) => event === 'message').length, 10);
    assert.equal(attention().length, notify ? 10 : 0);
    if (notify) assert.ok(attention().every(([target, event]) => target === 'recipient' && event === 'messageNotification'));
  }
  for (const notify of [false, true]) {
    sent.length = 0;
    sender.get('message')({ text: '@recipient', mentionedUserIds: ['recipient'], notify });
    assert.equal(attention().length, notify ? 1 : 0);
    if (notify) assert.equal(attention()[0][1], 'mentioned');
  }
  sent.length = 0;
  sender.get('typingStart')();
  sender.get('typingStop')();
  assert.equal(attention().length, 0);
  assert.ok(sent.some(([, event]) => event === 'typing'));
});
