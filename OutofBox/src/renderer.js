// Zero-Silence 3-Brain Split HUD Renderer

const appShell = document.getElementById('app');
const dgDot = document.getElementById('dg-dot');
const dgLabel = document.getElementById('dg-label');
const btnBrains = document.getElementById('btn-brains');
const brainsSummary = document.getElementById('brains-summary');
const providersDrawer = document.getElementById('providers-drawer');
const providersList = document.getElementById('providers-list');

const btnToggleDg = document.getElementById('btn-toggle-dg');
const btnScreenshot = document.getElementById('btn-screenshot');
const shotCountEl = document.getElementById('shot-count');
const btnAnalyze = document.getElementById('btn-analyze');
const btnDetach = document.getElementById('btn-detach');
const btnContext = document.getElementById('btn-context');
const contextDot = document.getElementById('context-dot');
const contextDrawer = document.getElementById('context-drawer');
const contextInput = document.getElementById('context-input');
const contextStats = document.getElementById('context-stats');
const btnLoadFile = document.getElementById('btn-load-file');
const btnClearContext = document.getElementById('btn-clear-context');
const btnCloseContext = document.getElementById('btn-close-context');
const btnSaveContext = document.getElementById('btn-save-context');
const btnClear = document.getElementById('btn-clear');
const btnMinTop = document.getElementById('btn-min-top');
const btnMinBottom = document.getElementById('btn-min-bottom');
const btnClose = document.getElementById('btn-close');
const superMiniPill = document.getElementById('super-mini-pill');
const miniDgDot = document.getElementById('mini-dg-dot');
const miniStatusText = document.getElementById('mini-status-text');
const miniCuePill = document.getElementById('mini-cue-pill');
const btnSuperMax = document.getElementById('btn-super-max');

const cueStrip = document.getElementById('cue-strip');
const cueBadge = document.getElementById('cue-state-badge');
const cueLaneLabel = document.getElementById('cue-lane-label');
const memoryChips = document.getElementById('memory-chips');
const cueOpener = document.getElementById('cue-opener');
const cueKeywords = document.getElementById('cue-keywords');

const interimBar = document.getElementById('interim-bar');
const interimText = document.getElementById('interim-text');
const gatePill = document.getElementById('gate-pill');
const btnFlushNow = document.getElementById('btn-flush-now');

const chatFeed = document.getElementById('chat-feed');
const emptyState = document.getElementById('empty-state');
const followupBar = document.getElementById('followup-bar');
const followupPills = document.getElementById('followup-pills');
const btnNotes = document.getElementById('btn-notes');
const promptInput = document.getElementById('prompt-input');
const btnSend = document.getElementById('btn-send');
const statusToast = document.getElementById('status-toast');

// Audio & 3-Brain Turn State
let audioStream = null;
let audioContext = null;
let scriptProcessor = null;
let finalSegments = [];
let currentInterim = '';
let autoSendTimer = null;
let lastTranscriptContext = '';
let responseMode = localStorage.getItem('oob_mode') || 'short';
let turnSeq = 1;
let currentTurnId = `turn_${Date.now()}_1`;
let speculativeSentForTurn = false;
let speculativeMinWords = 6;
let requestSeq = 0;
let recallDebounce = null;
const pendingById = new Map();

const AUTO_SEND_DELAY = 1100; // Shorter because Brain 1 already pre-drafted T=0 opener!
const FINAL_SEGMENT_FALLBACK_DELAY = 3800;

function showToast(msg, { duration = 2400, warn = false } = {}) {
  if (!statusToast) return;
  statusToast.textContent = msg;
  statusToast.classList.toggle('warn', warn);
  statusToast.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => statusToast.classList.add('hidden'), duration);
}

