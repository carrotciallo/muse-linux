'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('museOverlay', {
  action: (action, payload) => { try { ipcRenderer.send('muse-voice-ui', { action, payload: payload || {} }); } catch (e) {} },
  onState: (cb) => { ipcRenderer.on('muse-voice-state', (_e, state) => { try { cb(state); } catch (e) {} }); },
  metrics: (payload) => { try { ipcRenderer.send('muse-voice-metrics', payload); } catch (e) {} },
  pillClick: () => { try { ipcRenderer.send('muse-pill-focus'); } catch (e) {} },
  pillDrag: (phase) => { try { ipcRenderer.send('muse-pill-drag', phase); } catch (e) {} },
  approvalReply: (id, choice) => { try { ipcRenderer.send('muse-cua-approval-reply', { id, choice }); } catch (e) {} },
  recorderCancel: () => { try { ipcRenderer.send('muse-shortcut-recorder-cancel'); } catch (e) {} },
});
