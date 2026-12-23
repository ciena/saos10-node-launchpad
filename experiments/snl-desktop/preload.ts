import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('snliDesktop', Object.freeze({
  version: () => ipcRenderer.invoke('snli:version'),
  saveStandalone: () => ipcRenderer.invoke('snli:save-standalone'),
  openProject: () => ipcRenderer.invoke('snli:open-project'),
  openWebsite: (url: string) => ipcRenderer.invoke('snli:open-website', url),
  devices: () => ipcRenderer.invoke('snli:devices', {}),
  multicfg: (id: string, input: unknown) => ipcRenderer.invoke('snli:multicfg', id, input),
  multicfgCancel: (id: string) => ipcRenderer.invoke('snli:multicfg-cancel', id),
}));