function escapeHtml(str) {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatInlineMarkdown(text) {
  return text
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
}

function renderCodeBlockHtml(lang, code) {
  return (
    `<div class="code-block"><div class="code-header">` +
    `<span class="code-lang">${escapeHtml((lang || 'code').trim())}</span>` +
    `<button class="copy-code-btn" type="button">Copy</button></div>` +
    `<pre><code>${code.replace(/^\n+|\n+$/g, '')}</code></pre></div>`
  );
}

function formatMessageHtml(rawText) {
  const escaped = escapeHtml(rawText || '');
  const codeBlocks = [];
  let working = escaped.replace(/```([a-zA-Z0-9_+#.-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(renderCodeBlockHtml(lang, code));
    return `\n\n\u0000CODE${idx}\u0000\n\n`;
  });
  working = working.replace(/```([a-zA-Z0-9_+#.-]*)\n?([\s\S]*)$/, (_, lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(renderCodeBlockHtml(lang, code));
    return `\n\n\u0000CODE${idx}\u0000\n\n`;
  });

  const parts = [];
  let inUl = false;
  let inOl = false;
  const closeLists = () => {
    if (inUl) { parts.push('</ul>'); inUl = false; }
    if (inOl) { parts.push('</ol>'); inOl = false; }
  };

  for (const line of working.split('\n')) {
    const t = line.trim();
    if (!t) { closeLists(); continue; }
    const mCode = t.match(/^\u0000CODE(\d+)\u0000$/);
    if (mCode) { closeLists(); parts.push(codeBlocks[Number(mCode[1])]); continue; }
    const mH = t.match(/^#{1,4}\s+(.*)$/);
    if (mH) { closeLists(); parts.push(`<h3>${formatInlineMarkdown(mH[1])}</h3>`); continue; }
    const mUl = t.match(/^[-*•]\s+(.*)$/);
    if (mUl) {
      if (inOl) { parts.push('</ol>'); inOl = false; }
      if (!inUl) { parts.push('<ul>'); inUl = true; }
      parts.push(`<li>${formatInlineMarkdown(mUl[1])}</li>`);
      continue;
    }
    const mOl = t.match(/^\d+\.\s+(.*)$/);
    if (mOl) {
      if (inUl) { parts.push('</ul>'); inUl = false; }
      if (!inOl) { parts.push('<ol>'); inOl = true; }
      parts.push(`<li>${formatInlineMarkdown(mOl[1])}</li>`);
      continue;
    }
    closeLists();
    parts.push(`<p>${formatInlineMarkdown(t)}</p>`);
  }
  closeLists();
  return parts.join('').replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codeBlocks[Number(i)]);
}

function attachCopyHandlers(el) {
  el.querySelectorAll('.copy-code-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pre = btn.closest('.code-block')?.querySelector('pre');
      if (pre) {
        navigator.clipboard.writeText(pre.textContent || '');
        btn.textContent = 'Copied';
        setTimeout(() => { btn.textContent = 'Copy'; }, 1100);
      }
    });
  });
}

function scrollIfNearBottom(force = false) {
  if (force || chatFeed.scrollHeight - chatFeed.scrollTop - chatFeed.clientHeight < 90) {
    chatFeed.scrollTop = chatFeed.scrollHeight;
  }
}

function formatMeta(meta) {
  if (!meta) return '';
  if (meta.cacheHit) return 'CACHE HIT · 0ms';
  const arr = [];
  if (meta.label) arr.push(meta.hedged ? `${meta.label} (race won)` : meta.label);
  if (typeof meta.ttftMs === 'number') arr.push(`${meta.ttftMs}ms first`);
  if (typeof meta.totalMs === 'number' && meta.totalMs > 0) arr.push(`${(meta.totalMs / 1000).toFixed(1)}s`);
  return arr.join(' · ');
}

