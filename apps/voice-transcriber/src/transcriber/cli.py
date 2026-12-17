"""CLI entry point for the local voice sidecar (Parakeet TDT 0.6B v3 + Kokoro-82M).

Contract (do not change without updating python-transcriber.ts / python-synthesizer.ts):

  * exactly ONE line of JSON is printed to **stdout**, nothing else;
  * all human/diagnostic logging goes to **stderr** (third-party stdout is
    redirected to stderr while loading/running models);
  * ``transcribe`` JSON shape::

        {"status": "ready"|"failed",
         "text": <str|null>,
         "language": <str|null>,
         "durationSeconds": <float>,
         "error": <str|null>}

  * ``synthesize`` JSON shape::

        {"status": "ready"|"failed",
         "outputPath": <str|null>,
         "voice": <str>,
         "durationSeconds": <float>,
         "error": <str|null>}

  * exit code is ``0`` for ready/failed alike, so the Node parent can read
    stdout. A non-zero exit is reserved for catastrophic, unparseable failures.
"""

from __future__ import annotations

import argparse
import contextlib
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import wave
from typing import Optional, Sequence

from . import __version__

DEFAULT_STT_MODEL = "nemo-parakeet-tdt-0.6b-v3"
STT_SAMPLE_RATE = 16_000
# Audio quieter than this RMS is treated as silence and returns empty text
# without loading the ASR model.
SILENCE_RMS = 0.001

KOKORO_RELEASE_BASE = (
    "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0"
)
KOKORO_MODEL_FILE = "kokoro-v1.0.onnx"
KOKORO_VOICES_FILE = "voices-v1.0.bin"


def _log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def _emit(
    status: str,
    text: Optional[str],
    language: Optional[str],
    duration_seconds: float,
    error: Optional[str],
) -> None:
    """Print the single JSON contract line for a transcribe run to stdout."""
    payload = {
        "status": status,
        "text": text,
        "language": language,
        "durationSeconds": float(duration_seconds or 0.0),
        "error": error,
    }
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


def _emit_tts(
    status: str,
    output_path: Optional[str],
    voice: str,
    error: Optional[str],
    duration_seconds: float = 0.0,
) -> None:
    """Print the single JSON contract line for a synthesize run to stdout."""
    payload = {
        "status": status,
        "outputPath": output_path,
        "voice": voice,
        "durationSeconds": float(duration_seconds or 0.0),
        "error": error,
    }
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="transcriber",
        description="Local voice sidecar: transcribe (Parakeet TDT v3) or synthesize (Kokoro-82M).",
    )
    parser.add_argument("--version", action="version", version=f"transcriber {__version__}")

    sub = parser.add_subparsers(dest="command", required=True)
    tx = sub.add_parser("transcribe", help="transcribe one audio file")
    tx.add_argument("--audio", required=True, help="path to the audio file to transcribe")
    tx.add_argument(
        "--model",
        default=DEFAULT_STT_MODEL,
        help=f"onnx-asr model name (default: {DEFAULT_STT_MODEL})",
    )
    tx.add_argument(
        "--language",
        default=None,
        help="ISO language hint returned when the model omits detected language (e.g. en, es)",
    )
    tx.add_argument(
        "--device",
        default="auto",
        choices=("auto", "cpu", "cuda"),
        help="ONNX Runtime execution provider selection (default: auto)",
    )
    tx.add_argument(
        "--compute-type",
        default="auto",
        help="quantization: auto/int8 (default, fast) or float32 (full precision)",
    )
    tx.add_argument(
        "--download-root",
        default=None,
        help="directory to cache downloaded model weights (HF_HUB_CACHE)",
    )

    sy = sub.add_parser("synthesize", help="synthesize speech from text with Kokoro-82M")
    sy.add_argument("--text-file", required=True, help="path to a UTF-8 text file to speak")
    sy.add_argument("--voice", required=True, help="Kokoro voice key, e.g. af_heart or ef_dora")
    sy.add_argument("--output", required=True, help="path to write the output WAV file")
    sy.add_argument(
        "--download-dir",
        required=True,
        help="model cache dir (Kokoro ONNX + voices pack download here on first use)",
    )
    sy.add_argument(
        "--lang",
        default=None,
        help="Kokoro language code (e.g. en-us, en-gb, es); inferred from voice prefix if omitted",
    )
    sy.add_argument(
        "--speed",
        type=float,
        default=1.0,
        help="speech rate multiplier between 0.5 and 2.0 (default: 1.0)",
    )
    sy.add_argument(
        "--device",
        default="auto",
        choices=("auto", "cpu", "cuda"),
        help="ONNX Runtime execution provider selection (default: auto)",
    )
    return parser


