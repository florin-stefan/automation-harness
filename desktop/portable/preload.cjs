const { contextBridge, ipcRenderer } = require('electron');
const allowed = new Set(['state','open-project','plugin-trust','targets','api-discover','api-run','api-save-check','settings','submit','approve','history','rerun','report','handoff','save-command']);
contextBridge.exposeInMainWorld('harness', {
  call(name, value) {
    if (!allowed.has(name)) throw Error('Unsupported action.');
    return ipcRenderer.invoke(name, value);
  }
});