function createMsg(role, text, { label, meta, retryPrompt } = {}) {
  const wrap = document.createElement('div');
  wrap.className = `msg msg-${role}`;
  const header = document.createElement('div');
  header.className = 'msg-header';
  const roleEl = document.createElement('div');
  roleEl.className = 'msg-role';
  roleEl.textContent = label || (role === 'user' ? 'Question' : role === 'error' ? 'Error' : 'Deep Answer');
  const metaEl = document.createElement('div');
  metaEl.className = 'msg-meta';
  if (meta) {
    const s = document.createElement('span');
    s.textContent = formatMeta(meta);
    metaEl.appendChild(s);
  }
  if (role === 'assistant' && text) {
    const cp = document.createElement('button');
    cp.className = 'msg-action-btn';
    cp.textContent = 'Copy';
    cp.addEventListener('click', () => {
      navigator.clipboard.writeText(text);
      cp.textContent = 'Copied';
      setTimeout(() => { cp.textContent = 'Copy'; }, 1100);
    });
    metaEl.appendChild(cp);
  }
  if (role === 'error' && retryPrompt) {
    const rt = document.createElement('button');
    rt.className = 'msg-action-btn';
    rt.textContent = 'Retry';
    rt.addEventListener('click', () => { wrap.remove(); sendDeepQuestion(retryPrompt, { manual: true, addBubble: false }); });
    metaEl.appendChild(rt);
  }
  header.appendChild(roleEl);
  header.appendChild(metaEl);

  const body = document.createElement('div');
  body.className = 'msg-body';
  body.innerHTML = formatMessageHtml(text);
  attachCopyHandlers(body);
  wrap.appendChild(header);
  wrap.appendChild(body);
  return wrap;
}

function addMessage(role, text, opts = {}) {
  emptyState?.classList.add('hidden');
  const el = createMsg(role, text, opts);
  chatFeed.appendChild(el);
  scrollIfNearBottom(true);
  return el;
}

function createPending(requestId, status, retryPrompt, label = 'Deep Answer') {
  emptyState?.classList.add('hidden');
  const el = document.createElement('div');
  el.className = 'msg msg-assistant';
  el.innerHTML = `<div class="msg-header"><div class="msg-role">${escapeHtml(label)}</div><div class="msg-meta"><span class="live-meta"></span></div></div><div class="msg-body"><p class="pending-text">${escapeHtml(status)}</p></div>`;
  chatFeed.appendChild(el);
  scrollIfNearBottom(true);
  pendingById.set(requestId, { el, rawText: '', retryPrompt, label });
}

function finalizePending(requestId, { text, error, meta, retryPrompt, label }) {
  const entry = pendingById.get(requestId);
  pendingById.delete(requestId);
  const useLabel = label || entry?.label || 'Deep Answer';
  if (entry?.el) {
    if (error) entry.el.replaceWith(createMsg('error', error, { retryPrompt: retryPrompt || entry.retryPrompt, label: 'Error' }));
    else entry.el.replaceWith(createMsg('assistant', text ?? entry.rawText, { meta, label: useLabel }));
    scrollIfNearBottom(false);
  } else if (error) {
    addMessage('error', error, { retryPrompt });
  } else if (text) {
    addMessage('assistant', text, { meta, label: useLabel });
  }
}

function applyCueUpdate(data) {
  if (!data) return;
  if (data.state) {
    cueStrip.className = `cue-strip state-${data.state}`;
    cueBadge.className = `cue-badge ${data.state}`;
    const labels = {
      idle: 'T=0 CUE',
      drafting: 'DRAFTING',
      draft_ready: 'DRAFT READY',
      ready: 'T=0 READY',
      pivoted: 'PIVOTED',
    };
    cueBadge.textContent = labels[data.state] || 'T=0 CUE';
    if (miniCuePill) {
      miniCuePill.textContent = data.state === 'ready' ? 'Cue Ready' : data.state === 'drafting' || data.state === 'draft_ready' ? 'Drafting' : data.state === 'pivoted' ? 'Pivoted' : 'HUD';
    }
  }
  if (data.laneLabel !== undefined) cueLaneLabel.textContent = data.laneLabel;
  if (data.memory?.chips) {
    memoryChips.innerHTML = data.memory.chips.map((c) => `<span class="mem-chip">${escapeHtml(c)}</span>`).join('');
  }
  if (data.opener !== undefined) {
    if (data.opener) {
      cueOpener.classList.remove('empty');
      cueOpener.textContent = data.opener;
    } else if (data.state === 'idle') {
      cueOpener.classList.add('empty');
      cueOpener.innerHTML = 'Your exact project metrics and speakable opener will appear here <strong>before</strong> the interviewer finishes speaking.';
    }
  }
  if (Array.isArray(data.cues)) {
    if (data.cues.length > 0) {
      cueKeywords.classList.remove('hidden');
      cueKeywords.innerHTML = data.cues.map((k) => `<span class="kw-pill">${escapeHtml(k)}</span>`).join('');
    } else {
      cueKeywords.classList.add('hidden');
    }
  }
}

