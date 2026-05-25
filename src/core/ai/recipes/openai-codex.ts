import type { Recipe } from '../types.ts';

export const openaiCodex: Recipe = {
  id: 'openai-codex',
  name: 'OpenAI Codex (ChatGPT OAuth)',
  tier: 'native',
  implementation: 'native-openai-codex',
  auth_env: {
    required: [],
    optional: ['HERMES_HOME', 'HERMES_CODEX_BASE_URL', 'OPENAI_CODEX_BASE_URL'],
  },
  touchpoints: {
    expansion: {
      models: ['gpt-5.4-mini', 'gpt-5.5', 'gpt-5.4', 'gpt-5.3-codex', 'gpt-5.2', 'gpt-5.2-codex', 'gpt-5.1-codex-mini'],
      price_last_verified: '2026-05-25',
    },
    chat: {
      models: ['gpt-5.5', 'gpt-5.4', 'gpt-5.4-mini', 'gpt-5.3-codex', 'gpt-5.2', 'gpt-5.2-codex', 'gpt-5.1-codex-mini'],
      supports_tools: true,
      supports_subagent_loop: true,
      supports_prompt_cache: false,
      max_context_tokens: 200000,
      price_last_verified: '2026-05-25',
    },
  },
  setup_hint:
    'Uses Hermes openai-codex OAuth tokens from ~/.hermes/auth.json. Authenticate with `hermes auth add openai-codex`.',
};
