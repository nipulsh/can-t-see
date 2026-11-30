import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC, type AppEvent, type CheeeetingApi } from '../shared/types';

// The renderer gets these functions and nothing else: no ipcRenderer, no Node.
const api: CheeeetingApi = {
  ask: (question) => ipcRenderer.invoke(IPC.ask, { question }),
  summarize: () => ipcRenderer.invoke(IPC.summarize),
  cancel: () => ipcRenderer.invoke(IPC.cancel),
  reset: () => ipcRenderer.invoke(IPC.reset),
  getSettings: () => ipcRenderer.invoke(IPC.getSettings),
  updateSettings: (patch) => ipcRenderer.invoke(IPC.updateSettings, patch),
  setApiKey: (key) => ipcRenderer.invoke(IPC.setApiKey, key),
  clearApiKey: () => ipcRenderer.invoke(IPC.clearApiKey),
  setClickThrough: (enabled) => ipcRenderer.invoke(IPC.setClickThrough, enabled),
  hide: () => ipcRenderer.invoke(IPC.hide),
  quit: () => ipcRenderer.invoke(IPC.quit),
  openSessionsFolder: () => ipcRenderer.invoke(IPC.openSessionsFolder),
  prepareTranscriber: () => ipcRenderer.invoke(IPC.prepareTranscriber),
  resolveLink: (id, open) => ipcRenderer.invoke(IPC.resolveLink, id, open),
  sendAudio: (chunk) => ipcRenderer.send(IPC.audioChunk, chunk),
  reportListening: (listening) => ipcRenderer.send(IPC.listeningState, listening),
  onEvent: (listener) => {
    const wrapped = (_event: IpcRendererEvent, appEvent: AppEvent) => listener(appEvent);
    ipcRenderer.on(IPC.event, wrapped);
    return () => {
      ipcRenderer.removeListener(IPC.event, wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('cheeeeting', api);