function renderProviders(list) {
  if (!Array.isArray(list)) return;
  const healthyCount = list.filter((l) => l.healthy).length;
  brainsSummary.textContent = `${healthyCount}/${list.length} Lanes`;
  providersList.innerHTML = list.map((l) => {
    const ttft = l.avgTtftMs !== null ? `${l.avgTtftMs}ms` : '—';
    const sub = l.healthy ? `wins:${l.wins} · ttft:${ttft}` : `cooldown ${l.cooldownSec}s`;
    return `<div class="lane-card"><span class="lane-dot ${l.healthy ? '' : 'down'}"></span><strong>${escapeHtml(l.label)}</strong><span class="lane-meta">${escapeHtml(l.model)} · ${sub}</span></div>`;
  }).join('');
}

function renderFollowUps(items) {
  if (!Array.isArray(items) || items.length === 0) {
    followupBar.classList.add('hidden');
    followupPills.innerHTML = '';
    return;
  }
  followupBar.classList.remove('hidden');
  followupPills.innerHTML = '';
  for (const item of items) {
    const btn = document.createElement('button');
    btn.className = 'fu-pill';
    btn.textContent = item.question.length > 46 ? `${item.question.slice(0, 44)}…` : item.question;
    btn.title = item.question;
    btn.addEventListener('click', () => {
      addMessage('user', item.question, { label: 'Predicted Follow-Up' });
      addMessage('assistant', item.answer, {
        label: 'Instant Pre-Cache',
        meta: { cacheHit: true },
      });
    });
    followupPills.appendChild(btn);
  }
}

async function sendDeepQuestion(text, { manual = false, addBubble = true, turnId = null, label = null } = {}) {
  const clean = String(text || '').trim();
  if (!clean) return;
  lastTranscriptContext = clean;

  if (addBubble) addMessage('user', clean, { label: label || (manual ? 'You' : 'Transcript') });
  const requestId = `req_${Date.now()}_${++requestSeq}`;
  createPending(requestId, 'Racing lanes…', clean, 'Deep Answer');

  const res = await window.hudAPI.ask({
    prompt: clean,
    mode: responseMode,
    requestId,
    turnId,
    manual,
  });

  if (res?.skipped) {
    const entry = pendingById.get(requestId);
    pendingById.delete(requestId);
    entry?.el?.remove();
    if (res.reason?.startsWith('gate:')) {
      showToast(`Filtered filler (${res.reason.replace('gate:', '')}) — saved API call`, { duration: 1800 });
    }
    return;
  }

  if (res?.success) {
    finalizePending(requestId, { text: res.answer, meta: res.meta });
  } else {
    finalizePending(requestId, { error: res?.error || 'Request failed.', retryPrompt: clean });
  }
}

function rotateTurn() {
  turnSeq += 1;
  currentTurnId = `turn_${Date.now()}_${turnSeq}`;
  speculativeSentForTurn = false;
}

function onLiveTextProgress(combinedText) {
  interimText.textContent = `[listening] ${combinedText}`;
  interimBar.classList.remove('hidden');

  // Brain 0: Instant local recall (<5ms) debounced softly on live speech
  clearTimeout(recallDebounce);
  recallDebounce = setTimeout(async () => {
    const recalled = await window.hudAPI.recall(combinedText);
    if (recalled?.cards?.length > 0) {
      applyCueUpdate({ memory: recalled });
    }
    if (recalled?.classification) {
      gatePill.textContent = recalled.classification.kind;
      gatePill.classList.remove('hidden');
    }

    // Brain 1: Fire speculative Ghost Opener ONCE mid-sentence once enough signal exists
    const words = combinedText.trim().split(/\s+/).filter(Boolean).length;
    if (!speculativeSentForTurn && words >= speculativeMinWords && recalled?.classification?.send) {
      speculativeSentForTurn = true;
      window.hudAPI.speculative({ turnId: currentTurnId, text: combinedText });
    }
  }, 160);
}

