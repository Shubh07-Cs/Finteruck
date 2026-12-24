const { contextBridge, ipcRenderer } = require('electron');

function sub(channel, callback) {
  const handler = (event, data) => {
    try { callback(data); } catch (err) { console.error(`[preload] ${channel}:`, err); }
  };
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('hudAPI', {
  // 3-Brain Orchestration
  recall: (query) => ipcRenderer.invoke('hud:recall', query),
  speculative: (payload) => ipcRenderer.invoke('hud:speculative', payload),
  cancelSpeculative: () => ipcRenderer.invoke('hud:cancel-speculative'),
  ask: (payload) => ipcRenderer.invoke('hud:ask', payload),
  analyzeScreenshots: (context) => ipcRenderer.invoke('hud:analyze-screenshots', context),
  generateNotes: () => ipcRenderer.invoke('hud:notes'),
  getProviders: () => ipcRenderer.invoke('hud:get-providers'),
  toggleCueWindow: () => ipcRenderer.invoke('hud:toggle-cue-window'),

  // Context
  getContext: () => ipcRenderer.invoke('hud:get-context'),
  saveContext: (text) => ipcRenderer.invoke('hud:save-context', text),
  loadContextFile: () => ipcRenderer.invoke('hud:load-context-file'),

  // Stealth & Window
  clearAll: () => ipcRenderer.invoke('hud:clear-all'),
  takeScreenshot: () => ipcRenderer.invoke('take-stealth-screenshot'),
  getScreenshotsCount: () => ipcRenderer.invoke('get-screenshots-count'),
  toggleCollapse: () => ipcRenderer.invoke('toggle-collapse'),
  closeApp: () => ipcRenderer.invoke('close-app'),

  // Audio & Deepgram (untouched pipeline)
  toggleDeepgram: () => ipcRenderer.invoke('toggle-deepgram'),
  getDesktopAudioSource: () => ipcRenderer.invoke('get-desktop-audio-source'),
  sendAudioChunk: (buffer) => ipcRenderer.send('deepgram-audio-chunk', buffer),

  // Event Subscriptions
  onConfig: (cb) => sub('hud:config', cb),
  onProvidersUpdate: (cb) => sub('hud:providers-update', cb),
  onCueUpdate: (cb) => sub('hud:cue-update', cb),
  onCueDetached: (cb) => sub('hud:cue-detached', cb),
  onFollowUps: (cb) => sub('hud:followups', cb),
  onStreamStatus: (cb) => sub('hud:stream-status', cb),
  onStreamChunk: (cb) => sub('hud:stream-chunk', cb),
  onDeepgramStatus: (cb) => sub('deepgram-status', cb),
  onDeepgramTranscript: (cb) => sub('deepgram-transcript', cb),
  onDeepgramFlushNow: (cb) => sub('deepgram-flush-now', cb),
  onScreenshotTaken: (cb) => sub('screenshot-taken-stealth', cb),
  onTriggerAnalyze: (cb) => sub('trigger-analyze', cb),
  onAnalysisStart: (cb) => sub('analysis-start', cb),
  onAnalysisResult: (cb) => sub('analysis-result', cb),
  onSetStealthMode: (cb) => sub('set-stealth-mode', cb),
  onEmergencyClear: (cb) => sub('emergency-clear', cb),
  onCollapseChanged: (cb) => sub('collapse-changed', cb),
  onError: (cb) => sub('error', cb),
});
