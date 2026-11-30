import { describe, expect, it, vi } from 'vitest';
import { trayMenuTemplate } from '../../../src/main/tray';

function actions() {
  return {
    toggleVisibility: vi.fn(),
    toggleListening: vi.fn(),
    newChat: vi.fn(),
    openSessions: vi.fn(),
    quit: vi.fn(),
  };
}

const labels = (t: ReturnType<typeof trayMenuTemplate>) => t.map((i) => i.label ?? `--${i.type}--`);

describe('trayMenuTemplate', () => {
  it('offers show/hide, listening, new chat, sessions and quit', () => {
    expect(labels(trayMenuTemplate({ visible: true, listening: false }, actions()))).toEqual([
      'Hide overlay',
      'Start listening',
      'New chat',
      '--separator--',
      'Open sessions folder',
      '--separator--',
      'Quit Cheeeeting',
    ]);
  });

  it('labels follow the current state', () => {
    const l = labels(trayMenuTemplate({ visible: false, listening: true }, actions()));
    expect(l[0]).toBe('Show overlay');
    expect(l[1]).toBe('Stop listening');
  });

  it('each item runs its action', () => {
    const a = actions();
    const t = trayMenuTemplate({ visible: true, listening: false }, a);
    for (const item of t) (item.click as (() => void) | undefined)?.();
    expect(a.toggleVisibility).toHaveBeenCalledTimes(1);
    expect(a.toggleListening).toHaveBeenCalledTimes(1);
    expect(a.newChat).toHaveBeenCalledTimes(1);
    expect(a.openSessions).toHaveBeenCalledTimes(1);
    expect(a.quit).toHaveBeenCalledTimes(1);
  });
});
