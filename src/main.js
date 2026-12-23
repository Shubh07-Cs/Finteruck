const { app, BrowserWindow, globalShortcut, ipcMain, screen, desktopCapturer, clipboard, nativeImage, dialog } = require('electron');

// CRITICAL: Chromium flags MUST be set before app is ready
app.commandLine.appendSwitch('enable-media-stream');
app.commandLine.appendSwitch('enable-usermedia-screen-capturing');
app.commandLine.appendSwitch('disable-features', 'RendererCodeIntegrity,BlockInsecurePrivateNetworkRequests,AudioServiceOutOfProcess');
app.commandLine.appendSwitch('ignore-certificate-errors');
app.commandLine.appendSwitch('allow-running-insecure-content');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');


const fs = require('fs');
const os = require('os');
const path = require('path');
const screenshot = require('screenshot-desktop');

// Helper function to check if running in dev mode
function isDevelopment() {
  return !app.isPackaged;
}

// Helper function to get the correct path based on environment
function getAppPath() {
  return isDevelopment() ? __dirname : path.join(process.resourcesPath, 'app.asar');
}

// Load .env from the correct location (handles both dev and production)
// Do this after app is ready
const isDev = !app.isPackaged;
let envPath;

if (isDev) {
  envPath = path.join(__dirname, '..', '.env');
} else {
  envPath = path.join(process.resourcesPath, '.env');
}

require('dotenv').config({ path: envPath });

console.log('Loaded .env from:', envPath);
console.log('GEMINI_API_KEY:', process.env.GEMINI_API_KEY ? '✅ Found' : '❌ Missing');

const GeminiService = require('./gemini-service');
const DeepgramService = require('./deepgram-service');
const CaptureSidecarService = require('./capture-sidecar-service');
const LicenseManager = require('./license-manager');
const GoogleLicenseManager = require('./google-license-manager');
const ApiSecretStore = require('./api-secret-store');

(async () => {

let mainWindow;
let screenshots = [];
let chatContext = [];
const MAX_SCREENSHOTS = 3;

// Deepgram state
let deepgramService = null;
let isDeepgramActive = false;
let deepgramStoppedByUser = false;
let captureSidecarService = null;
let activationWindow = null;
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
      appId: 'finter',
      dataDir: path.join(app.getPath('userData'), 'license'),
    });
const apiSecretStore = new ApiSecretStore(path.join(app.getPath('userData'), 'license'));

// Safe IPC sender to prevent "Render frame was disposed" errors during shutdown/reload
function safeSend(channel, ...args) {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents && !mainWindow.webContents.isDestroyed()) {
    try {
      mainWindow.webContents.send(channel, ...args);
    } catch (e) {
      console.warn(`[IPC] Suppressed error sending to ${channel}: ${e.message}`);
    }
  }
}

// ==========================================
// IPC HANDLERS - SYSTEM AUDIO
// ==========================================
ipcMain.handle('get-desktop-sources', async () => {
    try {
        const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
        return sources.map(source => ({
            id: source.id,
            name: source.name
        }));
    } catch (err) {
        console.error('Error getting desktop sources:', err);
        return [];
    }
});

// ==========================================
// IPC HANDLERS - SCREENSHOTS & AI
// ==========================================


// Initialize Gemini Service with rate limiting
let geminiService = null;

function getBackgroundContextPath() {
  return path.join(app.getPath('userData'), 'background-context.txt');
}

function loadSavedBackgroundContext() {
  try {
    const filePath = getBackgroundContextPath();
    if (fs.existsSync(filePath)) {
      return fs.readFileSync(filePath, 'utf8');
    }
  } catch (err) {
    console.error('Failed to load background context:', err.message);
  }
  return process.env.INTERVIEW_CONTEXT || '';
}

function initializeGemini() {
  try {
    if (!process.env.GEMINI_API_KEY) {
      console.error('GEMINI_API_KEY not found');
      return;
    }
    geminiService = new GeminiService(process.env.GEMINI_API_KEY, {
      onModelChange: (newModel, prevModel) => {
        safeSend('gemini-model-changed', { model: newModel, previous: prevModel });
      }
    });
    geminiService.setBackgroundContext(loadSavedBackgroundContext());
    console.log('Gemini AI Service initialized successfully');
  } catch (error) {
    console.error('Failed to initialize Gemini AI Service:', error);
  }
}

try {
  const storedSecrets = apiSecretStore.load();
  if (storedSecrets.geminiKey) process.env.GEMINI_API_KEY = storedSecrets.geminiKey;
  if (storedSecrets.deepgramKey) process.env.DEEPGRAM = storedSecrets.deepgramKey;
} catch (error) {
  console.error('Could not load stored API keys:', error.message);
}
initializeGemini();

