// Local Stealth UI Renderer - Gemini 3.5 Flash-Lite + Deepgram Audio/Transcript Router

const appShell = document.getElementById('app');
const chatFeed = document.getElementById('chat-feed');
const emptyState = document.getElementById('empty-state');
const promptInput = document.getElementById('prompt-input');
const btnSend = document.getElementById('btn-send');
const btnToggleDg = document.getElementById('btn-toggle-dg');
const btnScreenshot = document.getElementById('btn-screenshot');
const btnAnalyze = document.getElementById('btn-analyze');
const btnClear = document.getElementById('btn-clear');
const btnNotes = document.getElementById('btn-notes');
const btnMin = document.getElementById('stealth-minimize-btn');
const btnBottomMin = document.getElementById('bottom-minimize-btn');
const btnClose = document.getElementById('close-app-btn');
const btnContext = document.getElementById('btn-context');
const contextDot = document.getElementById('context-dot');
const contextDrawer = document.getElementById('context-drawer');
const contextInput = document.getElementById('context-input');
const contextStats = document.getElementById('context-stats');
const btnSaveContext = document.getElementById('btn-save-context');
const btnLoadContextFile = document.getElementById('btn-load-context-file');
const btnClearContext = document.getElementById('btn-clear-context');
const btnCloseContext = document.getElementById('btn-close-context');
const btnFlushNow = document.getElementById('btn-flush-now');
const shotCountEl = document.getElementById('shot-count');
const modelPill = document.getElementById('model-pill');
const dgDot = document.getElementById('stealth-deepgram-dot');
const dgLabel = document.getElementById('dg-status-label');
const interimBar = document.getElementById('stealth-interim-bar');
const interimText = document.getElementById('stealth-interim-text');
const statusToast = document.getElementById('status-text');

// Deepgram audio capture & turn coalescer state
let audioStream = null;
let audioContext = null;
let scriptProcessor = null;
let finalSegments = [];
let currentInterim = '';
let autoSendTimer = null;
let lastTranscriptContext = '';
let requestSeq = 0;
let activeModel = 'gemini-3.5-flash-lite';
let responseMode = localStorage.getItem('finter_response_mode') || 'short';

// Maps requestId -> { el, rawText, retryPrompt }
const pendingById = new Map();

const AUTO_SEND_DELAY = 1400;
const FINAL_SEGMENT_FALLBACK_DELAY = 4500;
const MAX_SCREENSHOTS = 3;

function showStatus(msg, { duration = 2200, warn = false } = {}) {
  if (!statusToast) return;
  statusToast.textContent = msg;
  statusToast.classList.toggle('warn', warn);
  statusToast.classList.remove('hidden');
  clearTimeout(showStatus._t);
  showStatus._t = setTimeout(() => {
    statusToast.classList.add('hidden');
  }, duration);
}

function isNearBottom() {
  return chatFeed.scrollHeight - chatFeed.scrollTop - chatFeed.clientHeight < 90;
}

