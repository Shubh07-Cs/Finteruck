const { contextBridge, ipcRenderer } = require('electron');

console.log('Preload script loading...');

// Expose stealth API to renderer process with enhanced error handling
try {
  contextBridge.exposeInMainWorld('electronAPI', {
    // Core stealth actions
    toggleStealth: () => {
      console.log('PreloadAPI: toggleStealth called');
      return ipcRenderer.invoke('toggle-stealth').catch(err => {
        console.error('PreloadAPI: toggleStealth error:', err);
        return { error: err.message };
      });
    },
    
    emergencyHide: () => {
      console.log('PreloadAPI: emergencyHide called');
      return ipcRenderer.invoke('emergency-hide').catch(err => {
        console.error('PreloadAPI: emergencyHide error:', err);
        return { error: err.message };
      });
    },
    
    takeStealthScreenshot: () => {
      console.log('PreloadAPI: takeStealthScreenshot called');
      return ipcRenderer.invoke('take-stealth-screenshot').catch(err => {
        console.error('PreloadAPI: takeStealthScreenshot error:', err);
        return { error: err.message };
      });
    },
    
    analyzeStealth: () => {
      console.log('PreloadAPI: analyzeStealth called');
      return ipcRenderer.invoke('analyze-stealth').catch(err => {
        console.error('PreloadAPI: analyzeStealth error:', err);
        return { error: err.message };
      });
    },
    
    analyzeStealthWithContext: (context) => {
      console.log('PreloadAPI: analyzeStealthWithContext called with context length:', context?.length || 0);
      return ipcRenderer.invoke('analyze-stealth-with-context', context).catch(err => {
        console.error('PreloadAPI: analyzeStealthWithContext error:', err);
        return { error: err.message };
      });
    },
    
    clearStealth: () => {
      console.log('PreloadAPI: clearStealth called');
      return ipcRenderer.invoke('clear-stealth').catch(err => {
        console.error('PreloadAPI: clearStealth error:', err);
        return { error: err.message };
      });
    },
    
    getScreenshotsCount: () => {
      console.log('PreloadAPI: getScreenshotsCount called');
      return ipcRenderer.invoke('get-screenshots-count').catch(err => {
        console.error('PreloadAPI: getScreenshotsCount error:', err);
        return 0;
      });
    },

    getDesktopSources: () => {
      console.log('PreloadAPI: getDesktopSources called');
      return ipcRenderer.invoke('get-desktop-sources').catch(err => {
        console.error('PreloadAPI: getDesktopSources error:', err);
        return [];
      });
    },

    analyzeMultimodal: (audioBase64) => {
      console.log('PreloadAPI: analyzeMultimodal called');
      return ipcRenderer.invoke('analyze-multimodal', audioBase64).catch(err => {
        console.error('PreloadAPI: analyzeMultimodal error:', err);
        return { error: err.message };
      });
    },

    // Meeting & Q&A features

    addVoiceTranscript: (transcript) => {
      console.log('PreloadAPI: addVoiceTranscript called');
      return ipcRenderer.invoke('add-voice-transcript', transcript).catch(err => {
        console.error('PreloadAPI: addVoiceTranscript error:', err);
        return { error: err.message };
      });
    },

    suggestResponse: (context) => {
      console.log('PreloadAPI: suggestResponse called');
      return ipcRenderer.invoke('suggest-response', context).catch(err => {
        console.error('PreloadAPI: suggestResponse error:', err);
        return { error: err.message };
      });
    },

    generateMeetingNotes: () => {
      console.log('PreloadAPI: generateMeetingNotes called');
      return ipcRenderer.invoke('generate-meeting-notes').catch(err => {
        console.error('PreloadAPI: generateMeetingNotes error:', err);
        return { error: err.message };
      });
    },

    generateFollowUpEmail: () => {
      console.log('PreloadAPI: generateFollowUpEmail called');
      return ipcRenderer.invoke('generate-follow-up-email').catch(err => {
        console.error('PreloadAPI: generateFollowUpEmail error:', err);
        return { error: err.message };
      });
    },

    answerQuestion: (question) => {
      console.log('PreloadAPI: answerQuestion called');
      return ipcRenderer.invoke('answer-question', question).catch(err => {
        console.error('PreloadAPI: answerQuestion error:', err);
        return { error: err.message };
      });
    },

    getConversationInsights: () => {
      console.log('PreloadAPI: getConversationInsights called');
      return ipcRenderer.invoke('get-conversation-insights').catch(err => {
        console.error('PreloadAPI: getConversationInsights error:', err);
        return { error: err.message };
      });
    },

    clearConversationHistory: () => {
      console.log('PreloadAPI: clearConversationHistory called');
      return ipcRenderer.invoke('clear-conversation-history').catch(err => {
        console.error('PreloadAPI: clearConversationHistory error:', err);
        return { error: err.message };
      });
    },

    getConversationHistory: () => {
      console.log('PreloadAPI: getConversationHistory called');
      return ipcRenderer.invoke('get-conversation-history').catch(err => {
        console.error('PreloadAPI: getConversationHistory error:', err);
        return { error: err.message };
      });
    },
    
    // Event listeners with cleanup functions and error handling
    onScreenshotTakenStealth: (callback) => {
      const handler = (event, count) => {
        console.log('PreloadAPI: onScreenshotTakenStealth event received, count:', count);
        try {
          callback(count);
        } catch (err) {
          console.error('PreloadAPI: onScreenshotTakenStealth callback error:', err);
        }
      };
      ipcRenderer.on('screenshot-taken-stealth', handler);
      return () => {
        console.log('PreloadAPI: removing onScreenshotTakenStealth listener');
        ipcRenderer.removeListener('screenshot-taken-stealth', handler);
      };
    },
    
    onAnalysisStart: (callback) => {
      const handler = (event, data) => {
        console.log('PreloadAPI: onAnalysisStart event received');
        try {
          callback(data);
        } catch (err) {
          console.error('PreloadAPI: onAnalysisStart callback error:', err);
        }
      };
      ipcRenderer.on('analysis-start', handler);
      return () => {
        console.log('PreloadAPI: removing onAnalysisStart listener');
        ipcRenderer.removeListener('analysis-start', handler);
      };
    },
    
    onAnalysisResult: (callback) => {
      const handler = (event, data) => {
        console.log('PreloadAPI: onAnalysisResult event received, data type:', typeof data);
        try {
          callback(data);
        } catch (err) {
          console.error('PreloadAPI: onAnalysisResult callback error:', err);
        }
      };
      ipcRenderer.on('analysis-result', handler);
      return () => {
        console.log('PreloadAPI: removing onAnalysisResult listener');
        ipcRenderer.removeListener('analysis-result', handler);
      };
    },
    
    onSetStealthMode: (callback) => {
      const handler = (event, enabled) => {
        console.log('PreloadAPI: onSetStealthMode event received, enabled:', enabled);
        try {
          callback(enabled);
        } catch (err) {
          console.error('PreloadAPI: onSetStealthMode callback error:', err);
        }
      };
      ipcRenderer.on('set-stealth-mode', handler);
      return () => {
        console.log('PreloadAPI: removing onSetStealthMode listener');
        ipcRenderer.removeListener('set-stealth-mode', handler);
      };
    },
    
    onEmergencyClear: (callback) => {
      const handler = () => {
        console.log('PreloadAPI: onEmergencyClear event received');
        try {
          callback();
        } catch (err) {
          console.error('PreloadAPI: onEmergencyClear callback error:', err);
        }
      };
      ipcRenderer.on('emergency-clear', handler);
      return () => {
        console.log('PreloadAPI: removing onEmergencyClear listener');
        ipcRenderer.removeListener('emergency-clear', handler);
      };
    },

    onTriggerAnalyze: (callback) => {
      const handler = () => callback();
      ipcRenderer.on('trigger-analyze', handler);
      return () => ipcRenderer.removeListener('trigger-analyze', handler);
    },

    onError: (callback) => {
      const handler = (event, message) => {
        console.log('PreloadAPI: onError event received, message:', message);
        try {
          callback(message);
        } catch (err) {
          console.error('PreloadAPI: onError callback error:', err);
        }
      };
      ipcRenderer.on('error', handler);
      return () => {
        console.log('PreloadAPI: removing onError listener');
        ipcRenderer.removeListener('error', handler);
      };
    },
    
    // Close application
    closeApp: () => {
      console.log('PreloadAPI: closeApp called');
      return ipcRenderer.invoke('close-app').catch(err => {
        console.error('PreloadAPI: closeApp error:', err);
        return { error: err.message };
      });
    },

    // Toggle collapse
    toggleCollapse: () => {
      console.log('PreloadAPI: toggleCollapse called');
      return ipcRenderer.invoke('toggle-collapse').catch(err => {
        console.error('PreloadAPI: toggleCollapse error:', err);
        return { error: err.message };
      });
    },

    // Deepgram live transcription
    toggleDeepgram: () => {
      return ipcRenderer.invoke('toggle-deepgram').catch(err => {
        console.error('PreloadAPI: toggleDeepgram error:', err);
        return { active: false, error: err.message };
      });
    },

    askGemini: (payload) => {
      return ipcRenderer.invoke('ask-gemini', payload).catch(err => {
        console.error('PreloadAPI: askGemini error:', err);
        return { success: false, error: err.message };
      });
    },

    getActiveModel: () => {
      return ipcRenderer.invoke('get-active-model').catch(err => {
        console.error('PreloadAPI: getActiveModel error:', err);
        return 'gemini-3.5-flash-lite';
      });
    },

    onGeminiStreamChunk: (callback) => {
      const handler = (event, data) => {
        try { callback(data); } catch (err) {
          console.error('PreloadAPI: onGeminiStreamChunk callback error:', err);
        }
      };
      ipcRenderer.on('gemini-stream-chunk', handler);
      return () => ipcRenderer.removeListener('gemini-stream-chunk', handler);
    },

    onGeminiStatus: (callback) => {
      const handler = (event, data) => {
        try { callback(data); } catch (err) {
          console.error('PreloadAPI: onGeminiStatus callback error:', err);
        }
      };
      ipcRenderer.on('gemini-status', handler);
      return () => ipcRenderer.removeListener('gemini-status', handler);
    },

    onGeminiModelChanged: (callback) => {
      const handler = (event, data) => {
        try { callback(data); } catch (err) {
          console.error('PreloadAPI: onGeminiModelChanged callback error:', err);
        }
      };
      ipcRenderer.on('gemini-model-changed', handler);
      return () => ipcRenderer.removeListener('gemini-model-changed', handler);
    },

    onCollapseChanged: (callback) => {
      const handler = (event, data) => {
        try { callback(data); } catch (err) {
          console.error('PreloadAPI: onCollapseChanged callback error:', err);
        }
      };
      ipcRenderer.on('collapse-changed', handler);
      return () => ipcRenderer.removeListener('collapse-changed', handler);
    },

    getBackgroundContext: () => {
      return ipcRenderer.invoke('get-background-context').catch(err => {
        console.error('PreloadAPI: getBackgroundContext error:', err);
        return '';
      });
    },

    saveBackgroundContext: (text) => {
      return ipcRenderer.invoke('save-background-context', text).catch(err => {
        console.error('PreloadAPI: saveBackgroundContext error:', err);
        return { success: false, error: err.message };
      });
    },

    loadBackgroundContextFile: () => {
      return ipcRenderer.invoke('load-background-context-file').catch(err => {
        console.error('PreloadAPI: loadBackgroundContextFile error:', err);
        return { success: false, error: err.message };
      });
    },

    sendAudioChunk: (buffer) => {
      ipcRenderer.send('deepgram-audio-chunk', buffer);
    },

    getDesktopAudioSource: () => {
      return ipcRenderer.invoke('get-desktop-audio-source').catch(err => {
        console.error('PreloadAPI: getDesktopAudioSource error:', err);
        return null;
      });
    },

    onDeepgramTranscript: (callback) => {
      const handler = (event, data) => {
        try { callback(data); } catch (err) {
          console.error('PreloadAPI: onDeepgramTranscript callback error:', err);
        }
      };
      ipcRenderer.on('deepgram-transcript', handler);
      return () => ipcRenderer.removeListener('deepgram-transcript', handler);
    },

    onDeepgramStatus: (callback) => {
      const handler = (event, data) => {
        try { callback(data); } catch (err) {
          console.error('PreloadAPI: onDeepgramStatus callback error:', err);
        }
      };
      ipcRenderer.on('deepgram-status', handler);
      return () => ipcRenderer.removeListener('deepgram-status', handler);
    },

    onDeepgramFlushNow: (callback) => {
      const handler = () => {
        try { callback(); } catch (err) {
          console.error('PreloadAPI: onDeepgramFlushNow callback error:', err);
        }
      };
      ipcRenderer.on('deepgram-flush-now', handler);
      return () => ipcRenderer.removeListener('deepgram-flush-now', handler);
    },

    // Utility functions for debugging
    log: (message) => {
      console.log('PreloadAPI log:', message);
    },

    // Check if electronAPI is working
    isAvailable: () => {
      console.log('PreloadAPI: isAvailable check');
      return true;
    }
  });

  console.log('PreloadAPI: electronAPI exposed successfully');

} catch (error) {
  console.error('PreloadAPI: Failed to expose electronAPI:', error);
}

// Global error handler for preload script
process.on('uncaughtException', (error) => {
  console.error('PreloadAPI: Uncaught exception:', error);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('PreloadAPI: Unhandled rejection at:', promise, 'reason:', reason);
});

console.log('PreloadAPI: Preload script loaded successfully');