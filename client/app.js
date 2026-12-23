const { ipcRenderer, webFrame } = require('electron');
const fs = require('fs');
const path = require('path');
const { canSummarize } = require('./summary-policy');
const { createSummaryUI } = require('./summary-ui');
const summaryUI = createSummaryUI({ document, canSummarize,
  device: payload => ipcRenderer.invoke('private-summary', payload),
  context: () => ({ server: SERVER_URL, userId, roomId: currentRoomId, type: currentRoomType, socket })
});

// 서버 주소 (localStorage에서 불러오거나 기본값 사용)
let SERVER_URL = localStorage.getItem('serverUrl') || 'https://localhost:3000';

let socket;
let currentRoomId = 'general';
let currentRoomType = 'chat';
let userId = localStorage.getItem('userId') || ''; // 사용자 아이디 (localStorage에서 불러오기)
let selectedEmoji = localStorage.getItem('selectedEmoji') || null; // 선택한 이모티콘 (localStorage에서 불러오기)
let typingTimeout;
let isTyping = false;
let currentNoticeData = null;
let liveContentUpdateTimeout;
let selectedSectionId = null;
let sections = [];
let currentTheme = localStorage.getItem('theme') || 'default';
let currentRoomUsers = {}; // { userId: displayName } - 현재 방에 접속 중인 사용자
const BOTTOM_SCROLL_THRESHOLD = 40;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 3;
const ZOOM_STEP = 0.1;
const ASSETS_DIR = path.join(__dirname, '..', 'assets');
const APP_ICON_STORAGE_KEY = 'selectedAppIcon';
const MESSAGE_NOTIFY_STORAGE_KEY = 'messageNotifyEnabled';
const TEXT_OPACITY_STORAGE_KEY = 'textOpacity';
const BORDER_OPACITY_STORAGE_KEY = 'borderOpacity';
const PARTICIPANT_ALIASES_STORAGE_KEY = 'participantAliases';
let participantAliases = Object.create(null);
try {
  const saved = JSON.parse(localStorage.getItem(PARTICIPANT_ALIASES_STORAGE_KEY) || '{}');
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
    for (const [id, alias] of Object.entries(saved)) {
      if (typeof alias === 'string' && alias.trim()) participantAliases[id] = alias.trim().slice(0, 40);
    }
  }
} catch { /* Ignore malformed local preferences. */ }
let editingParticipantId = null;
const APP_ICON_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.ico', '.icns']);
let selectedAppIcon = localStorage.getItem(APP_ICON_STORAGE_KEY) || '';
let messageNotifyEnabled = localStorage.getItem(MESSAGE_NOTIFY_STORAGE_KEY) !== 'false';

// confirm() 대체 - Electron에서 confirm()은 UI 블로킹을 유발함
function showConfirm(message, onConfirm) {
  const modal = document.getElementById('confirmModal');
  document.getElementById('confirmModalMessage').textContent = message;
  modal.classList.add('active');

  const okBtn = document.getElementById('confirmModalOk');
  const cancelBtn = document.getElementById('confirmModalCancel');

  function cleanup() {
    modal.classList.remove('active');
    okBtn.removeEventListener('click', onOk);
    cancelBtn.removeEventListener('click', onCancel);
    modal.removeEventListener('click', onBackdrop);
  }
  function onOk() { cleanup(); onConfirm(); }
  function onCancel() { cleanup(); }
  function onBackdrop(e) { if (e.target === modal) cleanup(); }

  okBtn.addEventListener('click', onOk);
  cancelBtn.addEventListener('click', onCancel);
  modal.addEventListener('click', onBackdrop);
}

