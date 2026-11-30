import { describe, expect, it, vi } from 'vitest';
import {
  applyOverlayBehavior,
  moveBounds,
  overlayWindowOptions,
  OVERLAY_SIZE,
  setClickThrough,
} from '../../../src/main/overlay-window';

const workArea = { x: 0, y: 0, width: 1920, height: 1040 };

describe('overlayWindowOptions', () => {
  it('makes a frameless, transparent, always-on-top window centred near the top', () => {
    const opts = overlayWindowOptions('C:/app/preload.js', workArea, 'win32');
    expect(opts).toMatchObject({
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      show: false,
      hasShadow: false,
      width: OVERLAY_SIZE.width,
      height: OVERLAY_SIZE.height,
      x: Math.round((1920 - OVERLAY_SIZE.width) / 2),
      y: 24,
    });
  });

  it('uses a tool window on Windows so it stays out of Alt+Tab', () => {
    expect(overlayWindowOptions('p', workArea, 'win32').type).toBe('toolbar');
    expect(overlayWindowOptions('p', workArea, 'darwin').type).toBeUndefined();
  });

  it('locks down the renderer', () => {
    expect(overlayWindowOptions('C:/app/preload.js', workArea, 'win32').webPreferences).toMatchObject({
      preload: 'C:/app/preload.js',
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    });
  });

  it('respects a work area that does not start at 0,0 (second monitor)', () => {
    const opts = overlayWindowOptions('p', { x: 1920, y: 100, width: 1280, height: 1000 }, 'win32');
    expect(opts.x).toBe(1920 + Math.round((1280 - OVERLAY_SIZE.width) / 2));
    expect(opts.y).toBe(124);
  });
});

describe('applyOverlayBehavior', () => {
  it('hides the window from screen capture and keeps it above full-screen apps', () => {
    const win = {
      setContentProtection: vi.fn(),
      setAlwaysOnTop: vi.fn(),
      setSkipTaskbar: vi.fn(),
      setVisibleOnAllWorkspaces: vi.fn(),
    };
    applyOverlayBehavior(win, 'win32');
    expect(win.setContentProtection).toHaveBeenCalledWith(true);
    expect(win.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver');
    expect(win.setSkipTaskbar).toHaveBeenCalledWith(true);
    expect(win.setVisibleOnAllWorkspaces).not.toHaveBeenCalled();
  });

  it('follows the user across Spaces on macOS', () => {
    const win = {
      setContentProtection: vi.fn(),
      setAlwaysOnTop: vi.fn(),
      setSkipTaskbar: vi.fn(),
      setVisibleOnAllWorkspaces: vi.fn(),
    };
    applyOverlayBehavior(win, 'darwin');
    expect(win.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, { visibleOnFullScreen: true });
  });
});

describe('moveBounds', () => {
  const bounds = { x: 100, y: 100, width: 500, height: 400 };

  it('moves in each direction by the step', () => {
    expect(moveBounds(bounds, 'left', 40, workArea)).toMatchObject({ x: 60, y: 100 });
    expect(moveBounds(bounds, 'right', 40, workArea)).toMatchObject({ x: 140, y: 100 });
    expect(moveBounds(bounds, 'up', 40, workArea)).toMatchObject({ x: 100, y: 60 });
    expect(moveBounds(bounds, 'down', 40, workArea)).toMatchObject({ x: 100, y: 140 });
  });

  it('keeps the window inside the work area', () => {
    expect(moveBounds({ ...bounds, x: 10 }, 'left', 40, workArea).x).toBe(0);
    expect(moveBounds({ ...bounds, x: 1400 }, 'right', 40, workArea).x).toBe(1420);
    expect(moveBounds({ ...bounds, y: 10 }, 'up', 40, workArea).y).toBe(0);
    expect(moveBounds({ ...bounds, y: 620 }, 'down', 40, workArea).y).toBe(640);
  });

  it('keeps the size unchanged', () => {
    expect(moveBounds(bounds, 'left', 40, workArea)).toMatchObject({ width: 500, height: 400 });
  });
});

describe('setClickThrough', () => {
  it('lets clicks pass through but still forwards mouse moves', () => {
    const win = { setIgnoreMouseEvents: vi.fn() };
    setClickThrough(win, true);
    expect(win.setIgnoreMouseEvents).toHaveBeenCalledWith(true, { forward: true });
    setClickThrough(win, false);
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false);
  });
});
