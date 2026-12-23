// Run with: node test/client-settings.electron.cjs
// Uses a fresh Electron profile; never touches the user's running app or server.
const path = require('path');
if (!process.versions.electron) {
  const fs = require('fs');
  const os = require('os');
  const { spawnSync } = require('child_process');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'secretly-settings-test-'));
  for (const phase of ['initial', 'restore']) {
    const env = { ...process.env, SECRETLY_TEST_PROFILE: profile, SECRETLY_TEST_PHASE: phase };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = spawnSync(require('electron'), [__filename], { env, encoding: 'utf8', timeout: 60000 });
    process.stdout.write(result.stdout || '');
    if (result.status !== 0) {
      process.stderr.write(result.stderr || String(result.error || 'Electron test failed'));
      process.exit(1);
    }
  }
  console.log('PASS: isolated restart restored text/border opacity and participant aliases');
} else {
  const { app, BrowserWindow, session, ipcMain, safeStorage } = require('electron');
  const { createSummaryVault } = require('../client/summary-vault');
  app.disableHardwareAcceleration();
  app.setPath('userData', process.env.SECRETLY_TEST_PROFILE);
  app.whenReady().then(async () => {
    const vault = createSummaryVault({ directory: path.join(app.getPath('userData'), 'summary-tokens'), safeStorage, send: async () => ({ ok: true, text: 'mock' }) });
    ipcMain.handle('private-summary', (_, payload) => vault(payload));
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://cdn.socket.io/*'] }, (_, done) => done({ cancel: true }));
    const win = new BrowserWindow({ show: false, width: 900, height: 700, webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false } });
    await win.loadFile(path.join(__dirname, '..', 'client', 'index.html'));
    try {
      const result = await win.webContents.executeJavaScript(`(${rendererChecks.toString()})(${JSON.stringify(process.env.SECRETLY_TEST_PHASE)})`);
      if (process.env.SECRETLY_TEST_PHASE === 'initial') {
        await checkTogglePseudoStates(win);
        await checkComposerPseudoStates(win);
      }
      console.log(JSON.stringify(result));
      await session.defaultSession.flushStorageData();
      app.exit(0);
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
  });
}

async function checkTogglePseudoStates(win) {
  win.webContents.debugger.attach('1.3');
  const send = (method, params) => win.webContents.debugger.sendCommand(method, params);
  await send('DOM.enable');
  await send('CSS.enable');
  const { root } = await send('DOM.getDocument');
  for (const selector of ['.notify-toggle', '.notify-toggle-track', '#notifyToggle']) {
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector });
    await send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover', 'focus', 'focus-visible'] });
  }
  const failure = await win.webContents.executeJavaScript(`(() => { try {
    const assert = require('assert/strict');
    for (const theme of ['default', 'dark', 'terminal', 'notepad', 'notepad-dark', 'transparent', 'transparent-dark']) {
      applyTheme(theme, false);
      for (const opacity of [0, 50, 100]) {
        const slider = document.getElementById('borderOpacitySlider');
        slider.value = String(opacity);
        slider.dispatchEvent(new Event('input'));
        for (const checked of [false, true]) {
          document.getElementById('notifyToggle').checked = checked;
          const track = document.querySelector('.notify-toggle-track');
          for (const pseudo of [null, '::before', '::after']) {
            assert.equal(getComputedStyle(track, pseudo).backgroundColor, 'rgba(0, 0, 0, 0)', theme + ': hover/focus fill');
          }
          assert.equal(getComputedStyle(track).outlineStyle, 'solid');
          assert.ok(parseFloat(getComputedStyle(track).outlineWidth) > 0);
          assert.notEqual(getComputedStyle(track).outlineColor, 'rgba(0, 0, 0, 0)');
        }
      }
    }
    const slider = document.getElementById('borderOpacitySlider');
    slider.value = '50'; slider.dispatchEvent(new Event('input'));
    return null;
  } catch (error) { return error.stack; } })()`);
  if (failure) throw new Error(failure);
  win.webContents.debugger.detach();
  console.log('PASS: toggle hover/focus/ON/OFF has transparent track and thumb with visible focus across seven themes and three border levels');
}

