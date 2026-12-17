import { spawn } from 'node:child_process';
import { join } from 'node:path';

/** Request to the Kokoro-82M synthesizer for one text→speech run. */
export interface SynthesizeRequest {
  textPath: string;
  voice: string;
  outputPath: string;
  downloadDir: string;
  speed?: number;
  device?: string;
}

/** The exact JSON contract the synthesizer prints to stdout. */
export interface SynthesizeResult {
  status: 'ready' | 'failed';
  outputPath: string | null;
  voice: string;
  durationSeconds: number;
  error: string | null;
}

/**
 * Spawn the Python voice sidecar to synthesize speech with Kokoro-82M (Node orchestrates,
 * Python speaks — same pattern as {@link runTranscriber}). Arguments in, one line of JSON
 * out. Never rejects: spawn/parse failures map to a `failed` result so the controller can
 * surface a clean, translatable error. Model weights download to `downloadDir` on first use.
 */
export function runSynthesizer(
  pythonBin: string,
  transcriberDir: string,
  req: SynthesizeRequest,
): Promise<SynthesizeResult> {
  const args = [
    '-m',
    'transcriber',
    'synthesize',
    '--text-file',
    req.textPath,
    '--voice',
    req.voice,
    '--output',
    req.outputPath,
    '--download-dir',
    req.downloadDir,
  ];
  if (req.speed !== undefined) args.push('--speed', String(req.speed));
  if (req.device) args.push('--device', req.device);

  return new Promise<SynthesizeResult>((resolvePromise) => {
    let stdout = '';
    let stderr = '';
    let child;
    try {
      child = spawn(pythonBin, args, {
        cwd: transcriberDir,
        env: { ...process.env, PYTHONPATH: join(transcriberDir, 'src') },
      });
    } catch (err) {
      resolvePromise(fail(req.voice, `spawn failed: ${String(err)}`));
      return;
    }

    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', (err) => resolvePromise(fail(req.voice, `process error: ${err.message}`)));
    child.on('close', () => {
      const line = stdout.trim().split('\n').filter(Boolean).pop();
      if (!line) {
        resolvePromise(fail(req.voice, `no output from synthesizer${stderr ? `: ${stderr.trim().slice(0, 300)}` : ''}`));
        return;
      }
      try {
        resolvePromise(JSON.parse(line) as SynthesizeResult);
      } catch {
        resolvePromise(fail(req.voice, `unparseable synthesizer output: ${line.slice(0, 200)}`));
      }
    });
  });
}

function fail(voice: string, error: string): SynthesizeResult {
  return { status: 'failed', outputPath: null, voice, durationSeconds: 0, error };
}