function createStealthWindow() {
  console.log('Creating stealth window...');
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;

  const windowWidth = 900;
  const windowHeight = 700;
  const x = Math.floor((width - windowWidth) / 2);
  const y = 40;

  console.log(`Window position: ${x}, ${y}, size: ${windowWidth}x${windowHeight}`);

  mainWindow = new BrowserWindow({
    width: windowWidth,
    height: windowHeight,
    minWidth: 400,
    minHeight: 32,
    maxWidth: width,
    maxHeight: height,
    x: x,
    y: y,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
      backgroundThrottling: false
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
    opacity: 1.0,
    type: 'toolbar',
    acceptFirstMouse: true,
    hasShadow: false,
    thickFrame: false,
    titleBarStyle: 'hidden'
  });

  console.log('BrowserWindow created');
  
  // --- Load local stealth UI ---
  console.log('Loading local stealth UI...');
  mainWindow.loadFile(path.join(__dirname, 'renderer.html'));

  // Grant ALL permissions (microphone, camera, etc.)
  mainWindow.webContents.session.setPermissionRequestHandler((webContents, permission, callback) => {
    console.log('Permission requested:', permission);
    callback(true);
  });

  mainWindow.webContents.session.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    return true;
  });

  // Block external popups
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    console.log('Popup blocked:', url);
    return { action: 'deny' };
  });
  
  // Apply stealth settings
  if (process.platform === 'darwin') {
    mainWindow.setVisibleOnAllWorkspaces(true, { 
      visibleOnFullScreen: true,
      skipTransformProcessType: true 
    });
    mainWindow.setAlwaysOnTop(true, 'pop-up-menu', 1);
    app.dock.hide();
    mainWindow.setHiddenInMissionControl(true);
  } else if (process.platform === 'win32') {
    console.log('Applying Windows stealth settings');
    mainWindow.setSkipTaskbar(true);
    mainWindow.setAlwaysOnTop(true, 'pop-up-menu');
    mainWindow.setAppDetails({
      appId: 'SystemProcess',
      appIconPath: '',
      relaunchCommand: '',
      relaunchDisplayName: ''
    });
  }
  
  // Content protection will be set AFTER the window shows to prevent Windows from resetting the WDA flag
//*****Line used to remove transparancy*****   
  
  mainWindow.setIgnoreMouseEvents(false);
  
  mainWindow.webContents.on('did-finish-load', () => {
    console.log('Local UI loaded');

    mainWindow.show();
    mainWindow.focus();
    console.log('Window shown');

    // CRITICAL: Apply content protection AFTER the window is shown.
    // On Windows, calling show() on a hidden window can reset the WDA flag.
    mainWindow.setContentProtection(true);
    console.log('Content protection enabled for stealth (post-show)');
  });

  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription) => {
    console.error('Failed to load:', errorCode, errorDescription);
  });

  // Handle console messages
  mainWindow.webContents.on('console-message', (event, level, message, line, sourceId) => {
    console.log(`Renderer console.${level}: ${message}`);
  });
  
  if (process.env.NODE_ENV === 'development') {
    mainWindow.webContents.openDevTools();
  }
}

function registerStealthShortcuts() {
  globalShortcut.register('Alt+L', () => {
    createActivationWindow();
  });

  globalShortcut.register('CommandOrControl+Alt+Shift+H', () => {
    toggleStealthMode();
  });

  globalShortcut.register('CommandOrControl+Alt+Shift+S', async () => {
    try {
      await takeStealthScreenshot();
    } catch (err) {
      safeSend('error', `Screenshot failed: ${err.message}`);
    }
  });
  
  // Easier shortcut for interview stealth
  globalShortcut.register('Alt+S', async () => {
    try {
      await takeStealthScreenshot();
    } catch (err) {
      safeSend('error', `Screenshot failed: ${err.message}`);
    }
  });

  globalShortcut.register('CommandOrControl+Alt+Shift+A', async () => {
    safeSend('trigger-analyze');
  });
  
  // Easier shortcut for interview stealth
  globalShortcut.register('Alt+A', async () => {
    safeSend('trigger-analyze');
  });

  // Deepgram live transcription toggle
  globalShortcut.register('Alt+R', async () => {
    await toggleDeepgram();
  });

  // Manual send: immediately flush accumulated transcript to Gemini UI
  // Use when the interviewer has clearly finished and you want a fast answer
  globalShortcut.register('Alt+Return', () => {
    safeSend('deepgram-flush-now');
    console.log('Alt+Enter: Manual flush triggered');
  });

  globalShortcut.register('CommandOrControl+Alt+Shift+X', () => {
    emergencyHide();
  });

  globalShortcut.register('CommandOrControl+Alt+Shift+V', () => {
    safeSend('toggle-voice-recognition');
  });

  globalShortcut.register('CommandOrControl+Alt+Shift+Left', () => {
    moveToPosition('left');
  });
  
  globalShortcut.register('CommandOrControl+Alt+Shift+Right', () => {
    moveToPosition('right');
  });
  
  globalShortcut.register('CommandOrControl+Alt+Shift+Up', () => {
    moveToPosition('top');
  });
  
  globalShortcut.register('CommandOrControl+Alt+Shift+Down', () => {
    moveToPosition('bottom');
  });
}

