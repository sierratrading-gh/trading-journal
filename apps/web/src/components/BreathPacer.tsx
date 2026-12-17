import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { IfThenPlanDto } from '@trading-journal/shared';
import styles from './BreathPacer.module.css';

// Resonance-frequency breathing (~6 breaths/min): 4s inhale, 6s exhale. Paced HRV
// biofeedback at this rate has a large calming effect (meta-analysis g≈0.83). Five
// breaths (~50s) fits inside a typical post-trade cooldown.
const INHALE_MS = 4000;
const EXHALE_MS = 6000;
const CYCLE_MS = INHALE_MS + EXHALE_MS;
const BREATHS = 5;
const TOTAL_MS = CYCLE_MS * BREATHS;
const TICK_MS = 100;

const ORB_MIN = 0.5; // fully exhaled
const ORB_MAX = 1; // fully inhaled

interface BreathState {
  phase: 'inhale' | 'exhale';
  scale: number;
  breath: number; // 1-based
}

function breathAt(elapsed: number): BreathState {
  const within = elapsed % CYCLE_MS;
  const breath = Math.min(BREATHS, Math.floor(elapsed / CYCLE_MS) + 1);
  if (within < INHALE_MS) {
    const p = within / INHALE_MS;
    return { phase: 'inhale', scale: ORB_MIN + (ORB_MAX - ORB_MIN) * p, breath };
  }
  const p = (within - INHALE_MS) / EXHALE_MS;
  return { phase: 'exhale', scale: ORB_MAX - (ORB_MAX - ORB_MIN) * p, breath };
}

/**
 * A paced-breathing pacer for the cooldown timer. An orb expands on the
 * inhale and contracts on the exhale at ~6 breaths/min; after the breathing set completes
 * it reveals the trader's if-then plans — Tendler's sequencing: calm the body first, THEN
 * re-present the pre-committed responses so they actually land.
 */
export function BreathPacer({ ifThens, onClose }: { ifThens: IfThenPlanDto[]; onClose: () => void }): JSX.Element {
  const { t } = useTranslation();
  const [elapsed, setElapsed] = useState(0);
  const [done, setDone] = useState(false);
  const startRef = useRef<number>(Date.now());

  // Restart the breathing run (also used by "Breathe again").
  const restart = (): void => {
    startRef.current = Date.now();
    setElapsed(0);
    setDone(false);
  };

  useEffect(() => {
    if (done) return;
    const id = setInterval(() => {
      const e = Date.now() - startRef.current;
      if (e >= TOTAL_MS) {
        setElapsed(TOTAL_MS);
        setDone(true);
      } else {
        setElapsed(e);
      }
    }, TICK_MS);
    return () => clearInterval(id);
  }, [done]);

  if (done) {
    return (
      <div className={styles.done}>
        <span className={styles.doneHeading}>{t('cockpit.breathe.done')}</span>
        {ifThens.length > 0 ? (
          <ul className={styles.plans}>
            {ifThens.map((it) => (
              <li key={it.id}>
                <strong>{t('settings.cockpit.ifthen.when', { trigger: t(`leaks.type.${it.trigger}`) })}</strong>{' '}
                {it.response}
              </li>
            ))}
          </ul>
        ) : (
          <p className="subtle">{t('cockpit.breathe.noPlans')}</p>
        )}
        <div className={styles.actions}>
          <button className="btn btn-sm" onClick={restart}>
            {t('cockpit.breathe.again')}
          </button>
          <button className="btn btn-sm" onClick={onClose}>
            {t('cockpit.breathe.close')}
          </button>
        </div>
      </div>
    );
  }

  const { phase, scale, breath } = breathAt(elapsed);
  return (
    <div className={styles.pacer}>
      <div className={styles.stage}>
        <div className={styles.orb} style={{ transform: `scale(${scale.toFixed(3)})` }} aria-hidden />
      </div>
      <span className={styles.phase} role="status" aria-live="polite">
        {t(phase === 'inhale' ? 'cockpit.breathe.inhale' : 'cockpit.breathe.exhale')}
      </span>
      <span className={styles.count}>{t('cockpit.breathe.count', { n: breath, total: BREATHS })}</span>
    </div>
  );
}