async function checkComposerPseudoStates(win) {
  const assert = require('node:assert/strict');
  win.webContents.debugger.attach('1.3');
  const send = (method, params) => win.webContents.debugger.sendCommand(method, params);
  await send('DOM.enable');
  await send('CSS.enable');
  const { root } = await send('DOM.getDocument');
  const selectors = ['#messageInput', '#inputArea', '#liveInput', '.live-input-area', '#sendBtn'];
  const nodes = [];
  for (const selector of selectors) nodes.push((await send('DOM.querySelector', { nodeId: root.nodeId, selector })).nodeId);
  const capture = `JSON.stringify(${JSON.stringify(selectors)}.map(selector => {
    const style = getComputedStyle(document.querySelector(selector));
    return ['backgroundColor', 'color', 'webkitTextFillColor', 'borderTopColor', 'borderBottomColor', 'borderLeftColor', 'borderRightColor', 'boxShadow', 'outlineStyle', 'outlineWidth', 'opacity'].map(property => style[property]);
  }))`;
  for (const theme of ['default', 'dark', 'terminal', 'notepad', 'notepad-dark', 'transparent', 'transparent-dark']) {
    for (const opacity of [0, 50, 100]) {
      await win.webContents.executeJavaScript(`applyTheme(${JSON.stringify(theme)}, false); for (const id of ['textOpacitySlider', 'borderOpacitySlider']) { const slider = document.getElementById(id); slider.value = '${opacity}'; slider.dispatchEvent(new Event('input')); } document.activeElement.blur();`);
      const before = await win.webContents.executeJavaScript(capture);
      for (const nodeId of nodes) await send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['focus', 'focus-visible', 'focus-within'] });
      assert.equal(await win.webContents.executeJavaScript(capture), before, `${theme} ${opacity}: forced composer focus states`);
      for (const nodeId of nodes) await send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] });
    }
  }
  win.webContents.debugger.detach();
  // Real Chromium keyboard input must still type and send with Enter.
  await win.webContents.executeJavaScript(`document.querySelectorAll('.modal').forEach(modal => modal.classList.remove('active')); window.__composerEmits = []; socket = { connected: true, emit: (...args) => window.__composerEmits.push(args) }; currentRoomType = 'chat'; const input = document.getElementById('messageInput'); input.value = ''; input.focus();`);
  // CDP targets this hidden test renderer without relying on OS window focus.
  win.webContents.debugger.attach('1.3');
  await send('Input.dispatchKeyEvent', { type: 'char', text: 'x' });
  assert.equal(await win.webContents.executeJavaScript(`document.getElementById('messageInput').value`), 'x');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await send('Input.dispatchKeyEvent', { type: 'char', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  assert.equal(await win.webContents.executeJavaScript(`window.__composerEmits.some(([event, data]) => event === 'message' && data.text === 'x') && document.getElementById('messageInput').value === ''`), true);
  win.webContents.debugger.detach();
  await win.webContents.executeJavaScript(`for (const id of ['textOpacitySlider', 'borderOpacitySlider']) { const slider = document.getElementById(id); slider.value = '50'; slider.dispatchEvent(new Event('input')); }`);
  console.log('PASS: composer focus/focus-visible/focus-within styles match blur across seven themes and three opacity levels; Chromium typing and Enter send work');
}

async function rendererChecks(phase) {
  const assert = require('assert/strict');
  // Hidden windows can suspend animation frames; inspect final visual states.
  const motion = document.createElement('style');
  motion.textContent = '*, *::before, *::after { transition: none !important; animation: none !important; }';
  document.head.append(motion);
  const slider = document.getElementById('textOpacitySlider');
  const borderSlider = document.getElementById('borderOpacitySlider');
  const changeBorderOpacity = value => {
    borderSlider.value = String(value);
    borderSlider.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const changeOpacity = value => {
    slider.value = String(value);
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const style = selector => getComputedStyle(document.querySelector(selector));
  const alpha = color => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    return context.getImageData(0, 0, 1, 1).data[3] / 255;
  };
  if (phase === 'restore') {
    const restoredToken = await ipcRenderer.invoke('private-summary', { action: 'status', server: 'https://fixture.invalid', userId: 'fixture-user' });
    assert.equal(restoredToken.hasToken, localStorage.getItem('fixtureTokenPersistent') === 'true');
    assert.equal(restoredToken.token, undefined);
    assert.equal(slider.value, '50');
    assert.equal(borderSlider.value, '50');
    assert.ok(Math.abs(alpha(style('#sendBtn').borderTopColor) - alpha(style('#sendBtn').color) / 2) < 0.01);
    assert.equal(participantDisplayName('other', 'new icon'), 'Local friend');
    showParticipantAlias('other');
    document.getElementById('resetParticipantAliasBtn').click();
    assert.equal(participantDisplayName('other', 'new icon'), 'new icon');
    assert.equal(JSON.parse(localStorage.getItem('participantAliases')).other, undefined);
    return { phase, restored: true, reset: true, secureTokenRestored: restoredToken.hasToken };
  }
  assert.equal(localStorage.getItem('textOpacity'), null);
  assert.equal(localStorage.getItem('borderOpacity'), null);
  assert.equal(borderSlider.value, '100');
  assert.equal(slider.value, '100');
  assert.equal(document.querySelector('.app-container').hasAttribute('data-text-opacity'), false);
  userId = 'self';
  currentRoomUsers = { self: 'Me', other: '🙂', another: '🙂' };
  const emitted = [];
  socket = { emit: (...args) => emitted.push(args) };
  addMessage({ id: 'fixture', userId: 'other', emoji: '🙂', text: 'hello', timestamp: new Date().toISOString() });
  document.querySelector('.message-nickname').click();
  assert.equal(editingParticipantId, 'other');
  document.getElementById('participantAliasInput').value = 'Local friend';
  document.getElementById('saveParticipantAliasBtn').click();
  assert.equal(document.querySelector('.message-nickname').textContent, 'Local friend');
  assert.equal(document.querySelector('.message-text').dataset.displayName, 'Local friend');
  assert.equal(participantDisplayName('another', '🙂'), '🙂');
  assert.equal(currentRoomUsers.other, '🙂');
  assert.equal(emitted.length, 0, 'aliases must never emit to the server');
  document.getElementById('participantsBtn').click();
  assert.ok(document.getElementById('participantsList').textContent.includes('Local friend'));
  addMessage({ id: 'future', userId: 'other', emoji: '🚀', text: 'future', timestamp: new Date().toISOString() });
  assert.equal(document.querySelector('[data-message-id="future"] .message-nickname').textContent, 'Local friend');
  const live = createUserSection('other', 'shared', 'section', false, { emoji: '🚀' });
  assert.equal(live.querySelector('.live-section-nickname').textContent, 'Local friend');
  showTypingIndicator({ userId: 'other', displayName: '🚀' });
  assert.ok(document.getElementById('typingIndicator').textContent.includes('Local friend'));
  const input = document.getElementById('messageInput');
  input.value = '@Local'; input.setSelectionRange(input.value.length, input.value.length);
  showChatMentionAutocomplete('local');
  const mention = document.querySelector('#chatMentionAutocomplete [data-user-id="other"]');
  assert.ok(mention);
  mention.click();
  assert.equal(input.value, '@other ');
  document.getElementById('sendBtn').click();
  const message = emitted.find(([event]) => event === 'message')[1];
  assert.deepEqual(message.mentionedUserIds, ['other']);
  assert.equal(message.text, '@other');
  assert.equal(message.notify, true);
  document.getElementById('notifyToggle').checked = false;
  document.getElementById('notifyToggle').dispatchEvent(new Event('change'));
  input.value = 'Enter send';
  input.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', bubbles: true }));
  assert.equal(emitted.filter(([event]) => event === 'message').at(-1)[1].notify, false);
  assert.equal(input.value, '');
  // Actual OS storage is exercised across the two isolated Electron launches.
  const identity = { server: 'https://fixture.invalid', userId: 'fixture-user' };
  if (phase === 'initial') {
    const stored = await ipcRenderer.invoke('private-summary', { action: 'store', ...identity, token: 'fixture-only-persisted-token' });
    assert.equal(stored.ok, true);
    localStorage.setItem('fixtureTokenPersistent', String(stored.persistent));
  } else {
    const restored = await ipcRenderer.invoke('private-summary', { action: 'status', ...identity });
    assert.equal(restored.hasToken, localStorage.getItem('fixtureTokenPersistent') === 'true');
    assert.equal(restored.token, undefined);
  }
  const originalInvoke = ipcRenderer.invoke;
  let storedToken = false;
  let summaryCalls = 0;
  let completeSummary;
  ipcRenderer.invoke = async (channel, payload) => {
    assert.equal(channel, 'private-summary');
    if (payload.action === 'status') return { hasToken: storedToken, persistent: true };
    if (payload.action === 'store') { assert.equal(payload.token, 'mock-only-token'); storedToken = true; return { ok: true, persistent: true }; }
    if (payload.action === 'delete') { storedToken = false; return { ok: true }; }
    assert.equal(payload.token, undefined);
    assert.equal(payload.accessToken, undefined);
    assert.equal(payload.rangeId, 'fixture-range');
    summaryCalls++;
    return new Promise(resolve => { completeSummary = resolve; });
  };
  socket.connected = true;
  const summaryMessages = Array.from({ length: 30 }, (_, index) => ({ id: `summary-${index}`, sequence: index + 1, userId: 'other', text: 'summary fixture', timestamp: new Date().toISOString() }));
  summaryUI.enter({ summaryRange: { id: 'fixture-range', after: 0, source: 'available' }, messages: summaryMessages.slice(0, 1) });
  assert.equal(document.getElementById('summarizeConversationBtn').hidden, false);
  summaryUI.add({ id: 'own-summary', sequence: 31, userId, text: 'reply' });
  assert.equal(document.getElementById('summarizeConversationBtn').hidden, true);
  summaryUI.add({ id: 'new-other-summary', sequence: 32, userId: 'other', text: 'a' });
  assert.equal(document.getElementById('summarizeConversationBtn').hidden, false);
  summaryUI.remove('new-other-summary');
  assert.equal(document.getElementById('summarizeConversationBtn').hidden, true);
  summaryUI.enter({ summaryRange: { id: 'fixture-range', after: 0, source: 'available' }, messages: summaryMessages });
  assert.equal(document.getElementById('summarizeConversationBtn').hidden, false);
  await summarizeCurrentConversation();
  assert.equal(summaryCalls, 0);
  assert.equal(document.getElementById('summaryTokenForm').hidden, false);
  const tokenInput = document.getElementById('summaryAccessToken');
  assert.equal(tokenInput.type, 'password');
  tokenInput.value = 'mock-only-token';
  const pendingSummary = summarizeCurrentConversation();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(tokenInput.value, '');
  assert.equal(summaryCalls, 1);
  completeSummary({ ok: true, count: 30, text: '<img src=x onerror=alert(1)>' + 'long'.repeat(3000) });
  await pendingSummary;
  assert.equal(document.querySelector('#conversationSummaryText img'), null);
  assert.equal(localStorage.getItem('summaryAccessToken'), null);
  assert.equal(document.getElementById('conversationSummaryPanel').closest('.modal'), null);
  const summaryBox = document.getElementById('conversationSummaryText');
  assert.equal(getComputedStyle(summaryBox).overflowWrap, 'anywhere');
  const staleSummary = summarizeCurrentConversation();
  await new Promise(resolve => setTimeout(resolve, 0));
  const staleComplete = completeSummary;
  summaryUI.enter({ summaryRange: { id: 'next-room-range', after: 30 }, messages: summaryMessages });
  staleComplete({ ok: true, count: 30, text: 'stale room result' });
  await staleSummary;
  assert.equal(summaryBox.textContent, '');
  assert.equal(document.getElementById('summarizeConversationBtn').hidden, true);
  await summarizeCurrentConversation();
  assert.equal(summaryCalls, 2); // Empty range did not make a new request.
  summaryUI.enter({ summaryRange: { id: 'fixture-range', after: 0 }, messages: summaryMessages });
  const deniedSummary = summarizeCurrentConversation();
  await new Promise(resolve => setTimeout(resolve, 0));
  completeSummary({ ok: false, code: 'AUTH_REQUIRED' });
  await deniedSummary;
  assert.equal(document.getElementById('summaryTokenForm').hidden, false);
  document.getElementById('replaceSummaryTokenBtn').click();
  assert.equal(document.getElementById('summaryTokenForm').hidden, false);
  document.getElementById('deleteSummaryTokenBtn').click();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(storedToken, false);
  ipcRenderer.invoke = originalInvoke;
  resetConversationSummary();
  document.querySelectorAll('.modal').forEach(modal => modal.classList.remove('active'));
  const composerProperties = ['backgroundColor', 'color', 'webkitTextFillColor', 'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor', 'boxShadow', 'outlineStyle', 'outlineColor', 'outlineWidth', 'opacity'];
  const snapshot = element => Object.fromEntries(composerProperties.map(property => [property, getComputedStyle(element)[property]]));
  for (const theme of ['default', 'dark', 'terminal', 'notepad', 'notepad-dark', 'transparent', 'transparent-dark']) {
    applyTheme(theme, false);
    for (const opacity of [0, 50, 100]) {
      changeOpacity(opacity);
      changeBorderOpacity(opacity);
      for (const id of ['messageInput', 'liveInput']) {
        const composer = document.getElementById(id);
        const isLive = id === 'liveInput';
        document.getElementById('chatContainer').style.display = isLive ? 'none' : 'flex';
        document.getElementById('liveContainer').style.display = isLive ? 'flex' : 'none';
        const area = composer.closest(isLive ? '.live-input-area' : '.input-area');
        composer.blur();
        const before = snapshot(composer);
        const areaBefore = snapshot(area);
        composer.focus();
        assert.equal(document.activeElement, composer);
        assert.deepEqual(snapshot(composer), before, theme + ': focus ' + opacity + ':' + id);
        assert.deepEqual(snapshot(area), areaBefore, theme + ': focus-within ' + id);
        composer.value = 'typing fixture';
        composer.dispatchEvent(new Event('input', { bubbles: true }));
        assert.deepEqual(snapshot(composer), before, theme + ': typing ' + id);
        composer.blur();
        assert.deepEqual(snapshot(composer), before, theme + ': blur ' + id);
        composer.value = '';
      }
    }
  }
  document.getElementById('chatContainer').style.display = 'flex';
  document.getElementById('liveContainer').style.display = 'none';
  const themes = ['default', 'dark', 'terminal', 'notepad', 'notepad-dark', 'transparent', 'transparent-dark'];
  for (const theme of themes) {
    applyTheme(theme, false);
    changeBorderOpacity(100);
    changeOpacity(100);
    const color = style('.message-text').color;
    const backgrounds = ['.app-container', '.messages', '.message-text', '#messageInput', '#sendBtn', '.notify-toggle-track'].map(selector => style(selector).backgroundColor);
    const originalAlpha = alpha(color);
    for (const value of [0, 50, 100]) {
      changeOpacity(value);
      assert.equal(document.getElementById('textOpacityValue').textContent, `${value}%`);
      assert.equal(style('.message-text').color, color);
      assert.ok(Math.abs(alpha(style('.message-text').webkitTextFillColor) - originalAlpha * value / 100) < 0.01, `${theme}: ${value}% alpha ${style('.message-text').webkitTextFillColor} expected ${originalAlpha * value / 100}`);
      assert.deepEqual(['.app-container', '.messages', '.message-text', '#messageInput', '#sendBtn', '.notify-toggle-track'].map(selector => style(selector).backgroundColor), backgrounds);
      assert.equal(alpha(style('#textOpacityValue').webkitTextFillColor), 1);
      assert.ok(alpha(style('#themeSettingsBtn').webkitTextFillColor) > 0);
    }
    const borderTargets = [['.sidebar-header', 'borderBottomColor'], ['.input-area', 'borderTopColor'], ['#sendBtn', 'borderTopColor'], ['#messageInput', 'borderTopColor'], ['.notify-toggle-track', 'borderTopColor']];
    const baselineBorders = borderTargets.map(([selector, property]) => alpha(style(selector)[property]));
    const modalBorder = style('.text-opacity-setting').borderTopColor;
    changeOpacity(50);
    const textFill = style('.message-text').webkitTextFillColor;
    for (const opacity of [0, 50, 100]) {
      changeBorderOpacity(opacity);
      assert.equal(document.getElementById('borderOpacityValue').textContent, `${opacity}%`);
      borderTargets.forEach(([selector, property], index) => {
        assert.ok(Math.abs(alpha(style(selector)[property]) - baselineBorders[index] * opacity / 100) < 0.01, `${theme}: border ${selector} at ${opacity}% actual ${style(selector)[property]}`);
      });
      assert.equal(style('.message-text').webkitTextFillColor, textFill);
      assert.deepEqual(['.app-container', '.messages', '.message-text', '#messageInput', '#sendBtn', '.notify-toggle-track'].map(selector => style(selector).backgroundColor), backgrounds);
      assert.ok(Math.abs(alpha(style('.text-opacity-setting').borderTopColor) - alpha(modalBorder)) < 0.01);
      assert.equal(alpha(style('#borderOpacityValue').webkitTextFillColor), 1);
      const toggle = document.getElementById('notifyToggle');
      for (const checked of [false, true]) {
        toggle.checked = checked;
        toggle.focus();
        const track = document.querySelector('.notify-toggle-track');
        assert.equal(alpha(getComputedStyle(track).backgroundColor), 0);
        assert.equal(alpha(getComputedStyle(track, '::after').backgroundColor), 0);
        const transform = getComputedStyle(track, '::after').transform;
        assert.ok(Math.abs((transform === 'none' ? 0 : new DOMMatrix(transform).m41) - (checked ? 16 : 0)) < 0.1, `${theme} checked=${checked} transform=${transform}`);
        assert.ok(getComputedStyle(document.querySelector('.notify-toggle-label'), '::after').content.includes(checked ? 'ON' : 'OFF'));
        assert.ok(alpha(getComputedStyle(track).outlineColor) > 0);
        if (toggle.matches(':focus-visible')) assert.equal(getComputedStyle(track).outlineStyle, 'solid');
      }
      const fresh = document.createElement('div');
      fresh.className = 'sidebar-header';
      document.querySelector('.app-container').append(fresh);
      assert.ok(Math.abs(alpha(getComputedStyle(fresh).borderBottomColor) - baselineBorders[0] * opacity / 100) < 0.01);
      fresh.remove();
    }
    changeBorderOpacity(100);
    for (const width of [theme.startsWith('transparent') ? 360 : 400, 900, 480]) {
      document.querySelector('.app-container').style.width = `${width}px`;
      document.getElementById('messages').replaceChildren();
      for (const [index, text] of ['x'.repeat(3000), 'https://example.com/' + 'path'.repeat(600), '일반 긴 대화입니다. '.repeat(300), 'line one\nline two'].entries()) {
        for (const author of ['self', 'other']) addMessage({ id: `${index}-${author}`, userId: author, text, timestamp: new Date().toISOString() });
      }
      const messages = document.getElementById('messages');
      assert.ok(messages.scrollWidth <= messages.clientWidth + 1, `${theme} ${width}: message overflow ${messages.scrollWidth}/${messages.clientWidth}`);
      const area = document.getElementById('inputArea');
      assert.ok(area.scrollWidth <= area.clientWidth + 1, `${theme} ${width}: composer overflow ${area.scrollWidth}/${area.clientWidth}`);
      document.querySelectorAll('.message-text').forEach(element => {
        assert.ok(element.scrollWidth <= element.clientWidth + 1, `${theme} ${width}: bubble overflow`);
      });
      const summaryPanel = document.getElementById('conversationSummaryPanel');
      summaryPanel.hidden = false;
      document.getElementById('conversationSummaryText').textContent = 'https://example.invalid/' + 'long-summary'.repeat(1000);
      assert.ok(summaryPanel.scrollWidth <= summaryPanel.clientWidth + 1, `${theme} ${width}: summary overflow`);
      assert.ok(summaryPanel.getBoundingClientRect().height <= 241, `${theme} ${width}: summary height`);
      assert.ok(messages.getBoundingClientRect().height > 30, `${theme} ${width}: messages remain usable`);
      summaryPanel.hidden = true;
    }
  }
  changeOpacity(50);
  changeBorderOpacity(50);
  assert.equal(localStorage.getItem('textOpacity'), '50');
  assert.equal(localStorage.getItem('borderOpacity'), '50');
  return { phase, themes: themes.length, opacityLevels: 3, borderOpacityLevels: 3, toggleStates: 2, widths: 3, aliases: true, sending: true, summaryMock: true };
}