let isVisible = true;
let autoHideTimer = null;

function toggleStealthMode() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (autoHideTimer) {
    clearTimeout(autoHideTimer);
    autoHideTimer = null;
  }

  if (isVisible) {
    mainWindow.setOpacity(0.6);
    safeSend('set-stealth-mode', true);
    isVisible = false;
  } else {
    mainWindow.setOpacity(1.0);
    safeSend('set-stealth-mode', false);
    isVisible = true;
  }
}

function emergencyHide() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (autoHideTimer) {
    clearTimeout(autoHideTimer);
    autoHideTimer = null;
  }

  mainWindow.setOpacity(0.01);
  safeSend('emergency-clear');

  // ENHANCED: Wipe all stealth screenshots from disk immediately
  try {
    screenshots.forEach(screenshotPath => {
      if (fs.existsSync(screenshotPath)) {
        fs.unlinkSync(screenshotPath);
        console.log('Emergency deleted:', screenshotPath);
      }
    });
    screenshots = [];

    // Also nuke the entire screenshots directory to be safe
    const screenshotsDirDev = path.join(__dirname, '..', '.stealth_screenshots');
    const screenshotsDirProd = path.join(app.getPath('userData'), '.stealth_screenshots');
    [screenshotsDirDev, screenshotsDirProd].forEach(dir => {
      if (fs.existsSync(dir)) {
        fs.readdirSync(dir).forEach(file => {
          try { fs.unlinkSync(path.join(dir, file)); } catch (e) {}
        });
        console.log('Emergency wiped screenshots dir:', dir);
      }
    });

    // Clear all AI context
    chatContext = [];
    if (geminiService) {
      geminiService.clearHistory();
    }
    console.log('Emergency: All traces wiped');
  } catch (error) {
    console.error('Emergency cleanup error:', error);
  }
  
  autoHideTimer = setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setOpacity(1.0);
      isVisible = true;
    }
    autoHideTimer = null;
  }, 2000);
}

function moveToPosition(position) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  const windowBounds = mainWindow.getBounds();
  
  let x, y;
  
  switch (position) {
    case 'left':
      x = 20;
      y = windowBounds.y;
      break;
    case 'right':
      x = width - windowBounds.width - 20;
      y = windowBounds.y;
      break;
    case 'top':
      x = Math.floor((width - windowBounds.width) / 2);
      y = 40;
      break;
    case 'bottom':
      x = Math.floor((width - windowBounds.width) / 2);
      y = height - windowBounds.height - 40;
      break;
    default:
      return;
  }
  
  mainWindow.setPosition(x, y);
}

async function takeStealthScreenshot() {
  try {
    console.log('Taking stealth screenshot...');
    
    // Use app data directory for screenshots in production
    const screenshotsDir = isDevelopment()
      ? path.join(__dirname, '..', '.stealth_screenshots')
      : path.join(app.getPath('userData'), '.stealth_screenshots');

    if (!fs.existsSync(screenshotsDir)) {
      fs.mkdirSync(screenshotsDir, { recursive: true });
    }
    
    const screenshotPath = path.join(screenshotsDir, `stealth-${Date.now()}.png`);
    await screenshot({ filename: screenshotPath });
    
    // Copy the stealth screenshot directly to the clipboard!
    const image = nativeImage.createFromPath(screenshotPath);
    clipboard.writeImage(image);
    
    screenshots.push(screenshotPath);
    if (screenshots.length > MAX_SCREENSHOTS) {
      const oldPath = screenshots.shift();
      if (fs.existsSync(oldPath)) {
        fs.unlinkSync(oldPath);
      }
    }
    
    console.log(`Screenshot saved: ${screenshotPath}`);
    console.log(`Total screenshots: ${screenshots.length}`);
    
    safeSend('screenshot-taken-stealth', screenshots.length);
    
    return screenshotPath;
  } catch (error) {
    console.error('Stealth screenshot error:', error);
    throw error;
  }
}

