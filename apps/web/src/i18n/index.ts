import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { ALL_ERROR_CODES, ALL_MESSAGE_CODES } from '@trading-journal/shared';
import en from './locales/en.json';
import es from './locales/es.json';

/**
 * i18n setup. `keySeparator` is disabled so the backend's dotted message/error
 * codes (e.g. "import.result", "error.notFound") map to literal flat keys —
 * the same translation file serves UI strings and backend codes uniformly.
 */
export const resources = {
  en: { translation: en },
  es: { translation: es },
} as const;

void i18n.use(initReactI18next).init({
  resources,
  lng: 'en',
  fallbackLng: 'en',
  keySeparator: false,
  interpolation: { escapeValue: false },
});

/**
 * Build-/dev-time guard: every backend message and error code must have an English
 * string (prefixed `messages.`). Returns the missing codes (empty when complete).
 */
export function findUntranslatedCodes(): string[] {
  const map = en as Record<string, string>;
  const missing: string[] = [];
  for (const code of [...ALL_MESSAGE_CODES, ...ALL_ERROR_CODES]) {
    if (!(`messages.${code}` in map)) missing.push(code);
  }
  return missing;
}

export default i18n;
