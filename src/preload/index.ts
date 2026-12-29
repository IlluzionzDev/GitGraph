import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Bridge } from '../shared/ipc'

const bridge: Bridge = {
  app: (method, args) => ipcRenderer.invoke('app', method, args),
  repo: (path, method, args) => ipcRenderer.invoke('repo', path, method, args),
  provider: (path, project, method, args) => ipcRenderer.invoke('provider', path, project, method, args),
  on(listener) {
    const handler = (_event: unknown, name: string, payload: unknown): void => listener(name, payload)
    ipcRenderer.on('event', handler)
    return () => ipcRenderer.off('event', handler)
  },
  pathForFile: (file) => webUtils.getPathForFile(file)
}

contextBridge.exposeInMainWorld('gitgraph', bridge)