function scrollToBottomIfNeeded(force = false) {
  if (force || isNearBottom()) {
    chatFeed.scrollTop = chatFeed.scrollHeight;
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatInlineMarkdown(text) {
  return text
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
}

function renderCodeBlockHtml(lang, code) {
  const cleanLang = escapeHtml((lang || 'code').trim());
  const cleanCode = code.replace(/^\n+|\n+$/g, '');
  return (
    `<div class="code-block">` +
    `<div class="code-header"><span class="code-lang">${cleanLang}</span>` +
    `<button class="copy-code-btn" type="button">Copy</button></div>` +
    `<pre><code>${cleanCode}</code></pre>` +
    `</div>`
  );
}

function formatMessageHtml(rawText) {
  const escaped = escapeHtml(rawText || '');
  const codeBlocks = [];

  // 1. Replace closed fenced code blocks with collision-free null-byte tokens
  let working = escaped.replace(/```([a-zA-Z0-9_+#.-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(renderCodeBlockHtml(lang, code));
    return `\n\n\u0000CODE${idx}\u0000\n\n`;
  });

  // 2. Gracefully render a trailing unclosed code block during live streaming
  working = working.replace(/```([a-zA-Z0-9_+#.-]*)\n?([\s\S]*)$/, (_, lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(renderCodeBlockHtml(lang, code));
    return `\n\n\u0000CODE${idx}\u0000\n\n`;
  });

  // 3. Parse block-level markdown (headings, lists, paragraphs)
  const lines = working.split('\n');
  const htmlParts = [];
  let inUl = false;
  let inOl = false;

  const closeLists = () => {
    if (inUl) { htmlParts.push('</ul>'); inUl = false; }
    if (inOl) { htmlParts.push('</ol>'); inOl = false; }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      closeLists();
      continue;
    }

    const codeTokenMatch = trimmed.match(/^\u0000CODE(\d+)\u0000$/);
    if (codeTokenMatch) {
      closeLists();
      htmlParts.push(codeBlocks[Number(codeTokenMatch[1])]);
      continue;
    }

    const headingMatch = trimmed.match(/^#{1,4}\s+(.*)$/);
    if (headingMatch) {
      closeLists();
      htmlParts.push(`<h3>${formatInlineMarkdown(headingMatch[1])}</h3>`);
      continue;
    }

    const ulMatch = trimmed.match(/^[-*•]\s+(.*)$/);
    if (ulMatch) {
      if (inOl) { htmlParts.push('</ol>'); inOl = false; }
      if (!inUl) { htmlParts.push('<ul>'); inUl = true; }
      htmlParts.push(`<li>${formatInlineMarkdown(ulMatch[1])}</li>`);
      continue;
    }

    const olMatch = trimmed.match(/^\d+\.\s+(.*)$/);
    if (olMatch) {
      if (inUl) { htmlParts.push('</ul>'); inUl = false; }
      if (!inOl) { htmlParts.push('<ol>'); inOl = true; }
      htmlParts.push(`<li>${formatInlineMarkdown(olMatch[1])}</li>`);
      continue;
    }

    closeLists();
    htmlParts.push(`<p>${formatInlineMarkdown(trimmed)}</p>`);
  }
  closeLists();

  // Restore any inline code token edge cases
  return htmlParts.join('').replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codeBlocks[Number(i)]);
}

function attachCodeCopyHandlers(container) {
  container.querySelectorAll('.copy-code-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pre = btn.closest('.code-block')?.querySelector('pre');
      if (pre) {
        navigator.clipboard.writeText(pre.textContent || '');
        btn.textContent = 'Copied';
        setTimeout(() => { btn.textContent = 'Copy'; }, 1200);
      }
    });
  });
}

function formatMetaString(meta) {
  if (!meta) return '';
  const parts = [];
  if (typeof meta.ttftMs === 'number' && typeof meta.totalMs === 'number' && meta.ttftMs < meta.totalMs - 120) {
    parts.push(`${(meta.ttftMs / 1000).toFixed(1)}s first`);
  }
  if (typeof meta.totalMs === 'number') {
    parts.push(`${(meta.totalMs / 1000).toFixed(1)}s`);
  }
  if (meta.model) {
    parts.push(meta.model.replace('gemini-', ''));
  }
  return parts.join(' · ');
}

function createMessageElement(role, text, { meta = null, retryPrompt = null, label = null } = {}) {
  const wrapper = document.createElement('div');
  wrapper.className = `msg msg-${role}`;

  const header = document.createElement('div');
  header.className = 'msg-header';

  const roleEl = document.createElement('div');
  roleEl.className = 'msg-role';
  roleEl.textContent = label || (role === 'user' ? 'Question / Transcript' : role === 'error' ? 'Error' : 'Gemini');

  const metaEl = document.createElement('div');
  metaEl.className = 'msg-meta';
  if (meta) {
    const timingSpan = document.createElement('span');
    timingSpan.className = 'msg-timing';
    timingSpan.textContent = formatMetaString(meta);
    metaEl.appendChild(timingSpan);
  }

  if (role === 'assistant' && text) {
    const copyBtn = document.createElement('button');
    copyBtn.className = 'msg-action-btn copy-msg-btn';
    copyBtn.type = 'button';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', () => {
      navigator.clipboard.writeText(wrapper.dataset.rawText || text);
      copyBtn.textContent = 'Copied';
      setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1200);
    });
    metaEl.appendChild(copyBtn);
  }

  if (role === 'error' && retryPrompt) {
    const retryBtn = document.createElement('button');
    retryBtn.className = 'msg-action-btn retry-msg-btn';
    retryBtn.type = 'button';
    retryBtn.textContent = 'Retry';
    retryBtn.addEventListener('click', () => {
      wrapper.remove();
      sendToGemini(retryPrompt, { addUserBubble: false });
    });
    metaEl.appendChild(retryBtn);
  }

  header.appendChild(roleEl);
  header.appendChild(metaEl);

  const bodyEl = document.createElement('div');
  bodyEl.className = 'msg-body';
  bodyEl.innerHTML = formatMessageHtml(text);
  attachCodeCopyHandlers(bodyEl);

  wrapper.dataset.rawText = text || '';
  wrapper.appendChild(header);
  wrapper.appendChild(bodyEl);
  return wrapper;
}

