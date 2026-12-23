// node test/client-notifications.electron.cjs
// Hidden, non-focusable renderer; temporary profile, fake socket/IPC, no network.
const path = require('node:path');
if (!process.versions.electron) {
  const fs = require('node:fs');
  const os = require('node:os');
  const { spawnSync } = require('node:child_process');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'secretly-notifications-'));
  const env = { ...process.env, SECRETLY_NOTIFICATION_PROFILE: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(require('electron'), [__filename], { env, encoding: 'utf8', timeout: 60000, windowsHide: true });
  process.stdout.write(result.stdout || '');
  if (result.status !== 0) {
    process.stderr.write(result.stderr || String(result.error || 'Electron failed'));
    process.exitCode = 1;
  }
} else {
  const { app, BrowserWindow, session, ipcMain } = require('electron');
  app.disableHardwareAcceleration();
  app.setPath('userData', process.env.SECRETLY_NOTIFICATION_PROFILE);
  app.whenReady().then(async () => {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, done) => done({ cancel: true }));
    ipcMain.handle('private-summary', () => ({ hasToken: false }));
    const win = new BrowserWindow({ show: false, focusable: false, skipTaskbar: true, webPreferences: {
      nodeIntegration: true, contextIsolation: false, backgroundThrottling: false
    } });
    try {
      await win.loadFile(path.join(__dirname, '../client/index.html'));
      const result = await win.webContents.executeJavaScript(`(() => { try { return (${rendererChecks.toString()})(); } catch (error) { return { error: error.stack }; } })()`);
      if (result.error) throw new Error(result.error);
      console.log('PASS: ' + result);
      if (process.platform === 'win32') {
        const { createTaskbarAttention } = require('../client/taskbar-attention');
        let controller;
        await new Promise((resolve, reject) => {
          controller = createTaskbarAttention({
            warn: message => reject(new Error(message)),
            launch(...args) {
              const child = require('node:child_process').spawn(...args);
              child.on('error', reject);
              child.on('close', code => code === 0 ? resolve() : reject(new Error('Native helper exit: ' + code)));
              return child;
            }
          });
          controller.start(win);
        });
        controller.stop(win);
        console.log('PASS: native Windows taskbar helper ran against isolated hidden HWND; no visible window or taskbar entry');
      }
      app.exit(0);
    } catch (error) { console.error(error); app.exit(1); }
  });
}

function rendererChecks() {
  const assert = require('node:assert/strict');
  const handlers = new Map();
  const sent = [];
  const ipc = [];
  const focusCalls = [];
  ipcRenderer.send = (...args) => ipc.push(args);
  window.io = () => ({ connected: true, on: (event, handler) => handlers.set(event, handler), emit: (...args) => sent.push(args) });
  connectToServer();
  userId = 'self';
  currentRoomId = 'general';
  currentRoomUsers = { self: 'Self', other: 'Other', unread: 'Unread friend' };
  document.querySelectorAll('.modal').forEach(modal => modal.classList.remove('active'));
  assert.equal(document.hasFocus(), false, 'real hidden background renderer');
  const originalFocus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (...args) { focusCalls.push(this.id); return originalFocus.apply(this, args); };
  window.focus = () => focusCalls.push('window');
  const input = document.getElementById('messageInput');
  for (let i = 0; i < 20; i++) {
    handlers.get('message')({ id: 'fixture-' + i, userId: 'other', text: 'fixture', timestamp: new Date().toISOString(), readBy: { other: 'Other' } });
    handlers.get('messageNotification')();
    handlers.get('typing')({ userId: 'other', displayName: 'Other' });
    handlers.get('typingStop')({ userId: 'other' });
  }
  assert.equal(ipc.filter(([event]) => event === 'show-notification').length, 20);
  assert.equal(sent.some(([event]) => ['markRead', 'markAllRead'].includes(event)), false);
  assert.match(document.querySelector('.message-unread').textContent, /Unread friend/);
  handlers.get('mentioned')({ roomId: 'general' });
  handlers.get('mentioned')({ roomId: 'other-room' });
  assert.equal(ipc.filter(([event]) => event === 'show-mention').length, 2);
  assert.equal(document.getElementById('confirmModal').classList.contains('active'), true);
  assert.equal(sent.some(([event]) => event === 'changeRoom'), false);
  document.getElementById('confirmModalCancel').click();
  assert.deepEqual(focusCalls, [], 'receiving messages/typing/mentions never requests focus');
  const toggle = document.getElementById('notifyToggle');
  for (const enabled of [false, true, false, true]) {
    toggle.checked = enabled;
    toggle.dispatchEvent(new Event('change'));
    input.value = 'outgoing fixture ' + enabled;
    sendMessage();
    assert.equal(sent.filter(([event]) => event === 'message').at(-1)[1].notify, enabled);
    assert.equal(localStorage.getItem(MESSAGE_NOTIFY_STORAGE_KEY), String(enabled));
  }
  input.value = 'typing fixture';
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(new Event('blur'));
  assert.ok(sent.some(([event]) => event === 'typingStart'));
  assert.ok(sent.some(([event]) => event === 'typingStop'));
  // Simulated user return, never OS activation or Alt+Tab injection.
  sent.length = 0;
  window.dispatchEvent(new Event('focus'));
  assert.deepEqual(sent.map(([event]) => event), ['markAllRead']);
  Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => true });
  ipc.length = 0;
  handlers.get('messageNotification')();
  assert.equal(ipc.length, 0);
  handlers.get('message')({ id: 'focused', userId: 'other', text: 'focused fixture', timestamp: new Date().toISOString() });
  assert.equal(sent.at(-1)[0], 'markRead');
  assert.deepEqual(focusCalls, []);
  document.getElementById('scrollToBottomBtn').click();
  assert.deepEqual(focusCalls, ['messageInput'], 'explicit user input focus remains available');
  return '20 background receives, typing, mentions, unread state, notify ON/OFF and simulated focus return; no receive-time focus requests';
}