async function analyzeForMeetingWithContext(context = '') {
  console.log('Starting context-aware analysis...');
  console.log('Context length:', context.length);
  console.log('API Key exists:', !!process.env.GEMINI_API_KEY);
  console.log('Model initialized:', !!(geminiService && geminiService.model));
  console.log('Screenshots count:', screenshots.length);

  if (!process.env.GEMINI_API_KEY) {
    console.error('No GEMINI_API_KEY found');
    safeSend('analysis-result', {
      error: 'No API key configured. Please add GEMINI_API_KEY to your .env file.'
    });
    return;
  }

  if (!geminiService || !geminiService.model) {
    console.error('Gemini model not initialized');
    safeSend('analysis-result', {
      error: 'AI model not initialized. Please check your API key.'
    });
    return;
  }

  if (screenshots.length === 0) {
    console.error('No screenshots to analyze');
    safeSend('analysis-result', {
      error: 'No screenshots to analyze. Take a screenshot first.'
    });
    return;
  }

  const requestId = `analysis_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  try {
    console.log('Sending analysis start signal...');
    safeSend('analysis-start', { requestId });
    
    console.log('Processing screenshots...');
    const imageParts = await Promise.all(
      screenshots.map(async (imgPath) => {
        console.log(`Processing screenshot: ${imgPath}`);
        
        if (!fs.existsSync(imgPath)) {
          console.error(`Screenshot file not found: ${imgPath}`);
          throw new Error(`Screenshot file not found: ${imgPath}`);
        }
        
        const imageData = fs.readFileSync(imgPath);
        console.log(`Image data size: ${imageData.length} bytes`);
        
        return {
          inlineData: {
            data: imageData.toString('base64'),
            mimeType: 'image/png'
          }
        };
      })
    );

    console.log(`Prepared ${imageParts.length} image parts for analysis`);

    const backgroundContext = geminiService.getBackgroundContext();
    const recentHistory = geminiService.getContextString();
    const backgroundBlock = backgroundContext ? `\nCANDIDATE BACKGROUND:\n${backgroundContext}\n` : '';
    const historyBlock = recentHistory ? `\nRECENT CONVERSATION:\n${recentHistory}\n` : '';
    const contextPrompt = context ? `
    
LATEST QUESTION / CONTEXT:
${context}

Based on the conversation context above and the screenshots provided, please:
1. Answer any questions that were asked in the conversation
2. Provide relevant insights about what's shown in the screenshots
3. If there are specific questions in the context, focus on answering those
4. Be concise but comprehensive

FORMAT YOUR RESPONSE AS:
    ` : '';

    const prompt = `You are an expert AI assistant for technical meetings and interviews. Analyze the provided screenshots and conversation context.
${backgroundBlock}${historyBlock}${contextPrompt}

**CODE SOLUTION:**
\`\`\`[language]
[Your complete, working code solution here - if applicable]
\`\`\`

**ANALYSIS:**
[Clear explanation of what you see in the screenshots and answers to any questions from the conversation]

**KEY INSIGHTS:**
• [Important insight 1]
• [Important insight 2]
• [Important insight 3]

Rules:
1. If there are questions in the conversation context, answer them directly
2. Provide code solutions if the screenshots show coding problems
3. Be concise but complete
4. Focus on actionable insights
5. If it's a meeting/presentation, summarize key points
6. Include time/space complexity for coding solutions

Analyze the screenshots and conversation context:`;

    console.log('Sending streaming multimodal request to Gemini...');
    let meta = null;
    const text = await geminiService.generateMultimodal([prompt, ...imageParts], {
      onStatus: (status) => safeSend('gemini-status', { requestId, status }),
      onChunk: (fullText, chunk) => safeSend('gemini-stream-chunk', { requestId, fullText, chunk }),
      onMeta: (m) => { meta = m; },
    });
    console.log('Received response from Gemini');

    // Sync screenshot analysis into Gemini history so follow-up questions remember it
    geminiService.addToHistory('user', context ? `[Screenshot + context]: ${context}` : `[Analyzed ${screenshots.length} screenshot(s)]`);
    geminiService.addToHistory('assistant', text);

    chatContext.push({
      type: 'analysis',
      content: text,
      timestamp: new Date().toISOString(),
      screenshotCount: screenshots.length
    });

    safeSend('analysis-result', { requestId, text, meta });
    console.log('Analysis result sent to renderer');
    
  } catch (error) {
    console.error('Analysis error details:', error);
    
    let errorMessage = 'Analysis failed';
    const msg = error.message || '';
    
    if (msg.includes('API_KEY')) {
      errorMessage = 'Invalid API key. Please check your GEMINI_API_KEY.';
    } else if (msg.includes('quota')) {
      errorMessage = 'API quota exceeded. Please try again later.';
    } else if (msg.includes('network') || msg.includes('fetch')) {
      errorMessage = 'Network error. Please check your internet connection.';
    } else if (msg.includes('model')) {
      errorMessage = 'AI model error. Please try a different model.';
    } else {
      errorMessage = `Analysis failed: ${msg}`;
    }
    
    safeSend('analysis-result', {
      requestId,
      error: errorMessage
    });
  }
}

