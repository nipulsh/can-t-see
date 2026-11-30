import { describe, expect, it, vi } from 'vitest';
import { registerHotkeys } from '../../../src/main/hotkeys';
import { DEFAULT_HOTKEYS, type HotkeyAction } from '../../../src/shared/types';

function fakeShortcuts(taken: string[] = [], invalid: string[] = []) {
  const registered = new Map<string, () => void>();
  return {
    registered,
    register: vi.fn((acc: string, cb: () => void) => {
      if (invalid.includes(acc)) throw new Error(`Invalid accelerator ${acc}`);
      if (taken.includes(acc)) return false;
      registered.set(acc, cb);
      return true;
    }),
    unregister: vi.fn((acc: string) => registered.delete(acc)),
  };
}

function handlers() {
  const actions = Object.keys(DEFAULT_HOTKEYS) as HotkeyAction[];
  return Object.fromEntries(actions.map((a) => [a, vi.fn<() => void>()])) as Record<
    HotkeyAction,
    ReturnType<typeof vi.fn<() => void>>
  >;
}

describe('registerHotkeys', () => {
  it('registers every hotkey and runs the matching handler', () => {
    const gs = fakeShortcuts();
    const h = handlers();
    const result = registerHotkeys(gs, DEFAULT_HOTKEYS, h);
    expect(result.failed).toEqual([]);
    expect(gs.registered.size).toBe(Object.keys(DEFAULT_HOTKEYS).length);
    gs.registered.get(DEFAULT_HOTKEYS.ask)!();
    expect(h.ask).toHaveBeenCalledTimes(1);
    expect(h.reset).not.toHaveBeenCalled();
  });

  it('reports hotkeys another app already owns, and still registers the rest', () => {
    const gs = fakeShortcuts([DEFAULT_HOTKEYS.toggleVisibility]);
    const result = registerHotkeys(gs, DEFAULT_HOTKEYS, handlers());
    expect(result.failed).toEqual([DEFAULT_HOTKEYS.toggleVisibility]);
    expect(gs.registered.has(DEFAULT_HOTKEYS.ask)).toBe(true);
  });

  it('reports invalid accelerators instead of crashing', () => {
    const gs = fakeShortcuts([], [DEFAULT_HOTKEYS.cancel]);
    expect(registerHotkeys(gs, DEFAULT_HOTKEYS, handlers()).failed).toEqual([DEFAULT_HOTKEYS.cancel]);
  });

  it('a handler that throws does not break the hotkey for next time', () => {
    const gs = fakeShortcuts();
    const h = handlers();
    h.ask.mockImplementationOnce(() => {
      throw new Error('boom');
    });
    registerHotkeys(gs, DEFAULT_HOTKEYS, h);
    expect(() => gs.registered.get(DEFAULT_HOTKEYS.ask)!()).not.toThrow();
    gs.registered.get(DEFAULT_HOTKEYS.ask)!();
    expect(h.ask).toHaveBeenCalledTimes(2);
  });

  it('unregisters only the hotkeys it registered', () => {
    const gs = fakeShortcuts([DEFAULT_HOTKEYS.reset]);
    const result = registerHotkeys(gs, DEFAULT_HOTKEYS, handlers());
    result.unregister();
    expect(gs.unregister).not.toHaveBeenCalledWith(DEFAULT_HOTKEYS.reset);
    expect(gs.registered.size).toBe(0);
  });
});
