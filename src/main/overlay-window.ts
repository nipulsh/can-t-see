import type { BrowserWindowConstructorOptions } from 'electron';
import { APP_NAME } from '../shared/types';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Direction = 'up' | 'down' | 'left' | 'right';

export const OVERLAY_SIZE = { width: 580, height: 560 };
const TOP_MARGIN = 24;

export function overlayWindowOptions(
  preloadPath: string,
  workArea: Rect,
  platform: NodeJS.Platform,
): BrowserWindowConstructorOptions {
  return {
    title: APP_NAME,
    width: OVERLAY_SIZE.width,
    height: OVERLAY_SIZE.height,
    minWidth: 360,
    minHeight: 220,
    x: workArea.x + Math.round((workArea.width - OVERLAY_SIZE.width) / 2),
    y: workArea.y + TOP_MARGIN,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: true,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    show: false,
    // A tool window on Windows: no taskbar button and not listed in Alt+Tab.
    ...(platform === 'win32' ? { type: 'toolbar' } : {}),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  };
}

export interface OverlayWindowLike {
  setContentProtection(enable: boolean): void;
  setAlwaysOnTop(flag: boolean, level?: 'screen-saver'): void;
  setSkipTaskbar(skip: boolean): void;
  setVisibleOnAllWorkspaces(visible: boolean, options?: { visibleOnFullScreen?: boolean }): void;
}

export function applyOverlayBehavior(win: OverlayWindowLike, platform: NodeJS.Platform): void {
  // Windows: SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE). macOS: NSWindow.sharingType = none.
  win.setContentProtection(true);
  // 'screen-saver' is the highest level, so the overlay stays above full-screen apps.
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setSkipTaskbar(true);
  if (platform === 'darwin') win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

export function moveBounds(bounds: Rect, direction: Direction, step: number, workArea: Rect): Rect {
  const dx = direction === 'left' ? -step : direction === 'right' ? step : 0;
  const dy = direction === 'up' ? -step : direction === 'down' ? step : 0;
  return {
    ...bounds,
    x: clamp(bounds.x + dx, workArea.x, workArea.x + workArea.width - bounds.width),
    y: clamp(bounds.y + dy, workArea.y, workArea.y + workArea.height - bounds.height),
  };
}

export function setClickThrough(
  win: { setIgnoreMouseEvents(ignore: boolean, options?: { forward?: boolean }): void },
  enabled: boolean,
): void {
  if (enabled) win.setIgnoreMouseEvents(true, { forward: true });
  else win.setIgnoreMouseEvents(false);
}
