import { spawn } from 'node:child_process';
import { join } from 'node:path';

/** Request to the Python transcriber (Parakeet TDT 0.6B v3 via onnx-asr). */
export interface TranscribeRequest {
  audioPath: string;
  model: string;
  /** ISO language hint returned when the model omits detected language (e.g. en, es). */
  language: string | null;
  device: string;
  computeType: string;
  downloadRoot: string;
}

/** The exact JSON contract the transcriber prints to stdout. */
export interface TranscribeResult {
  status: 'ready' | 'failed';
  text: string | null;
  language: string | null;
  durationSeconds: number;
  error: string | null;
}

/**
 * Spawn the Python voice-transcriber as a subprocess. Arguments in, one line of
 * JSON out. Never rejects: spawn/parse failures map to a `failed` result so the
 * controller can surface a clean, translatable error.
 */
export function runTranscriber(
  pythonBin: string,
  transcriberDir: string,
  req: TranscribeRequest,
): Promise<TranscribeResult> {
  const args = [
    '-m',
    'transcriber',
    'transcribe',
    '--audio',
    req.audioPath,
    '--model',
    req.model,
    '--device',
    req.device,
    '--compute-type',
    req.computeType,
    '--download-root',
    req.downloadRoot,
  ];
  if (req.language) args.push('--language', req.language);

  return new Promise<TranscribeResult>((resolvePromise) => {
    let stdout = '';
    let stderr = '';
    let child;
    try {
      child = spawn(pythonBin, args, {
        cwd: transcriberDir,
        env: {
          ...process.env,
          // Allow `python -m transcriber` even if the package isn't pip-installed.
          PYTHONPATH: join(transcriberDir, 'src'),
        },
      });
    } catch (err) {
      resolvePromise(fail(`spawn failed: ${String(err)}`));
      return;
    }

    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', (err) => resolvePromise(fail(`process error: ${err.message}`)));
    child.on('close', () => {
      const line = stdout.trim().split('\n').filter(Boolean).pop();
      if (!line) {
        resolvePromise(fail(`no output from transcriber${stderr ? `: ${stderr.trim().slice(0, 300)}` : ''}`));
        return;
      }
      try {
        resolvePromise(JSON.parse(line) as TranscribeResult);
      } catch {
        resolvePromise(fail(`unparseable transcriber output: ${line.slice(0, 200)}`));
      }
    });
  });
}

function fail(error: string): TranscribeResult {
  return { status: 'failed', text: null, language: null, durationSeconds: 0, error };
}