async function analyzeForMeeting() {
  await analyzeForMeetingWithContext();
}

// IPC handlers
ipcMain.handle('get-screenshots-count', () => {
  console.log('IPC: get-screenshots-count called, returning:', screenshots.length);
  return screenshots.length;
});

ipcMain.handle('toggle-stealth', () => {
  console.log('IPC: toggle-stealth called');
  return toggleStealthMode();
});

ipcMain.handle('emergency-hide', () => {
  console.log('IPC: emergency-hide called');
  return emergencyHide();
});

ipcMain.handle('take-stealth-screenshot', async () => {
  console.log('IPC: take-stealth-screenshot called');
  return await takeStealthScreenshot();
});

ipcMain.handle('analyze-stealth', async () => {
  console.log('IPC: analyze-stealth called');
  return await analyzeForMeeting();
});

ipcMain.handle('analyze-multimodal', async (event, audioBase64) => {
  console.log('Starting multimodal analysis with audio length:', audioBase64 ? audioBase64.length : 0);
  
  if (!process.env.GEMINI_API_KEY) {
    return { error: 'No API key configured.' };
  }

  if (screenshots.length === 0 && !audioBase64) {
    return { error: 'No screenshots or audio available to analyze.' };
  }

  safeSend('analysis-start');
  
  try {
    let finalResult = "";

    // 1. Analyze Screenshots (if any)
    if (screenshots.length > 0) {
      const screenParts = [
        { text: "Analyze this screen. Answer questions or provide solutions for what's visible." }
      ];
      
      for (const imgPath of screenshots) {
        if (fs.existsSync(imgPath)) {
          const base64 = fs.readFileSync(imgPath, { encoding: 'base64' });
          screenParts.push({
            inlineData: {
              mimeType: 'image/png',
              data: base64
            }
          });
        }
      }
      
      console.log('Sending screenshot analysis request...');
      const screenResult = await geminiService.generateMultimodal(screenParts);
      finalResult += "📸 **Screen Analysis:**\n" + screenResult + "\n\n";
    }

    // 2. Analyze Audio (if any)
    if (audioBase64) {
      const audioParts = [
        { text: "Listen to this audio recording of a meeting/conversation. Summarize what is being discussed, extract key points, and answer any direct questions or problems the speakers are facing." },
        {
          inlineData: {
            mimeType: 'audio/wav',
            data: audioBase64
          }
        }
      ];
      
      console.log('Sending audio analysis request...');
      const audioResult = await geminiService.generateMultimodal(audioParts);
      finalResult += "🎤 **Audio Analysis:**\n" + audioResult + "\n\n";
    }

    console.log('Multimodal analysis complete');
    const finalTrimmed = finalResult.trim();
    safeSend('analysis-result', { text: finalTrimmed });
    return { text: finalTrimmed };
  } catch (error) {
    console.error('Multimodal analysis error:', error);
    safeSend('analysis-result', { error: error.message });
    return { error: error.message };
  }
});

ipcMain.handle('analyze-stealth-with-context', async (event, context = '') => {
  const safeContext = typeof context === 'string' ? context : '';
  console.log('IPC: analyze-stealth-with-context called with context length:', safeContext.length);
  return await analyzeForMeetingWithContext(safeContext);
});

ipcMain.handle('clear-stealth', () => {
  console.log('IPC: clear-stealth called');
  screenshots.forEach(imgPath => {
    try {
      if (fs.existsSync(imgPath)) {
        fs.unlinkSync(imgPath);
        console.log(`Deleted screenshot: ${imgPath}`);
      }
    } catch {}
  });
  screenshots = [];
  chatContext = [];
  console.log('All screenshots and context cleared');
  return { success: true };
});

