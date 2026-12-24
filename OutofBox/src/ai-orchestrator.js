// ============================================================================
// MULTI-PROVIDER AI ORCHESTRATOR
// - Independent per-provider rate-limit buckets & circuit breakers
// - Native fetch SSE streaming for Groq / Cerebras / OpenRouter (0 extra deps)
// - @google/generative-ai streaming for Gemini Deep / Fast / Backup pools
// - Hedged tail-latency racing: if primary emits 0 tokens in HEDGE_DELAY_MS,
//   backup fires in parallel; first token wins and aborts the slower lane
// - Brain 1: Speculative "Ghost Opener" (mid-sentence, sliced context)
// - Brain 2: Authoritative Deep Answer (full context, multi-turn history)
// - Brain 3: Idle-time Follow-Up Predictor (pre-caches next 2 likely Q&As)
// ============================================================================

const { GoogleGenerativeAI } = require('@google/generative-ai');

function parseSSEDataLine(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('data:')) return null;
  const payload = trimmed.slice(5).trim();
  if (!payload || payload === '[DONE]') return payload === '[DONE]' ? { done: true } : null;
  try {
    const json = JSON.parse(payload);
    const delta = json.choices?.[0]?.delta?.content || json.choices?.[0]?.text || '';
    return { text: delta, done: false };
  } catch {
    return null;
  }
}

function safeJsonParse(raw) {
  const s = String(raw || '').trim();
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : s).trim();
  const start = candidate.indexOf('[');
  const end = candidate.lastIndexOf(']');
  if (start !== -1 && end > start) {
    try { return JSON.parse(candidate.slice(start, end + 1)); } catch {}
  }
  try { return JSON.parse(candidate); } catch { return null; }
}

function isModelUnavailableError(msg) {
  const m = String(msg || '').toLowerCase();
  return m.includes('404') || m.includes('not found') || m.includes('not supported for') || m.includes('model_not_found');
}

function isRateOrServerError(msg) {
  const m = String(msg || '').toLowerCase();
  return m.includes('429') || m.includes('500') || m.includes('502') || m.includes('503') || m.includes('quota') || m.includes('rate') || m.includes('overloaded');
}

function formatErrorWithCause(err) {
  const base = String(err?.message || err);
  const details = [];
  let cur = err?.cause;
  let depth = 0;
  while (cur && depth < 3) {
    const part = [cur.code, cur.message].filter(Boolean).join(': ');
    if (part && !base.includes(part) && !details.includes(part)) {
      details.push(part);
    }
    cur = cur.cause;
    depth += 1;
  }
  return details.length ? `${base} (${details.join(' → ')})` : base;
}

class AIOrchestrator {
  constructor(env = process.env, options = {}) {
    this.hedgeDelayMs = Number(env.HEDGE_DELAY_MS || 650);
    this.onLaneUpdate = options.onLaneUpdate || null;
    this.conversationHistory = [];
    this.maxHistoryLength = 20;
    this.dailyTokenCount = 0;
    this.maxDailyTokens = 4000000;
    this.speculativeAbort = null;
    this.geminiClients = new Map();
    this.lanes = new Map();
    this.configure(env);
  }