function appendMessage(role, text, options = {}) {
  if (emptyState) emptyState.classList.add('hidden');
  const el = createMessageElement(role, text, options);
  chatFeed.appendChild(el);
  scrollToBottomIfNeeded(true);
  return el;
}

function createPendingMessage(requestId, statusText = 'Thinking...', retryPrompt = null, label = 'Gemini') {
  if (emptyState) emptyState.classList.add('hidden');
  const el = document.createElement('div');
  el.className = 'msg msg-assistant';
  el.dataset.requestId = requestId;
  el.innerHTML =
    `<div class="msg-header">` +
    `<div class="msg-role">${escapeHtml(label)}</div>` +
    `<div class="msg-meta"><span class="msg-timing"></span></div>` +
    `</div>` +
    `<div class="msg-body"><p class="pending-text">${escapeHtml(statusText)}</p></div>`;
  chatFeed.appendChild(el);
  scrollToBottomIfNeeded(true);
  pendingById.set(requestId, { el, rawText: '', retryPrompt, label });
  return el;
}

function finalizePendingMessage(requestId, { text = null, error = null, meta = null, retryPrompt = null } = {}) {
  const entry = pendingById.get(requestId);
  pendingById.delete(requestId);

  const fallbackLabel = entry?.label || 'Gemini';
  const effectiveRetry = retryPrompt || entry?.retryPrompt || null;

  if (entry?.el) {
    if (error) {
      const replacement = createMessageElement('error', error, { retryPrompt: effectiveRetry, label: 'Error' });
      entry.el.replaceWith(replacement);
    } else {
      const finalText = text !== null ? text : entry.rawText;
      const replacement = createMessageElement('assistant', finalText, { meta, label: fallbackLabel });
      entry.el.replaceWith(replacement);
    }
    scrollToBottomIfNeeded(false);
    return;
  }

  if (error) {
    appendMessage('error', error, { retryPrompt: effectiveRetry });
  } else if (text) {
    appendMessage('assistant', text, { meta, label: fallbackLabel });
  }
}

async function sendToGemini(text, { addUserBubble = true, label = null } = {}) {
  const trimmed = (text || '').trim();
  if (!trimmed || !window.electronAPI) return;

  lastTranscriptContext = trimmed;
  if (addUserBubble) {
    appendMessage('user', trimmed, { label });
  }

  const requestId = `req_${Date.now()}_${++requestSeq}`;
  createPendingMessage(requestId, 'Thinking...', trimmed, 'Gemini');

  try {
    const res = await window.electronAPI.askGemini({
      prompt: trimmed,
      mode: responseMode,
      requestId,
    });
    if (res && res.success) {
      finalizePendingMessage(requestId, { text: res.answer, meta: res.meta });
    } else {
      finalizePendingMessage(requestId, {
        error: res?.error || 'Failed to get response from Gemini.',
        retryPrompt: trimmed,
      });
    }
  } catch (err) {
    finalizePendingMessage(requestId, {
      error: err.message || 'Request failed.',
      retryPrompt: trimmed,
    });
  }
}

function showInterimText(text) {
  if (!interimBar || !interimText) return;
  interimText.textContent = `[listening] ${text}`;
  interimBar.classList.remove('hidden');
}

function hideInterimText() {
  if (!interimBar || !interimText) return;
  interimText.textContent = '';
  interimBar.classList.add('hidden');
}

function flushTranscript(includeInterim = false) {
  if (autoSendTimer) {
    clearTimeout(autoSendTimer);
    autoSendTimer = null;
  }
  const parts = includeInterim
    ? [...finalSegments, currentInterim]
    : (finalSegments.length > 0 ? finalSegments : [currentInterim]);
  const fullText = parts.map((s) => (s || '').trim()).filter(Boolean).join(' ').trim();
  finalSegments = [];
  currentInterim = '';
  hideInterimText();
  if (fullText) {
    sendToGemini(fullText, { label: 'Transcript' });
  }
}

function scheduleAutoSend(delay) {
  if (autoSendTimer) clearTimeout(autoSendTimer);
  autoSendTimer = setTimeout(() => flushTranscript(false), delay);
}