function cleanupBeforeExit() {
  try { globalShortcut.unregisterAll(); } catch {}
  if (captureSidecarService) {
    try { captureSidecarService.stop(); } catch {}
    captureSidecarService = null;
  }
  if (deepgramService) {
    try { deepgramService.stop(); } catch {}
    deepgramService = null;
  }
  screenshots.forEach(imgPath => {
    try {
      if (fs.existsSync(imgPath)) fs.unlinkSync(imgPath);
    } catch {}
  });
  screenshots = [];
}

ipcMain.handle('close-app', () => {
  console.log('IPC: close-app called');
  cleanupBeforeExit();
  app.exit(0);
  process.exit(0);
  return { success: true };
});

// --- Deepgram IPC handlers ---

async function toggleDeepgram() {
  if (isDeepgramActive) {
    console.log('Stopping Deepgram...');
    deepgramStoppedByUser = true;
    if (captureSidecarService) {
      captureSidecarService.stop();
      captureSidecarService = null;
    }
    if (deepgramService) {
      deepgramService.stop();
      deepgramService = null;
    }
    isDeepgramActive = false;
    safeSend('deepgram-status', { active: false });
    console.log('Deepgram stopped');
  } else {
    deepgramStoppedByUser = false;
    const apiKey = process.env.DEEPGRAM;
    if (!apiKey) {
      console.error('No DEEPGRAM API key found in .env');
      safeSend('deepgram-status', { active: false, hint: 'Missing DEEPGRAM API key in .env' });
      return;
    }

    const devSidecar = 'C:\\Users\\shubh\\Downloads\\meeting-assistant\\capture-sidecar';
    const workDir = app.isPackaged
      ? process.resourcesPath
      : devSidecar;
    const exeCandidates = app.isPackaged
      ? [path.join(process.resourcesPath, 'capture-sidecar.exe')]
      : [
          path.join(devSidecar, 'target', 'release', 'capture-sidecar.exe'),
          path.join(process.resourcesPath || '', 'capture-sidecar.exe'),
        ];
    const exePath = exeCandidates.find((candidate) => fs.existsSync(candidate));

    if (exePath) {
      console.log('Starting capture-sidecar:', exePath);
      captureSidecarService = new CaptureSidecarService({
        exePath,
        workDir,
        outDir: path.join(app.isPackaged ? process.resourcesPath : devSidecar, 'recordings'),
        modelsDir: path.join(app.isPackaged ? process.resourcesPath : devSidecar, 'models'),
        language: 'multi',
      });

      captureSidecarService.start(
        (result) => safeSend('deepgram-transcript', result),
        (status) => {
          if (status.error) {
            console.error('capture-sidecar failed:', status.error);
            captureSidecarService = null;
            isDeepgramActive = false;
            safeSend('deepgram-status', {
              active: false,
              source: 'capture-sidecar',
              hint: `Audio sidecar error: ${status.error}`
            });
            return;
          }
          if (!status.active && status.exitCode !== undefined) {
            console.warn(`capture-sidecar exited with code ${status.exitCode}`);
            captureSidecarService = null;
            if (!deepgramStoppedByUser && status.exitCode !== 0) {
              status.hint = 'No active call detected — start Meet/Zoom/Teams first, then press Alt+R';
            }
          }
          safeSend('deepgram-status', status);
          isDeepgramActive = status.active;
        }
      );
      return;
    }

    console.log('capture-sidecar not found; starting legacy Deepgram fallback...');
    deepgramService = new DeepgramService(apiKey);

    deepgramService.onTranscript((result) => {
      safeSend('deepgram-transcript', result);
    });

    try {
      await deepgramService.start();
      isDeepgramActive = true;
      safeSend('deepgram-status', { active: true });
      console.log('Deepgram started successfully');
    } catch (err) {
      console.error('Failed to start Deepgram:', err.message);
      deepgramService = null;
    }
  }
}

ipcMain.on('deepgram-audio-chunk', (event, buffer) => {
  if (deepgramService && isDeepgramActive) {
    deepgramService.sendAudio(buffer);
  }
});

ipcMain.handle('get-desktop-audio-source', async () => {
  try {
    const sources = await desktopCapturer.getSources({ types: ['screen'] });
    return sources[0]?.id || null;
  } catch (err) {
    console.error('Failed to get desktop sources:', err);
    return null;
  }
});

let isCollapsed = false;
let preCollapseBounds = null;

