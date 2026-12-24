const { app, BrowserWindow, globalShortcut, ipcMain, screen, desktopCapturer, clipboard, nativeImage, dialog } = require('electron');

// Chromium flags MUST be set before app is ready
app.commandLine.appendSwitch('enable-media-stream');
app.commandLine.appendSwitch('enable-usermedia-screen-capturing');
app.commandLine.appendSwitch('disable-features', 'RendererCodeIntegrity,BlockInsecurePrivateNetworkRequests,AudioServiceOutOfProcess');
app.commandLine.appendSwitch('ignore-certificate-errors');
app.commandLine.appendSwitch('allow-running-insecure-content');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

const fs = require('fs');
const path = require('path');
const screenshot = require('screenshot-desktop');

const isDev = !app.isPackaged;
const envPath = isDev
  ? path.join(__dirname, '..', '.env')
  : path.join(process.resourcesPath, '.env');
require('dotenv').config({ path: envPath });

const LocalMemory = require('./local-memory');
const AIOrchestrator = require('./ai-orchestrator');
const DeepgramService = require('./deepgram-service');
const CaptureSidecarService = require('./capture-sidecar-service');
const LicenseManager = require('./license-manager');
const GoogleLicenseManager = require('./google-license-manager');
const ApiSecretStore = require('./api-secret-store');