async function startAudioCapture() {
  if (audioStream) return;
  try {
    const sourceId = await window.electronAPI.getDesktopAudioSource();
    if (!sourceId) {
      console.error('No desktop audio source');
      return;
    }

    audioStream = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'desktop' } },
      video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: sourceId } }
    });
    audioStream.getVideoTracks().forEach((t) => t.stop());

    audioContext = new AudioContext({ sampleRate: 16000 });
    const source = audioContext.createMediaStreamSource(audioStream);
    scriptProcessor = audioContext.createScriptProcessor(2048, 1, 1);

    const silentGain = audioContext.createGain();
    silentGain.gain.value = 0;

    scriptProcessor.onaudioprocess = (event) => {
      const float32 = event.inputBuffer.getChannelData(0);
      const int16 = new Int16Array(float32.length);
      for (let i = 0; i < float32.length; i++) {
        const s = Math.max(-1, Math.min(1, float32[i]));
        int16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
      }
      window.electronAPI.sendAudioChunk(int16.buffer);
    };

    source.connect(scriptProcessor);
    scriptProcessor.connect(silentGain);
    silentGain.connect(audioContext.destination);
    console.log('Deepgram audio capture started (2048 buffer, 16kHz)');
  } catch (err) {
    console.error('Audio capture failed:', err);
    showStatus(`Audio capture failed: ${err.message}`, { duration: 4000, warn: true });
  }
}

function stopAudioCapture() {
  if (autoSendTimer) {
    clearTimeout(autoSendTimer);
    autoSendTimer = null;
  }
  if (scriptProcessor) {
    scriptProcessor.disconnect();
    scriptProcessor = null;
  }
  if (audioContext) {
    audioContext.close();
    audioContext = null;
  }
  if (audioStream) {
    audioStream.getTracks().forEach((t) => t.stop());
    audioStream = null;
  }
  finalSegments = [];
  currentInterim = '';
  hideInterimText();
}

function updateContextStats(text) {
  const len = (text || '').trim().length;
  const tokens = Math.ceil(len / 4);
  if (contextStats) {
    contextStats.textContent = `${len} chars · ~${tokens} tokens`;
  }
  contextDot?.classList.toggle('hidden', len === 0);
}

function clearChatUi() {
  pendingById.clear();
  chatFeed.querySelectorAll('.msg').forEach((el) => el.remove());
  if (emptyState) emptyState.classList.remove('hidden');
  if (shotCountEl) shotCountEl.textContent = `0/${MAX_SCREENSHOTS}`;
  lastTranscriptContext = '';
  finalSegments = [];
  currentInterim = '';
  hideInterimText();
}

function setResponseMode(mode) {
  responseMode = mode;
  localStorage.setItem('finter_response_mode', mode);
  document.querySelectorAll('.mode-pill').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === mode);
  });
}

function updateModelBadge(name) {
  activeModel = name || activeModel;
  if (modelPill) {
    modelPill.textContent = activeModel;
    modelPill.title = `Active Gemini Model: ${activeModel}`;
  }
}