ipcMain.handle('toggle-collapse', () => {
  console.log('IPC: toggle-collapse called');
  if (!mainWindow || mainWindow.isDestroyed()) return { success: false };
  
  if (isCollapsed) {
    // Expand
    if (preCollapseBounds) {
      mainWindow.setBounds(preCollapseBounds);
    }
    isCollapsed = false;
  } else {
    // Collapse
    preCollapseBounds = mainWindow.getBounds();
    mainWindow.setBounds({
      x: preCollapseBounds.x,
      y: preCollapseBounds.y,
      width: preCollapseBounds.width,
      height: 32 // Just the height of the drag bar
    });
    isCollapsed = true;
  }
  safeSend('collapse-changed', { collapsed: isCollapsed });
  return { success: true, collapsed: isCollapsed };
});



// New Cluely-style feature handlers

// Add voice transcript to history
ipcMain.handle('add-voice-transcript', async (event, transcript) => {
  console.log('IPC: add-voice-transcript called');
  if (geminiService) {
    geminiService.addToHistory('user', transcript);
  }
  return { success: true };
});

// "What should I say?" feature
ipcMain.handle('suggest-response', async (event, context) => {
  console.log('IPC: suggest-response called');
  try {
    if (!geminiService) {
      throw new Error('Gemini service not initialized');
    }
    const suggestions = await geminiService.suggestResponse(context);
    return { success: true, suggestions };
  } catch (error) {
    console.error('Error generating suggestions:', error);
    return { success: false, error: error.message };
  }
});

// Generate meeting notes
ipcMain.handle('generate-meeting-notes', async () => {
  console.log('IPC: generate-meeting-notes called');
  try {
    if (!geminiService) {
      throw new Error('Gemini service not initialized');
    }
    const notes = await geminiService.generateMeetingNotes();
    return { success: true, notes };
  } catch (error) {
    console.error('Error generating meeting notes:', error);
    return { success: false, error: error.message };
  }
});