(async () => {
  let mainWindow = null;
  let cueWindow = null;
  let activationWindow = null;
  let screenshots = [];
  const MAX_SCREENSHOTS = 3;

  // Deepgram / sidecar state (untouched pipeline)
  let deepgramService = null;
  let captureSidecarService = null;
  let isDeepgramActive = false;
  let deepgramStoppedByUser = false;

  // 3-Brain state
  const speculativeEnabled = process.env.SPECULATIVE_ENABLED !== 'false';
  const speculativeMinWords = Number(process.env.SPECULATIVE_MIN_WORDS || 6);
  const predictFollowUpEnabled = process.env.PREDICT_FOLLOWUP_ENABLED !== 'false';
  const localMemory = new LocalMemory();
  let orchestrator = null;
  let lastSpeculative = { turnId: null, question: '', draftText: '', cues: [], state: 'idle' };
  let followUpCache = [];
  let followUpTimer = null;

  // Licensing (kept intact)
  const licenseRequired = process.env.LICENSE_REQUIRED !== 'false';
  const googleLicenseUrl = process.env.GOOGLE_LICENSE_URL;
  const licenseManager = googleLicenseUrl
    ? new GoogleLicenseManager({
        serverUrl: googleLicenseUrl,
        dataDir: path.join(app.getPath('userData'), 'license'),
        offlineGraceDays: Number(process.env.LICENSE_OFFLINE_GRACE_DAYS || 7),
      })
    : new LicenseManager({
        serverUrl: process.env.LICENSE_SERVER_URL,
        serverPublicKeyBase64: process.env.LICENSE_SERVER_PUBLIC_KEY_BASE64,
        appId: 'finter-outofbox',
        dataDir: path.join(app.getPath('userData'), 'license'),
      });
  const apiSecretStore = new ApiSecretStore(path.join(app.getPath('userData'), 'license'));

  function safeSend(target, channel, ...args) {
    if (target && !target.isDestroyed() && target.webContents && !target.webContents.isDestroyed()) {
      try {
        target.webContents.send(channel, ...args);
      } catch (e) {
        console.warn(`[IPC] Suppressed send error on ${channel}: ${e.message}`);
      }
    }
  }

  function sendMain(channel, ...args) {
    safeSend(mainWindow, channel, ...args);
  }

  function sendCue(channel, ...args) {
    safeSend(cueWindow, channel, ...args);
  }

  function broadcastCueState(payload) {
    sendMain('hud:cue-update', payload);
    sendCue('hud:cue-update', payload);
  }

  function getContextStoragePath() {
    return path.join(app.getPath('userData'), 'background-context.txt');
  }

  function loadInitialContextText() {
    try {
      const saved = getContextStoragePath();
      if (fs.existsSync(saved)) {
        const text = fs.readFileSync(saved, 'utf8').trim();
        if (text) return text;
      }
    } catch {}
    try {
      const bundled = path.join(__dirname, '..', 'INTERVIEW_CONTEXT.txt');
      if (fs.existsSync(bundled)) {
        return fs.readFileSync(bundled, 'utf8').trim();
      }
    } catch {}
    return (process.env.INTERVIEW_CONTEXT || '').trim();
  }

  function initializeBrains() {
    try {
      const storedSecrets = apiSecretStore.load();
      if (storedSecrets.geminiKey) process.env.GEMINI_API_KEY = storedSecrets.geminiKey;
      if (storedSecrets.deepgramKey) process.env.DEEPGRAM = storedSecrets.deepgramKey;
    } catch {}

    orchestrator = new AIOrchestrator(process.env, {
      onLaneUpdate: (snapshot) => sendMain('hud:providers-update', snapshot),
    });

    const ctx = loadInitialContextText();
    const cardCount = localMemory.load(ctx);
    console.log(`[Brain 0] Indexed ${cardCount} memory cards (${ctx.length} chars)`);
    console.log(`[Orchestrator] Lanes active: ${orchestrator.getProviderSnapshot().map((l) => l.id).join(', ') || 'none'}`);
  }

  initializeBrains();

  function parseDraftAndCues(raw) {
    const clean = String(raw || '').trim();
    const parts = clean.split(/\|\s*CUES:\s*/i);
    const opener = (parts[0] || '').trim().replace(/^["']|["']$/g, '');
    const cues = parts[1]
      ? parts[1].split(/[•|,;]/).map((s) => s.trim()).filter(Boolean).slice(0, 4)
      : [];
    return { opener, cues };
  }

  // ==========================================
  // WINDOW CREATION (Main Split HUD + Optional Detachable Cue Window)
  // ==========================================
  function createStealthWindow() {
    const { width, height } = screen.getPrimaryDisplay().workAreaSize;
    const windowWidth = Math.min(820, width - 40);
    const windowHeight = Math.min(680, height - 80);
    const x = Math.floor((width - windowWidth) / 2);
    const y = 24;

    mainWindow = new BrowserWindow({
      width: windowWidth,
      height: windowHeight,
      minWidth: 420,
      minHeight: 34,
      maxWidth: width,
      maxHeight: height,
      x,
      y,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        preload: path.join(__dirname, 'preload.js'),
        backgroundThrottling: false,
      },
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: true,
      minimizable: false,
      maximizable: false,
      closable: false,
      focusable: true,
      show: false,
      type: 'toolbar',
      acceptFirstMouse: true,
      hasShadow: false,
      thickFrame: false,
      titleBarStyle: 'hidden',
    });

    mainWindow.loadFile(path.join(__dirname, 'renderer.html'));

    mainWindow.webContents.session.setPermissionRequestHandler((wc, permission, callback) => callback(true));
    mainWindow.webContents.session.setPermissionCheckHandler(() => true);
    mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

    if (process.platform === 'win32') {
      mainWindow.setSkipTaskbar(true);
      mainWindow.setAlwaysOnTop(true, 'pop-up-menu');
      mainWindow.setAppDetails({ appId: 'SystemProcess', appIconPath: '', relaunchCommand: '', relaunchDisplayName: '' });
    } else if (process.platform === 'darwin') {
      mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      mainWindow.setAlwaysOnTop(true, 'pop-up-menu', 1);
      app.dock.hide();
    }

    mainWindow.webContents.on('did-finish-load', () => {
      mainWindow.show();
      mainWindow.focus();
      // Apply content protection post-show so Windows does not reset WDA flag
      mainWindow.setContentProtection(true);
      sendMain('hud:providers-update', orchestrator.getProviderSnapshot());
      sendMain('hud:config', {
        speculativeEnabled,
        speculativeMinWords,
        predictFollowUpEnabled,
        hedgeDelayMs: orchestrator.hedgeDelayMs,
        memoryCardCount: localMemory.cards.length,
        hasContext: localMemory.rawText.length > 0,
      });
    });

    mainWindow.webContents.on('console-message', (event, level, message) => {
      console.log(`HUD.${level}: ${message}`);
    });
  }

  function toggleCueWindow() {
    if (cueWindow && !cueWindow.isDestroyed()) {
      cueWindow.close();
      cueWindow = null;
      sendMain('hud:cue-detached', false);
      return { detached: false };
    }

    const { width } = screen.getPrimaryDisplay().workAreaSize;
    cueWindow = new BrowserWindow({
      width: Math.min(620, width - 40),
      height: 118,
      minWidth: 320,
      minHeight: 84,
      x: Math.floor((width - Math.min(620, width - 40)) / 2),
      y: 8,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        preload: path.join(__dirname, 'cue-preload.js'),
        backgroundThrottling: false,
      },
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: true,
      minimizable: false,
      maximizable: false,
      focusable: false,
      show: false,
      type: 'toolbar',
      hasShadow: false,
    });

    cueWindow.loadFile(path.join(__dirname, 'cue.html'));
    cueWindow.webContents.on('did-finish-load', () => {
      cueWindow.showInactive();
      cueWindow.setContentProtection(true);
      sendCue('hud:cue-update', {
        state: lastSpeculative.state,
        opener: parseDraftAndCues(lastSpeculative.draftText).opener,
        cues: lastSpeculative.cues,
      });
    });
    cueWindow.on('closed', () => {
      cueWindow = null;
      sendMain('hud:cue-detached', false);
    });
    sendMain('hud:cue-detached', true);
    return { detached: true };
  }

  // ==========================================
  // STEALTH CONTROLS & SHORTCUTS
  // ==========================================
  let isVisible = true;
  let autoHideTimer = null;
  let isCollapsed = false;
  let preCollapseBounds = null;

  function toggleStealthMode() {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (autoHideTimer) { clearTimeout(autoHideTimer); autoHideTimer = null; }
    isVisible = !isVisible;
    const opacity = isVisible ? 1.0 : 0.6;
    mainWindow.setOpacity(opacity);
    if (cueWindow && !cueWindow.isDestroyed()) cueWindow.setOpacity(opacity);
    sendMain('set-stealth-mode', !isVisible);
  }

  function emergencyHide() {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (autoHideTimer) { clearTimeout(autoHideTimer); autoHideTimer = null; }
    orchestrator?.cancelSpeculative();
    if (followUpTimer) { clearTimeout(followUpTimer); followUpTimer = null; }
    followUpCache = [];
    lastSpeculative = { turnId: null, question: '', draftText: '', cues: [], state: 'idle' };

    mainWindow.setOpacity(0.01);
    if (cueWindow && !cueWindow.isDestroyed()) cueWindow.setOpacity(0.01);
    sendMain('emergency-clear');
    sendCue('hud:cue-update', { state: 'idle', opener: '', cues: [], memory: null });

    screenshots.forEach((p) => { try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch {} });
    screenshots = [];
    orchestrator?.clearHistory();

    autoHideTimer = setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.setOpacity(1.0); isVisible = true; }
      if (cueWindow && !cueWindow.isDestroyed()) cueWindow.setOpacity(1.0);
      autoHideTimer = null;
    }, 2000);
  }

  function moveToPosition(position) {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const { width, height } = screen.getPrimaryDisplay().workAreaSize;
    const b = mainWindow.getBounds();
    const pos = {
      left: [16, b.y],
      right: [width - b.width - 16, b.y],
      top: [Math.floor((width - b.width) / 2), 20],
      bottom: [Math.floor((width - b.width) / 2), height - b.height - 20],
    }[position];
    if (pos) mainWindow.setPosition(pos[0], pos[1]);
  }

  async function takeStealthScreenshot() {
    const dir = isDev
      ? path.join(__dirname, '..', '.stealth_screenshots')
      : path.join(app.getPath('userData'), '.stealth_screenshots');
    fs.mkdirSync(dir, { recursive: true });
    const imgPath = path.join(dir, `shot-${Date.now()}.png`);
    await screenshot({ filename: imgPath });
    clipboard.writeImage(nativeImage.createFromPath(imgPath));
    screenshots.push(imgPath);
    if (screenshots.length > MAX_SCREENSHOTS) {
      const old = screenshots.shift();
      try { if (fs.existsSync(old)) fs.unlinkSync(old); } catch {}
    }
    sendMain('screenshot-taken-stealth', screenshots.length);
    return imgPath;
  }

  function registerShortcuts() {
    globalShortcut.register('Alt+L', () => createActivationWindow());
    globalShortcut.register('Alt+M', () => toggleCollapseWindow());
    globalShortcut.register('CommandOrControl+Alt+Shift+M', () => toggleCollapseWindow());
    globalShortcut.register('CommandOrControl+Alt+Shift+H', () => toggleStealthMode());
    globalShortcut.register('CommandOrControl+Alt+Shift+X', () => emergencyHide());
    globalShortcut.register('Alt+R', async () => { await toggleDeepgram(); });
    globalShortcut.register('Alt+Return', () => sendMain('deepgram-flush-now'));
    globalShortcut.register('Alt+S', async () => {
      try { await takeStealthScreenshot(); } catch (e) { sendMain('error', `Screenshot failed: ${e.message}`); }
    });
    globalShortcut.register('CommandOrControl+Alt+Shift+S', async () => {
      try { await takeStealthScreenshot(); } catch (e) { sendMain('error', `Screenshot failed: ${e.message}`); }
    });
    globalShortcut.register('Alt+A', () => sendMain('trigger-analyze'));
    globalShortcut.register('CommandOrControl+Alt+Shift+A', () => sendMain('trigger-analyze'));
    globalShortcut.register('CommandOrControl+Alt+Shift+D', () => toggleCueWindow());
    globalShortcut.register('CommandOrControl+Alt+Shift+Left', () => moveToPosition('left'));
    globalShortcut.register('CommandOrControl+Alt+Shift+Right', () => moveToPosition('right'));
    globalShortcut.register('CommandOrControl+Alt+Shift+Up', () => moveToPosition('top'));
    globalShortcut.register('CommandOrControl+Alt+Shift+Down', () => moveToPosition('bottom'));
  }

  // ==========================================
  // DEEPGRAM / CAPTURE-SIDECAR (UNTOUCHED PIPELINE)
  // ==========================================
  async function toggleDeepgram() {
    if (isDeepgramActive) {
      deepgramStoppedByUser = true;
      if (captureSidecarService) { captureSidecarService.stop(); captureSidecarService = null; }
      if (deepgramService) { deepgramService.stop(); deepgramService = null; }
      isDeepgramActive = false;
      sendMain('deepgram-status', { active: false });
      return;
    }

    deepgramStoppedByUser = false;
    const apiKey = process.env.DEEPGRAM;
    if (!apiKey) {
      sendMain('deepgram-status', { active: false, hint: 'Missing DEEPGRAM API key in .env' });
      return;
    }

    const devSidecar = 'C:\\Users\\shubh\\Downloads\\meeting-assistant\\capture-sidecar';
    const workDir = app.isPackaged ? process.resourcesPath : devSidecar;
    const exeCandidates = app.isPackaged
      ? [path.join(process.resourcesPath, 'capture-sidecar.exe')]
      : [
          path.join(devSidecar, 'target', 'release', 'capture-sidecar.exe'),
          path.join(process.resourcesPath || '', 'capture-sidecar.exe'),
        ];
    const exePath = exeCandidates.find((c) => fs.existsSync(c));

    if (exePath) {
      captureSidecarService = new CaptureSidecarService({
        exePath,
        workDir,
        outDir: path.join(workDir, 'recordings'),
        modelsDir: path.join(workDir, 'models'),
        language: 'multi',
      });
      captureSidecarService.start(
        (result) => sendMain('deepgram-transcript', result),
        (status) => {
          if (status.error) {
            captureSidecarService = null;
            isDeepgramActive = false;
            sendMain('deepgram-status', { active: false, source: 'capture-sidecar', hint: `Sidecar error: ${status.error}` });
            return;
          }
          if (!status.active && status.exitCode !== undefined) {
            captureSidecarService = null;
            if (!deepgramStoppedByUser && status.exitCode !== 0) {
              status.hint = 'No active call detected — start Meet/Zoom/Teams first, then press Alt+R';
            }
          }
          sendMain('deepgram-status', status);
          isDeepgramActive = status.active;
        }
      );
      return;
    }

    deepgramService = new DeepgramService(apiKey);
    deepgramService.onTranscript((result) => sendMain('deepgram-transcript', result));
    try {
      await deepgramService.start();
      isDeepgramActive = true;
      sendMain('deepgram-status', { active: true });
    } catch (err) {
      sendMain('deepgram-status', { active: false, hint: `Deepgram failed: ${err.message}` });
      deepgramService = null;
    }
  }

  // ==========================================
  // 3-BRAIN IPC HANDLERS
  // ==========================================
  ipcMain.handle('hud:recall', (event, query) => {
    const recalled = localMemory.recall(query, 2);
    const cls = localMemory.classifyUtterance(query);
    if (recalled.cards.length > 0) {
      sendCue('hud:cue-update', { memory: recalled });
    }
    return { ...recalled, classification: cls };
  });

  ipcMain.handle('hud:speculative', async (event, payload) => {
    if (!speculativeEnabled || !orchestrator?.hasAnyLane()) {
      return { skipped: true, reason: 'disabled' };
    }
    const { turnId, text } = payload || {};
    if (!localMemory.shouldFireSpeculative(text, speculativeMinWords)) {
      return { skipped: true, reason: 'gate' };
    }

    const recalled = localMemory.recall(text, 2);
    const sliced = localMemory.sliceContextForFastLane(text);
    lastSpeculative = { turnId, question: text, draftText: '', cues: recalled.chips, state: 'drafting' };

    broadcastCueState({
      turnId,
      state: 'drafting',
      question: text,
      opener: '',
      cues: recalled.chips,
      memory: recalled,
      laneLabel: 'Drafting…',
    });

    try {
      const res = await orchestrator.runSpeculativeDraft(text, sliced, {
        onWinner: (w) => {
          broadcastCueState({
            turnId,
            state: 'drafting',
            laneLabel: `${w.label}${w.hedged ? ' (hedged)' : ''} · ${w.ttftMs}ms`,
          });
        },
        onChunk: (fullText) => {
          if (lastSpeculative.turnId !== turnId) return;
          lastSpeculative.draftText = fullText;
          const { opener, cues } = parseDraftAndCues(fullText);
          lastSpeculative.cues = cues.length ? cues : recalled.chips;
          broadcastCueState({
            turnId,
            state: 'drafting',
            opener,
            cues: lastSpeculative.cues,
            memory: recalled,
          });
        },
      });

      if (lastSpeculative.turnId === turnId) {
        const { opener, cues } = parseDraftAndCues(res.text);
        lastSpeculative.draftText = res.text;
        lastSpeculative.cues = cues.length ? cues : recalled.chips;
        lastSpeculative.state = 'draft_ready';
        broadcastCueState({
          turnId,
          state: 'draft_ready',
          opener,
          cues: lastSpeculative.cues,
          memory: recalled,
          meta: { lane: res.label, model: res.model, ttftMs: res.ttftMs, totalMs: res.totalMs, hedged: res.hedged },
        });
      }
      return { success: true, text: res.text, meta: res };
    } catch (err) {
      if (err.message === 'ABORTED') return { aborted: true };
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('hud:cancel-speculative', () => {
    orchestrator?.cancelSpeculative();
    return { ok: true };
  });

  ipcMain.handle('hud:ask', async (event, payload) => {
    const { prompt, mode = 'short', requestId = `req_${Date.now()}`, turnId = null, manual = false } = payload || {};
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) return { skipped: true, reason: 'empty' };

    // 1. Smart Question Gate (only skip auto-transcribed filler; never block manual prompts)
    if (!manual) {
      const cls = localMemory.classifyUtterance(cleanPrompt);
      if (!cls.send) {
        return { skipped: true, reason: `gate:${cls.kind}`, classification: cls };
      }
    }

    // 2. Check Brain 3 Pre-Cached Follow-Up HIT (0.00s answer!)
    if (!manual && followUpCache.length > 0) {
      const cacheHit = localMemory.matchFollowUpCache(cleanPrompt, followUpCache);
      if (cacheHit) {
        orchestrator.cancelSpeculative();
        orchestrator.addToHistory('user', cleanPrompt);
        orchestrator.addToHistory('assistant', cacheHit.answer);
        broadcastCueState({
          state: 'ready',
          opener: cacheHit.answer.split(/(?<=[.!?])\s+/)[0] || cacheHit.answer,
          cues: ['0ms Cache Hit', cacheHit.lane || 'Pre-computed'],
          laneLabel: 'CACHE HIT · 0ms',
        });
        // Consume matched item so it isn't stale
        followUpCache = followUpCache.filter((item) => item.question !== cacheHit.question);
        sendMain('hud:followups', followUpCache);
        return {
          success: true,
          requestId,
          answer: cacheHit.answer,
          meta: { label: 'Pre-Cache', model: 'instant', ttftMs: 0, totalMs: 0, cacheHit: true },
        };
      }
    }

    // 3. Pivot check against Brain 1 speculative draft
    let pivotInfo = { pivoted: false, overlap: 1, reason: 'no_draft' };
    let approvedOpener = '';
    if (lastSpeculative.question && (lastSpeculative.turnId === turnId || !manual)) {
      pivotInfo = localMemory.detectPivot(lastSpeculative.question, cleanPrompt);
      if (pivotInfo.pivoted) {
        orchestrator.cancelSpeculative();
        broadcastCueState({
          state: 'pivoted',
          opener: 'Speaker pivoted — updating answer…',
          cues: localMemory.recall(cleanPrompt, 2).chips,
          laneLabel: `PIVOT (${pivotInfo.reason})`,
        });
      } else if (lastSpeculative.draftText) {
        const { opener, cues } = parseDraftAndCues(lastSpeculative.draftText);
        approvedOpener = opener || '';
        broadcastCueState({
          state: 'ready',
          opener,
          cues,
          laneLabel: 'VERIFIED OPENER',
        });
      }
    }

    // 4. Fire Brain 2 Authoritative Deep Answer with hedged tail-latency race
    const recalled = localMemory.recall(cleanPrompt, 2);
    try {
      const res = await orchestrator.runDeepAnswer(cleanPrompt, {
        mode,
        fullContext: localMemory.rawText,
        approvedOpener,
        onStatus: (status) => sendMain('hud:stream-status', { requestId, status }),
        onWinner: (w) => {
          sendMain('hud:stream-status', {
            requestId,
            status: `${w.label}${w.hedged ? ' won race' : ''} · ${w.ttftMs}ms`,
          });
        },
        onChunk: (fullText, chunkText, meta) => {
          sendMain('hud:stream-chunk', { requestId, fullText, chunkText, meta });
        },
      });

      // Reset speculative state for next turn
      if (!manual || lastSpeculative.turnId === turnId) {
        lastSpeculative = { turnId: null, question: '', draftText: '', cues: [], state: 'idle' };
      }

      // 5. Schedule Brain 3 Idle-Time Follow-Up Predictor (runs silently while candidate speaks!)
      if (predictFollowUpEnabled) {
        if (followUpTimer) clearTimeout(followUpTimer);
        followUpTimer = setTimeout(async () => {
          const sliced = localMemory.sliceContextForFastLane(cleanPrompt, 1200);
          const predicted = await orchestrator.predictNextFollowUps(cleanPrompt, res.text, sliced);
          if (predicted.length > 0) {
            followUpCache = predicted;
            sendMain('hud:followups', predicted);
          }
        }, 900);
      }

      return {
        success: true,
        requestId,
        answer: res.text,
        pivotInfo,
        recalled,
        meta: {
          laneId: res.laneId,
          label: res.label,
          model: res.model,
          ttftMs: res.ttftMs,
          totalMs: res.totalMs,
          hedged: res.hedged,
          racedLanes: res.racedLanes,
        },
      };
    } catch (err) {
      return { success: false, requestId, error: err.message };
    }
  });

  ipcMain.handle('hud:analyze-screenshots', async (event, context = '') => {
    if (!screenshots.length) {
      sendMain('analysis-result', { error: 'No screenshots captured yet. Press Alt+S first.' });
      return { error: 'No screenshots' };
    }
    const requestId = `shot_${Date.now()}`;
    sendMain('analysis-start', { requestId });
    try {
      const imageParts = screenshots
        .filter((p) => fs.existsSync(p))
        .map((p) => ({
          inlineData: { data: fs.readFileSync(p).toString('base64'), mimeType: 'image/png' },
        }));
      const res = await orchestrator.analyzeScreenshots(imageParts, {
        context: typeof context === 'string' ? context : '',
        fullContext: localMemory.rawText,
        onStatus: (status) => sendMain('hud:stream-status', { requestId, status }),
        onWinner: (w) => {
          sendMain('hud:stream-status', {
            requestId,
            status: `${w.label}${w.hedged ? ' won race' : ''} · ${w.ttftMs}ms`,
          });
        },
        onChunk: (fullText, chunkText, meta) => {
          sendMain('hud:stream-chunk', { requestId, fullText, chunkText, meta });
        },
      });
      sendMain('analysis-result', {
        requestId,
        text: res.text,
        meta: {
          label: res.label,
          model: res.model,
          ttftMs: res.ttftMs,
          totalMs: res.totalMs,
          hedged: res.hedged,
        },
      });
      return { success: true, text: res.text };
    } catch (err) {
      sendMain('analysis-result', { requestId, error: err.message });
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('hud:get-providers', () => orchestrator?.getProviderSnapshot() || []);
  ipcMain.handle('hud:toggle-cue-window', () => toggleCueWindow());

  ipcMain.handle('hud:get-context', () => localMemory.rawText);
  ipcMain.handle('hud:save-context', (event, text) => {
    try {
      const clean = String(text || '').trim();
      const target = getContextStoragePath();
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, clean, 'utf8');
      const cardCount = localMemory.load(clean);
      return { success: true, cardCount, chars: clean.length };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });
  ipcMain.handle('hud:load-context-file', async () => {
    try {
      const res = await dialog.showOpenDialog(mainWindow, {
        title: 'Load Interview Context',
        properties: ['openFile'],
        filters: [{ name: 'Text / Markdown', extensions: ['txt', 'md'] }],
      });
      if (res.canceled || !res.filePaths.length) return { canceled: true };
      const text = fs.readFileSync(res.filePaths[0], 'utf8').trim();
      const target = getContextStoragePath();
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text, 'utf8');
      const cardCount = localMemory.load(text);
      return { success: true, text, cardCount };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('hud:clear-all', () => {
    orchestrator?.cancelSpeculative();
    if (followUpTimer) { clearTimeout(followUpTimer); followUpTimer = null; }
    followUpCache = [];
    lastSpeculative = { turnId: null, question: '', draftText: '', cues: [], state: 'idle' };
    screenshots.forEach((p) => { try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch {} });
    screenshots = [];
    orchestrator?.clearHistory();
    broadcastCueState({ state: 'idle', opener: '', cues: [], memory: null });
    sendMain('hud:followups', []);
    return { success: true };
  });

  ipcMain.handle('hud:notes', async () => {
    try {
      const notes = await orchestrator.generateMeetingNotes();
      return { success: true, notes };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('toggle-deepgram', async () => {
    await toggleDeepgram();
    return { active: isDeepgramActive };
  });

  ipcMain.on('deepgram-audio-chunk', (event, buffer) => {
    if (deepgramService && isDeepgramActive) deepgramService.sendAudio(buffer);
  });

  ipcMain.handle('get-desktop-audio-source', async () => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'] });
      return sources[0]?.id || null;
    } catch {
      return null;
    }
  });

  ipcMain.handle('take-stealth-screenshot', async () => await takeStealthScreenshot());
  ipcMain.handle('get-screenshots-count', () => screenshots.length);

  function toggleCollapseWindow() {
    if (!mainWindow || mainWindow.isDestroyed()) return { success: false };
    if (isCollapsed) {
      mainWindow.setMinimumSize(420, 34);
      if (preCollapseBounds) mainWindow.setBounds(preCollapseBounds);
      isCollapsed = false;
    } else {
      preCollapseBounds = mainWindow.getBounds();
      const { width } = screen.getPrimaryDisplay().workAreaSize;
      const pillWidth = 250;
      const pillHeight = 36;
      const pillX = Math.floor((width - pillWidth) / 2);
      mainWindow.setMinimumSize(pillWidth, pillHeight);
      mainWindow.setBounds({ x: pillX, y: 10, width: pillWidth, height: pillHeight });
      isCollapsed = true;
    }
    sendMain('collapse-changed', { collapsed: isCollapsed });
    return { success: true, collapsed: isCollapsed };
  }

  ipcMain.handle('toggle-collapse', () => toggleCollapseWindow());

  function cleanupBeforeExit() {
    try { globalShortcut.unregisterAll(); } catch {}
    if (followUpTimer) { clearTimeout(followUpTimer); followUpTimer = null; }
    orchestrator?.cancelSpeculative();
    if (captureSidecarService) { try { captureSidecarService.stop(); } catch {} captureSidecarService = null; }
    if (deepgramService) { try { deepgramService.stop(); } catch {} deepgramService = null; }
    if (cueWindow && !cueWindow.isDestroyed()) { try { cueWindow.close(); } catch {} cueWindow = null; }
    screenshots.forEach((p) => { try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch {} });
    screenshots = [];
  }

  ipcMain.handle('close-app', () => {
    cleanupBeforeExit();
    app.exit(0);
    process.exit(0);
  });

  // Licensing handlers (kept intact)
  ipcMain.handle('license:activate', async (event, code) => {
    try {
      const payload = code || {};
      if (!payload.geminiKey || !payload.deepgramKey) {
        return { valid: false, error: 'Gemini and Deepgram API keys are required.' };
      }
      apiSecretStore.save({ geminiKey: payload.geminiKey, deepgramKey: payload.deepgramKey });
      process.env.GEMINI_API_KEY = payload.geminiKey;
      process.env.DEEPGRAM = payload.deepgramKey;
      initializeBrains();
      let result = { valid: true };
      if (licenseRequired) {
        const leaseStatus = await licenseManager.checkLocalLease();
        if (!leaseStatus.valid) result = await licenseManager.activate(payload.code);
      }
      if (result.valid) setImmediate(() => startLicensedApp());
      return result;
    } catch (error) {
      return { valid: false, error: error.message };
    }
  });

  ipcMain.handle('license:status', async () => {
    try { return await licenseManager.checkLocalLease(); } catch (error) { return { valid: false, reason: error.message }; }
  });

  function createActivationWindow() {
    if (activationWindow && !activationWindow.isDestroyed()) { activationWindow.show(); activationWindow.focus(); return; }
    activationWindow = new BrowserWindow({
      width: 520,
      height: 430,
      resizable: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, preload: path.join(__dirname, 'activation-preload.js') },
    });
    activationWindow.loadFile(path.join(__dirname, 'activation.html'));
    activationWindow.on('closed', () => { activationWindow = null; });
  }

  let licensedAppStarted = false;
  function startLicensedApp() {
    if (licensedAppStarted) { if (activationWindow) activationWindow.close(); return; }
    licensedAppStarted = true;
    if (activationWindow) activationWindow.close();
    createStealthWindow();
    registerShortcuts();
  }

  app.whenReady().then(async () => {
    let apiKeysPresent = false;
    try {
      const stored = apiSecretStore.load();
      apiKeysPresent = Boolean((stored.geminiKey || process.env.GEMINI_API_KEY) && (stored.deepgramKey || process.env.DEEPGRAM));
    } catch {
      apiKeysPresent = Boolean(process.env.GEMINI_API_KEY && process.env.DEEPGRAM);
    }

    if (!licenseRequired) {
      if (apiKeysPresent) startLicensedApp();
      else createActivationWindow();
      return;
    }
    try {
      const status = await licenseManager.checkLocalLease();
      if (status.valid && apiKeysPresent) startLicensedApp();
      else createActivationWindow();
    } catch {
      createActivationWindow();
    }
  });

  app.on('window-all-closed', () => {});
  app.on('will-quit', cleanupBeforeExit);
  app.on('web-contents-created', (event, contents) => {
    contents.on('new-window', (e) => e.preventDefault());
  });

  process.title = 'SystemIdleProcess';
})();