function flushTranscript(includeInterim = false) {
  if (autoSendTimer) { clearTimeout(autoSendTimer); autoSendTimer = null; }
  const parts = includeInterim
    ? [...finalSegments, currentInterim]
    : (finalSegments.length ? finalSegments : [currentInterim]);
  const fullText = parts.map((s) => (s || '').trim()).filter(Boolean).join(' ').trim();
  const activeTurnId = currentTurnId;

  finalSegments = [];
  currentInterim = '';
  interimBar.classList.add('hidden');
  gatePill.classList.add('hidden');
  rotateTurn();

  if (fullText) {
    sendDeepQuestion(fullText, { manual: includeInterim, turnId: activeTurnId, label: 'Interviewer' });
  }
}

function scheduleAutoSend(delay) {
  if (autoSendTimer) clearTimeout(autoSendTimer);
  autoSendTimer = setTimeout(() => flushTranscript(false), delay);
}

async function startAudioCapture() {
  if (audioStream) return;
  try {
    const sourceId = await window.hudAPI.getDesktopAudioSource();
    if (!sourceId) return;
    audioStream = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'desktop' } },
      video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: sourceId } },
    });
    audioStream.getVideoTracks().forEach((t) => t.stop());
    audioContext = new AudioContext({ sampleRate: 16000 });
    const src = audioContext.createMediaStreamSource(audioStream);
    scriptProcessor = audioContext.createScriptProcessor(2048, 1, 1);
    const silent = audioContext.createGain();
    silent.gain.value = 0;
    scriptProcessor.onaudioprocess = (ev) => {
      const f32 = ev.inputBuffer.getChannelData(0);
      const i16 = new Int16Array(f32.length);
      for (let i = 0; i < f32.length; i++) {
        const s = Math.max(-1, Math.min(1, f32[i]));
        i16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
      }
      window.hudAPI.sendAudioChunk(i16.buffer);
    };
    src.connect(scriptProcessor);
    scriptProcessor.connect(silent);
    silent.connect(audioContext.destination);
  } catch (err) {
    showToast(`Audio capture error: ${err.message}`, { duration: 4000, warn: true });
  }
}

function stopAudioCapture() {
  if (autoSendTimer) { clearTimeout(autoSendTimer); autoSendTimer = null; }
  if (scriptProcessor) { scriptProcessor.disconnect(); scriptProcessor = null; }
  if (audioContext) { audioContext.close(); audioContext = null; }
  if (audioStream) { audioStream.getTracks().forEach((t) => t.stop()); audioStream = null; }
  finalSegments = [];
  currentInterim = '';
  interimBar.classList.add('hidden');
}

function clearAllUi() {
  pendingById.clear();
  chatFeed.querySelectorAll('.msg').forEach((e) => e.remove());
  emptyState?.classList.remove('hidden');
  shotCountEl.textContent = '0/3';
  finalSegments = [];
  currentInterim = '';
  lastTranscriptContext = '';
  interimBar.classList.add('hidden');
  renderFollowUps([]);
  applyCueUpdate({ state: 'idle', laneLabel: 'Listening for keywords & questions…', opener: '', cues: [], memory: { chips: [] } });
}

function setMode(mode) {
  responseMode = mode;
  localStorage.setItem('oob_mode', mode);
  document.querySelectorAll('.mode-pill').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
}

