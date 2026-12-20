const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('tijoriApp', {
  exit: () => ipcRenderer.send('tijori:exit'),
  minimize: () => ipcRenderer.send('tijori:minimize'),
  savePdf: (fileName, bytes) => ipcRenderer.invoke('tijori:save-pdf', { fileName, bytes }),
})
