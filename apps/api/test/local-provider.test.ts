import { describe, expect, it } from 'vitest';
import {
  classifyHardwareTier,
  normalizeLocalBaseUrl,
} from '../src/ai/providers/local.provider';

describe('LocalOpenAiProvider helpers', () => {
  it('normalizes local base URLs and falls back to default Ollama URL', () => {
    expect(normalizeLocalBaseUrl('')).toBe('http://127.0.0.1:11434/v1');
    expect(normalizeLocalBaseUrl('http://localhost:11434/v1///')).toBe('http://localhost:11434/v1');
    expect(normalizeLocalBaseUrl('http://host.docker.internal:11434/v1/')).toBe(
      'http://host.docker.internal:11434/v1',
    );
  });

  it('classifies hardware readiness tiers conservatively from RAM and VRAM', () => {
    expect(classifyHardwareTier(4, null)).toBe('insufficient');
    expect(classifyHardwareTier(8, null)).toBe('lightweight');
    expect(classifyHardwareTier(16, null)).toBe('midrange');
    expect(classifyHardwareTier(32, null)).toBe('high');
    expect(classifyHardwareTier(12, 24)).toBe('midrange');
  });
});