function setupEvents() {
  btnClose.addEventListener('click', () => window.hudAPI.closeApp());
  document.querySelectorAll('.js-min-btn').forEach((btn) => {
    btn.addEventListener('click', () => window.hudAPI.toggleCollapse());
  });
  superMiniPill.addEventListener('click', () => window.hudAPI.toggleCollapse());
  btnSuperMax.addEventListener('click', (e) => {
    e.stopPropagation();
    window.hudAPI.toggleCollapse();
  });
  btnFlushNow.addEventListener('click', () => flushTranscript(true));
  btnToggleDg.addEventListener('click', () => window.hudAPI.toggleDeepgram());
  btnDetach.addEventListener('click', () => window.hudAPI.toggleCueWindow());
  btnBrains.addEventListener('click', () => providersDrawer.classList.toggle('hidden'));

  btnScreenshot.addEventListener('click', async () => {
    try { await window.hudAPI.takeScreenshot(); } catch (e) { showToast(`Shot failed: ${e.message}`, { warn: true }); }
  });
  btnAnalyze.addEventListener('click', () => window.hudAPI.analyzeScreenshots(lastTranscriptContext));

  btnClear.addEventListener('click', async () => {
    await window.hudAPI.clearAll();
    clearAllUi();
    showToast('Session cleared');
  });

  btnContext.addEventListener('click', async () => {
    const opening = contextDrawer.classList.contains('hidden');
    contextDrawer.classList.toggle('hidden');
    if (opening) {
      const saved = await window.hudAPI.getContext();
      contextInput.value = saved || '';
      contextStats.textContent = `${(saved || '').length} chars`;
      contextInput.focus();
    }
  });
  btnCloseContext.addEventListener('click', () => contextDrawer.classList.add('hidden'));
  btnClearContext.addEventListener('click', () => { contextInput.value = ''; contextStats.textContent = '0 chars'; });
  btnLoadFile.addEventListener('click', async () => {
    const r = await window.hudAPI.loadContextFile();
    if (r?.success) {
      contextInput.value = r.text || '';
      contextStats.textContent = `${r.cardCount} cards · ${(r.text || '').length} chars`;
      contextDot.classList.toggle('hidden', !(r.text || '').trim());
      contextDrawer.classList.add('hidden');
      showToast(`Indexed ${r.cardCount} memory cards`);
    }
  });
  btnSaveContext.addEventListener('click', async () => {
    const r = await window.hudAPI.saveContext(contextInput.value);
    if (r?.success) {
      contextStats.textContent = `${r.cardCount} cards · ${r.chars} chars`;
      contextDot.classList.toggle('hidden', r.chars === 0);
      contextDrawer.classList.add('hidden');
      showToast(`Saved & indexed ${r.cardCount} cards`);
    }
  });

  document.querySelectorAll('.mode-pill').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  document.querySelectorAll('.chip-btn[data-quick]').forEach((b) => b.addEventListener('click', () => sendDeepQuestion(b.dataset.quick, { manual: true, label: 'Follow-up' })));

  btnNotes.addEventListener('click', async () => {
    const rid = `notes_${Date.now()}`;
    createPending(rid, 'Summarizing session…', null, 'Interview Notes');
    const r = await window.hudAPI.generateNotes();
    if (r?.success) finalizePending(rid, { text: r.notes, label: 'Interview Notes' });
    else finalizePending(rid, { error: r?.error || 'Notes failed' });
  });

  btnSend.addEventListener('click', () => {
    const val = promptInput.value.trim();
    if (!val) return;
    promptInput.value = '';
    promptInput.style.height = 'auto';
    sendDeepQuestion(val, { manual: true, label: 'You' });
  });

  promptInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); btnSend.click(); }
  });
  promptInput.addEventListener('input', () => {
    promptInput.style.height = 'auto';
    promptInput.style.height = `${Math.min(promptInput.scrollHeight, 100)}px`;
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      contextDrawer.classList.add('hidden');
      providersDrawer.classList.add('hidden');
    }
  });
}

