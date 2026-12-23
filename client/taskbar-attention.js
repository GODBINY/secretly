const { spawn } = require('child_process');
const path = require('path');

// Electron/Chromium flashFrame(true) may use FLASHW_ALL (caption + taskbar).
// Request FLASHW_TRAY explicitly so the window caption/Alt+Tab preview is untouched.
function taskbarScript(handle, ownerPid) {
  if (!/^\d+$/.test(handle) || !Number.isInteger(ownerPid) || ownerPid <= 0) {
    throw new TypeError('Invalid window identity');
  }
  return `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition '
using System;
using System.Runtime.InteropServices;
public static class SecretlyTaskbar {
  [StructLayout(LayoutKind.Sequential)] public struct FLASHWINFO {
    public uint cbSize; public IntPtr hwnd; public uint dwFlags; public uint uCount; public uint dwTimeout;
  }
  [DllImport("user32.dll")] static extern bool FlashWindowEx(ref FLASHWINFO info);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  public static void Notify(long handle, uint expectedPid) {
    IntPtr hwnd = new IntPtr(handle);
    uint ownerPid;
    GetWindowThreadProcessId(hwnd, out ownerPid);
    if (ownerPid != expectedPid || GetForegroundWindow() == hwnd) return;
    FLASHWINFO info = new FLASHWINFO();
    info.cbSize = (uint)Marshal.SizeOf(typeof(FLASHWINFO));
    info.hwnd = hwnd;
    info.dwFlags = 2; // FLASHW_TRAY only; never FLASHW_CAPTION or FLASHW_ALL.
    info.uCount = 4;
    FlashWindowEx(ref info);
  }
}'
[SecretlyTaskbar]::Notify(${handle}, ${ownerPid})
`;
}

function createTaskbarAttention({ platform = process.platform, launch = spawn, ownerPid = process.pid,
  systemRoot = process.env.SystemRoot || 'C:\\Windows', warn = console.warn } = {}) {
  let child = null;
  return {
    start(win) {
      if (platform !== 'win32' || child || win.isFocused()) return;
      try {
        const nativeHandle = win.getNativeWindowHandle();
        const handle = (nativeHandle.length === 8 ? nativeHandle.readBigUInt64LE() : BigInt(nativeHandle.readUInt32LE())).toString();
        const command = Buffer.from(taskbarScript(handle, ownerPid), 'utf16le').toString('base64');
        const running = launch(path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
          ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', command],
          { windowsHide: true, stdio: 'ignore', timeout: 10000 });
        child = running;
        running.on('error', () => warn('Taskbar notification unavailable; keeping the unread title indicator.'));
        running.on('close', code => {
          if (child !== running) return;
          child = null;
          if (code) warn('Taskbar notification unavailable; keeping the unread title indicator.');
        });
      } catch {
        warn('Taskbar notification unavailable; keeping the unread title indicator.');
      }
    },
    stop(win) {
      if (child) { child.kill(); child = null; }
      // Electron uses FLASHW_STOP on Windows; this does not request attention.
      if (platform === 'win32' && win) win.flashFrame(false);
    }
  };
}

module.exports = { createTaskbarAttention, taskbarScript };
