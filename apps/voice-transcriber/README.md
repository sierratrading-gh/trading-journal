# voice-transcriber

Local voice sidecar for the Trading Journal, powered by ONNX Runtime:

- **Speech-to-text:** [NVIDIA Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) via [onnx-asr](https://github.com/istupakov/onnx-asr) (multilingual: English, Spanish, and 23 other European languages; `int8` ONNX by default).
- **Text-to-speech:** [Kokoro-82M v1.0](https://huggingface.co/hexgrad/Kokoro-82M) via [kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx) (English and Spanish voices).

The Node API spawns it as a subprocess — arguments in, one line of JSON out on stdout.
All audio is transient: uploaded recordings are deleted immediately after transcription,
and synthesized WAV files are deleted right after streaming back to the browser.

## Contract

### Transcribe (STT)

```bash
python -m transcriber transcribe \
  --audio /tmp/note.webm \
  --model nemo-parakeet-tdt-0.6b-v3 \
  --language en \
  --device auto \
  --compute-type auto \
  --download-root /data/stt-models
```

Non-WAV audio (e.g. browser `webm`/`opus`, `ogg`, `m4a`, `mp3`) is decoded to 16 kHz mono
16-bit PCM WAV with `ffmpeg` inside a temporary directory.

Stdout (single JSON line):

```json
{"status": "ready", "text": "...", "language": "en", "durationSeconds": 12.4, "error": null}
```

### Synthesize (TTS)

```bash
python -m transcriber synthesize \
  --text-file /tmp/digest.txt \
  --voice af_heart \
  --output /tmp/digest.wav \
  --download-dir /data/tts-models \
  --speed 1.0 \
  --device auto
```

Language (`en-us`, `en-gb`, `es`) is inferred from the voice prefix unless `--lang` is passed.
`kokoro-v1.0.onnx` (~310 MB) and `voices-v1.0.bin` (~28 MB) download once into `--download-dir`
on first use.

Stdout (single JSON line):

```json
{"status": "ready", "outputPath": "/tmp/digest.wav", "voice": "af_heart", "durationSeconds": 18.2, "error": null}
```

## Device & quantization

- `--device auto` (default) uses `CUDAExecutionProvider` when available, else `CPUExecutionProvider`.
- `--compute-type auto` (or `int8`) loads the quantized `int8` Parakeet model (~660 MB, fast on CPU).
  Pass `float32` for full-precision weights.

## Dev setup

Requires **Python 3.11+**, **ffmpeg**, and **espeak-ng**.

```bash
cd apps/voice-transcriber
python3.11 -m venv .venv
source .venv/bin/activate
pip install -e .
```

Point the API at this interpreter with `VOICE_PYTHON_BIN` in `.env` (defaults to `PYTHON_BIN`).
In Docker the venv, `ffmpeg`, and `espeak-ng` are installed into the core `app` image automatically.