  configure(env = process.env) {
    this.hedgeDelayMs = Number(env.HEDGE_DELAY_MS || 650);
    this.geminiClients.clear();
    this.lanes.clear();

    if (env.GEMINI_API_KEY) {
      this.geminiClients.set('key1', new GoogleGenerativeAI(env.GEMINI_API_KEY));

      this._registerLane({
        id: 'gemini-deep',
        provider: 'gemini',
        label: 'Gemini 3.5 Flash-Lite (K1)',
        model: env.GEMINI_DEEP_MODEL || 'gemini-3.5-flash-lite',
        vision: true,
        minInterval: 4500,
        clientKey: 'key1',
      });

      this._registerLane({
        id: 'gemini-strong',
        provider: 'gemini',
        label: 'Gemini 3.1 Flash-Lite (K1)',
        model: env.GEMINI_STRONG_MODEL || 'gemini-3.1-flash-lite',
        vision: true,
        minInterval: 4500,
        clientKey: 'key1',
      });

      this._registerLane({
        id: 'gemini-fast',
        provider: 'gemini',
        label: 'Gemini 3.1 Flash-Lite Fast (K1)',
        model: env.GEMINI_FAST_MODEL || 'gemini-3.1-flash-lite',
        vision: true,
        minInterval: 4000,
        clientKey: 'key1',
      });

      // Key 2 is strictly standby fallback — only used if Key 1 / Groq fail or stall
      if (env.GEMINI_API_KEY_2) {
        this.geminiClients.set('key2', new GoogleGenerativeAI(env.GEMINI_API_KEY_2));

        this._registerLane({
          id: 'gemini-standby-strong',
          provider: 'gemini',
          label: 'Gemini 3.1 Flash-Lite (K2 Standby)',
          model: env.GEMINI_STRONG_MODEL || 'gemini-3.1-flash-lite',
          vision: true,
          minInterval: 4500,
          clientKey: 'key2',
        });

        this._registerLane({
          id: 'gemini-standby-lite',
          provider: 'gemini',
          label: 'Gemini 3.5 Flash-Lite (K2 Standby)',
          model: env.GEMINI_DEEP_MODEL || 'gemini-3.5-flash-lite',
          vision: true,
          minInterval: 4500,
          clientKey: 'key2',
        });
      }
    }

    if (env.GROQ_API_KEY) {
      this._registerLane({
        id: 'groq',
        provider: 'openai-compat',
        label: 'Groq Qwen 27B',
        endpoint: 'https://api.groq.com/openai/v1/chat/completions',
        apiKey: env.GROQ_API_KEY,
        // Verified live on key: ~273ms TTFT, strong reasoning/coding
        model: env.GROQ_MODEL || 'qwen/qwen3.8-27b',
        vision: false,
        minInterval: 1500,
      });
    }

    if (env.CEREBRAS_API_KEY) {
      this._registerLane({
        id: 'cerebras',
        provider: 'openai-compat',
        label: 'Cerebras',
        endpoint: 'https://api.cerebras.ai/v1/chat/completions',
        apiKey: env.CEREBRAS_API_KEY,
        model: env.CEREBRAS_MODEL || 'llama3.1-8b',
        vision: false,
        minInterval: 1200,
      });
    }

    if (env.OPENROUTER_API_KEY) {
      this._registerLane({
        id: 'openrouter',
        provider: 'openai-compat',
        label: 'OpenRouter',
        endpoint: 'https://openrouter.ai/api/v1/chat/completions',
        apiKey: env.OPENROUTER_API_KEY,
        model: env.OPENROUTER_MODEL || 'openai/gpt-4o-mini',
        vision: false,
        minInterval: 2500,
      });
    }
  }

  _registerLane(cfg) {
    this.lanes.set(cfg.id, {
      ...cfg,
      lastRequestTime: 0,
      cooldownUntil: 0,
      failures: 0,
      wins: 0,
      ttftSamples: [],
      inFlight: 0,
    });
  }

  hasAnyLane() {
    return this.lanes.size > 0;
  }

  getActivePrimaryModel() {
    return (
      this.lanes.get('gemini-deep')?.model ||
      this.lanes.get('groq')?.model ||
      this.lanes.get('cerebras')?.model ||
      'unconfigured'
    );
  }

  getProviderSnapshot() {
    const now = Date.now();
    return [...this.lanes.values()].map((l) => {
      const avgTtftMs = l.ttftSamples.length
        ? Math.round(l.ttftSamples.reduce((a, b) => a + b, 0) / l.ttftSamples.length)
        : null;
      return {
        id: l.id,
        label: l.label,
        model: l.model,
        vision: l.vision,
        healthy: now >= l.cooldownUntil,
        cooldownSec: Math.max(0, Math.ceil((l.cooldownUntil - now) / 1000)),
        wins: l.wins,
        avgTtftMs,
        inFlight: l.inFlight,
      };
    });
  }

  _emitLaneUpdate() {
    if (typeof this.onLaneUpdate === 'function') {
      try { this.onLaneUpdate(this.getProviderSnapshot()); } catch {}
    }
  }