function setupIPC() {
  window.hudAPI.onConfig((cfg) => {
    if (cfg?.speculativeMinWords) speculativeMinWords = cfg.speculativeMinWords;
    contextDot.classList.toggle('hidden', !cfg?.hasContext);
    if (cfg?.memoryCardCount) {
      showToast(`Brain 0 ready: ${cfg.memoryCardCount} memory cards indexed`, { duration: 2000 });
    }
  });
  window.hudAPI.onProvidersUpdate(renderProviders);
  window.hudAPI.onCueUpdate(applyCueUpdate);
  window.hudAPI.onCueDetached((detached) => btnDetach.classList.toggle('active', Boolean(detached)));
  window.hudAPI.onFollowUps(renderFollowUps);

  window.hudAPI.onDeepgramStatus((status) => {
    const active = Boolean(status?.active);
    dgDot.classList.toggle('active', active);
    miniDgDot.classList.toggle('active', active);
    dgLabel.classList.toggle('active', active);
    dgLabel.textContent = active ? 'Live' : 'Idle';
    miniStatusText.textContent = active ? 'Live' : 'Idle';
    btnToggleDg.classList.toggle('active', active);
    appShell.classList.toggle('listening', active);
    if (status?.hint) showToast(status.hint, { duration: 4800, warn: true });
    if (active) {
      if (status.source === 'capture-sidecar') stopAudioCapture();
      else startAudioCapture();
    } else stopAudioCapture();
  });

  window.hudAPI.onDeepgramTranscript((result) => {
    if (result.endpoint) {
      scheduleAutoSend(AUTO_SEND_DELAY);
      return;
    }
    if (result.isFinal && result.text) {
      finalSegments.push(result.text);
      currentInterim = '';
      if (autoSendTimer) { clearTimeout(autoSendTimer); autoSendTimer = null; }
      onLiveTextProgress(finalSegments.join(' '));
      scheduleAutoSend(FINAL_SEGMENT_FALLBACK_DELAY);
    } else if (!result.isFinal && result.text) {
      if (autoSendTimer) { clearTimeout(autoSendTimer); autoSendTimer = null; }
      currentInterim = result.text;
      onLiveTextProgress(`${finalSegments.join(' ')} ${currentInterim}`.trim());
    }
  });

  window.hudAPI.onDeepgramFlushNow(() => flushTranscript(true));

  window.hudAPI.onStreamStatus((data) => {
    const entry = data?.requestId ? pendingById.get(data.requestId) : null;
    if (!entry) return;
    const lm = entry.el.querySelector('.live-meta');
    if (lm) lm.textContent = data.status || '';
    if (!entry.rawText) {
      const p = entry.el.querySelector('.pending-text');
      if (p) p.textContent = data.status || 'Thinking…';
    }
  });

  window.hudAPI.onStreamChunk((data) => {
    const entry = data?.requestId ? pendingById.get(data.requestId) : [...pendingById.values()][0];
    if (!entry || !data?.fullText) return;
    entry.rawText = data.fullText;
    const body = entry.el.querySelector('.msg-body');
    if (body) {
      body.innerHTML = formatMessageHtml(data.fullText);
      attachCopyHandlers(body);
      scrollIfNearBottom(false);
    }
  });

  window.hudAPI.onScreenshotTaken((count) => {
    shotCountEl.textContent = `${count}/3`;
    btnScreenshot.classList.add('flash');
    setTimeout(() => btnScreenshot.classList.remove('flash'), 350);
    showToast(`Screenshot ${count}/3 captured`);
  });

  window.hudAPI.onTriggerAnalyze(() => window.hudAPI.analyzeScreenshots(lastTranscriptContext));
  window.hudAPI.onAnalysisStart((d) => createPending(d?.requestId || `shot_${Date.now()}`, 'Analyzing via Vision lanes…', null, 'Screen Analysis'));
  window.hudAPI.onAnalysisResult((d) => {
    if (d?.requestId && pendingById.has(d.requestId)) finalizePending(d.requestId, { text: d.text, error: d.error, meta: d.meta, label: 'Screen Analysis' });
    else if (d?.error) addMessage('error', d.error);
    else if (d?.text) addMessage('assistant', d.text, { meta: d.meta, label: 'Screen Analysis' });
  });

  window.hudAPI.onCollapseChanged((d) => {
    const collapsed = Boolean(d?.collapsed);
    appShell.classList.toggle('is-collapsed', collapsed);
    superMiniPill.classList.toggle('hidden', !collapsed);
  });

  window.hudAPI.onSetStealthMode((dimmed) => showToast(dimmed ? 'Opacity: 60%' : 'Opacity: 100%', { duration: 1300 }));
  window.hudAPI.onEmergencyClear(() => { clearAllUi(); contextDrawer.classList.add('hidden'); showToast('Emergency wipe complete', { warn: true }); });
  window.hudAPI.onError((msg) => showToast(String(msg), { duration: 3800, warn: true }));
}

document.addEventListener('DOMContentLoaded', () => {
  setMode(responseMode);
  setupEvents();
  setupIPC();
});