def _resolve_providers(device: str) -> list[str]:
    """Choose ONNX Runtime execution providers based on requested device."""
    if device == "cpu":
        return ["CPUExecutionProvider"]
    try:
        import onnxruntime as ort

        available = set(ort.get_available_providers())
    except Exception as exc:
        _log(f"onnxruntime provider probe failed, using cpu: {exc}")
        return ["CPUExecutionProvider"]

    if "CUDAExecutionProvider" in available:
        return ["CUDAExecutionProvider", "CPUExecutionProvider"]
    if device == "cuda":
        _log("CUDAExecutionProvider requested but unavailable; falling back to CPUExecutionProvider")
    return ["CPUExecutionProvider"]


def _resolve_quantization(compute_type: str) -> Optional[str]:
    """Map compute type to onnx-asr quantization arg ('int8' or None for fp32)."""
    normalized = (compute_type or "auto").strip().lower()
    if normalized in ("float32", "fp32", "none"):
        return None
    return "int8"


def _is_target_wav(path: str) -> bool:
    """Return True if path is already a 16 kHz mono 16-bit PCM WAV file."""
    try:
        with wave.open(path, "rb") as w:
            return (
                w.getnchannels() == 1
                and w.getsampwidth() == 2
                and w.getframerate() == STT_SAMPLE_RATE
                and w.getcomptype() == "NONE"
            )
    except Exception:
        return False