  _pickLanes(preferredIds, { requireVision = false } = {}) {
    const now = Date.now();
    const list = [];
    for (const id of preferredIds) {
      const lane = this.lanes.get(id);
      if (!lane) continue;
      if (requireVision && !lane.vision) continue;
      if (now < lane.cooldownUntil) continue;
      list.push(lane);
    }
    // If all lanes are cooling down, still allow the soonest-to-recover lane as last resort
    if (list.length === 0) {
      const candidates = preferredIds
        .map((id) => this.lanes.get(id))
        .filter((l) => l && (!requireVision || l.vision))
        .sort((a, b) => a.cooldownUntil - b.cooldownUntil);
      if (candidates[0]) list.push(candidates[0]);
    }
    return list;
  }

  _recordSuccess(lane, ttftMs) {
    lane.failures = 0;
    lane.cooldownUntil = 0;
    lane.wins += 1;
    if (typeof ttftMs === 'number' && ttftMs >= 0) {
      lane.ttftSamples.push(ttftMs);
      if (lane.ttftSamples.length > 8) lane.ttftSamples.shift();
    }
    this._emitLaneUpdate();
  }

  _recordFailure(lane, errorMessage) {
    lane.failures += 1;
    if (isModelUnavailableError(errorMessage)) {
      lane.cooldownUntil = Date.now() + 10 * 60 * 1000; // 10 min disable
    } else if (isRateOrServerError(errorMessage) || lane.failures >= 2) {
      lane.cooldownUntil = Date.now() + 45 * 1000; // 45s circuit breaker
    }
    this._emitLaneUpdate();
  }

  addToHistory(role, content) {
    this.conversationHistory.push({ role, content: String(content || '') });
    if (this.conversationHistory.length > this.maxHistoryLength) {
      this.conversationHistory = this.conversationHistory.slice(-this.maxHistoryLength);
    }
  }

  clearHistory() {
    this.conversationHistory = [];
  }

  getContextString(maxChars = 6000) {
    const joined = this.conversationHistory
      .map((e) => `${e.role}: ${e.content}`)
      .join('\n\n');
    return joined.length > maxChars ? joined.slice(-maxChars) : joined;
  }

  estimateTokens(data) {
    if (typeof data === 'string') return Math.ceil(data.length / 4);
    if (Array.isArray(data)) {
      let total = 0;
      for (const p of data) {
        if (typeof p === 'string') total += Math.ceil(p.length / 4);
        else if (p?.text) total += Math.ceil(p.text.length / 4);
        else if (p?.inlineData?.mimeType?.startsWith('image/')) total += 1000;
        else if (p?.inlineData) total += 250;
      }
      return total;
    }
    return 100;
  }

  cancelSpeculative() {
    if (this.speculativeAbort) {
      try { this.speculativeAbort.abort(); } catch {}
      this.speculativeAbort = null;
    }
  }

  async _waitLaneSlot(lane, signal, onStatus) {
    const now = Date.now();
    const waitMs = lane.lastRequestTime + lane.minInterval - now;
    if (waitMs > 0) {
      let left = waitMs;
      while (left > 0) {
        if (signal?.aborted) throw new Error('ABORTED');
        if (onStatus && left > 400) {
          onStatus(`${lane.label} cooling (${(left / 1000).toFixed(1)}s)...`);
        }
        const step = Math.min(left, 200);
        await new Promise((r) => setTimeout(r, step));
        left -= step;
      }
    }
    if (signal?.aborted) throw new Error('ABORTED');
    lane.lastRequestTime = Date.now();
  }

