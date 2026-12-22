/**
 * Synthesized UI sounds (Web Audio, no assets).
 *
 * Best-effort: browsers block audio until the page has seen a user gesture
 * (autoplay policy), and headless/muted environments have no output — the
 * accompanying toasts still carry the message when sound can't.
 */

interface ToneSpec {
  freqs: number[];
  type: OscillatorType;
  /** Seconds between tone starts. */
  step: number;
  /** Seconds each tone sounds. */
  length: number;
  peak: number;
}

function playTones({ freqs, type, step, length, peak }: ToneSpec): void {
  try {
    const Ctx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    if (ctx.state === 'suspended') void ctx.resume();
    const t0 = ctx.currentTime;
    freqs.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.value = freq;
      const start = t0 + i * step;
      // A fast attack / exponential decay envelope keeps the tone from clicking.
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(peak, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + length + 0.01);
    });
    // Free the audio device once the pattern has played out.
    window.setTimeout(() => void ctx.close(), (freqs.length * step + length) * 1000 + 300);
  } catch {
    // no audio available — the visual cue still fires
  }
}

/**
 * The cooldown-violation alarm: three quick DESCENDING square-wave beeps —
 * deliberately unlike the OS notification ping, so a rule break is audibly
 * distinct from ordinary alerts.
 */
export function playCooldownAlarm(): void {
  playTones({ freqs: [880, 660, 440], type: 'square', step: 0.18, length: 0.15, peak: 0.18 });
}

/**
 * The "rate your entry" reminder: two soft ASCENDING sine tones — a gentle prompt,
 * deliberately the opposite of the harsh descending cooldown alarm so a nudge to
 * journal never sounds like a rule break.
 */
export function playConfidenceReminder(): void {
  playTones({ freqs: [660, 990], type: 'sine', step: 0.16, length: 0.28, peak: 0.12 });
}

/**
 * The mandatory-setup reminder: an insistent double triangle-wave chime played when a
 * live trade closes without a Strategy tag and `requireStrategyTag` is enabled.
 */
export function playSetupReminder(): void {
  playTones({ freqs: [784, 1046, 784, 1046], type: 'triangle', step: 0.14, length: 0.18, peak: 0.16 });
}
