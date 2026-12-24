# FInter OutOfBox — Zero-Silence 3-Brain Split HUD

Standalone Electron app implementing the **3-Brain Zero-Silence Split HUD** architecture:

- **Brain 0 (`src/local-memory.js`, `<5 ms`, 0 API calls)**:
  - Parses `INTERVIEW_CONTEXT.txt` into searchable project, experience, skills, cert, and HR Memory Cards.
  - Extracts exact metric chips (`10% to 47%`, `62K chunks`, `37/40`, `0.74 vs 0.42`, etc.) on live speech keywords.
  - Smart Question / Filler Gate ignores `"okay"`, `"got it"`, `"can you hear me"`, saving RPM slots.
  - Pivot Detector compares speculative draft vs. finalized transcript and aborts stale drafts.
  - Context Slicer shrinks your full background down to a focused ~400-token card slice for Brain 1.
- **Brain 1 (Speculative Ghost Opener, pre-`T=0`)**:
  - Fires once mid-sentence (after `SPECULATIVE_MIN_WORDS` words pass the gate) so your 1-line speakable opener + keyword cues are already rendered when the interviewer stops talking.
- **Brain 2 (`src/ai-orchestrator.js`, Hedged Multi-Provider Race)**:
  - Independent per-provider rate-limit buckets and 45s circuit breakers (`gemini-deep`, `gemini-fast`, `gemini-backup`, plus optional `groq`, `cerebras`, `openrouter` via native `fetch` SSE — zero extra packages).
  - If the primary lane emits zero tokens within `HEDGE_DELAY_MS` (default `650ms`), the next healthy lane races in parallel; first token wins and aborts the slower lane.
- **Brain 3 (Idle-Time Follow-Up Predictor)**:
  - Silently predicts the 2 most likely next follow-up questions while you answer; if the interviewer asks one, it answers from local cache in `0ms`.
- **Optional Detachable Cue Window (`Ctrl+Alt+Shift+D`)**:
  - Pops out the compact `T=0 CUE` mini-strip as an always-on-top, content-protected floating bar synced live.

## Quick Start (Standalone)
```powershell
cd outofbox
npm install
npm start
```
*(Or double-click `start-stealth.vbs` once `npm install` is done.)*

## Optional Phase 2 Speed Boost (`.env`)
Works right away with just `GEMINI_API_KEY` + `DEEPGRAM` (uses separate `gemini-2.5-flash-lite`, `gemini-3.5-flash-lite`, and `gemini-2.5-flash` buckets).
To unlock **~150–300ms TTFT** and independent non-Google RPM pools, add any of:
```env
GROQ_API_KEY=...
CEREBRAS_API_KEY=...
OPENROUTER_API_KEY=...
```

## Shortcuts
- `Alt+R`: Toggle listening (`capture-sidecar.exe` / Deepgram)
- `Alt+Enter`: Force-send accumulated transcript immediately (includes trailing interim words)
- `Alt+S`: Take stealth screenshot (max 3 rolling)
- `Alt+A`: Analyze screenshots with hedged Vision race + streaming
- `Ctrl+Alt+Shift+D`: Detach / re-attach `T=0 CUE` mini-window
- `Ctrl+Alt+Shift+H`: Toggle 60% / 100% stealth opacity
- `Ctrl+Alt+Shift+X`: Emergency wipe & 2-second hide
- `Ctrl+Alt+Shift+Arrows`: Snap window left / right / top / bottom
