import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { MissingSetupTradeDto } from '@trading-journal/shared';
import { useSettings } from './SettingsContext';
import { playSetupReminder } from '../utils/alarm';

const NAG_INTERVAL_MS = 30_000;
const MAX_NAGS = 5;

interface MissingSetupContextValue {
  pendingTrades: MissingSetupTradeDto[];
  enqueue: (trades: MissingSetupTradeDto[]) => void;
  resolveTrade: (tradeId: string) => void;
}

const MissingSetupContext = createContext<MissingSetupContextValue | null>(null);

export function MissingSetupProvider({ children }: { children: ReactNode }): JSX.Element {
  const { t } = useTranslation();
  const { settings } = useSettings();
  const enabled = settings.cockpit.requireStrategyTag;

  const [pendingTrades, setPendingTrades] = useState<MissingSetupTradeDto[]>([]);
  const nagCountRef = useRef(0);
  const timerRef = useRef<number | null>(null);

  const stopNagging = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    nagCountRef.current = 0;
  }, []);

  // Clear queue & stop nagging if user turns the setting off.
  useEffect(() => {
    if (!enabled) {
      setPendingTrades([]);
      stopNagging();
    }
  }, [enabled, stopNagging]);

  useEffect(() => {
    if (!enabled || pendingTrades.length === 0) {
      stopNagging();
      return;
    }
    if (timerRef.current === null) {
      timerRef.current = window.setInterval(() => {
        if (nagCountRef.current >= MAX_NAGS) {
          stopNagging();
          return;
        }
        nagCountRef.current += 1;
        playSetupReminder();
      }, NAG_INTERVAL_MS);
    }
    return () => {
      if (pendingTrades.length === 0) stopNagging();
    };
  }, [enabled, pendingTrades.length, stopNagging]);

  useEffect(() => () => stopNagging(), [stopNagging]);

  const enqueue = useCallback(
    (incoming: MissingSetupTradeDto[]) => {
      if (!enabled || incoming.length === 0) return;
      let addedAny = false;
      setPendingTrades((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        const fresh = incoming.filter((x) => !seen.has(x.id));
        if (fresh.length === 0) return prev;
        addedAny = true;
        return [...fresh, ...prev];
      });
      if (addedAny) {
        nagCountRef.current = 0;
        playSetupReminder();
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          try {
            const first = incoming[0]!;
            new Notification(t('mandatorySetup.notifyTitle'), {
              body: t('mandatorySetup.notifyBody', {
                symbol: first.contractSymbol,
                count: incoming.length,
              }),
              tag: `missing-setup-${first.id}`,
            });
          } catch {
            // best-effort browser notification
          }
        }
      }
    },
    [enabled, t],
  );

  const resolveTrade = useCallback((tradeId: string) => {
    setPendingTrades((prev) => prev.filter((x) => x.id !== tradeId));
  }, []);

  const value = useMemo(
    () => ({ pendingTrades, enqueue, resolveTrade }),
    [pendingTrades, enqueue, resolveTrade],
  );

  return <MissingSetupContext.Provider value={value}>{children}</MissingSetupContext.Provider>;
}

export function useMissingSetup(): MissingSetupContextValue {
  const ctx = useContext(MissingSetupContext);
  if (!ctx) throw new Error('useMissingSetup must be used within MissingSetupProvider');
  return ctx;
}