// 사용자별 색상 생성 함수
function generateUserColor(text) {
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = text.charCodeAt(i) + ((hash << 5) - hash);
  }
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue}, 70%, 50%)`;
}

function normalizeZoomFactor(rawValue) {
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed)) return 1;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(parsed * 10) / 10));
}

function setZoomFactor(nextFactor, save = true) {
  const normalized = normalizeZoomFactor(nextFactor);
  webFrame.setZoomFactor(normalized);
  if (save) {
    localStorage.setItem('zoomFactor', String(normalized));
  }
}

function getAvailableAppIcons() {
  try {
    if (!fs.existsSync(ASSETS_DIR)) return [];

    return fs.readdirSync(ASSETS_DIR, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .filter((name) => APP_ICON_EXTENSIONS.has(path.extname(name).toLowerCase()))
      .sort((a, b) => a.localeCompare(b, 'ko'));
  } catch (error) {
    console.error('앱 아이콘 목록을 불러오지 못했습니다.', error);
    return [];
  }
}

function getAppIconSrc(fileName) {
  if (!fileName) return '';
  return `../assets/${encodeURIComponent(fileName)}`;
}

function getAppIconAbsolutePath(fileName) {
  if (!fileName) return null;
  return path.join(ASSETS_DIR, fileName);
}

function updateAppIconPreview(previewId, fileName) {
  const preview = document.getElementById(previewId);
  if (!preview) return;

  if (!fileName) {
    preview.innerHTML = '기본 앱 아이콘 사용';
    return;
  }

  preview.innerHTML = `<img src="${getAppIconSrc(fileName)}" alt="${fileName}"><span>${escapeHtml(fileName)}</span>`;
}

function renderAppIconPicker(containerId, previewId) {
  const container = document.getElementById(containerId);
  if (!container) return;

  const iconFiles = getAvailableAppIcons();
  if (selectedAppIcon && !iconFiles.includes(selectedAppIcon)) {
    selectedAppIcon = '';
  }
  container.innerHTML = '';

  const defaultOption = document.createElement('button');
  defaultOption.type = 'button';
  defaultOption.className = 'app-icon-option';
  defaultOption.innerHTML = '<span>기본 아이콘</span>';
  defaultOption.addEventListener('click', () => {
    selectedAppIcon = '';
    renderAppIconPicker(containerId, previewId);
  });
  if (!selectedAppIcon) {
    defaultOption.classList.add('selected');
  }
  container.appendChild(defaultOption);

  iconFiles.forEach((fileName) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'app-icon-option';
    button.innerHTML = `<img src="${getAppIconSrc(fileName)}" alt="${fileName}"><span>${escapeHtml(fileName)}</span>`;
    button.addEventListener('click', () => {
      selectedAppIcon = fileName;
      renderAppIconPicker(containerId, previewId);
    });

    if (selectedAppIcon === fileName) {
      button.classList.add('selected');
    }

    container.appendChild(button);
  });

  updateAppIconPreview(previewId, selectedAppIcon);
}

function applySelectedAppIcon() {
  if (selectedAppIcon) {
    localStorage.setItem(APP_ICON_STORAGE_KEY, selectedAppIcon);
  } else {
    localStorage.removeItem(APP_ICON_STORAGE_KEY);
  }

  if (typeof ipcRenderer !== 'undefined') {
    ipcRenderer.send('set-app-icon', getAppIconAbsolutePath(selectedAppIcon));
  }
}

function initializeZoomControls() {
  const savedZoomFactor = localStorage.getItem('zoomFactor');
  if (savedZoomFactor) {
    setZoomFactor(savedZoomFactor, false);
  }

  window.addEventListener('keydown', (e) => {
    const isMod = e.ctrlKey || e.metaKey;
    if (!isMod) return;

    const key = e.key;
    const code = e.code;
    const current = webFrame.getZoomFactor();

    const isZoomIn =
      key === '+' ||
      key === '=' ||
      code === 'NumpadAdd';
    const isZoomOut =
      key === '-' ||
      key === '_' ||
      code === 'NumpadSubtract';
    const isZoomReset = key === '0' || code === 'Numpad0';

    if (isZoomIn) {
      e.preventDefault();
      setZoomFactor(current + ZOOM_STEP);
    } else if (isZoomOut) {
      e.preventDefault();
      setZoomFactor(current - ZOOM_STEP);
    } else if (isZoomReset) {
      e.preventDefault();
      setZoomFactor(1);
    }
  });
}

function initializeTextOpacity() {
  const slider = document.getElementById('textOpacitySlider');
  const value = document.getElementById('textOpacityValue');
  const appContainer = document.querySelector('.app-container');

  function update(rawValue, save = false) {
    const parsed = rawValue === null || String(rawValue).trim() === '' ? 100 : Number(rawValue);
    const opacity = Number.isFinite(parsed) ? Math.min(100, Math.max(0, Math.round(parsed))) : 100;
    slider.value = String(opacity);
    value.textContent = `${opacity}%`;
    appContainer.style.setProperty('--text-opacity', `${opacity}%`);
    // At the default, keep the theme's original text rendering untouched.
    appContainer.toggleAttribute('data-text-opacity', opacity !== 100);
    if (save) localStorage.setItem(TEXT_OPACITY_STORAGE_KEY, String(opacity));
  }

  update(localStorage.getItem(TEXT_OPACITY_STORAGE_KEY));
  slider.addEventListener('input', () => update(slider.value, true));
}

function initializeBorderOpacity() {
  const slider = document.getElementById('borderOpacitySlider');
  const value = document.getElementById('borderOpacityValue');
  const container = document.querySelector('.app-container');
  const borders = [];
  // Use authored colors so themes, hover states and newly rendered rows retain
  // their own colors. Only border color alpha changes, never element opacity.
  function collect(rules) {
    for (const rule of rules) {
      if (rule.cssRules) collect(rule.cssRules);
      if (!rule.style) continue;
      const colors = ['top', 'right', 'bottom', 'left'].flatMap(side => {
        const property = `border-${side}-color`;
        const authoredColor = rule.style.getPropertyValue(property);
        const color = authoredColor === 'initial' ? 'currentColor' : authoredColor;
        return color && CSS.supports('color', `color-mix(in srgb, ${color} 50%, transparent)`)
          ? [{ property, color, priority: rule.style.getPropertyPriority(property) }] : [];
      });
      if (colors.length) borders.push({ style: rule.style, original: rule.style.cssText, colors });
    }
  }
  collect(document.querySelector('link[href="styles.css"]').sheet.cssRules);
  function update(rawValue, save = false) {
    const parsed = rawValue === null || String(rawValue).trim() === '' ? 100 : Number(rawValue);
    const opacity = Number.isFinite(parsed) ? Math.min(100, Math.max(0, Math.round(parsed))) : 100;
    slider.value = String(opacity);
    value.textContent = `${opacity}%`;
    container.style.setProperty('--border-opacity', `${opacity}%`);
    for (const { style, original, colors } of borders) {
      style.cssText = original;
      if (opacity !== 100) {
        for (const { property, color, priority } of colors) {
          style.setProperty(property, `color-mix(in srgb, ${color} var(--border-opacity, 100%), transparent)`, priority);
        }
      }
    }
    if (save) localStorage.setItem(BORDER_OPACITY_STORAGE_KEY, String(opacity));
  }
  update(localStorage.getItem(BORDER_OPACITY_STORAGE_KEY));
  slider.addEventListener('input', () => update(slider.value, true));
}

function participantDisplayName(id, originalName = id) {
  return (id !== userId && participantAliases[id]) || originalName || id;
}

function setParticipantName(element, id, originalName = id, emoji = false) {
  element.dataset.participantId = id;
  element.dataset.originalName = originalName || id;
  element.dataset.originalEmoji = String(Boolean(emoji));
  const hasAlias = id !== userId && Boolean(participantAliases[id]);
  element.textContent = participantDisplayName(id, originalName);
  const messageText = element.closest('.message')?.querySelector('.message-text');
  if (messageText) messageText.dataset.displayName = element.textContent;
  element.classList.toggle('emoji-nickname', Boolean(emoji) && !hasAlias);
  element.classList.toggle('text-nickname', !emoji || hasAlias);
  element.style.color = generateUserColor(id);
  if (id !== userId) {
    element.setAttribute('role', 'button');
    element.tabIndex = 0;
    element.title = `${id} · 내 화면의 별명 변경`;
    element.setAttribute('aria-label', `${element.textContent} (${id}) 별명 변경`);
  }
}

function participantNameMarkup(className, id, originalName = id, emoji = false) {
  const element = document.createElement('span');
  element.className = className;
  setParticipantName(element, id, originalName, emoji);
  return element.outerHTML;
}

function showParticipantAlias(id) {
  if (!id || id === userId) return;
  editingParticipantId = id;
  document.getElementById('participantAliasIdentity').textContent = `사용자 ID: ${id}`;
  document.getElementById('participantAliasInput').value = participantAliases[id] || '';
  document.getElementById('participantAliasModal').classList.add('active');
  document.getElementById('participantAliasInput').focus();
}

function renderParticipants() {
  const list = document.getElementById('participantsList');
  list.replaceChildren();
  const participants = new Map(Object.entries(currentRoomUsers));
  document.querySelectorAll('[data-participant-id]').forEach(element => {
    if (!participants.has(element.dataset.participantId)) {
      participants.set(element.dataset.participantId, element.dataset.originalName);
    }
  });
  for (const [id, name] of participants) {
    const row = document.createElement('div');
    row.className = 'participant-row';
    const label = document.createElement('span');
    setParticipantName(label, id, name);
    row.appendChild(label);
    const identity = document.createElement('small');
    identity.textContent = id === userId ? `${id} (나)` : id;
    row.appendChild(identity);
    list.appendChild(row);
  }
  if (!participants.size) list.textContent = '아직 참여자가 없습니다.';
}

function saveParticipantAlias(reset = false) {
  const id = editingParticipantId;
  if (!id || id === userId) return;
  const alias = reset ? '' : document.getElementById('participantAliasInput').value.trim().slice(0, 40);
  if (alias) participantAliases[id] = alias;
  else delete participantAliases[id];
  localStorage.setItem(PARTICIPANT_ALIASES_STORAGE_KEY, JSON.stringify(participantAliases));
  document.querySelectorAll('[data-participant-id]').forEach(element => {
    setParticipantName(element, element.dataset.participantId, element.dataset.originalName, element.dataset.originalEmoji === 'true');
  });
  updateTypingIndicator();
  document.querySelectorAll('.message-unread[data-read-by]').forEach(element => renderUnread(element, JSON.parse(element.dataset.readBy)));
  hideChatMentionAutocomplete();
  hideMentionAutocomplete();
  renderParticipants();
  document.getElementById('participantAliasModal').classList.remove('active');
}

function initializeParticipantAliases() {
  document.getElementById('participantSettingsMenuItem').addEventListener('click', () => {
    document.getElementById('settingsModal').classList.remove('active');
    renderParticipants();
    document.getElementById('participantsModal').classList.add('active');
  });
  document.getElementById('participantsBtn').addEventListener('click', () => {
    renderParticipants();
    document.getElementById('participantsModal').classList.add('active');
  });
  document.getElementById('closeParticipantsBtn').addEventListener('click', () => document.getElementById('participantsModal').classList.remove('active'));
  document.getElementById('cancelParticipantAliasBtn').addEventListener('click', () => document.getElementById('participantAliasModal').classList.remove('active'));
  document.getElementById('saveParticipantAliasBtn').addEventListener('click', () => saveParticipantAlias());
  document.getElementById('resetParticipantAliasBtn').addEventListener('click', () => saveParticipantAlias(true));
  document.getElementById('participantAliasInput').addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) saveParticipantAlias();
  });
  const activate = event => {
    const name = event.target.closest('[data-participant-id][role="button"]');
    if (!name) return;
    if (event.type === 'keydown') {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
    }
    showParticipantAlias(name.dataset.participantId);
  };
  document.addEventListener('click', activate);
  document.addEventListener('keydown', activate);
}

function updateSummaryAvailability() { summaryUI.update(); }
function summarizeCurrentConversation() { return summaryUI.request(); }
function resetConversationSummary() { summaryUI.reset(); }
function initializeConversationSummary() { summaryUI.initialize(); }

document.addEventListener('DOMContentLoaded', () => {
  // 저장된 테마 적용
  applyTheme(currentTheme, false);
  applySelectedAppIcon();
  initializeZoomControls();
  initializeTextOpacity();
  initializeBorderOpacity();
  initializeParticipantAliases();
  initializeConversationSummary();
  
  // 서버 주소 모달 표시 (저장된 주소가 없거나 연결 실패 시)
  const savedServerUrl = localStorage.getItem('serverUrl');
  if (savedServerUrl) {
    SERVER_URL = savedServerUrl;
    // 저장된 아이디와 이모티콘이 있으면 바로 서버 연결
    if (userId) {
      connectToServer();
    } else {
      // 저장된 주소가 있으면 바로 닉네임 모달 표시
      showNicknameModal();
    }
  } else {
    // 저장된 주소가 없으면 서버 주소 입력 모달 표시
    showServerUrlModal();
  }
  
  // 이벤트 리스너 설정
  setupEventListeners();
});

function setupEventListeners() {
  // 투명 테마 설정 버튼
  document.getElementById('transparentSettingsBtn')?.addEventListener('click', () => showThemeModal());
  document.getElementById('transparentMinimizeBtn')?.addEventListener('click', () => ipcRenderer.send('window-minimize'));

  // 커스텀 윈도우 컨트롤
  document.getElementById('winCloseBtn')?.addEventListener('click', () => ipcRenderer.send('window-close'));
  document.getElementById('winMinBtn')?.addEventListener('click', () => ipcRenderer.send('window-minimize'));
  document.getElementById('winMaxBtn')?.addEventListener('click', () => ipcRenderer.send('window-maximize'));

  // 이모티콘 직접 입력
  const emojiInput = document.getElementById('emojiInput');
  if (emojiInput) {
    emojiInput.addEventListener('input', (e) => {
      const inputValue = e.target.value.trim();
      if (inputValue) {
        selectedEmoji = inputValue;
        document.getElementById('selectedEmojiPreview').textContent = inputValue;
        // 선택된 버튼 스타일 제거
        document.querySelectorAll('.emoji-btn').forEach(btn => btn.classList.remove('selected'));
      }
    });
  }

  // 서버 주소 확인
  document.getElementById('confirmServerUrlBtn').addEventListener('click', () => {
    const input = document.getElementById('serverUrlInput');
    const serverUrl = input.value.trim();
    
    if (!serverUrl) {
      alert('서버 주소를 입력해주세요.');
      return;
    }
    
    // URL 형식 검증
    try {
      new URL(serverUrl);
    } catch (e) {
      alert('올바른 서버 주소 형식을 입력해주세요.\n예: https://192.168.1.100:3000');
      return;
    }
    
    SERVER_URL = serverUrl;
    localStorage.setItem('serverUrl', SERVER_URL);
    document.getElementById('serverUrlModal').classList.remove('active');
    
    // 서버 주소 입력 후 닉네임 모달 표시
    showNicknameModal();
  });

  // 서버 주소 입력 필드에서 Enter 키
  document.getElementById('serverUrlInput').addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
      document.getElementById('confirmServerUrlBtn').click();
    }
  });

  // 사용자 설정 확인
  document.getElementById('confirmNicknameBtn').addEventListener('click', () => {
    const userIdInput = document.getElementById('userIdInput');
    userId = userIdInput.value.trim();
    
    if (!userId) {
      alert('아이디를 입력해주세요.');
      userIdInput.focus();
      return;
    }
    
    // 이모티콘은 선택사항이므로 없어도 됨
    const emojiInput = document.getElementById('emojiInput');
    const directInput = emojiInput ? emojiInput.value.trim() : '';
    
    if (directInput) {
      selectedEmoji = directInput;
    } else {
      selectedEmoji = null;
    }
    
    // localStorage에 저장
    localStorage.setItem('userId', userId);
    if (selectedEmoji) {
      localStorage.setItem('selectedEmoji', selectedEmoji);
    } else {
      localStorage.removeItem('selectedEmoji');
    }
    applySelectedAppIcon();
    
    document.getElementById('nicknameModal').classList.remove('active');
    connectToServer();
  });

  // 방 생성
  document.getElementById('createRoomBtn').addEventListener('click', () => {
    document.getElementById('createRoomModal').classList.add('active');
    document.getElementById('roomNameInput').focus();
  });

  document.getElementById('confirmCreateBtn').addEventListener('click', () => {
    const roomName = document.getElementById('roomNameInput').value.trim();
    const roomType = document.querySelector('input[name="roomType"]:checked').value;
    if (roomName) {
      socket.emit('createRoom', { roomName, roomType });
      document.getElementById('createRoomModal').classList.remove('active');
      document.getElementById('roomNameInput').value = '';
    }
  });

  document.getElementById('cancelCreateBtn').addEventListener('click', () => {
    document.getElementById('createRoomModal').classList.remove('active');
    document.getElementById('roomNameInput').value = '';
  });

  // 모달 외부 클릭 시 닫기
  document.getElementById('createRoomModal').addEventListener('click', (e) => {
    if (e.target.id === 'createRoomModal') {
      document.getElementById('createRoomModal').classList.remove('active');
      document.getElementById('roomNameInput').value = '';
    }
  });

  // 공지 등록
  document.getElementById('setNoticeBtn').addEventListener('click', () => {
    document.getElementById('noticeModal').classList.add('active');
    document.getElementById('noticeModal').dataset.mode = 'create';
    document.getElementById('noticeTextInput').value = '';
    document.getElementById('noticeTextInput').focus();
  });

  document.getElementById('confirmNoticeBtn').addEventListener('click', () => {
    const noticeText = document.getElementById('noticeTextInput').value.trim();
    if (noticeText && socket) {
      const modal = document.getElementById('noticeModal');
      const mode = modal.dataset.mode;
      
      if (mode === 'edit') {
        socket.emit('updateNotice', { text: noticeText });
      } else {
        socket.emit('setNotice', { text: noticeText });
      }
      
      modal.classList.remove('active');
      modal.dataset.mode = '';
      document.getElementById('noticeTextInput').value = '';
    }
  });

  document.getElementById('cancelNoticeBtn').addEventListener('click', () => {
    document.getElementById('noticeModal').classList.remove('active');
    document.getElementById('noticeTextInput').value = '';
  });

  // 모달 외부 클릭 시 닫기
  document.getElementById('noticeModal').addEventListener('click', (e) => {
    if (e.target.id === 'noticeModal') {
      document.getElementById('noticeModal').classList.remove('active');
      document.getElementById('noticeTextInput').value = '';
    }
  });

  // 답변 제출
  document.getElementById('submitAnswerBtn').addEventListener('click', () => {
    submitAnswer();
  });

  document.getElementById('answerText').addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
      submitAnswer();
    }
  });

  // 공지 수정
  document.getElementById('editNoticeBtn').addEventListener('click', () => {
    const currentNotice = currentNoticeData;
    if (currentNotice) {
      document.getElementById('noticeTextInput').value = currentNotice.text;
      document.getElementById('noticeModal').classList.add('active');
      document.getElementById('noticeModal').dataset.mode = 'edit';
    }
  });

  // 공지 삭제
  document.getElementById('deleteNoticeBtn').addEventListener('click', () => {
    showConfirm('공지를 삭제하시겠습니까?', () => {
      socket.emit('deleteNotice');
    });
  });

  // 전체 메시지 삭제
  document.getElementById('clearAllMessagesBtn').addEventListener('click', () => {
    showConfirm('모든 메시지를 삭제하시겠습니까?', () => {
      socket.emit('clearAllMessages');
    });
  });

  // 메시지 전송
  document.getElementById('sendBtn').addEventListener('click', () => {
    sendMessage();
  });

  const notifyToggle = document.getElementById('notifyToggle');
  if (notifyToggle) {
    notifyToggle.checked = messageNotifyEnabled;
    notifyToggle.addEventListener('change', (e) => {
      messageNotifyEnabled = e.target.checked;
      localStorage.setItem(MESSAGE_NOTIFY_STORAGE_KEY, String(messageNotifyEnabled));
    });
  }

  document.getElementById('messageInput').addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
      sendMessage();
    }
  });

  // 타이핑 이벤트
  document.getElementById('messageInput').addEventListener('input', () => {
    handleTyping();
  });
  document.getElementById('messageInput').addEventListener('blur', () => {
    stopTyping();
  });

  const messagesContainer = document.getElementById('messages');
  if (messagesContainer) {
    messagesContainer.addEventListener('scroll', () => {
      updateScrollToBottomButton();
    });
  }

  const scrollToBottomBtn = document.getElementById('scrollToBottomBtn');
  if (scrollToBottomBtn) {
    scrollToBottomBtn.addEventListener('click', () => {
      scrollToBottom(true);
      const messageInput = document.getElementById('messageInput');
      if (messageInput) messageInput.focus();
    });
  }

  // 실시간 공유방 입력 이벤트
  const liveInput = document.getElementById('liveInput');
  if (liveInput) {
    liveInput.addEventListener('input', (e) => {
      if (currentRoomType === 'live' && socket && socket.connected) {
        handleLiveContentUpdate(e.target.value);
        handleMentionInput(e);
      }
    });
    
    liveInput.addEventListener('keydown', (e) => {
      if (currentRoomType === 'live') {
        handleMentionKeydown(e);
      }
    });
    
    liveInput.addEventListener('blur', () => {
      // 약간의 지연을 두어 클릭 이벤트가 먼저 처리되도록
      setTimeout(() => {
        hideMentionAutocomplete();
      }, 200);
    });
  }

  // 실시간 공유방 내용 지우기
  const clearLiveBtn = document.getElementById('clearLiveBtn');
  if (clearLiveBtn) {
    clearLiveBtn.addEventListener('click', () => {
      if (currentRoomType === 'live' && socket && socket.connected) {
        const liveInput = document.getElementById('liveInput');
        if (liveInput) {
          liveInput.value = '';
        }
        socket.emit('clearLiveContent');
      }
    });
  }

  // 설정 버튼
  document.getElementById('themeSettingsBtn').addEventListener('click', () => {
    showSettingsModal();
  });

  // 설정 메뉴 - 테마 선택
  document.getElementById('themeSettingsMenuItem').addEventListener('click', () => {
    document.getElementById('settingsModal').classList.remove('active');
    showThemeModal();
  });

  // 설정 메뉴 - 내 정보 수정
  document.getElementById('userInfoMenuItem').addEventListener('click', () => {
    document.getElementById('settingsModal').classList.remove('active');
    showUserInfoModal();
  });

  // 설정 모달 닫기
  document.getElementById('closeSettingsBtn').addEventListener('click', () => {
    document.getElementById('settingsModal').classList.remove('active');
  });

  // 비주류 테마 하위 선택
  document.getElementById('otherThemesBtn').addEventListener('click', () => setOtherThemesVisible(true));
  document.getElementById('backToPrimaryThemesBtn').addEventListener('click', () => setOtherThemesVisible(false));
  document.getElementById('otherThemeOptions').addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      setOtherThemesVisible(false);
    }
  });

  // 테마 모달 확인 버튼
  document.getElementById('confirmThemeBtn').addEventListener('click', () => {
    applyThemeFromModal();
  });

  // 테마 모달 취소 버튼
  document.getElementById('cancelThemeBtn').addEventListener('click', () => {
    document.getElementById('themeModal').classList.remove('active');
  });

  // 내 정보 수정 모달 확인 버튼
  document.getElementById('confirmUserInfoBtn').addEventListener('click', () => {
    updateUserInfo();
  });

  // 내 정보 수정 모달 취소 버튼
  document.getElementById('cancelUserInfoBtn').addEventListener('click', () => {
    document.getElementById('userInfoModal').classList.remove('active');
  });

  // 창 포커스 시 미읽음 메시지 읽음 처리
  window.addEventListener('focus', () => {
    if (socket && socket.connected && currentRoomType !== 'live') {
      socket.emit('markAllRead');
    }
  });

  // 채팅 입력창 @ 자동완성
  const messageInput = document.getElementById('messageInput');
  messageInput.addEventListener('input', handleChatMentionInput);
  messageInput.addEventListener('keydown', handleChatMentionKeydown);
}

function showServerUrlModal() {
  document.getElementById('serverUrlModal').classList.add('active');
  const input = document.getElementById('serverUrlInput');
  const savedUrl = localStorage.getItem('serverUrl');
  if (savedUrl) {
    input.value = savedUrl;
  }
  input.focus();
  input.select();

  // 모달 외부 클릭 시 닫지 않음 (서버 주소는 필수)
}

function showNicknameModal() {
  document.getElementById('nicknameModal').classList.add('active');
  
  // localStorage에서 저장된 값 불러오기
  const savedUserId = localStorage.getItem('userId');
  const savedEmoji = localStorage.getItem('selectedEmoji');
  selectedAppIcon = localStorage.getItem(APP_ICON_STORAGE_KEY) || '';
  
  const userIdInput = document.getElementById('userIdInput');
  const emojiInput = document.getElementById('emojiInput');
  
  if (savedUserId) {
    userId = savedUserId;
    userIdInput.value = savedUserId;
  } else {
    userIdInput.value = '';
  }
  
  if (savedEmoji) {
    selectedEmoji = savedEmoji;
    emojiInput.value = savedEmoji;
    document.getElementById('selectedEmojiPreview').textContent = savedEmoji;
  } else {
    emojiInput.value = '';
    document.getElementById('selectedEmojiPreview').textContent = '이모티콘을 선택하거나 입력하세요 (선택사항)';
  }
  
  // 이모티콘 선택기 초기화
  initializeEmojiPicker();
  renderAppIconPicker('appIconPicker', 'selectedAppIconPreview');
  
  // 아이디 입력 필드에 포커스
  userIdInput.focus();

  // 모달 외부 클릭 시 닫지 않음 (아이디는 필수)
  document.getElementById('nicknameModal').addEventListener('click', (e) => {
    if (e.target.id === 'nicknameModal') {
      // 아이디는 필수이므로 외부 클릭으로 닫지 않음
    }
  });
}

function initializeEmojiPicker() {
  const emojiPicker = document.getElementById('emojiPicker');
  if (!emojiPicker) return;
  
  emojiPicker.innerHTML = '';
  
  // 인기 이모티콘 목록
  const popularEmojis = [
    '😀', '😃', '😄', '😁', '😆', '😅', '🤣', '😂', '🙂', '🙃',
    '😉', '😊', '😇', '🥰', '😍', '🤩', '😘', '😗', '😚', '😙',
    '😋', '😛', '😜', '🤪', '😝', '🤑', '🤗', '🤭', '🤫', '🤔',
    '🤐', '🤨', '😐', '😑', '😶', '😏', '😒', '🙄', '😬', '🤥',
    '😌', '😔', '😪', '🤤', '😴', '😷', '🤒', '🤕', '🤢', '🤮',
    '🤧', '🥵', '🥶', '😶‍🌫️', '😵', '🤯', '🤠', '🥳', '😎', '🤓',
    '🧐', '😕', '😟', '🙁', '☹️', '😮', '😯', '😲', '😳', '🥺',
    '😦', '😧', '😨', '😰', '😥', '😢', '😭', '😱', '😖', '😣',
    '😞', '😓', '😩', '😫', '🥱', '😤', '😡', '😠', '🤬', '😈',
    '👿', '💀', '☠️', '💩', '🤡', '👹', '👺', '👻', '👽', '👾',
    '🤖', '😺', '😸', '😹', '😻', '😼', '😽', '🙀', '😿', '😾'
  ];
  
  popularEmojis.forEach(emoji => {
    const emojiBtn = document.createElement('button');
    emojiBtn.className = 'emoji-btn';
    emojiBtn.textContent = emoji;
    emojiBtn.addEventListener('click', () => {
      selectedEmoji = emoji;
      document.getElementById('selectedEmojiPreview').textContent = emoji;
      document.querySelectorAll('.emoji-btn').forEach(btn => btn.classList.remove('selected'));
      emojiBtn.classList.add('selected');
      // 직접 입력 필드도 업데이트
      const emojiInput = document.getElementById('emojiInput');
      if (emojiInput) {
        emojiInput.value = emoji;
      }
    });
    emojiPicker.appendChild(emojiBtn);
  });
}

function updateColorPreview(text) {
  const colorPreview = document.getElementById('colorPreview');
  if (!colorPreview) return;
  
  const color = generateUserColor(text);
  colorPreview.style.backgroundColor = color;
  colorPreview.textContent = text;
  colorPreview.style.display = 'block';
}

function connectToServer() {
  // Socket.io 클라이언트 연결
  socket = io(SERVER_URL, {
    reconnection: true,
    reconnectionAttempts: 5,
    reconnectionDelay: 1000,
    timeout: 10000
  });

  socket.on('connect', () => {
    console.log('서버에 연결되었습니다.');
    socket.emit('join', { 
      userId,
      emoji: selectedEmoji || null,
      roomId: currentRoomId,
      summaryRangeId: summaryUI.rangeId()
    });
  });

  socket.on('connect_error', (error) => {
    console.error('서버 연결 실패:', error);
    alert(`서버에 연결할 수 없습니다.\n\n서버 주소: ${SERVER_URL}\n\n서버가 실행 중인지 확인하고, 서버 주소를 다시 입력해주세요.`);
    
    // 연결 실패 시 서버 주소 모달 다시 표시
    document.getElementById('nicknameModal').classList.remove('active');
    showServerUrlModal();
  });

  socket.on('disconnect', () => {
    resetConversationSummary();
    console.log('서버 연결이 끊어졌습니다.');
  });

  // 방 목록 수신
  socket.on('rooms', (rooms) => {
    updateRoomsList(rooms);
  });

  // 방 데이터 수신
  socket.on('roomData', (data) => {
    currentRoomId = data.roomId;
    currentRoomType = data.type || 'chat';
    currentRoomUsers = data.roomUsers || {};
    summaryUI.enter(data);
    resetTypingIndicator();
    document.getElementById('currentRoomName').textContent = data.name;
    document.getElementById('liveRoomName').textContent = data.name;
    
    // 방 목록의 active 상태 업데이트
    updateActiveRoomState();
    
    // 방 타입에 따라 UI 전환
    if (currentRoomType === 'live') {
      document.getElementById('chatContainer').style.display = 'none';
      document.getElementById('liveContainer').style.display = 'flex';
      document.getElementById('clearAllMessagesBtn').style.display = 'none';
      sections = data.sections || [];
      displayLiveContentBySections(data.liveContent || {}, sections);
      
      // 현재 사용자의 입력 필드 초기화
      const liveInput = document.getElementById('liveInput');
      if (liveInput && data.liveContent && data.liveContent[userId]) {
        liveInput.value = data.liveContent[userId].text || '';
      } else if (liveInput) {
        liveInput.value = '';
      }
    } else {
      document.getElementById('chatContainer').style.display = 'flex';
      document.getElementById('liveContainer').style.display = 'none';
      document.getElementById('clearAllMessagesBtn').style.display = 'inline-flex';
      if (data.roomUsers) currentRoomUsers = data.roomUsers;
      displayMessages(data.messages);
      currentNoticeData = data.notice;
      updateNotice(data.notice);
      updateAnswers(data.answers);
      // 포커스 상태일 때만 읽음 처리
      if (document.hasFocus()) {
        socket.emit('markAllRead');
      }
    }
  });

  // 새 메시지 수신
  socket.on('message', (message) => {
    summaryUI.add(message);
    console.log('서버에서 메시지 수신:', { 
      userId: message.userId, 
      emoji: message.emoji, 
      displayName: message.displayName,
      text: message.text 
    });
    
    // 자신이 보낸 메시지인 경우, 임시 메시지를 찾아서 제거
    if (message.userId === userId) {
      // pendingMessages에서 찾기
      if (pendingMessages.has(message.text)) {
        const tempId = pendingMessages.get(message.text);
        const tempMessage = document.querySelector(`[data-message-id="${tempId}"]`);
        if (tempMessage) {
          tempMessage.remove();
        }
        pendingMessages.delete(message.text);
      } else {
        // pendingMessages에 없으면 텍스트로 직접 찾기 (백업 방법)
        const allTempMessages = document.querySelectorAll('[data-message-id^="temp-"]');
        allTempMessages.forEach(tempMsg => {
          const tempText = tempMsg.querySelector('.message-text')?.textContent;
          if (tempText === message.text) {
            tempMsg.remove();
          }
        });
      }
    }
    
    // 중복 체크: 같은 ID의 메시지가 이미 있으면 추가하지 않음
    const existingMessage = document.querySelector(`[data-message-id="${message.id}"]`);
    if (!existingMessage) {
      addMessage(message);
      // 앱이 포커스된 상태일 때만 즉시 읽음 처리
      if (document.hasFocus()) {
        socket.emit('markRead', { messageId: message.id });
      }
    }
  });

  // 메시지 삭제됨
  socket.on('messageDeleted', (data) => {
    summaryUI.remove(data.messageId);
    removeMessageFromList(data.messageId);
  });

  // 전체 메시지 삭제됨
  socket.on('allMessagesCleared', () => {
    summaryUI.clear();
    document.getElementById('messages').innerHTML = '';
    updateScrollToBottomButton();
  });

  // 실시간 공유방 내용 업데이트
  socket.on('liveContentUpdated', (data) => {
    if (currentRoomType === 'live') {
      const userInfo = {
        userId: data.userId,
        emoji: data.emoji || null,
        displayName: data.displayName || data.userId
      };
      updateLiveContentSection(data.userId, data.text, data.sectionId, userInfo);
    }
  });

  // 구역 목록 업데이트
  socket.on('sectionsUpdated', (updatedSections) => {
    sections = updatedSections;
    // 현재 표시된 내용도 다시 정리
    if (currentRoomType === 'live') {
      const liveContent = {};
      document.querySelectorAll('.live-section').forEach(section => {
        const contentUserId = section.dataset.liveUser;
        const contentDiv = section.querySelector('.live-section-content');
        let text = '';
        if (contentDiv) {
          const emptyContent = contentDiv.querySelector('.empty-content');
          if (!emptyContent) {
            text = contentDiv.textContent || contentDiv.innerText || '';
          }
        }
        const sectionId = section.dataset.sectionId;
        // 이모티콘 정보도 함께 저장
        const nicknameSpan = section.querySelector('.live-section-nickname');
        const emoji = nicknameSpan?.dataset.originalEmoji === 'true' ? nicknameSpan.dataset.originalName : null;
        if (contentUserId) {
          liveContent[contentUserId] = { text, sectionId, emoji, displayName: emoji || contentUserId };
        }
      });
      
      // 기존 구역들의 헤더 정보 업데이트 (구역 이름 등)
      updatedSections.forEach(section => {
        const sectionGroup = document.querySelector(`[data-section-id="${section.id}"]`);
        if (sectionGroup) {
          const header = sectionGroup.querySelector('.section-group-header');
          if (header) {
            const deleteButton = `<button class="btn-section-group-delete" data-section-id="${section.id}" title="구역 삭제">🗑️</button>`;
            header.innerHTML = `<span class="drag-handle">☰</span><h4>${escapeHtml(section.name)}</h4>${deleteButton}`;
            
            // 삭제 버튼 이벤트 다시 등록 (모든 사용자가 삭제 가능)
            const deleteBtn = header.querySelector('.btn-section-group-delete');
            if (deleteBtn) {
              deleteBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                const sectionIdToDelete = e.target.dataset.sectionId;
                showConfirm('구역을 삭제하시겠습니까? 구역의 모든 내용이 삭제됩니다.', () => {
                  socket.emit('deleteSection', { sectionId: sectionIdToDelete });
                });
              });
            }
          }
        }
      });
      
      displayLiveContentBySections(liveContent, sections);
    }
  });

  // 구역 삭제됨
  socket.on('sectionDeleted', (data) => {
    console.log('구역 삭제 이벤트 수신:', data.sectionId);
    if (currentRoomType === 'live') {
      const sectionGroup = document.querySelector(`[data-section-id="${data.sectionId}"]`);
      if (sectionGroup) {
        console.log('구역 DOM 요소 찾음, 제거 중:', data.sectionId);
        // 애니메이션 효과와 함께 제거
        sectionGroup.style.animation = 'fadeOut 0.3s ease-out';
        setTimeout(() => {
          sectionGroup.remove();
          console.log('구역 DOM 요소 제거 완료:', data.sectionId);
        }, 300);
      } else {
        console.log('구역 DOM 요소를 찾을 수 없음:', data.sectionId);
      }
      // sections 배열에서도 제거
      sections = sections.filter(s => s.id !== data.sectionId);
      console.log('구역 배열에서 제거 완료, 남은 구역 수:', sections.length);
    }
  });

  // 구역 순서 변경됨
  socket.on('sectionsReordered', (data) => {
    if (currentRoomType === 'live') {
      const liveSections = document.getElementById('liveSections');
      if (!liveSections) return;
      
      const { sectionOrder } = data;
      const currentSections = Array.from(liveSections.children);
      
      // 순서대로 재배치
      sectionOrder.forEach(sectionId => {
        const sectionDiv = currentSections.find(el => el.dataset.sectionId === sectionId);
        if (sectionDiv) {
          liveSections.appendChild(sectionDiv);
        }
      });
    }
  });

  // 타이핑 인디케이터
  socket.on('typing', (data) => {
    showTypingIndicator(data);
  });

  socket.on('typingStop', (data) => {
    hideTypingIndicator(data.userId);
  });

  // 공지 업데이트
  socket.on('notice', (notice) => {
    currentNoticeData = notice;
    updateNotice(notice);
  });

  // 공지 삭제됨
  socket.on('noticeDeleted', () => {
    currentNoticeData = null;
    updateNotice(null);
  });

  // 답변 추가
  socket.on('answer', (answer) => {
    addAnswer(answer);
  });

  // 답변 업데이트됨
  socket.on('answerUpdated', (answer) => {
    updateAnswerInList(answer);
  });

  // 답변 삭제됨
  socket.on('answerDeleted', (data) => {
    removeAnswerFromList(data.answerId);
  });

  // 사용자 입장/퇴장
  socket.on('userJoined', (data) => {
    const displayName = data.displayName || data.emoji || data.userId;
    console.log(`${displayName}님이 입장했습니다.`);
    if (data.userId) {
      currentRoomUsers[data.userId] = data.emoji || data.userId;
    }
  });

  socket.on('userLeft', (data) => {
    const displayName = data.displayName || data.userId;
    console.log(`${displayName}님이 퇴장했습니다.`);
    if (data.userId) {
      delete currentRoomUsers[data.userId];
      hideTypingIndicator(data.userId);
    }
  });

  // 방 사용자 목록 업데이트 (읽음 표시 갱신)
  socket.on('roomUsersUpdated', (roomUsers) => {
    currentRoomUsers = roomUsers;
    document.querySelectorAll('.message[data-message-id]').forEach(el => {
      const unreadDiv = el.querySelector('.message-unread');
      if (unreadDiv && unreadDiv.dataset.readBy) {
        try {
          renderUnread(unreadDiv, JSON.parse(unreadDiv.dataset.readBy));
        } catch(e) {}
      }
    });
  });

  // 단일 메시지 읽음 업데이트
  socket.on('messageRead', (data) => {
    updateMessageUnread(data.messageId, data.readBy);
  });

  // 벌크 읽음 업데이트
  socket.on('messagesReadBulk', (updates) => {
    updates.forEach(({ messageId, readBy }) => updateMessageUnread(messageId, readBy));
  });

  // 태깅 알림 수신
  socket.on('mentioned', (data) => {
    // 태그 알림: 일반 알림 대신 파란색 인디케이터 (포커스 전까지 유지)
    if (typeof ipcRenderer !== 'undefined') {
      ipcRenderer.send('show-mention');
    }

    // 다른 방에서 태깅된 경우 해당 방으로 이동할지 물어보기
    if (data.roomId !== currentRoomId) {
      showConfirm('다른 방에서 태깅되었습니다. 해당 방으로 이동하시겠습니까?', () => {
        resetConversationSummary();
        socket.emit('changeRoom', { roomId: data.roomId });
      });
    }
  });

  socket.on('messageNotification', () => {
    showNotification();
  });

  // 메시지 업데이트 수신 (이모티콘 변경 등)
  socket.on('messagesUpdated', (data) => {
    // 모든 메시지 업데이트
    data.messages.forEach(message => {
      const messageElement = document.querySelector(`[data-message-id="${message.id}"]`);
      if (messageElement) {
        const nicknameSpan = messageElement.querySelector('.message-nickname');
        if (nicknameSpan) {
          setParticipantName(nicknameSpan, message.userId, message.emoji || message.userId, Boolean(message.emoji));
        }
      }
    });
  });
}

function updateRoomsList(rooms) {
  const roomsList = document.getElementById('roomsList');
  roomsList.innerHTML = '';

  rooms.forEach(room => {
    const roomItem = document.createElement('div');
    roomItem.className = 'room-item';
    roomItem.dataset.roomId = room.id; // roomId를 dataset에 저장
    if (room.id === currentRoomId) {
      roomItem.classList.add('active');
    }

    const roomIcon = room.type === 'live' ? '⚡' : '💬';
    roomItem.innerHTML = `
      <span class="room-name">${roomIcon} ${room.name}</span>
      <span class="room-count">${room.userCount}</span>
    `;

    roomItem.addEventListener('click', () => {
      if (room.id !== currentRoomId) {
        resetConversationSummary();
        socket.emit('changeRoom', { roomId: room.id });
      }
    });

    roomsList.appendChild(roomItem);
  });
}

// 방 목록의 active 상태만 업데이트하는 함수
function updateActiveRoomState() {
  const roomsList = document.getElementById('roomsList');
  if (!roomsList) return;
  
  const roomItems = roomsList.querySelectorAll('.room-item');
  roomItems.forEach(item => {
    const roomId = item.dataset.roomId;
    if (roomId === currentRoomId) {
      item.classList.add('active');
    } else {
      item.classList.remove('active');
    }
  });
}

function displayMessages(messages) {
  const messagesContainer = document.getElementById('messages');
  messagesContainer.innerHTML = '';
  updateScrollToBottomButton();

  messages.forEach(message => {
    addMessage(message, { manageScroll: false });
  });

  scrollToBottom(true);
}


function addMessage(message, options = {}) {
  const messagesContainer = document.getElementById('messages');
  const { manageScroll = true } = options;
  const wasNearBottom = isNearBottom(messagesContainer);
  const messageDiv = document.createElement('div');
  const isAuthor = message.userId === userId;
  messageDiv.className = isAuthor ? 'message message-own' : 'message';
  messageDiv.dataset.messageId = message.id;
  messageDiv.dataset.userId = message.userId;

  const time = new Date(message.timestamp).toLocaleTimeString('ko-KR', {
    hour: '2-digit',
    minute: '2-digit'
  });

  const deleteButtonHTML = isAuthor ? `<button class="btn-message-delete" data-message-id="${message.id}" title="삭제">🗑️</button>` : '';

  // 표시 이름 (이모티콘이 있으면 이모티콘만, 없으면 userId)
  // 자신의 메시지이고 selectedEmoji가 있으면 그것을 우선 사용 (서버에서 이전 이모티콘을 보낼 수 있으므로)
  let emojiToDisplay = message.emoji;
  if (isAuthor && selectedEmoji) {
    emojiToDisplay = selectedEmoji;
    console.log('자신의 메시지 - selectedEmoji 사용:', { messageEmoji: message.emoji, selectedEmoji, emojiToDisplay });
  }
  
  const displayName = emojiToDisplay || message.userId;
  const nicknameDisplay = participantNameMarkup('message-nickname', message.userId, emojiToDisplay || message.userId, Boolean(emojiToDisplay));

  // 내 메시지는 시간-닉네임 순서, 다른 사람 메시지는 닉네임-시간 순서
  if (isAuthor) {
    messageDiv.innerHTML = `
      <div class="message-header">
        <span class="message-time">${time}</span>
        ${nicknameDisplay}
        ${deleteButtonHTML}
      </div>
      <div class="message-line">
        <div class="message-text">${escapeHtml(message.text)}</div>
        <span class="message-time-inline">${time}</span>
        <div class="message-unread"></div>
      </div>
    `;
  } else {
    messageDiv.innerHTML = `
      <div class="message-header">
        ${nicknameDisplay}
        <span class="message-time">${time}</span>
        ${deleteButtonHTML}
      </div>
      <div class="message-line">
        <div class="message-text">${escapeHtml(message.text)}</div>
        <span class="message-time-inline">${time}</span>
        <div class="message-unread"></div>
      </div>
    `;
  }

  // displayName 데이터 저장
  const messageTextElement = messageDiv.querySelector('.message-text');
  if (messageTextElement) {
    messageTextElement.dataset.displayName = participantDisplayName(message.userId, displayName);
  }

  // 읽음 상태 초기화
  const unreadDiv = messageDiv.querySelector('.message-unread');
  if (unreadDiv) {
    unreadDiv.style.display = 'none';
    if (message.readBy) {
      unreadDiv.dataset.readBy = JSON.stringify(message.readBy);
      renderUnread(unreadDiv, message.readBy);
    }
  }

  if (isAuthor) {
    messageDiv.querySelector('.btn-message-delete').addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const messageId = e.currentTarget.dataset.messageId;
      showConfirm('메시지를 삭제하시겠습니까?', () => {
        socket.emit('deleteMessage', { messageId });
        restoreMessageInputState();
      });
    });
  }

  messagesContainer.appendChild(messageDiv);
  if (manageScroll) {
    if (wasNearBottom) {
      scrollToBottom(true);
    } else {
      updateScrollToBottomButton(true);
    }
  }
}

function removeMessageFromList(messageId) {
  const messageDiv = document.querySelector(`[data-message-id="${messageId}"]`);
  if (messageDiv) {
    messageDiv.style.animation = 'fadeOut 0.3s ease-out';
    setTimeout(() => {
      messageDiv.remove();
      updateScrollToBottomButton();
    }, 300);
  }
}

function updateMessageUnread(messageId, readBy) {
  const messageEl = document.querySelector(`[data-message-id="${messageId}"]`);
  if (!messageEl) return;
  const unreadDiv = messageEl.querySelector('.message-unread');
  if (!unreadDiv) return;
  unreadDiv.dataset.readBy = JSON.stringify(readBy);
  renderUnread(unreadDiv, readBy);
}

function renderUnread(unreadDiv, readBy) {
  const unreadUsers = Object.entries(currentRoomUsers)
    .filter(([uid]) => uid !== userId && !(readBy && readBy[uid]))
    .map(([id, displayName]) => participantDisplayName(id, displayName));
  if (unreadUsers.length === 0) {
    unreadDiv.textContent = '';
    unreadDiv.style.display = 'none';
  } else {
    unreadDiv.textContent = '안읽음: ' + unreadUsers.join(' ');
    unreadDiv.style.display = '';
  }
}

let pendingMessages = new Map(); // 전송 중인 메시지 추적 (텍스트 -> 임시 ID)

function sendMessage() {
  hideChatMentionAutocomplete();
  const input = document.getElementById('messageInput');
  const text = input.value.trim();

  if (text && socket) {
    const mentionedUserIds = Object.entries(currentRoomUsers)
      .filter(([roomUserId, displayName]) => {
        if (!roomUserId || roomUserId === userId) return false;

        const mentionCandidates = [`@${roomUserId}`];
        if (displayName && displayName !== roomUserId) {
          mentionCandidates.push(`@${displayName}`);
        }

        return mentionCandidates.some((candidate) => text.includes(candidate));
      })
      .map(([roomUserId]) => roomUserId);

    console.log('메시지 전송:', { text, selectedEmoji, messageNotifyEnabled, mentionedUserIds });
    
    // 서버에 메시지 전송 (현재 이모티콘 정보도 함께 전송)
    socket.emit('message', { 
      text,
      emoji: selectedEmoji || null,
      notify: messageNotifyEnabled,
      mentionedUserIds
    });
    
    // 즉시 자신의 메시지를 표시 (낙관적 업데이트)
    const tempId = 'temp-' + Date.now();
    const tempMessage = {
      id: tempId,
      userId: userId,
      emoji: selectedEmoji,
      displayName: selectedEmoji || userId,
      text: text,
      timestamp: new Date().toISOString()
    };
    
    // 전송 중인 메시지로 등록
    pendingMessages.set(text, tempId);
    
    addMessage(tempMessage);
    
    input.value = '';
    stopTyping();
  }
}

function handleTyping() {
  if (!socket || !socket.connected || currentRoomType !== 'chat') return;

  if (!isTyping) {
    isTyping = true;
    socket.emit('typingStart');
  }

  clearTimeout(typingTimeout);
  typingTimeout = setTimeout(() => {
    stopTyping();
  }, 1000);
}

function stopTyping() {
  if (!socket || currentRoomType !== 'chat') {
    clearTimeout(typingTimeout);
    isTyping = false;
    return;
  }

  if (isTyping) {
    isTyping = false;
    socket.emit('typingStop');
  }
  clearTimeout(typingTimeout);
}

const typingUsers = new Map();

function showTypingIndicator(data) {
  if (!data?.userId) return;
  typingUsers.set(data.userId, data.displayName || data.userId);
  updateTypingIndicator();
}

function hideTypingIndicator(userId) {
  if (!userId) return;
  typingUsers.delete(userId);
  updateTypingIndicator();
}

function resetTypingIndicator() {
  typingUsers.clear();
  updateTypingIndicator();
}

function updateTypingIndicator() {
  const indicator = document.getElementById('typingIndicator');
  if (typingUsers.size > 0) {
    const users = Array.from(typingUsers, ([id, name]) => escapeHtml(participantDisplayName(id, name)));
    indicator.innerHTML = `<span class="typing-user">${users.join(', ')}${users.length > 1 ? '이' : '가'} 입력중</span><span class="typing-dots" aria-hidden="true"><span class="dot">.</span><span class="dot">.</span><span class="dot">.</span></span>`;
    indicator.classList.add('typing-active');
  } else {
    indicator.textContent = '';
    indicator.classList.remove('typing-active');
  }
}

function updateNotice(notice) {
  const noticeContent = document.getElementById('noticeContent');
  const answersSection = document.getElementById('answersSection');
  const answerInput = document.getElementById('answerInput');
  const noticeActions = document.getElementById('noticeActions');
  const answerTextInput = document.getElementById('answerText');

  if (notice) {
    const time = new Date(notice.timestamp).toLocaleString('ko-KR', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
    const isAuthor = notice.author === userId;
    
    // 공지 작성자 표시 (이모티콘이 있으면 이모티콘만, 없으면 userId)
    const authorDisplay = notice.authorDisplayName || notice.authorEmoji || notice.author;
    
    noticeContent.innerHTML = `
      <div class="notice-text" data-notice-id="${notice.id}">
        <strong style="font-size: 11px;">${escapeHtml(notice.text)}</strong>
        <div style="margin-top: 3px; font-size: 9px; color: rgba(255,255,255,0.6);">
          ${authorDisplay} | ${time}
        </div>
      </div>
    `;
    answerInput.style.display = 'flex';
    noticeActions.style.display = isAuthor ? 'flex' : 'none';
    answersSection.innerHTML = '';
    
    // 답변 입력 필드 초기화
    if (answerTextInput) {
      answerTextInput.value = '';
      answerTextInput.placeholder = '답변을 입력하세요...';
    }
  } else {
    noticeContent.innerHTML = '<p class="no-notice">공지가 없습니다.</p>';
    answerInput.style.display = 'none';
    noticeActions.style.display = 'none';
    answersSection.innerHTML = '';
    
    // 답변 입력 필드 초기화
    if (answerTextInput) {
      answerTextInput.value = '';
      answerTextInput.placeholder = '답변을 입력하세요...';
    }
  }
}

function updateAnswers(answers) {
  const answersSection = document.getElementById('answersSection');
  answersSection.innerHTML = '';

  answers.forEach(answer => {
    addAnswer(answer);
  });
  
  // 현재 사용자의 답변이 있는지 확인하여 입력 필드 업데이트
  const myAnswer = answers.find(a => a.nickname === nickname);
  const answerInput = document.getElementById('answerText');
  if (myAnswer && answerInput) {
    answerInput.value = myAnswer.text;
    answerInput.placeholder = '답변을 수정하세요...';
  } else if (answerInput) {
    answerInput.value = '';
    answerInput.placeholder = '답변을 입력하세요...';
  }
}

function addAnswer(answer) {
  const answersSection = document.getElementById('answersSection');
  
  // 기존 답변 제거 (같은 사용자의 답변이 이미 있으면)
  const existingAnswer = document.querySelector(`[data-answer-author="${answer.userId}"]`);
  if (existingAnswer) {
    existingAnswer.remove();
  }
  
  const answerDiv = document.createElement('div');
  answerDiv.className = 'sidebar-answer-item';
  answerDiv.dataset.answerId = answer.id;
  answerDiv.dataset.answerAuthor = answer.userId;

  const time = new Date(answer.timestamp).toLocaleTimeString('ko-KR', {
    hour: '2-digit',
    minute: '2-digit'
  });

  const isAuthor = answer.userId === userId;
  const actionsHTML = isAuthor ? `
    <div class="answer-actions" style="margin-top: 3px; display: flex; gap: 3px;">
      <button class="btn-answer-edit" data-answer-id="${answer.id}" style="font-size: 9px; padding: 2px 5px;">수정</button>
      <button class="btn-answer-delete" data-answer-id="${answer.id}" style="font-size: 9px; padding: 2px 5px;">삭제</button>
    </div>
  ` : '';

  // 답변 작성자 표시 (이모티콘이 있으면 이모티콘만, 없으면 userId)
  const displayName = answer.displayName || answer.emoji || answer.userId;
  const answerAuthorDisplay = participantNameMarkup('sidebar-answer-author', answer.userId, answer.emoji || answer.userId, Boolean(answer.emoji));

  answerDiv.innerHTML = `
    <div class="answer-content">
      ${answerAuthorDisplay}:
      <span class="answer-text" style="font-size: 10px;">${escapeHtml(answer.text)}</span>
      <span style="margin-left: 5px; font-size: 9px; color: rgba(255,255,255,0.5);">${time}</span>
    </div>
    ${actionsHTML}
  `;

  // 수정/삭제 버튼 이벤트 (작성자인 경우만)
  if (isAuthor) {
    answerDiv.querySelector('.btn-answer-edit').addEventListener('click', (e) => {
      const answerId = e.target.dataset.answerId;
      const answerText = answerDiv.querySelector('.answer-text').textContent;
      const newText = prompt('답변을 수정하세요:', answerText);
      if (newText && newText.trim()) {
        socket.emit('updateAnswer', { answerId, text: newText.trim() });
      }
    });

    answerDiv.querySelector('.btn-answer-delete').addEventListener('click', (e) => {
      const answerId = e.target.dataset.answerId;
      showConfirm('답변을 삭제하시겠습니까?', () => {
        socket.emit('deleteAnswer', { answerId });
      });
    });
  }

  answersSection.appendChild(answerDiv);
  answersSection.scrollTop = answersSection.scrollHeight;
}

function updateAnswerInList(answer) {
  const answerDiv = document.querySelector(`[data-answer-id="${answer.id}"]`);
  if (answerDiv) {
    const time = new Date(answer.timestamp).toLocaleTimeString('ko-KR', {
      hour: '2-digit',
      minute: '2-digit'
    });
    const answerText = answerDiv.querySelector('.answer-text');
    if (answerText) {
      answerText.textContent = answer.text;
    }
    const timeSpan = answerDiv.querySelector('.answer-content span:last-child');
    if (timeSpan) {
      timeSpan.textContent = time;
    }
    
    // 현재 사용자의 답변이면 입력 필드도 업데이트
    if (answer.nickname === nickname) {
      const answerInput = document.getElementById('answerText');
      if (answerInput) {
        answerInput.value = answer.text;
        answerInput.placeholder = '답변을 수정하세요...';
      }
    }
  }
}

function removeAnswerFromList(answerId) {
  const answerDiv = document.querySelector(`[data-answer-id="${answerId}"]`);
  if (answerDiv) {
    const isMyAnswer = answerDiv.dataset.answerAuthor === userId;
    answerDiv.remove();
    
    // 현재 사용자의 답변이 삭제되었으면 입력 필드 초기화
    if (isMyAnswer) {
      const answerInput = document.getElementById('answerText');
      if (answerInput) {
        answerInput.value = '';
        answerInput.placeholder = '답변을 입력하세요...';
      }
    }
  }
}

function submitAnswer() {
  const input = document.getElementById('answerText');
  const text = input.value.trim();

  if (text && socket) {
    socket.emit('addAnswer', { text });
    // 답변 제출 후 입력 필드 초기화
    input.value = '';
    input.placeholder = '답변을 수정하세요...';
  }
}

function isNearBottom(messagesContainer) {
  if (!messagesContainer) return true;
  const distanceFromBottom = messagesContainer.scrollHeight - messagesContainer.scrollTop - messagesContainer.clientHeight;
  return distanceFromBottom <= BOTTOM_SCROLL_THRESHOLD;
}

function updateScrollToBottomButton(show = false) {
  const messagesContainer = document.getElementById('messages');
  const scrollToBottomBtn = document.getElementById('scrollToBottomBtn');
  if (!messagesContainer || !scrollToBottomBtn) return;

  if (show && !isNearBottom(messagesContainer)) {
    scrollToBottomBtn.classList.add('show');
    return;
  }

  if (isNearBottom(messagesContainer)) {
    scrollToBottomBtn.classList.remove('show');
  }
}

function scrollToBottom(force = false) {
  const messagesContainer = document.getElementById('messages');
  if (!messagesContainer) return;

  if (force || isNearBottom(messagesContainer)) {
    messagesContainer.scrollTop = messagesContainer.scrollHeight;
  }
  updateScrollToBottomButton();
}

function restoreMessageInputState() {
  const input = document.getElementById('messageInput');
  if (!input) return;
  input.disabled = false;
  input.readOnly = false;
  input.focus();
}

function showNotification() {
  if (typeof ipcRenderer === 'undefined') {
    return;
  }

  if (!document.hasFocus()) {
    ipcRenderer.send('show-notification');
  }
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// 실시간 공유방 관련 함수들
let mentionAutocompleteIndex = -1;
let currentMentionQuery = '';

function handleLiveContentUpdate(text) {
  if (!socket || currentRoomType !== 'live') {
    return;
  }
  
  clearTimeout(liveContentUpdateTimeout);
  liveContentUpdateTimeout = setTimeout(() => {
    if (socket && socket.connected) {
      socket.emit('updateLiveContent', { text });
    }
  }, 300); // 300ms 디바운싱
}

function handleMentionInput(e) {
  const input = e.target;
  const text = input.value;
  const cursorPos = input.selectionStart;
  
  // @ 입력 감지
  const textBeforeCursor = text.substring(0, cursorPos);
  const lastAtIndex = textBeforeCursor.lastIndexOf('@');
  
  if (lastAtIndex !== -1) {
    // @ 이후에 공백이나 줄바꿈이 없어야 함
    const afterAt = textBeforeCursor.substring(lastAtIndex + 1);
    if (!afterAt.includes(' ') && !afterAt.includes('\n')) {
      const query = afterAt.toLowerCase();
      currentMentionQuery = query;
      showMentionAutocomplete(query);
      return;
    }
  }
  
  hideMentionAutocomplete();
}

function handleMentionKeydown(e) {
  const autocomplete = document.getElementById('mentionAutocomplete');
  if (!autocomplete || autocomplete.style.display === 'none') {
    return;
  }
  
  const items = autocomplete.querySelectorAll('.mention-item');
  if (items.length === 0) return;
  
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    mentionAutocompleteIndex = Math.min(mentionAutocompleteIndex + 1, items.length - 1);
    updateMentionAutocompleteSelection();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    mentionAutocompleteIndex = Math.max(mentionAutocompleteIndex - 1, -1);
    updateMentionAutocompleteSelection();
  } else if (e.key === 'Enter' || e.key === 'Tab') {
    e.preventDefault();
    if (mentionAutocompleteIndex >= 0 && mentionAutocompleteIndex < items.length) {
      selectMentionItem(items[mentionAutocompleteIndex]);
    }
  } else if (e.key === 'Escape') {
    hideMentionAutocomplete();
  }
}

function showMentionAutocomplete(query) {
  const autocomplete = document.getElementById('mentionAutocomplete');
  const liveInput = document.getElementById('liveInput');
  if (!autocomplete || !liveInput) return;
  
  // 구역이 있는 사용자 목록 가져오기
  const usersWithSections = getUsersWithSections();
  
  // 필터링
  const filtered = usersWithSections.filter(user => {
    if (query === '') return true;
    const displayName = participantDisplayName(user.userId, user.displayName || user.userId);
    return displayName.toLowerCase().includes(query) || user.userId.toLowerCase().includes(query);
  });
  
  if (filtered.length === 0 && query !== '') {
    hideMentionAutocomplete();
    return;
  }
  
  // 자동완성 목록 생성
  autocomplete.innerHTML = '';
  
  // "모든 사용자" 옵션 추가
  const allUsersItem = document.createElement('div');
  allUsersItem.className = 'mention-item';
  allUsersItem.dataset.mentionType = 'all';
  allUsersItem.innerHTML = `<span class="mention-emoji">📢</span><span class="mention-name">모든 사용자</span>`;
  allUsersItem.addEventListener('click', () => selectMentionItem(allUsersItem));
  autocomplete.appendChild(allUsersItem);
  
  // 사용자 목록 추가
  filtered.forEach((user, index) => {
    const item = document.createElement('div');
    item.className = 'mention-item';
    item.dataset.userId = user.userId;
    item.dataset.mentionType = 'user';
    const displayName = participantDisplayName(user.userId, user.displayName || user.userId);
    const hasEmoji = !participantAliases[user.userId] && user.emoji && /\p{Emoji}/u.test(user.emoji);
    item.innerHTML = hasEmoji
      ? `<span class="mention-emoji">${user.emoji}</span><span class="mention-name mention-id">${escapeHtml(user.userId)}</span>`
      : `<span class="mention-emoji">👤</span><span class="mention-name">${escapeHtml(displayName)}</span>`;
    item.addEventListener('click', () => selectMentionItem(item));
    autocomplete.appendChild(item);
  });
  
  // 위치 설정
  const rect = liveInput.getBoundingClientRect();
  autocomplete.style.top = `${rect.bottom + 5}px`;
  autocomplete.style.left = `${rect.left}px`;
  autocomplete.style.width = `${rect.width}px`;
  autocomplete.style.display = 'block';
  
  mentionAutocompleteIndex = -1;
  updateMentionAutocompleteSelection();
}

function getUsersWithSections() {
  const users = [];
  const liveSections = document.getElementById('liveSections');
  if (!liveSections) return users;
  
  // 모든 구역에서 사용자 정보 수집
  const userSet = new Set();
  liveSections.querySelectorAll('.live-section').forEach(section => {
    const userId = section.dataset.liveUser;
    if (userId && !userSet.has(userId)) {
      userSet.add(userId);
      const nicknameSpan = section.querySelector('.live-section-nickname');
      const emoji = nicknameSpan?.dataset.originalEmoji === 'true' ? nicknameSpan.dataset.originalName : null;
      const displayName = participantDisplayName(userId, emoji || userId);
      users.push({ userId, emoji, displayName });
    }
  });
  
  return users;
}

function updateMentionAutocompleteSelection() {
  const autocomplete = document.getElementById('mentionAutocomplete');
  if (!autocomplete) return;
  
  const items = autocomplete.querySelectorAll('.mention-item');
  items.forEach((item, index) => {
    if (index === mentionAutocompleteIndex) {
      item.classList.add('selected');
      item.scrollIntoView({ block: 'nearest' });
    } else {
      item.classList.remove('selected');
    }
  });
}

function selectMentionItem(item) {
  const liveInput = document.getElementById('liveInput');
  if (!liveInput) return;
  
  const text = liveInput.value;
  const cursorPos = liveInput.selectionStart;
  const textBeforeCursor = text.substring(0, cursorPos);
  const lastAtIndex = textBeforeCursor.lastIndexOf('@');
  
  if (lastAtIndex === -1) {
    hideMentionAutocomplete();
    return;
  }
  
  const mentionType = item.dataset.mentionType;
  let mentionText = '';
  
  if (mentionType === 'all') {
    mentionText = '@모든사용자';
  } else {
    const userId = item.dataset.userId;
    const displayName = item.querySelector('.mention-name').textContent;
    mentionText = `@${item.dataset.userId}`;
  }
  
  // @ 이후 텍스트를 mentionText로 교체
  const textAfterCursor = text.substring(cursorPos);
  const newText = text.substring(0, lastAtIndex) + mentionText + ' ' + textAfterCursor;
  liveInput.value = newText;
  
  // 커서 위치 설정
  const newCursorPos = lastAtIndex + mentionText.length + 1;
  liveInput.setSelectionRange(newCursorPos, newCursorPos);
  liveInput.focus();
  
  // 태깅 이벤트 전송
  if (socket && socket.connected) {
    if (mentionType === 'all') {
      socket.emit('mentionAll', { roomId: currentRoomId });
    } else {
      socket.emit('mentionUser', { 
        targetUserId: item.dataset.userId,
        roomId: currentRoomId
      });
    }
  }
  
  hideMentionAutocomplete();
  
  // 내용 업데이트
  handleLiveContentUpdate(newText);
}

function hideMentionAutocomplete() {
  const autocomplete = document.getElementById('mentionAutocomplete');
  if (autocomplete) {
    autocomplete.style.display = 'none';
    mentionAutocompleteIndex = -1;
    currentMentionQuery = '';
  }
}

// ── 채팅방 @ 자동완성 ──────────────────────────────────────────
let chatMentionIndex = -1;

function handleChatMentionInput(e) {
  const input = e.target;
  const text = input.value;
  const cursorPos = input.selectionStart;
  const textBeforeCursor = text.substring(0, cursorPos);
  const lastAtIndex = textBeforeCursor.lastIndexOf('@');

  if (lastAtIndex !== -1) {
    const afterAt = textBeforeCursor.substring(lastAtIndex + 1);
    if (!afterAt.includes(' ')) {
      showChatMentionAutocomplete(afterAt.toLowerCase());
      return;
    }
  }
  hideChatMentionAutocomplete();
}

function handleChatMentionKeydown(e) {
  const autocomplete = document.getElementById('chatMentionAutocomplete');
  if (!autocomplete || autocomplete.style.display === 'none') return;

  const items = autocomplete.querySelectorAll('.mention-item');
  if (items.length === 0) return;

  if (e.key === 'ArrowDown') {
    e.preventDefault();
    chatMentionIndex = Math.min(chatMentionIndex + 1, items.length - 1);
    updateChatMentionSelection(items);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    chatMentionIndex = Math.max(chatMentionIndex - 1, -1);
    updateChatMentionSelection(items);
  } else if (e.key === 'Enter' || e.key === 'Tab') {
    if (chatMentionIndex >= 0) {
      e.preventDefault();
      selectChatMentionItem(items[chatMentionIndex]);
    }
  } else if (e.key === 'Escape') {
    hideChatMentionAutocomplete();
  }
}

function showChatMentionAutocomplete(query) {
  const autocomplete = document.getElementById('chatMentionAutocomplete');
  const input = document.getElementById('messageInput');
  if (!autocomplete || !input) return;

  // currentRoomUsers + 자신 제외
  const allUsers = Object.entries(currentRoomUsers)
    .filter(([uid]) => uid !== userId)
    .map(([uid, displayName]) => ({ userId: uid, displayName: participantDisplayName(uid, displayName) }));

  const filtered = query === ''
    ? allUsers
    : allUsers.filter(u =>
        u.displayName.toLowerCase().includes(query) ||
        u.userId.toLowerCase().includes(query)
      );

  autocomplete.innerHTML = '';

  // 전체 태깅 항목
  const allItem = document.createElement('div');
  allItem.className = 'mention-item';
  allItem.dataset.mentionType = 'all';
  allItem.innerHTML = `<span class="mention-emoji">📢</span><span class="mention-name">모든 사용자</span>`;
  allItem.addEventListener('click', () => selectChatMentionItem(allItem));
  autocomplete.appendChild(allItem);

  filtered.forEach(u => {
    const item = document.createElement('div');
    item.className = 'mention-item';
    item.dataset.userId = u.userId;
    item.dataset.mentionType = 'user';
    // displayName이 이모티콘인지 텍스트인지 판단
    const isEmoji = !participantAliases[u.userId] && /\p{Emoji}/u.test(u.displayName) && u.displayName.length <= 4;
    item.innerHTML = isEmoji
      ? `<span class="mention-emoji">${u.displayName}</span><span class="mention-name mention-id">${escapeHtml(u.userId)}</span>`
      : `<span class="mention-emoji">👤</span><span class="mention-name">${escapeHtml(u.displayName)}</span>`;
    item.addEventListener('click', () => selectChatMentionItem(item));
    autocomplete.appendChild(item);
  });

  // 위치: input 바로 위
  const rect = input.getBoundingClientRect();
  autocomplete.style.display = 'block';
  // 높이를 먼저 렌더링해야 offsetHeight를 알 수 있음 — 다음 틱에 위치 설정
  requestAnimationFrame(() => {
    autocomplete.style.left = `${rect.left}px`;
    autocomplete.style.width = `${rect.width}px`;
    autocomplete.style.top = `${rect.top - autocomplete.offsetHeight - 4}px`;
  });

  chatMentionIndex = -1;
  updateChatMentionSelection(autocomplete.querySelectorAll('.mention-item'));
}

function updateChatMentionSelection(items) {
  items.forEach((item, i) => {
    item.classList.toggle('selected', i === chatMentionIndex);
    if (i === chatMentionIndex) item.scrollIntoView({ block: 'nearest' });
  });
}

function selectChatMentionItem(item) {
  const input = document.getElementById('messageInput');
  if (!input) return;

  const text = input.value;
  const cursorPos = input.selectionStart;
  const textBeforeCursor = text.substring(0, cursorPos);
  const lastAtIndex = textBeforeCursor.lastIndexOf('@');
  if (lastAtIndex === -1) { hideChatMentionAutocomplete(); return; }

  const mentionType = item.dataset.mentionType;
  const displayName = item.querySelector('.mention-name').textContent;
  const mentionText = mentionType === 'all' ? '@모든사용자' : `@${item.dataset.userId}`;

  const newText = text.substring(0, lastAtIndex) + mentionText + ' ' + text.substring(cursorPos);
  input.value = newText;
  const newCursor = lastAtIndex + mentionText.length + 1;
  input.setSelectionRange(newCursor, newCursor);
  input.focus();

  hideChatMentionAutocomplete();

}

function hideChatMentionAutocomplete() {
  const autocomplete = document.getElementById('chatMentionAutocomplete');
  if (autocomplete) {
    autocomplete.style.display = 'none';
    chatMentionIndex = -1;
  }
}

// 설정 관련 함수들
function showSettingsModal() {
  document.getElementById('settingsModal').classList.add('active');
}

function showThemeModal() {
  const themeModal = document.getElementById('themeModal');
  const themeRadios = themeModal.querySelectorAll('input[name="theme"]');
  
  // 현재 테마 선택
  themeRadios.forEach(radio => {
    if (radio.value === currentTheme) {
      radio.checked = true;
    }
  });
  
  const selectedRadio = Array.from(themeRadios).find(radio => radio.checked);
  document.getElementById('themeCurrentSelection').textContent = `현재: ${selectedRadio?.nextElementSibling.textContent || currentTheme}`;
  setOtherThemesVisible(false, false);
  themeModal.classList.add('active');
  (selectedRadio?.closest('[hidden]') ? document.getElementById('otherThemesBtn') : selectedRadio)?.focus();
}

function setOtherThemesVisible(visible, moveFocus = true) {
  document.getElementById('primaryThemeOptions').hidden = visible;
  const otherOptions = document.getElementById('otherThemeOptions');
  otherOptions.hidden = !visible;
  const openButton = document.getElementById('otherThemesBtn');
  openButton.setAttribute('aria-expanded', String(visible));
  if (moveFocus) {
    (visible ? otherOptions.querySelector('input:checked') || otherOptions.querySelector('input') : openButton).focus();
  }
}

function showUserInfoModal() {
  const userInfoModal = document.getElementById('userInfoModal');
  const userIdInput = document.getElementById('userInfoUserIdInput');
  const emojiInput = document.getElementById('userInfoEmojiInput');
  const emojiPreview = document.getElementById('userInfoEmojiPreview');
  selectedAppIcon = localStorage.getItem(APP_ICON_STORAGE_KEY) || '';
  
  // 현재 아이디 표시
  userIdInput.value = userId;
  
  // 현재 이모티콘 표시
  if (selectedEmoji) {
    emojiInput.value = selectedEmoji;
    emojiPreview.textContent = selectedEmoji;
  } else {
    emojiInput.value = '';
    emojiPreview.textContent = '이모티콘을 선택하거나 입력하세요 (선택사항)';
  }
  
  // 이모티콘 피커 초기화
  initEmojiPicker('userInfoEmojiPicker', 'userInfoEmojiInput', 'userInfoEmojiPreview');
  renderAppIconPicker('userInfoAppIconPicker', 'userInfoAppIconPreview');
  
  userInfoModal.classList.add('active');
}

function initEmojiPicker(pickerId, inputId, previewId) {
  const emojiPicker = document.getElementById(pickerId);
  const emojiInput = document.getElementById(inputId);
  const emojiPreview = document.getElementById(previewId);
  
  if (!emojiPicker || !emojiInput || !emojiPreview) return;
  
  // 기존 이모티콘 제거
  emojiPicker.innerHTML = '';
  
  // 이모티콘 목록 생성
  const emojis = ['😀', '😃', '😄', '😁', '😆', '😅', '🤣', '😂', '🙂', '🙃', '😉', '😊', '😇', '🥰', '😍', '🤩', '😘', '😗', '😚', '😙', '😋', '😛', '😜', '🤪', '😝', '🤑', '🤗', '🤭', '🤫', '🤔', '🤐', '🤨', '😐', '😑', '😶', '😏', '😒', '🙄', '😬', '🤥', '😌', '😔', '😪', '🤤', '😴', '😷', '🤒', '🤕', '🤢', '🤮', '🤧', '🥵', '🥶', '😵', '🤯', '🤠', '🥳', '😎', '🤓', '🧐', '😕', '😟', '🙁', '☹️', '😮', '😯', '😲', '😳', '🥺', '😦', '😧', '😨', '😰', '😥', '😢', '😭', '😱', '😖', '😣', '😞', '😓', '😩', '😫', '🥱', '😤', '😡', '😠', '🤬', '😈', '👿', '💀', '☠️', '💩', '🤡', '👹', '👺', '👻', '👽', '👾', '🤖', '😺', '😸', '😹', '😻', '😼', '😽', '🙀', '😿', '😾'];
  
  emojis.forEach(emoji => {
    const btn = document.createElement('button');
    btn.className = 'emoji-btn';
    btn.textContent = emoji;
    btn.addEventListener('click', () => {
      emojiInput.value = emoji;
      emojiPreview.textContent = emoji;
      emojiPicker.querySelectorAll('.emoji-btn').forEach(b => b.classList.remove('selected'));
      btn.classList.add('selected');
    });
    emojiPicker.appendChild(btn);
  });
  
  // 직접 입력 이벤트 (기존 리스너 제거 후 새로 추가)
  const inputHandler = (e) => {
    const inputValue = e.target.value.trim();
    if (inputValue) {
      emojiPreview.textContent = inputValue;
      emojiPicker.querySelectorAll('.emoji-btn').forEach(btn => btn.classList.remove('selected'));
    }
  };
  
  // 기존 이벤트 리스너 제거를 위해 새 요소로 교체
  emojiInput.removeEventListener('input', inputHandler);
  emojiInput.addEventListener('input', inputHandler);
}

function updateUserInfo() {
  const emojiInput = document.getElementById('userInfoEmojiInput');
  if (!emojiInput) return;
  
  const newEmoji = emojiInput.value.trim();
  
  console.log('이모티콘 업데이트:', { oldEmoji: selectedEmoji, newEmoji });
  
  // 이모티콘 업데이트
  const oldEmoji = selectedEmoji;
  selectedEmoji = newEmoji || null;
  
  console.log('selectedEmoji 업데이트됨:', selectedEmoji);
  
  // localStorage에 저장
  if (selectedEmoji) {
    localStorage.setItem('selectedEmoji', selectedEmoji);
  } else {
    localStorage.removeItem('selectedEmoji');
  }
  applySelectedAppIcon();
  
  // 서버에 사용자 정보 업데이트 요청
  if (socket && socket.connected) {
    console.log('서버에 updateUserInfo 전송:', { userId, emoji: selectedEmoji });
    socket.emit('updateUserInfo', { 
      userId: userId,
      emoji: selectedEmoji 
    });
  } else {
    console.error('소켓이 연결되지 않음');
  }
  
  // 이전 메시지들의 이모티콘 업데이트
  updateMessagesEmoji(oldEmoji, selectedEmoji);
  
  // 실시간 공유방의 이모티콘 업데이트
  updateLiveSectionsEmoji(oldEmoji, selectedEmoji);
  
  document.getElementById('userInfoModal').classList.remove('active');
}

function updateMessagesEmoji(oldEmoji, newEmoji) {
  const messages = document.querySelectorAll('.message');
  messages.forEach(message => {
    const messageUserId = message.dataset.userId;
    
    // 현재 사용자의 메시지만 업데이트
    if (messageUserId === userId) {
      const nicknameSpan = message.querySelector('.message-nickname');
      if (nicknameSpan) {
        if (newEmoji) {
          nicknameSpan.className = 'message-nickname emoji-nickname';
          nicknameSpan.textContent = newEmoji;
        } else {
          nicknameSpan.className = 'message-nickname text-nickname';
          nicknameSpan.textContent = userId;
          nicknameSpan.style.color = generateUserColor(userId);
        }
      }
    }
  });
}

function updateLiveSectionsEmoji(oldEmoji, newEmoji) {
  const liveSections = document.getElementById('liveSections');
  if (!liveSections) return;
  
  const userSections = liveSections.querySelectorAll(`[data-live-user="${userId}"]`);
  userSections.forEach(section => {
    const nicknameSpan = section.querySelector('.live-section-nickname');
    if (nicknameSpan) {
      if (newEmoji) {
        nicknameSpan.className = 'live-section-nickname emoji-nickname';
        nicknameSpan.textContent = newEmoji;
      } else {
        nicknameSpan.className = 'live-section-nickname text-nickname';
        nicknameSpan.textContent = userId;
        nicknameSpan.style.color = generateUserColor(userId);
      }
    }
  });
}

function applyTheme(theme = null, save = true) {
  if (theme) {
    currentTheme = theme;
  }
  
  const body = document.body;
  const appContainer = document.querySelector('.app-container');
  
  // 기존 테마 클래스 제거
  body.classList.remove('theme-default', 'theme-dark', 'theme-terminal', 'theme-notepad', 'theme-notepad-dark', 'theme-transparent', 'theme-transparent-dark');
  appContainer.classList.remove('theme-default', 'theme-dark', 'theme-terminal', 'theme-notepad', 'theme-notepad-dark', 'theme-transparent', 'theme-transparent-dark');

  // 새 테마 클래스 추가
  body.classList.add(`theme-${currentTheme}`);
  appContainer.classList.add(`theme-${currentTheme}`);

  // 투명 미니 모드 토글
  if (ipcRenderer) {
    ipcRenderer.send('set-mini-mode', currentTheme === 'transparent' || currentTheme === 'transparent-dark');
  }

  // localStorage에 저장
  if (save) {
    localStorage.setItem('theme', currentTheme);
    document.getElementById('themeModal').classList.remove('active');
  }
}

// 테마 적용 함수 (모달에서 호출)
function applyThemeFromModal() {
  const selectedTheme = document.querySelector('input[name="theme"]:checked')?.value;
  if (selectedTheme) {
    applyTheme(selectedTheme, true);
  }
}

function displayLiveContentBySections(liveContent, sectionsList) {
  const liveSections = document.getElementById('liveSections');
  if (!liveSections) return;
  
  // 기존 순서 저장 (드래그 앤 드롭 순서 유지)
  const existingOrder = Array.from(liveSections.children)
    .map(child => child.dataset.sectionId)
    .filter(id => id && sectionsList.some(s => s.id === id)); // 삭제된 구역 제외
  
  // 삭제된 구역 제거 (sectionsList에 없는 구역)
  Array.from(liveSections.children).forEach(child => {
    const sectionId = child.dataset.sectionId;
    if (sectionId && !sectionsList.some(s => s.id === sectionId)) {
      child.remove();
    }
  });
  
  // 기존 구역 ID 수집 (삭제되지 않은 것만)
  const existingSectionIds = new Set(
    Array.from(liveSections.children)
      .map(child => child.dataset.sectionId)
      .filter(id => id && sectionsList.some(s => s.id === id))
  );

  // 구역별로 그룹화
  const contentBySection = {};
  Object.keys(liveContent).forEach(userId => {
    const content = liveContent[userId];
    // content가 객체인 경우와 문자열인 경우 모두 처리
    const sectionId = (typeof content === 'object' && content.sectionId) ? content.sectionId : '';
    const text = (typeof content === 'object' && content.text !== undefined) ? content.text : (typeof content === 'string' ? content : '');
    
    if (!contentBySection[sectionId]) {
      contentBySection[sectionId] = [];
    }
    // 서버에서 받은 데이터에서 userInfo 추출 (없으면 기본값)
    const userInfo = {
      userId,
      emoji: (typeof content === 'object' && content.emoji) ? content.emoji : null,
      displayName: (typeof content === 'object' && content.displayName) ? content.displayName : (content.emoji || userId),
      text
    };
    contentBySection[sectionId].push(userInfo);
  });

  // 구역 목록이 없으면 빈 배열로 처리
  if (!sectionsList || sectionsList.length === 0) {
    return;
  }

  // 기존 순서를 유지하면서 구역 표시
  const orderedSections = existingOrder.length > 0 
    ? existingOrder.map(id => sectionsList.find(s => s.id === id)).filter(Boolean)
        .concat(sectionsList.filter(s => !existingOrder.includes(s.id)))
    : sectionsList;

  orderedSections.forEach(section => {
    // 이미 존재하는 구역은 건너뛰기 (내용만 업데이트)
    if (existingSectionIds.has(section.id)) {
      const existingSection = document.querySelector(`[data-section-id="${section.id}"]`);
      if (existingSection) {
        // 삭제 버튼 이벤트 리스너 확인 및 재등록
        const deleteBtn = existingSection.querySelector('.btn-section-group-delete');
        if (deleteBtn) {
          // 기존 이벤트 리스너 제거 후 재등록
          const newDeleteBtn = deleteBtn.cloneNode(true);
          deleteBtn.parentNode.replaceChild(newDeleteBtn, deleteBtn);
          newDeleteBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const sectionIdToDelete = e.target.dataset.sectionId || section.id;
            console.log('구역 삭제 버튼 클릭:', sectionIdToDelete, '현재 구역 ID:', section.id);
            showConfirm('구역을 삭제하시겠습니까? 구역의 모든 내용이 삭제됩니다.', () => {
              console.log('구역 삭제 요청 전송:', sectionIdToDelete);
              socket.emit('deleteSection', { sectionId: sectionIdToDelete });
            });
          });
        }
        
        // 기존 구역의 내용만 업데이트
        const usersInSection = contentBySection[section.id] || [];
        const existingUserSections = existingSection.querySelectorAll('.live-section');
        const existingUserNicknames = new Set(Array.from(existingUserSections).map(s => s.dataset.liveUser));
        
        // 새로운 사용자 섹션 추가
        usersInSection.forEach((userInfo) => {
          const { userId: contentUserId, text } = userInfo;
          if (!existingUserNicknames.has(contentUserId)) {
            const userSection = createUserSection(contentUserId, text, section.id, section.owner === contentUserId, userInfo);
            existingSection.appendChild(userSection);
          } else {
            // 기존 사용자 섹션 내용 업데이트
            const userSection = existingSection.querySelector(`[data-live-user="${contentUserId}"]`);
            if (userSection) {
              const contentDiv = userSection.querySelector('.live-section-content');
              if (contentDiv) {
                contentDiv.innerHTML = text && text.trim() ? escapeHtml(text).replace(/\n/g, '<br>') : '<span class="empty-content">(비어있음)</span>';
              }
              // 표시 이름 업데이트
              if (userInfo) {
                const nicknameSpan = userSection.querySelector('.live-section-nickname');
                if (nicknameSpan) {
                  setParticipantName(nicknameSpan, contentUserId, userInfo.emoji || contentUserId, Boolean(userInfo.emoji));
                }
              }
            }
          }
        });
        
        // 빈 구역 표시
        if (usersInSection.length === 0) {
          const emptySection = existingSection.querySelector('.section-empty');
          if (!emptySection) {
            const emptyDiv = document.createElement('div');
            emptyDiv.className = 'section-empty';
            emptyDiv.textContent = '아직 내용이 없습니다';
            existingSection.appendChild(emptyDiv);
          }
        } else {
          const emptySection = existingSection.querySelector('.section-empty');
          if (emptySection) {
            emptySection.remove();
          }
        }
      }
      return; // 기존 구역은 건너뛰기
    }
    
    // 새 구역 생성
    const sectionDiv = document.createElement('div');
    sectionDiv.className = 'section-group';
    sectionDiv.dataset.sectionId = section.id;
    sectionDiv.draggable = true;
    
    const sectionHeader = document.createElement('div');
    sectionHeader.className = 'section-group-header';
    // 모든 사용자가 삭제 가능
    const deleteButton = `<button class="btn-section-group-delete" data-section-id="${section.id}" title="구역 삭제">🗑️</button>`;
    sectionHeader.innerHTML = `<span class="drag-handle">☰</span><h4>${escapeHtml(section.name)}</h4>${deleteButton}`;
    sectionDiv.appendChild(sectionHeader);

    // 삭제 버튼 이벤트 (모든 사용자가 삭제 가능)
    const deleteBtn = sectionHeader.querySelector('.btn-section-group-delete');
    if (deleteBtn) {
      deleteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        // 버튼의 data-section-id 또는 부모 요소의 data-section-id 사용
        let sectionIdToDelete = e.target.dataset.sectionId || 
                                e.target.closest('.section-group')?.dataset.sectionId || 
                                section.id;
        
        // sectionDiv의 data-section-id도 확인
        if (!sectionIdToDelete || sectionIdToDelete === 'undefined') {
          const sectionGroup = e.target.closest('.section-group');
          if (sectionGroup) {
            sectionIdToDelete = sectionGroup.dataset.sectionId || section.id;
          }
        }
        
        console.log('구역 삭제 버튼 클릭:', sectionIdToDelete, '현재 구역 ID:', section.id);
        console.log('버튼의 data-section-id:', e.target.dataset.sectionId);
        console.log('부모 요소의 data-section-id:', e.target.closest('.section-group')?.dataset.sectionId);
        
        showConfirm('구역을 삭제하시겠습니까? 구역의 모든 내용이 삭제됩니다.', () => {
          console.log('구역 삭제 요청 전송:', sectionIdToDelete, '타입:', typeof sectionIdToDelete);
          socket.emit('deleteSection', { sectionId: sectionIdToDelete });
        });
      });
    }

    // 드래그 이벤트
    sectionDiv.addEventListener('dragstart', (e) => {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/html', sectionDiv.outerHTML);
      e.dataTransfer.setData('text/plain', section.id);
      sectionDiv.classList.add('dragging');
    });

    sectionDiv.addEventListener('dragend', () => {
      sectionDiv.classList.remove('dragging');
    });

    sectionDiv.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const afterElement = getDragAfterElement(liveSections, e.clientY);
      if (afterElement == null) {
        liveSections.appendChild(sectionDiv);
      } else {
        liveSections.insertBefore(sectionDiv, afterElement);
      }
    });

    sectionDiv.addEventListener('drop', (e) => {
      e.preventDefault();
      updateSectionOrder();
    });

    const usersInSection = contentBySection[section.id] || [];
    usersInSection.forEach((userInfo) => {
      const { userId: contentUserId, text } = userInfo;
      const userSection = createUserSection(contentUserId, text, section.id, section.owner === contentUserId, userInfo);
      sectionDiv.appendChild(userSection);
    });

    // 구역에 사용자가 없어도 구역은 표시 (내용이 비어있어도 유지)
    if (usersInSection.length === 0) {
      const emptySection = document.createElement('div');
      emptySection.className = 'section-empty';
      emptySection.textContent = '아직 내용이 없습니다';
      sectionDiv.appendChild(emptySection);
    }

    liveSections.appendChild(sectionDiv);
  });
}

function getDragAfterElement(container, y) {
  const draggableElements = [...container.querySelectorAll('.section-group:not(.dragging)')];
  
  return draggableElements.reduce((closest, child) => {
    const box = child.getBoundingClientRect();
    const offset = y - box.top - box.height / 2;
    
    if (offset < 0 && offset > closest.offset) {
      return { offset: offset, element: child };
    } else {
      return closest;
    }
  }, { offset: Number.NEGATIVE_INFINITY }).element;
}

function updateSectionOrder() {
  const liveSections = document.getElementById('liveSections');
  if (!liveSections) return;
  
  const sectionOrder = Array.from(liveSections.children)
    .map(child => child.dataset.sectionId)
    .filter(id => id);
  
  if (socket && socket.connected) {
    socket.emit('reorderSections', { sectionOrder });
  }
}

function createUserSection(userId, text, sectionId, isOwner, userInfo = null) {
  const section = document.createElement('div');
  section.className = 'live-section';
  section.dataset.liveUser = userId;
  section.dataset.sectionId = sectionId;
  
  // 표시 이름 (이모티콘이 있으면 이모티콘만, 없으면 userId)
  const displayName = (userInfo && userInfo.displayName) || (userInfo && userInfo.emoji) || userId;
  const nicknameDisplay = participantNameMarkup('live-section-nickname', userId, (userInfo && userInfo.emoji) || userId, Boolean(userInfo && userInfo.emoji));
  
  section.innerHTML = `
    <div class="live-section-header">
      ${nicknameDisplay}
    </div>
    <div class="live-section-content">${text && text.trim() ? escapeHtml(text).replace(/\n/g, '<br>') : '<span class="empty-content">(비어있음)</span>'}</div>
  `;
  
  return section;
}

function updateLiveContentSection(userId, text, sectionId, userInfo = null) {
  if (currentRoomType !== 'live') return;
  
  // 기존 섹션 찾기
  let userSection = document.querySelector(`[data-live-user="${userId}"]`);
  
  if (!userSection) {
    // 새 사용자 섹션 생성
    let sectionGroup = document.querySelector(`[data-section-id="${sectionId}"]`);
    
    if (!sectionGroup && sectionId) {
      // 구역이 없으면 임시로 생성 (서버에서 sectionsUpdated가 올 때까지)
      const liveSections = document.getElementById('liveSections');
      if (!liveSections) return;
      
      sectionGroup = document.createElement('div');
      sectionGroup.className = 'section-group';
      sectionGroup.dataset.sectionId = sectionId;
      sectionGroup.draggable = true;
      
      // 임시 구역 헤더 생성
      const sectionHeader = document.createElement('div');
      sectionHeader.className = 'section-group-header';
      // 모든 사용자가 삭제 가능
      const displayName = (userInfo && userInfo.displayName) || userId;
      const deleteButton = `<button class="btn-section-group-delete" data-section-id="${sectionId}" title="구역 삭제">🗑️</button>`;
      sectionHeader.innerHTML = `<span class="drag-handle">☰</span><h4>${escapeHtml(displayName)}</h4>${deleteButton}`;
      sectionGroup.appendChild(sectionHeader);
      
      // 삭제 버튼 이벤트 (모든 사용자가 삭제 가능)
      const deleteBtn = sectionHeader.querySelector('.btn-section-group-delete');
      if (deleteBtn) {
        deleteBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const sectionIdToDelete = e.target.dataset.sectionId;
          showConfirm('구역을 삭제하시겠습니까? 구역의 모든 내용이 삭제됩니다.', () => {
            socket.emit('deleteSection', { sectionId: sectionIdToDelete });
          });
        });
      }
      
      // 드래그 이벤트 추가
      sectionGroup.addEventListener('dragstart', (e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/html', sectionGroup.outerHTML);
        e.dataTransfer.setData('text/plain', sectionId);
        sectionGroup.classList.add('dragging');
      });
      
      sectionGroup.addEventListener('dragend', () => {
        sectionGroup.classList.remove('dragging');
      });
      
      sectionGroup.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const afterElement = getDragAfterElement(liveSections, e.clientY);
        if (afterElement == null) {
          liveSections.appendChild(sectionGroup);
        } else {
          liveSections.insertBefore(sectionGroup, afterElement);
        }
      });
      
      sectionGroup.addEventListener('drop', (e) => {
        e.preventDefault();
        updateSectionOrder();
      });
      
      liveSections.appendChild(sectionGroup);
      
      // sections 배열에도 임시로 추가 (나중에 sectionsUpdated로 업데이트됨)
      if (!sections.find(s => s.id === sectionId)) {
        sections.push({
          id: sectionId,
          name: displayName,
          owner: userId,
          userCount: 1
        });
      }
    }
    
    if (sectionGroup) {
      const emptySection = sectionGroup.querySelector('.section-empty');
      if (emptySection) {
        emptySection.remove();
      }
      
      const section = sections.find(s => s.id === sectionId);
      const isOwner = section && section.owner === userId;
      userSection = createUserSection(userId, text, sectionId, isOwner, userInfo);
      sectionGroup.appendChild(userSection);
    }
  } else {
    // 기존 섹션 업데이트
    const contentDiv = userSection.querySelector('.live-section-content');
    if (contentDiv) {
      contentDiv.innerHTML = text && text.trim() ? escapeHtml(text).replace(/\n/g, '<br>') : '<span class="empty-content">(비어있음)</span>';
    }
    // 표시 이름 업데이트 (userInfo가 있는 경우)
    if (userInfo) {
      const nicknameSpan = userSection.querySelector('.live-section-nickname');
      if (nicknameSpan) {
        setParticipantName(nicknameSpan, userId, userInfo.emoji || userId, Boolean(userInfo.emoji));
      }
    }
    
    // 구역이 변경된 경우 이동
    if (userSection.dataset.sectionId !== sectionId) {
      const oldGroup = userSection.parentElement;
      userSection.remove();
      userSection.dataset.sectionId = sectionId;
      
      let newGroup = document.querySelector(`[data-section-id="${sectionId}"]`);
      if (!newGroup) {
        const section = sections.find(s => s.id === sectionId);
        if (section) {
          newGroup = document.createElement('div');
          newGroup.className = 'section-group';
          newGroup.dataset.sectionId = sectionId;
          // 모든 사용자가 삭제 가능
          const deleteButton = `<button class="btn-section-group-delete" data-section-id="${sectionId}" title="구역 삭제">🗑️</button>`;
          newGroup.innerHTML = `<div class="section-group-header"><h4>${escapeHtml(section.name)}</h4>${deleteButton}</div>`;
          
          // 삭제 버튼 이벤트 (모든 사용자가 삭제 가능)
          newGroup.querySelector('.btn-section-group-delete')?.addEventListener('click', (e) => {
            const sectionIdToDelete = e.target.dataset.sectionId;
            showConfirm('구역을 삭제하시겠습니까? 구역의 모든 내용이 삭제됩니다.', () => {
              socket.emit('deleteSection', { sectionId: sectionIdToDelete });
            });
          });
          
          const liveSections = document.getElementById('liveSections');
          liveSections.appendChild(newGroup);
        }
      }
      if (newGroup) {
        const emptySection = newGroup.querySelector('.section-empty');
        if (emptySection) {
          emptySection.remove();
        }
        newGroup.appendChild(userSection);
      }
    }
  }
}

