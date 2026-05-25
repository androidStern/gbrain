import { describe, expect, test } from 'bun:test';
import {
  createOpenAICodexProviderOptions,
  type OpenAICodexCredentialResolver,
} from '../../src/core/ai/openai-codex-auth.ts';

describe('openai-codex OAuth provider options', () => {
  test('uses normal OpenAI provider knobs with Hermes OAuth credentials', async () => {
    const resolver: OpenAICodexCredentialResolver = async () => ({
      accessToken: 'oauth-access-token',
      baseURL: 'https://chatgpt.com/backend-api/codex',
      source: 'hermes-auth-store',
      headers: {
        originator: 'codex_cli_rs',
        'ChatGPT-Account-ID': 'acct_test',
      },
    });

    const options = await createOpenAICodexProviderOptions({}, resolver);

    expect(options).toEqual({
      name: 'openai-codex',
      baseURL: 'https://chatgpt.com/backend-api/codex',
      apiKey: 'oauth-access-token',
      headers: {
        originator: 'codex_cli_rs',
        'ChatGPT-Account-ID': 'acct_test',
      },
    });
    expect('fetch' in options).toBe(false);
  });
});
