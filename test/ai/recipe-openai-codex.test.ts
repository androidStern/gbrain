import { describe, expect, test } from 'bun:test';
import { getRecipe } from '../../src/core/ai/recipes/index.ts';
import { classifyCapabilities, getProviderCapabilities } from '../../src/core/ai/capabilities.ts';

describe('recipe: openai-codex', () => {
  test('registers as a native generation-only provider', () => {
    const r = getRecipe('openai-codex');
    expect(r).toBeDefined();
    expect(r!.tier).toBe('native');
    expect(r!.implementation).toBe('native-openai-codex');
    expect(r!.touchpoints.embedding).toBeUndefined();
    expect(r!.touchpoints.chat).toBeDefined();
    expect(r!.touchpoints.expansion).toBeDefined();
  });

  test('subagent capability gate accepts it as tool-capable without prompt caching', () => {
    const caps = getProviderCapabilities('openai-codex:gpt-5.2');
    expect(caps.supportsToolCalling).toBe(true);
    expect(caps.supportsPromptCaching).toBe(false);
    expect(classifyCapabilities('openai-codex:gpt-5.2')).toBe('degraded:no_caching');
  });
});
