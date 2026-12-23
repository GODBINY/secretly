const { app, BrowserWindow, ipcMain, Notification, nativeImage } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const { createSummaryVault, sendSummary } = require('./summary-vault');
const { createTaskbarAttention } = require('./taskbar-attention');
const taskbarAttention = createTaskbarAttention();
let summaryVault;

// Allow self-signed certs (existing behavior).
app.commandLine.appendSwitch('ignore-certificate-errors');

let mainWindow;
let pendingNotification = null;
let isMiniMode = false;
const BASE_TITLE = '🤔';
const NORMAL_SIZE = { width: 900, height: 700 };
const MINI_SIZE = { width: 360, height: 520 };

function applyNativeAppIcon(iconImage) {
  if (!iconImage || iconImage.isEmpty()) return;

  if (process.platform === 'darwin' && app.dock?.setIcon) {
    app.dock.setIcon(iconImage);
  }

  if (mainWindow && typeof mainWindow.setIcon === 'function') {
    mainWindow.setIcon(iconImage);
  }
}

async function applyWindowIcon(iconPath) {
  if (!iconPath) {
    try {
      const defaultIcon = await app.getFileIcon(process.execPath, { size: 'normal' });
      applyNativeAppIcon(defaultIcon);
    } catch (error) {
      console.error('기본 앱 아이콘을 복원하지 못했습니다.', error);
    }
    return;
  }

  const iconImage = nativeImage.createFromPath(iconPath);
  applyNativeAppIcon(iconImage);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: NORMAL_SIZE.width,
    height: NORMAL_SIZE.height,
    minWidth: 400,
    minHeight: 300,
    transparent: true,
    frame: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      webSecurity: false,
      partition: 'persist:secretly-chat'
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  mainWindow.webContents.on('did-finish-load', () => {
    mainWindow.focus();
  });

  // mainWindow.webContents.openDevTools();

  mainWindow.on('closed', () => {
    taskbarAttention.stop();
    pendingNotification = null;
    mainWindow = null;
  });

  // 사용자가 창으로 돌아오면 수신 인디케이터 제거.
  mainWindow.on('focus', () => {
    if (!mainWindow) return;
    taskbarAttention.stop(mainWindow);
    if (pendingNotification) {
      pendingNotification = null;
      mainWindow.setTitle(BASE_TITLE);
    }
  });
}

app.whenReady().then(() => {
  summaryVault = createSummaryVault({ directory: path.join(app.getPath('userData'), 'summary-tokens'), safeStorage: require('electron').safeStorage, send: sendSummary });
  ipcMain.handle('private-summary', (event, payload) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame || event.senderFrame.url !== pathToFileURL(path.join(__dirname, 'index.html')).href) return { ok: false, code: 'ACCESS_DENIED' };
    return summaryVault(payload || {});
  });
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// 커스텀 윈도우 컨트롤
ipcMain.on('window-close', () => { mainWindow?.close(); });
ipcMain.on('window-minimize', () => { mainWindow?.minimize(); });
ipcMain.on('window-maximize', () => {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
});

// 투명 미니 모드
ipcMain.on('set-mini-mode', (_, mini) => {
  if (!mainWindow) return;
  isMiniMode = mini;
  if (mini) {
    mainWindow.setSize(MINI_SIZE.width, MINI_SIZE.height);
  } else {
    mainWindow.setSize(NORMAL_SIZE.width, NORMAL_SIZE.height);
  }
});

// 작업표시줄만 알리고 제목 표시는 합친다. 창/캡션 깜빡임은 요청하지 않는다.
function markPendingNotification(mention = false) {
  if (!mainWindow || mainWindow.isFocused()) return;
  const next = mention ? 'mention' : 'message';
  if (pendingNotification === next || pendingNotification === 'mention') return;
  if (!pendingNotification) taskbarAttention.start(mainWindow);
  pendingNotification = next;
  mainWindow.setTitle((mention ? '🔵 ' : '● ') + BASE_TITLE);
}

ipcMain.on('show-notification', () => {
  markPendingNotification();
});

// 태그 알림: 비강제 제목 표시와 기존 무음 알림 유지.
ipcMain.on('show-mention', () => {
  if (!mainWindow) return;
  markPendingNotification(true);
  if (Notification.isSupported()) {
    new Notification({ title: '새로운 일정 알림', silent: true }).show();
  }
});

ipcMain.on('set-app-icon', (_, iconPath) => {
  void applyWindowIcon(iconPath);
});