function setupEventListeners() {
  btnClose?.addEventListener('click', () => window.electronAPI?.closeApp());
  btnMin?.addEventListener('click', () => window.electronAPI?.toggleCollapse());
  btnBottomMin?.addEventListener('click', () => window.electronAPI?.toggleCollapse());
  btnFlushNow?.addEventListener('click', () => flushTranscript(true));

  btnContext?.addEventListener('click', async () => {
    const opening = contextDrawer?.classList.contains('hidden');
    contextDrawer?.classList.toggle('hidden');
    btnContext.classList.toggle('active', Boolean(opening));
    if (opening && window.electronAPI?.getBackgroundContext) {
      const saved = await window.electronAPI.getBackgroundContext();
      if (contextInput) {
        contextInput.value = saved || '';
        updateContextStats(saved || '');
        contextInput.focus();
      }
    }
  });

  contextInput?.addEventListener('input', () => {
    updateContextStats(contextInput.value);
  });

  btnLoadContextFile?.addEventListener('click', async () => {
    const res = await window.electronAPI?.loadBackgroundContextFile();
    if (res?.canceled) return;
    if (res?.success) {
      if (contextInput) contextInput.value = res.text || '';
      updateContextStats(res.text || '');
      showStatus('Loaded & saved context file');
      contextDrawer?.classList.add('hidden');
      btnContext?.classList.remove('active');
    } else {
      showStatus(res?.error || 'Failed to load file', { warn: true });
    }
  });

  btnClearContext?.addEventListener('click', () => {
    if (contextInput) {
      contextInput.value = '';
      updateContextStats('');
    }
  });

  btnCloseContext?.addEventListener('click', () => {
    contextDrawer?.classList.add('hidden');
    btnContext?.classList.remove('active');
  });

  btnSaveContext?.addEventListener('click', async () => {
    const val = contextInput?.value || '';
    const res = await window.electronAPI?.saveBackgroundContext(val);
    if (res?.success) {
      updateContextStats(val);
      showStatus(val.trim() ? 'Background context saved' : 'Background context cleared');
      contextDrawer?.classList.add('hidden');
      btnContext?.classList.remove('active');
    } else {
      showStatus('Failed to save context', { warn: true });
    }
  });

  btnToggleDg?.addEventListener('click', async () => {
    await window.electronAPI?.toggleDeepgram();
  });

  btnScreenshot?.addEventListener('click', async () => {
    try {
      await window.electronAPI?.takeStealthScreenshot();
    } catch (err) {
      showStatus(`Screenshot failed: ${err.message}`, { warn: true });
    }
  });

  btnAnalyze?.addEventListener('click', async () => {
    await window.electronAPI?.analyzeStealthWithContext(lastTranscriptContext);
  });

  btnClear?.addEventListener('click', async () => {
    await window.electronAPI?.clearStealth();
    await window.electronAPI?.clearConversationHistory();
    clearChatUi();
    showStatus('Cleared');
  });

  btnNotes?.addEventListener('click', async () => {
    const requestId = `notes_${Date.now()}_${++requestSeq}`;
    createPendingMessage(requestId, 'Generating meeting notes...', null, 'Meeting Notes');
    const res = await window.electronAPI?.generateMeetingNotes();
    if (res?.success) {
      finalizePendingMessage(requestId, { text: res.notes, label: 'Meeting Notes' });
    } else {
      finalizePendingMessage(requestId, { error: res?.error || 'Failed to generate notes.' });
    }
  });

  document.querySelectorAll('.mode-pill').forEach((btn) => {
    btn.addEventListener('click', () => setResponseMode(btn.dataset.mode));
  });

  document.querySelectorAll('.chip-btn[data-quick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      sendToGemini(btn.dataset.quick, { label: 'Follow-up' });
    });
  });

  btnSend?.addEventListener('click', () => {
    const val = promptInput.value;
    if (!val.trim()) return;
    promptInput.value = '';
    promptInput.style.height = 'auto';
    sendToGemini(val, { label: 'You' });
  });

  promptInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      btnSend.click();
    }
  });

  promptInput?.addEventListener('input', () => {
    promptInput.style.height = 'auto';
    promptInput.style.height = `${Math.min(promptInput.scrollHeight, 110)}px`;
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && contextDrawer && !contextDrawer.classList.contains('hidden')) {
      contextDrawer.classList.add('hidden');
      btnContext?.classList.remove('active');
    }
  });
}

