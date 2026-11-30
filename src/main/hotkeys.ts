import type { HotkeyAction } from '../shared/types';

export interface ShortcutRegistry {
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
}

export interface HotkeyRegistration {
  /** Accelerators that could not be registered (taken by another app, or invalid). */
  failed: string[];
  unregister(): void;
}

export function registerHotkeys(
  registry: ShortcutRegistry,
  map: Record<HotkeyAction, string>,
  handlers: Record<HotkeyAction, () => void>,
  onError: (err: unknown) => void = () => {},
): HotkeyRegistration {
  const failed: string[] = [];
  const registered: string[] = [];

  for (const action of Object.keys(map) as HotkeyAction[]) {
    const accelerator = map[action];
    const run = () => {
      try {
        handlers[action]();
      } catch (err) {
        onError(err);
      }
    };
    let ok = false;
    try {
      ok = registry.register(accelerator, run);
    } catch {
      ok = false;
    }
    (ok ? registered : failed).push(accelerator);
  }

  return {
    failed,
    unregister: () => registered.forEach((acc) => registry.unregister(acc)),
  };
}
