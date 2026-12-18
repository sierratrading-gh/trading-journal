import { describe, expect, it } from 'vitest';
import { BRAND_DOMAIN, BRAND_NAME, BRAND_REPO_URL, BRAND_URL } from '../src/components/BrandMark';
import en from '../src/i18n/locales/en.json';
import es from '../src/i18n/locales/es.json';

describe('Sierra Trading brand constants & i18n parity', () => {
  it('exposes valid canonical brand metadata and HTTPS URLs', () => {
    expect(BRAND_NAME).toBe('Sierra Trading');
    expect(BRAND_DOMAIN).toBe('sierra.trading');
    expect(new URL(BRAND_URL).protocol).toBe('https:');
    expect(new URL(BRAND_URL).hostname).toBe(BRAND_DOMAIN);
    expect(new URL(BRAND_REPO_URL).protocol).toBe('https:');
  });

  it('defines every brand.* i18n key in both en.json and es.json', () => {
    const enMap = en as Record<string, string>;
    const esMap = es as Record<string, string>;
    const enBrandKeys = Object.keys(enMap).filter((k) => k.startsWith('brand.'));
    const esBrandKeys = Object.keys(esMap).filter((k) => k.startsWith('brand.'));

    expect(enBrandKeys.length).toBeGreaterThanOrEqual(4);
    expect(esBrandKeys.sort()).toEqual(enBrandKeys.sort());

    for (const key of enBrandKeys) {
      expect(enMap[key]?.trim().length).toBeGreaterThan(0);
      expect(esMap[key]?.trim().length).toBeGreaterThan(0);
    }
  });
});
