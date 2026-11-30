import type { AppEvent, HotkeyAction } from '../shared/types';
import { moveBounds, type Direction, type Rect } from './overlay-window';

export interface OverlayLike {
  isVisible(): boolean;
  show(): void;
  showInactive(): void;
  hide(): void;
  focus(): void;
  getBounds(): Rect;
  setBounds(bounds: Rect): void;
}

const MOVE_STEP = 40;
// Windows repeats a held hotkey roughly every 30 ms. Each "ask" costs a screenshot and an API call.
const REPEAT_GUARD_MS = 800;

/** Runs on the first call, then ignores calls until `ms` passes with no calls (a held key keeps it blocked). */
export function debounceLeading(fn: () => void, ms: number, now: () => number = Date.now): () => void {
  let last = Number.NEGATIVE_INFINITY;
  return () => {
    const t = now();
    const quiet = t - last >= ms;
    last = t;
    if (quiet) fn();
  };
}

export function createHotkeyHandlers(deps: {
  getWindow(): OverlayLike | null;
  send(event: AppEvent): void;
  reset(): void;
  cancel(): void;
  toggleListening(): void;
  isClickThrough(): boolean;
  setClickThrough(enabled: boolean): void;
  workArea(): Rect;
  now?: () => number;
}): Record<HotkeyAction, () => void> {
  const now = deps.now ?? Date.now;
  const withWindow = (fn: (win: OverlayLike) => void) => () => {
    const win = deps.getWindow();
    if (win) fn(win);
  };
  const move = (direction: Direction) =>
    withWindow((win) => win.setBounds(moveBounds(win.getBounds(), direction, MOVE_STEP, deps.workArea())));

  return {
    ask: debounceLeading(
      withWindow((win) => {
        if (!win.isVisible()) win.showInactive();
        deps.send({ type: 'hotkey', action: 'ask' });
      }),
      REPEAT_GUARD_MS,
      now,
    ),
    toggleListening: debounceLeading(() => deps.toggleListening(), REPEAT_GUARD_MS, now),
    focusInput: withWindow((win) => {
      if (deps.isClickThrough()) deps.setClickThrough(false);
      win.show();
      win.focus();
      deps.send({ type: 'hotkey', action: 'focus-input' });
    }),
    toggleVisibility: withWindow((win) => (win.isVisible() ? win.hide() : win.showInactive())),
    toggleClickThrough: () => deps.setClickThrough(!deps.isClickThrough()),
    reset: () => deps.reset(),
    cancel: () => deps.cancel(),
    moveUp: move('up'),
    moveDown: move('down'),
    moveLeft: move('left'),
    moveRight: move('right'),
  };
}
