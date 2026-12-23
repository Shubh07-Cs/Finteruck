const { spawn } = require('child_process');
const readline = require('readline');
const path = require('path');

class CaptureSidecarService {
  constructor(options) {
    this.exePath = options.exePath;
    this.workDir = options.workDir;
    this.outDir = options.outDir || 'recordings';
    this.modelsDir = options.modelsDir;
    this.language = options.language || 'multi';
    this.child = null;
    this.transcriptCallback = null;
  }

  start(onTranscript, onStatus) {
    if (this.child) return;

    this.transcriptCallback = onTranscript;

    const args = [
      'capture',
      '--auto',
      '--out', this.outDir,
      '--language', this.language,
      '--mode', 'manual',
      '--them-fallback', 'local',
    ];

    if (this.modelsDir) {
      args.push(
        '--model-dir', path.join(this.modelsDir, 'nemotron-3.5-560ms'),
        '--vad-model', path.join(this.modelsDir, 'silero_vad.onnx'),
        '--turn-model', path.join(this.modelsDir, 'smart-turn-v3.2-cpu.onnx')
      );
    }

    const env = Object.assign({}, process.env);
    if (env.DEEPGRAM) {
      env.DEEPGRAM_API_KEY = env.DEEPGRAM;
    }

    this.child = spawn(this.exePath, args, {
      cwd: this.workDir,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    readline.createInterface({ input: this.child.stdout }).on('line', (line) => {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }

      if (event.track !== 'them') return;

      if (event.event === 'partial') {
        this.transcriptCallback?.({
          text: event.text || '',
          isFinal: false,
          speechFinal: false,
          source: 'capture-sidecar',
        });
      } else if (event.event === 'final') {
        this.transcriptCallback?.({
          text: event.text || '',
          isFinal: true,
          speechFinal: false,
          confidence: event.words?.length
            ? event.words.reduce((sum, word) => sum + (word.conf ?? 1), 0) / event.words.length
            : 1,
          source: 'capture-sidecar',
        });
      } else if (event.event === 'turn_end') {
        this.transcriptCallback?.({
          endpoint: true,
          type: 'turn_end',
          source: 'capture-sidecar',
        });
      }
    });

    this.child.stderr.on('data', (data) => {
      console.error('[capture-sidecar]', data.toString().trim());
    });

    this.child.on('error', (error) => {
      onStatus?.({ active: false, error: error.message, source: 'capture-sidecar' });
    });

    this.child.on('exit', (code) => {
      this.child = null;
      onStatus?.({ active: false, exitCode: code, source: 'capture-sidecar' });
    });

    onStatus?.({ active: true, source: 'capture-sidecar' });
  }

  stop() {
    if (!this.child) return;
    try {
      this.child.stdin.write('stop\n');
    } catch {}

    const child = this.child;
    const timer = setTimeout(() => {
      try {
        if (!child.killed) child.kill();
      } catch {}
    }, 4000);
    timer.unref();
  }
}

module.exports = CaptureSidecarService;
