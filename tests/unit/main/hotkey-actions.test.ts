import { describe, expect, it, vi } from 'vitest';
import { createHotkeyHandlers, debounceLeading, type OverlayLike } from '../../../src/main/hotkey-actions';
import type { AppEvent } from '../../../src/shared/types';

function fakeWindow(visible = true): OverlayLike & { bounds: { x: number; y: number; width: number; height: number } } {
  const w = {
    visible,
    bounds: { x: 100, y: 100, width: 500, height: 400 },
    isVisible: () => w.visible,
    show: vi.fn(() => void (w.visible = true)),
    showInactive: vi.fn(() => void (w.visible = true)),
    hide: vi.fn(() => void (w.visible = false)),
    focus: vi.fn(),
    getBounds: () => ({ ...w.bounds }),
    setBounds: vi.fn((b) => void (w.bounds = b)),
  };
  return w as never;
}

function setup(opts: { visible?: boolean; clickThrough?: boolean } = {}) {
  const win = fakeWindow(opts.visible ?? true);
  const sent: AppEvent[] = [];
  let clock = 0;
  let clickThrough = opts.clickThrough ?? false;
  const deps = {
    getWindow: () => win,
    send: (e: AppEvent) => sent.push(e),
    reset: vi.fn(),
    cancel: vi.fn(),
    toggleListening: vi.fn(),
    isClickThrough: () => clickThrough,
    setClickThrough: vi.fn((v: boolean) => (clickThrough = v)),
    workArea: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
    now: () => clock,
  };
  const h = createHotkeyHandlers(deps);
  return { h, win, sent, deps, tick: (ms: number) => (clock += ms) };
}

describe('debounceLeading', () => {
  it('runs the first call and ignores repeats inside the window', () => {
    let t = 0;
    const fn = vi.fn();
    const d = debounceLeading(fn, 500, () => t);
    d();
    d();
    t = 499;
    d();
    t = 1100;
    d();
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('a held key (repeats every 30 ms) keeps being ignored until it is released', () => {
    let t = 0;
    const fn = vi.fn();
    const d = debounceLeading(fn, 500, () => t);
    for (; t < 3000; t += 30) d();
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('createHotkeyHandlers', () => {
  it('ask shows the overlay without stealing focus and asks the renderer to send the question', () => {
    const { h, win, sent } = setup({ visible: false });
    h.ask();
    expect(win.showInactive).toHaveBeenCalled();
    expect(win.focus).not.toHaveBeenCalled();
    expect(sent).toEqual([{ type: 'hotkey', action: 'ask' }]);
  });

  it('holding the ask hotkey sends one question, not dozens', () => {
    const { h, sent, tick } = setup();
    for (let i = 0; i < 40; i++) {
      h.ask();
      tick(30);
    }
    expect(sent).toHaveLength(1);
    tick(1000);
    h.ask();
    expect(sent).toHaveLength(2);
  });

  it('toggleListening is debounced too', () => {
    const { h, deps } = setup();
    h.toggleListening();
    h.toggleListening();
    expect(deps.toggleListening).toHaveBeenCalledTimes(1);
  });

  it('focusInput turns off click-through, focuses the window and the box', () => {
    const { h, win, sent, deps } = setup({ clickThrough: true });
    h.focusInput();
    expect(deps.setClickThrough).toHaveBeenCalledWith(false);
    expect(win.show).toHaveBeenCalled();
    expect(win.focus).toHaveBeenCalled();
    expect(sent).toEqual([{ type: 'hotkey', action: 'focus-input' }]);
  });

  it('toggleVisibility hides and shows (without focus)', () => {
    const { h, win } = setup();
    h.toggleVisibility();
    expect(win.hide).toHaveBeenCalled();
    h.toggleVisibility();
    expect(win.showInactive).toHaveBeenCalled();
  });

  it('toggleClickThrough flips the mode', () => {
    const { h, deps } = setup();
    h.toggleClickThrough();
    h.toggleClickThrough();
    expect(deps.setClickThrough.mock.calls).toEqual([[true], [false]]);
  });

  it('reset and cancel pass through', () => {
    const { h, deps } = setup();
    h.reset();
    h.cancel();
    expect(deps.reset).toHaveBeenCalled();
    expect(deps.cancel).toHaveBeenCalled();
  });

  it('arrow hotkeys move the window inside the work area', () => {
    const { h, win } = setup();
    h.moveLeft();
    expect(win.setBounds).toHaveBeenLastCalledWith({ x: 60, y: 100, width: 500, height: 400 });
    h.moveUp();
    h.moveUp();
    h.moveUp();
    expect(win.bounds.y).toBe(0);
  });

  it('does nothing when the window is gone', () => {
    const sent: AppEvent[] = [];
    const h = createHotkeyHandlers({
      getWindow: () => null,
      send: (e) => sent.push(e),
      reset: vi.fn(),
      cancel: vi.fn(),
      toggleListening: vi.fn(),
      isClickThrough: () => false,
      setClickThrough: vi.fn(),
      workArea: () => ({ x: 0, y: 0, width: 1, height: 1 }),
    });
    for (const fn of Object.values(h)) expect(() => fn()).not.toThrow();
  });
});