def _ensure_pcm_wav(src_path: str, tmp_dir: str) -> str:
    """Convert any audio container (webm/ogg/m4a/mp3/wav) to 16 kHz mono 16-bit PCM WAV."""
    if _is_target_wav(src_path):
        return src_path
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError(
            "ffmpeg is required to decode non-WAV audio (install ffmpeg or pass 16 kHz mono PCM WAV)"
        )
    dst_path = os.path.join(tmp_dir, "audio.wav")
    proc = subprocess.run(
        [
            ffmpeg,
            "-nostdin",
            "-y",
            "-v",
            "error",
            "-i",
            src_path,
            "-ac",
            "1",
            "-ar",
            str(STT_SAMPLE_RATE),
            "-c:a",
            "pcm_s16le",
            "-f",
            "wav",
            dst_path,
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    if proc.returncode != 0 or not os.path.exists(dst_path):
        err = proc.stderr.decode("utf-8", "replace").strip()[-300:]
        raise RuntimeError(f"ffmpeg decode failed (rc={proc.returncode}): {err}")
    return dst_path


def _wav_stats(wav_path: str) -> tuple[float, float]:
    """Return (duration_seconds, rms) for a 16-bit PCM WAV file."""
    import numpy as np

    with wave.open(wav_path, "rb") as w:
        rate = float(w.getframerate() or STT_SAMPLE_RATE)
        nframes = w.getnframes()
        raw = w.readframes(nframes)
    duration = nframes / rate if rate > 0 else 0.0
    if not raw:
        return duration, 0.0
    samples = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    rms = float(math.sqrt(float(np.mean(samples * samples)))) if samples.size else 0.0
    return duration, rms


def _download_file(url: str, dest_path: str) -> None:
    """Download a file atomically via a `.part` sibling, verifying Content-Length when present."""
    if os.path.isfile(dest_path):
        return
    os.makedirs(os.path.dirname(dest_path), exist_ok=True)
    part_path = f"{dest_path}.part"
    _log(f"downloading {url} -> {dest_path}")
    req = urllib.request.Request(url, headers={"User-Agent": f"trading-journal-voice/{__version__}"})
    try:
        with urllib.request.urlopen(req, timeout=300) as resp:
            expected_hdr = resp.headers.get("Content-Length")
            expected = int(expected_hdr) if expected_hdr and expected_hdr.isdigit() else None
            received = 0
            with open(part_path, "wb") as fh:
                while True:
                    chunk = resp.read(1 << 16)
                    if not chunk:
                        break
                    fh.write(chunk)
                    received += len(chunk)
        if expected is not None and received != expected:
            with contextlib.suppress(OSError):
                os.remove(part_path)
            raise RuntimeError(f"incomplete download for {os.path.basename(dest_path)}: {received}/{expected} bytes")
        os.replace(part_path, dest_path)
    except Exception:
        with contextlib.suppress(OSError):
            os.remove(part_path)
        raise


def _infer_kokoro_lang(voice: str, explicit: Optional[str]) -> str:
    """Infer Kokoro language code from voice prefix when not explicitly supplied."""
    if explicit and explicit.strip():
        return explicit.strip().lower()
    prefix = voice.strip().lower()[:1]
    if prefix == "b":
        return "en-gb"
    if prefix == "e":
        return "es"
    return "en-us"


def run_transcribe(args: argparse.Namespace) -> int:
    """Execute the transcribe command. Always emits exactly one JSON line."""
    quantization = _resolve_quantization(args.compute_type)

    # Configure Hugging Face cache before importing onnx_asr / huggingface_hub.
    os.environ["HF_HUB_DISABLE_PROGRESS_BARS"] = "1"
    if args.download_root:
        os.makedirs(args.download_root, exist_ok=True)
        os.environ["HF_HOME"] = args.download_root
        os.environ["HF_HUB_CACHE"] = args.download_root

    try:
        with tempfile.TemporaryDirectory(prefix="tj-stt-") as tmp_dir:
            wav_path = _ensure_pcm_wav(args.audio, tmp_dir)
            duration, rms = _wav_stats(wav_path)
            if duration <= 0.0 or rms < SILENCE_RMS:
                _log(f"transcribe skipped silence ({duration:.2f}s, rms={rms:.5f})")
                _emit("ready", "", args.language, duration, None)
                return 0

            providers = _resolve_providers(args.device)
            _log(
                f"transcribe model={args.model} quant={quantization or 'fp32'} "
                f"providers={providers} duration={duration:.1f}s"
            )
            with contextlib.redirect_stdout(sys.stderr):
                import onnx_asr

                model = onnx_asr.load_model(
                    args.model,
                    quantization=quantization,
                    providers=providers,
                )
                result = model.recognize(wav_path)

        if isinstance(result, str):
            text = result.strip()
        elif hasattr(result, "text"):
            text = str(result.text).strip()
        else:
            text = str(result or "").strip()
    except Exception as exc:
        _log(f"transcribe error: {type(exc).__name__}: {exc}")
        _emit("failed", None, None, 0.0, f"{type(exc).__name__}: {exc}")
        return 0

    _log(f"transcribed {len(text)} chars, {duration:.1f}s")
    _emit("ready", text, args.language, duration, None)
    return 0


def run_synthesize(args: argparse.Namespace) -> int:
    """Synthesize `--text-file` to a 16-bit PCM WAV with Kokoro-82M. Always emits one JSON line."""
    try:
        with open(args.text_file, "r", encoding="utf-8") as fh:
            text = fh.read().strip()
    except Exception as exc:
        _emit_tts("failed", None, args.voice, f"read text failed: {exc}")
        return 0
    if not text:
        _emit_tts("failed", None, args.voice, "empty text")
        return 0

    speed = max(0.5, min(2.0, float(args.speed or 1.0)))
    lang = _infer_kokoro_lang(args.voice, args.lang)
    model_path = os.path.join(args.download_dir, KOKORO_MODEL_FILE)
    voices_path = os.path.join(args.download_dir, KOKORO_VOICES_FILE)

    try:
        _download_file(f"{KOKORO_RELEASE_BASE}/{KOKORO_MODEL_FILE}", model_path)
        _download_file(f"{KOKORO_RELEASE_BASE}/{KOKORO_VOICES_FILE}", voices_path)

        providers = _resolve_providers(args.device)
        if providers and providers[0] == "CUDAExecutionProvider":
            os.environ["ONNX_PROVIDER"] = "CUDAExecutionProvider"
        else:
            os.environ.setdefault("ONNX_PROVIDER", "CPUExecutionProvider")

        _log(f"synthesize voice={args.voice} lang={lang} speed={speed} chars={len(text)}")
        with contextlib.redirect_stdout(sys.stderr):
            import numpy as np
            from kokoro_onnx import Kokoro

            kokoro = Kokoro(model_path, voices_path)
            samples, sample_rate = kokoro.create(text, voice=args.voice, speed=speed, lang=lang)

        arr = np.asarray(samples, dtype=np.float32)
        if arr.ndim > 1:
            arr = arr.mean(axis=-1)
        pcm = (np.clip(arr, -1.0, 1.0) * 32767.0).astype("<i2")
        rate = int(sample_rate or 24_000)

        out_dir = os.path.dirname(os.path.abspath(args.output))
        if out_dir:
            os.makedirs(out_dir, exist_ok=True)
        with wave.open(args.output, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(rate)
            w.writeframes(pcm.tobytes())

        duration = float(pcm.size) / float(rate) if rate > 0 else 0.0
    except Exception as exc:
        _log(f"synthesize error: {type(exc).__name__}: {exc}")
        _emit_tts("failed", None, args.voice, f"{type(exc).__name__}: {exc}")
        return 0

    _log(f"synthesized {duration:.1f}s wav")
    _emit_tts("ready", args.output, args.voice, None, duration)
    return 0


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_parser()
    try:
        args = parser.parse_args(argv)
    except SystemExit as exc:
        return int(exc.code or 0)

    try:
        if args.command == "transcribe":
            return run_transcribe(args)
        if args.command == "synthesize":
            return run_synthesize(args)
        _emit("failed", None, None, 0.0, f"unknown command {args.command!r}")
        return 0
    except Exception as exc:  # absolute last-resort guard
        _log(f"unexpected error: {type(exc).__name__}: {exc}")
        try:
            _emit("failed", None, None, 0.0, f"unexpected: {exc}")
        except Exception:
            return 1
        return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