  async _streamLane(lane, data, { maxTokens = 400, temperature = 0.25, signal, onStatus, onFirstToken, onChunk, skipCooldownWait = false }) {
    if (!skipCooldownWait) {
      await this._waitLaneSlot(lane, signal, onStatus);
    } else {
      lane.lastRequestTime = Date.now();
    }

    if (signal?.aborted) throw new Error('ABORTED');

    const startedAt = Date.now();
    lane.inFlight += 1;
    this._emitLaneUpdate();

    try {
      if (lane.provider === 'gemini') {
        const client = this.geminiClients.get(lane.clientKey);
        const model = client.getGenerativeModel({
          model: lane.model,
          generationConfig: {
            maxOutputTokens: maxTokens,
            temperature,
          },
        });
        const streamRes = await model.generateContentStream(data);
        let fullText = '';
        let ttftMs = null;

        for await (const chunk of streamRes.stream) {
          if (signal?.aborted) throw new Error('ABORTED');
          let chunkText = '';
          try { chunkText = chunk.text(); } catch { chunkText = ''; }
          if (chunkText) {
            if (ttftMs === null) {
              ttftMs = Date.now() - startedAt;
              if (onFirstToken && !onFirstToken(ttftMs)) {
                throw new Error('ABORTED');
              }
            }
            fullText += chunkText;
            onChunk?.(fullText, chunkText, { laneId: lane.id, model: lane.model, ttftMs });
          }
        }
        this.dailyTokenCount += this.estimateTokens(data) + Math.ceil(fullText.length / 4);
        return { text: fullText, laneId: lane.id, model: lane.model, ttftMs: ttftMs ?? (Date.now() - startedAt), totalMs: Date.now() - startedAt };
      }

      // OpenAI-compatible SSE streaming (Groq / Cerebras / OpenRouter)
      const promptText = typeof data === 'string' ? data : data.map((p) => (typeof p === 'string' ? p : p.text || '')).join('\n');
      const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${lane.apiKey}`,
      };
      if (lane.id === 'openrouter') {
        headers['HTTP-Referer'] = 'https://local.finter.hud';
        headers['X-Title'] = 'FInter OutOfBox HUD';
      }

      const res = await fetch(lane.endpoint, {
        method: 'POST',
        headers,
        signal,
        body: JSON.stringify({
          model: lane.model,
          stream: true,
          max_tokens: maxTokens,
          temperature,
          messages: [{ role: 'user', content: promptText }],
        }),
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new Error(`${res.status} ${res.statusText} ${errBody.slice(0, 180)}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let fullText = '';
      let ttftMs = null;

      while (true) {
        if (signal?.aborted) {
          try { await reader.cancel(); } catch {}
          throw new Error('ABORTED');
        }
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          const parsed = parseSSEDataLine(line);
          if (!parsed) continue;
          if (parsed.done) break;
          if (parsed.text) {
            if (ttftMs === null) {
              ttftMs = Date.now() - startedAt;
              if (onFirstToken && !onFirstToken(ttftMs)) {
                try { await reader.cancel(); } catch {}
                throw new Error('ABORTED');
              }
            }
            fullText += parsed.text;
            onChunk?.(fullText, parsed.text, { laneId: lane.id, model: lane.model, ttftMs });
          }
        }
      }

      this.dailyTokenCount += this.estimateTokens(promptText) + Math.ceil(fullText.length / 4);
      return { text: fullText, laneId: lane.id, model: lane.model, ttftMs: ttftMs ?? (Date.now() - startedAt), totalMs: Date.now() - startedAt };
    } finally {
      lane.inFlight = Math.max(0, lane.inFlight - 1);
      this._emitLaneUpdate();
    }
  }

  // Hedged race: fire primary immediately; if 0 tokens after hedgeDelayMs (or primary fails early),
  // fire next healthy lane in parallel. First token wins and aborts all other lanes.
  async _raceLanes(lanes, data, { maxTokens, temperature, hedgeDelayMs, externalSignal, onStatus, onChunk, onWinner, allowImmediateNext = true }) {
    if (!lanes.length) {
      throw new Error('No AI providers configured. Check GEMINI_API_KEY / GROQ_API_KEY in .env.');
    }

    const raceStart = Date.now();
    let winnerId = null;
    let settled = false;
    let nextIndex = 0;
    let startedCount = 0;
    let failedCount = 0;
    let hedgeTimer = null;
    const errors = [];
    const racedLanes = [];
    const controllers = new Map();

    const abortAllExcept = (keepId) => {
      for (const [id, ctrl] of controllers.entries()) {
        if (id !== keepId) {
          try { ctrl.abort(); } catch {}
        }
      }
    };

    return new Promise((resolve, reject) => {
      const cleanup = () => {
        if (hedgeTimer) { clearTimeout(hedgeTimer); hedgeTimer = null; }
        externalSignal?.removeEventListener('abort', onExternalAbort);
      };

      const onExternalAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        abortAllExcept(null);
        reject(new Error('ABORTED'));
      };

      if (externalSignal) {
        if (externalSignal.aborted) return onExternalAbort();
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }

      const launchNext = (isHedge = false) => {
        if (settled || winnerId || nextIndex >= lanes.length) return;
        const lane = lanes[nextIndex++];
        const ctrl = new AbortController();
        controllers.set(lane.id, ctrl);
        startedCount += 1;
        racedLanes.push(lane.id);

        if (isHedge) {
          onStatus?.(`Hedging → ${lane.label}...`);
        } else {
          onStatus?.(`Thinking (${lane.label})...`);
        }

        const isReadyNow = Date.now() >= lane.lastRequestTime + lane.minInterval;
        const skipWait = isHedge && isReadyNow;

        this._streamLane(lane, data, {
          maxTokens,
          temperature,
          signal: ctrl.signal,
          onStatus,
          skipCooldownWait: skipWait,
          onFirstToken: (ttftMs) => {
            if (settled) return false;
            if (winnerId && winnerId !== lane.id) return false;
            if (!winnerId) {
              winnerId = lane.id;
              if (hedgeTimer) { clearTimeout(hedgeTimer); hedgeTimer = null; }
              abortAllExcept(lane.id);
              onWinner?.({
                laneId: lane.id,
                label: lane.label,
                model: lane.model,
                hedged: racedLanes.length > 1,
                racedLanes: [...racedLanes],
                ttftMs,
              });
            }
            return true;
          },
          onChunk: (fullText, chunkText, meta) => {
            if (settled || winnerId !== lane.id) return;
            onChunk?.(fullText, chunkText, {
              ...meta,
              hedged: racedLanes.length > 1,
            });
          },
        })
          .then((result) => {
            // Guard against silent empty-output completion (prevents hanging promise)
            if (!result.text || !result.text.trim()) {
              throw new Error('empty_response');
            }
            if (settled || winnerId !== lane.id) return;
            settled = true;
            cleanup();
            this._recordSuccess(lane, result.ttftMs);
            resolve({
              ...result,
              label: lane.label,
              hedged: racedLanes.length > 1,
              racedLanes,
              wallMs: Date.now() - raceStart,
            });
          })
          .catch((err) => {
            const rawMsg = String(err?.message || err);
            if (rawMsg === 'ABORTED' || (winnerId === lane.id && settled)) return;
            if (winnerId && winnerId !== lane.id) return;

            const detailedMsg = formatErrorWithCause(err);
            console.error(`[${lane.label}] failed:`, detailedMsg);
            this._recordFailure(lane, detailedMsg);
            errors.push(`${lane.label}: ${detailedMsg}`);
            failedCount += 1;

            if (allowImmediateNext && nextIndex < lanes.length && !winnerId && !settled) {
              launchNext(true);
              return;
            }
            if (failedCount >= startedCount && nextIndex >= lanes.length && !settled) {
              settled = true;
              cleanup();
              reject(new Error(`All lanes failed → ${errors.join(' | ')}`));
            }
          });

        // Schedule hedged backup if no token arrives quickly
        if (!winnerId && nextIndex < lanes.length && hedgeDelayMs > 0) {
          if (hedgeTimer) clearTimeout(hedgeTimer);
          hedgeTimer = setTimeout(() => {
            if (!winnerId && !settled) launchNext(true);
          }, hedgeDelayMs);
        }
      };

      // If primary is currently cooling down, start secondary immediately without waiting
      const firstReady = lanes[0] && Date.now() >= lanes[0].lastRequestTime + lanes[0].minInterval;
      if (!firstReady && lanes.length > 1) {
        const readyIdx = lanes.findIndex((l) => Date.now() >= l.lastRequestTime + l.minInterval);
        if (readyIdx > 0) {
          const [readyLane] = lanes.splice(readyIdx, 1);
          lanes.unshift(readyLane);
        }
      }

      launchNext(false);
    });
  }

  // ========================================================================
  // BRAIN 1: SPECULATIVE "GHOST OPENER" (Mid-sentence, tiny context slice)
  // ========================================================================
  async runSpeculativeDraft(partialQuestion, slicedContext, { onStatus, onChunk, onWinner } = {}) {
    this.cancelSpeculative();
    const ctrl = new AbortController();
    this.speculativeAbort = ctrl;

    const lanes = this._pickLanes(['groq', 'cerebras', 'gemini-fast', 'openrouter', 'gemini-deep', 'gemini-standby-lite']);
    const prompt = [
      'You are a real-time interview whisper cue. The interviewer is ALMOST done asking:',
      `"${partialQuestion}"`,
      slicedContext ? `\nVerified candidate facts (ONLY reference numbers/tech present here):\n${slicedContext}\n` : '',
      'STRICT ACCURACY RULES:',
      '- Give ONLY 1 safe, high-level, casual student-tone lead-in sentence the candidate can speak immediately (max 22 words).',
      '- Use exact metrics/dates ONLY if explicitly written in the verified facts above; otherwise keep the lead-in conceptual.',
      '- Do NOT write code syntax, specific library method calls, or guessed complexity/edge-case claims.',
      '- End with " | CUES: " and 3 short keyword anchors separated by " • ". No intro, no quotes, no markdown headers.',
    ].filter(Boolean).join('\n');

    try {
      const res = await this._raceLanes(lanes, prompt, {
        maxTokens: 90,
        temperature: 0.2,
        hedgeDelayMs: Math.min(this.hedgeDelayMs, 550),
        externalSignal: ctrl.signal,
        onStatus,
        onChunk,
        onWinner,
      });
      if (this.speculativeAbort === ctrl) this.speculativeAbort = null;
      return res;
    } catch (err) {
      if (this.speculativeAbort === ctrl) this.speculativeAbort = null;
      throw err;
    }
  }

  // ========================================================================
  // BRAIN 2: AUTHORITATIVE DEEP ANSWER (Full context + multi-turn history)
  // ========================================================================
  async runDeepAnswer(question, { mode = 'short', fullContext = '', approvedOpener = '', onStatus, onChunk, onWinner, externalSignal } = {}) {
    const modeRules = {
      short: '[RULES: Answer like a real college student speaking in an interview — simple words, natural conversational tone, NO fancy vocabulary, NO "Sure!" / "Great question!" / repeating the question. MAX 2-3 crisp lines. For code: clean code + 1-line explanation.]',
      detailed: '[RULES: Answer clearly and naturally like a strong candidate. Cover the core approach, why it works, one concrete trade-off or metric from your background if relevant, and time/space complexity when applicable. Clean bullets when useful. No filler intro.]',
      code: '[RULES: Optimal, clean, working Python solution (Java only if explicitly requested). Brief inline comments, time/space complexity, and 2-3 key edge cases. No filler intro.]',
    };

    const historyText = this.getContextString(4500);
    const continuityRule = approvedOpener
      ? `\nOpener already shown to candidate: "${approvedOpener}"\nStay consistent with this opener and continue smoothly from it without repeating it word-for-word. Only gently clarify if a specific fact/number in it is inaccurate.`
      : '';
    const prompt = [
      modeRules[mode] || modeRules.short,
      fullContext ? `\nCandidate Background:\n${fullContext}\n` : '',
      historyText ? `\nRecent Conversation:\n${historyText}\n` : '',
      continuityRule,
      `Interviewer / User: ${question}`,
    ].filter(Boolean).join('\n');

    // Accuracy-first lane routing:
    // - Code mode → gemini-2.5-flash (K1) primary, Key 2 standby only at the tail
    // - Short / Detailed → gemini-3.5-flash-lite (K1) primary, Groq 70B hedge, Key 2 standby
    const preferredLanes = mode === 'code'
      ? ['gemini-strong', 'gemini-deep', 'groq', 'gemini-standby-strong', 'gemini-standby-lite', 'openrouter']
      : ['gemini-deep', 'groq', 'gemini-strong', 'gemini-fast', 'openrouter', 'gemini-standby-lite', 'gemini-standby-strong'];
    const lanes = this._pickLanes(preferredLanes);
    const result = await this._raceLanes(lanes, prompt, {
      maxTokens: mode === 'short' ? 280 : 900,
      temperature: mode === 'code' ? 0.15 : 0.3,
      hedgeDelayMs: mode === 'code' ? Math.max(this.hedgeDelayMs, 950) : this.hedgeDelayMs,
      externalSignal,
      onStatus,
      onChunk,
      onWinner,
    });

    this.addToHistory('user', question);
    this.addToHistory('assistant', result.text);
    return result;
  }

  // ========================================================================
  // BRAIN 3: IDLE-TIME NEXT FOLLOW-UP PREDICTOR (0.00s follow-up hits)
  // ========================================================================
  async predictNextFollowUps(lastQuestion, lastAnswer, slicedContext = '') {
    const lanes = this._pickLanes(['groq', 'cerebras', 'gemini-fast', 'openrouter', 'gemini-strong']);
    if (!lanes.length) return [];

    // Use only a lane that isn't currently cooling down heavily
    const lane = lanes[0];
    if (Date.now() < lane.lastRequestTime + lane.minInterval) return [];

    const prompt = [
      'Predict the 2 most likely technical follow-up questions an interviewer will ask next, with crisp 1-2 line casual spoken answers using exact facts only.',
      `Previous Q: ${lastQuestion}`,
      `Previous A: ${String(lastAnswer).slice(0, 500)}`,
      slicedContext ? `Facts:\n${slicedContext.slice(0, 900)}` : '',
      'Respond with ONLY a valid JSON array of 2 objects: [{"question":"...","answer":"..."}]. No markdown fences, no commentary.',
    ].filter(Boolean).join('\n');

    try {
      const res = await this._streamLane(lane, prompt, {
        maxTokens: 240,
        temperature: 0.35,
        skipCooldownWait: true,
      });
      const parsed = safeJsonParse(res.text);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((x) => x && typeof x.question === 'string' && typeof x.answer === 'string')
        .slice(0, 2)
        .map((x) => ({
          question: x.question.trim(),
          answer: x.answer.trim(),
          lane: lane.label,
        }));
    } catch {
      return [];
    }
  }

  // ========================================================================
  // MULTIMODAL SCREENSHOT ANALYSIS (Vision lanes + hedged race)
  // ========================================================================
  async analyzeScreenshots(imageParts, { context = '', fullContext = '', onStatus, onChunk, onWinner } = {}) {
    // Vision accuracy-first: gemini-2.5-flash (K1) primary, K1 fallbacks, then K2 standby
    const lanes = this._pickLanes(
      ['gemini-strong', 'gemini-deep', 'gemini-fast', 'gemini-standby-strong', 'gemini-standby-lite'],
      { requireVision: true }
    );
    const historyText = this.getContextString(3000);
    const prompt = [
      'You are an expert technical interview assistant. Analyze the screenshots and context.',
      fullContext ? `\nCANDIDATE BACKGROUND:\n${fullContext}\n` : '',
      historyText ? `\nRECENT CONVERSATION:\n${historyText}\n` : '',
      context ? `\nLATEST QUESTION:\n${context}\n` : '',
      'Format:',
      '**CODE SOLUTION:** (if coding problem, optimal working Python or Java only if asked)',
      '**ANALYSIS:** (concise, direct answer)',
      '**KEY INSIGHTS:** (3 crisp bullets including time/space complexity if code)',
    ].filter(Boolean).join('\n');

    const result = await this._raceLanes(lanes, [prompt, ...imageParts], {
      maxTokens: 1100,
      temperature: 0.2,
      hedgeDelayMs: Math.max(this.hedgeDelayMs, 900),
      onStatus,
      onChunk,
      onWinner,
    });

    this.addToHistory('user', context ? `[Screenshot + Q]: ${context}` : `[Analyzed ${imageParts.length} screenshot(s)]`);
    this.addToHistory('assistant', result.text);
    return result;
  }

  async generateMeetingNotes() {
    if (this.conversationHistory.length === 0) {
      return 'No conversation history to summarize yet.';
    }
    const lanes = this._pickLanes(['gemini-deep', 'gemini-strong', 'gemini-fast', 'groq', 'openrouter', 'gemini-standby-lite']);
    const prompt = `Generate concise interview notes from this session (Key Topics, Questions Asked, Strong Points, Follow-ups):\n\n${this.getContextString(8000)}`;
    const res = await this._raceLanes(lanes, prompt, { maxTokens: 700, temperature: 0.3, hedgeDelayMs: 900 });
    return res.text;
  }
}

module.exports = AIOrchestrator;
