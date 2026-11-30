import type { MenuItemConstructorOptions } from 'electron';
import { APP_NAME } from '../shared/types';

export function trayMenuTemplate(
  state: { visible: boolean; listening: boolean },
  actions: {
    toggleVisibility(): void;
    toggleListening(): void;
    newChat(): void;
    openSessions(): void;
    quit(): void;
  },
): MenuItemConstructorOptions[] {
  return [
    { label: state.visible ? 'Hide overlay' : 'Show overlay', click: () => actions.toggleVisibility() },
    { label: state.listening ? 'Stop listening' : 'Start listening', click: () => actions.toggleListening() },
    { label: 'New chat', click: () => actions.newChat() },
    { type: 'separator' },
    { label: 'Open sessions folder', click: () => actions.openSessions() },
    { type: 'separator' },
    { label: `Quit ${APP_NAME}`, click: () => actions.quit() },
  ];
}