function setupIpcListeners() {
  if (!window.electronAPI) return;

  window.electronAPI.onDeepgramStatus((status) => {
    const active = Boolean(status && status.active);
    dgDot?.classList.toggle('active', active);
    dgLabel?.classList.toggle('active', active);
    btnToggleDg?.classList.toggle('active', active);
    appShell?.classList.toggle('listening', active);
    if (dgLabel) dgLabel.textContent = active ? 'Live' : 'Idle';

    if (status?.hint) {
      showStatus(status.hint, { duration: 4800, warn: true });
    }

    if (active) {
      if (status.source === 'capture-sidecar') {
        stopAudioCapture();
      } else {
        startAudioCapture();
      }
    } else {
      stopAudioCapture();
    }
  });

  window.electronAPI.onDeepgramTranscript((result) => {
    if (result.endpoint) {
      scheduleAutoSend(AUTO_SEND_DELAY);
      return;
    }

    if (result.isFinal && result.text) {
      finalSegments.push(result.text);
      currentInterim = '';
      if (autoSendTimer) {
        clearTimeout(autoSendTimer);
        autoSendTimer = null;
      }
      showInterimText(finalSegments.join(' '));
      scheduleAutoSend(FINAL_SEGMENT_FALLBACK_DELAY);
    } else if (!result.isFinal && result.text) {
      if (autoSendTimer) {
        clearTimeout(autoSendTimer);
        autoSendTimer = null;
      }
      currentInterim = result.text;
      showInterimText(`${finalSegments.join(' ')} ${currentInterim}`.trim());
    }
  });

  window.electronAPI.onDeepgramFlushNow(() => flushTranscript(true));

  window.electronAPI.onGeminiStatus((data) => {
    const entry = data?.requestId ? pendingById.get(data.requestId) : null;
    if (!entry || entry.rawText) return;
    const bodyEl = entry.el.querySelector('.msg-body');
    if (bodyEl) {
      bodyEl.innerHTML = `<p class="pending-text">${escapeHtml(data.status || 'Thinking...')}</p>`;
    }
  });

  window.electronAPI.onGeminiStreamChunk((data) => {
    if (!data?.fullText) return;
    const entry = data.requestId
      ? pendingById.get(data.requestId)
      : [...pendingById.values()][0];
    if (!entry) return;
    entry.rawText = data.fullText;
    const bodyEl = entry.el.querySelector('.msg-body');
    if (bodyEl) {
      bodyEl.innerHTML = formatMessageHtml(data.fullText);
      attachCodeCopyHandlers(bodyEl);
      scrollToBottomIfNeeded(false);
    }
  });

  window.electronAPI.onGeminiModelChanged((data) => {
    if (data?.model) {
      updateModelBadge(data.model);
      showStatus(`Switched model to ${data.model}`, { duration: 3500, warn: true });
    }
  });

  window.electronAPI.onCollapseChanged((data) => {
    const collapsed = Boolean(data?.collapsed);
    const sym = collapsed ? '+' : '-';
    const title = collapsed ? 'Expand' : 'Collapse';
    if (btnMin) { btnMin.textContent = sym; btnMin.title = title; }
    if (btnBottomMin) { btnBottomMin.textContent = sym; btnBottomMin.title = title; }
  });

  window.electronAPI.onSetStealthMode((dimmed) => {
    appShell?.classList.toggle('stealth-dim', Boolean(dimmed));
    showStatus(dimmed ? 'Stealth opacity: 60%' : 'Stealth opacity: 100%', { duration: 1500 });
  });

  window.electronAPI.onScreenshotTakenStealth((count) => {
    if (shotCountEl) shotCountEl.textContent = `${count}/${MAX_SCREENSHOTS}`;
    btnScreenshot?.classList.add('flash');
    setTimeout(() => btnScreenshot?.classList.remove('flash'), 350);
    showStatus(`Screenshot ${count}/${MAX_SCREENSHOTS} captured`);
  });

  window.electronAPI.onTriggerAnalyze(() => {
    window.electronAPI?.analyzeStealthWithContext(lastTranscriptContext);
  });

  window.electronAPI.onAnalysisStart((data) => {
    const requestId = data?.requestId || `analysis_${Date.now()}`;
    createPendingMessage(requestId, 'Analyzing screenshots...', null, 'Screen Analysis');
  });

  window.electronAPI.onAnalysisResult((data) => {
    const requestId = data?.requestId;
    if (requestId && pendingById.has(requestId)) {
      finalizePendingMessage(requestId, {
        text: data.text,
        error: data.error,
        meta: data.meta,
        label: 'Screen Analysis',
      });
    } else if (data?.error) {
      appendMessage('error', data.error);
    } else if (data?.text) {
      appendMessage('assistant', data.text, { meta: data.meta, label: 'Screen Analysis' });
    }
  });

  window.electronAPI.onEmergencyClear(() => {
    clearChatUi();
    contextDrawer?.classList.add('hidden');
    btnContext?.classList.remove('active');
    showStatus('Emergency wipe complete', { duration: 1800, warn: true });
  });

  window.electronAPI.onError((msg) => {
    showStatus(String(msg || 'An error occurred'), { duration: 4000, warn: true });
  });
}

async function hydrateInitialState() {
  setResponseMode(responseMode);
  if (!window.electronAPI) return;
  const [model, savedContext, count] = await Promise.all([
    window.electronAPI.getActiveModel?.(),
    window.electronAPI.getBackgroundContext?.(),
    window.electronAPI.getScreenshotsCount?.(),
  ]);
  if (model) updateModelBadge(model);
  updateContextStats(savedContext || '');
  if (shotCountEl && typeof count === 'number') {
    shotCountEl.textContent = `${count}/${MAX_SCREENSHOTS}`;
  }
}

document.addEventListener('DOMContentLoaded', () => {
  setupEventListeners();
  setupIpcListeners();
  hydrateInitialState();
});