// Generate follow-up email
ipcMain.handle('generate-follow-up-email', async () => {
  console.log('IPC: generate-follow-up-email called');
  try {
    if (!geminiService) {
      throw new Error('Gemini service not initialized');
    }
    const email = await geminiService.generateFollowUpEmail();
    return { success: true, email };
  } catch (error) {
    console.error('Error generating email:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('toggle-deepgram', async () => {
  await toggleDeepgram();
  return { active: isDeepgramActive };
});

ipcMain.handle('get-active-model', () => {
  return geminiService ? geminiService.getActiveModel() : (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite');
});

ipcMain.handle('ask-gemini', async (event, payload) => {
  const isObj = payload && typeof payload === 'object';
  const prompt = isObj ? String(payload.prompt || '') : String(payload || '');
  const mode = isObj ? (payload.mode || 'short') : 'short';
  const requestId = isObj && payload.requestId ? payload.requestId : `req_${Date.now()}`;

  try {
    if (!geminiService) {
      throw new Error('Gemini service not initialized. Check GEMINI_API_KEY.');
    }
    let meta = null;
    const answer = await geminiService.answerInterviewQuestion(prompt, {
      mode,
      onStatus: (status) => {
        safeSend('gemini-status', { requestId, status });
      },
      onChunk: (fullText, chunk) => {
        safeSend('gemini-stream-chunk', { requestId, fullText, chunk });
      },
      onMeta: (m) => {
        meta = m;
      }
    });
    return { success: true, answer, requestId, meta };
  } catch (error) {
    console.error('Error in ask-gemini:', error);
    return { success: false, error: error.message, requestId };
  }
});

ipcMain.handle('get-background-context', () => {
  return loadSavedBackgroundContext();
});

ipcMain.handle('save-background-context', (event, text) => {
  try {
    const clean = (text || '').trim();
    const filePath = getBackgroundContextPath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, clean, 'utf8');
    if (geminiService) {
      geminiService.setBackgroundContext(clean);
    }
    return { success: true };
  } catch (error) {
    console.error('Error saving background context:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('load-background-context-file', async () => {
  try {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Background Context File',
      properties: ['openFile'],
      filters: [{ name: 'Text / Markdown', extensions: ['txt', 'md'] }],
    });
    if (result.canceled || !result.filePaths.length) {
      return { canceled: true };
    }
    const content = fs.readFileSync(result.filePaths[0], 'utf8').trim();
    const savePath = getBackgroundContextPath();
    fs.mkdirSync(path.dirname(savePath), { recursive: true });
    fs.writeFileSync(savePath, content, 'utf8');
    if (geminiService) {
      geminiService.setBackgroundContext(content);
    }
    return { success: true, text: content };
  } catch (error) {
    console.error('Error loading background context file:', error);
    return { success: false, error: error.message };
  }
});

// Answer specific question
ipcMain.handle('answer-question', async (event, question) => {
  console.log('IPC: answer-question called');
  try {
    if (!geminiService) {
      throw new Error('Gemini service not initialized');
    }
    const answer = await geminiService.answerQuestion(question);
    return { success: true, answer };
  } catch (error) {
    console.error('Error answering question:', error);
    return { success: false, error: error.message };
  }
});

// Get conversation insights
ipcMain.handle('get-conversation-insights', async () => {
  console.log('IPC: get-conversation-insights called');
  try {
    if (!geminiService) {
      throw new Error('Gemini service not initialized');
    }
    const insights = await geminiService.getConversationInsights();
    return { success: true, insights };
  } catch (error) {
    console.error('Error getting insights:', error);
    return { success: false, error: error.message };
  }
});

// Clear conversation history
ipcMain.handle('clear-conversation-history', async () => {
  console.log('IPC: clear-conversation-history called');
  try {
    if (geminiService) {
      geminiService.clearHistory();
    }
    chatContext = [];
    return { success: true };
  } catch (error) {
    console.error('Error clearing history:', error);
    return { success: false, error: error.message };
  }
});

// Get conversation history
ipcMain.handle('get-conversation-history', async () => {
  console.log('IPC: get-conversation-history called');
  try {
    if (!geminiService) {
      return { success: true, history: [] };
    }
    return { success: true, history: geminiService.conversationHistory };
  } catch (error) {
    console.error('Error getting history:', error);
    return { success: false, error: error.message };
  }
});

// App event handlers
ipcMain.handle('license:activate', async (event, code) => {
  try {
    const payload = code || {};
    if (!payload.geminiKey || !payload.deepgramKey) {
      return { valid: false, error: 'Gemini and Deepgram API keys are required.' };
    }
    apiSecretStore.save({ geminiKey: payload.geminiKey, deepgramKey: payload.deepgramKey });
    process.env.GEMINI_API_KEY = payload.geminiKey;
    process.env.DEEPGRAM = payload.deepgramKey;
    initializeGemini();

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
  try {
    return await licenseManager.checkLocalLease();
  } catch (error) {
    return { valid: false, reason: error.message };
  }
});

function createActivationWindow() {
  if (activationWindow && !activationWindow.isDestroyed()) {
    activationWindow.show();
    activationWindow.focus();
    return;
  }
  activationWindow = new BrowserWindow({
    width: 520,
    height: 430,
    resizable: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'activation-preload.js'),
    },
  });
  activationWindow.loadFile(path.join(__dirname, 'activation.html'));
  activationWindow.on('closed', () => { activationWindow = null; });
}

let licensedAppStarted = false;
function startLicensedApp() {
  if (licensedAppStarted) {
    if (activationWindow) activationWindow.close();
    return;
  }
  licensedAppStarted = true;
  if (activationWindow) activationWindow.close();
  console.log('App is ready, creating window...');
  createStealthWindow();
  registerStealthShortcuts();
  isVisible = true;
  console.log('Window setup complete - will show after content loads');
  setInterval(async () => {
    try {
      const status = await licenseManager.checkLocalLease(true);
      if (!status.valid && !status.offline) app.quit();
    } catch (error) {
      console.error('License check failed:', error.message);
    }
  }, 24 * 60 * 60 * 1000).unref();
}

app.whenReady().then(async () => {
  let apiKeysPresent = false;
  try {
    const stored = apiSecretStore.load();
    apiKeysPresent = Boolean(
      (stored.geminiKey || process.env.GEMINI_API_KEY) &&
      (stored.deepgramKey || process.env.DEEPGRAM)
    );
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
  } catch (error) {
    console.error('License check failed:', error.message);
    createActivationWindow();
  }
});

app.on('window-all-closed', () => {
  // Keep running in background for stealth operation
});

app.on('activate', () => {
  if (!licenseRequired || licensedAppStarted) {
    if (BrowserWindow.getAllWindows().length === 0) createStealthWindow();
  } else if (!activationWindow) {
    createActivationWindow();
  }
  /* if (BrowserWindow.getAllWindows().length === 0) {
    createStealthWindow();
  } */
});

app.on('will-quit', () => {
  cleanupBeforeExit();
});

app.on('web-contents-created', (event, contents) => {
  contents.on('new-window', (event) => {
    event.preventDefault();
  });
});

process.title = 'SystemIdleProcess';
})();