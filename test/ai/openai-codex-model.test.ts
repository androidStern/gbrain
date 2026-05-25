import { describe, expect, test } from 'bun:test';
import type { LanguageModelV3 } from '@ai-sdk/provider';
import { wrapOpenAICodexLanguageModel } from '../../src/core/ai/openai-codex-model.ts';

function streamFrom(parts: any[]): ReadableStream<any> {
  return new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  });
}

describe('openai-codex model wrapper', () => {
  test('routes generate through the SDK stream path and collects text', async () => {
    let streamedParams: any = null;
    const baseModel: LanguageModelV3 = {
      specificationVersion: 'v3',
      provider: 'openai-codex.responses',
      modelId: 'gpt-5.2',
      supportedUrls: {},
      async doGenerate() {
        throw new Error('doGenerate should not be called for Codex');
      },
      async doStream(params) {
        streamedParams = params;
        return {
          stream: streamFrom([
            { type: 'stream-start', warnings: [] },
            { type: 'response-metadata', id: 'resp_1', modelId: 'gpt-5.2' },
            { type: 'text-start', id: '0' },
            { type: 'text-delta', id: '0', delta: 'po' },
            { type: 'text-delta', id: '0', delta: 'ng' },
            { type: 'text-end', id: '0' },
            {
              type: 'finish',
              finishReason: { unified: 'stop', raw: 'completed' },
              usage: {
                inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 1, text: 1, reasoning: 0 },
              },
            },
          ]),
          request: { body: { model: 'gpt-5.2' } },
          response: { headers: { 'x-test': 'ok' } },
        };
      },
    };

    const wrapped = wrapOpenAICodexLanguageModel(baseModel);
    const result = await wrapped.doGenerate({
      prompt: [],
      maxOutputTokens: 4096,
      temperature: 0.7,
      providerOptions: { openai: { store: true } },
    } as any);

    expect(result.content).toEqual([{ type: 'text', text: 'pong', providerMetadata: undefined }]);
    expect(result.finishReason).toEqual({ unified: 'stop', raw: 'completed' });
    expect(result.usage.inputTokens.total).toBe(1);
    expect(result.response?.id).toBe('resp_1');
    expect(streamedParams?.providerOptions?.openai).toMatchObject({
      store: false,
      instructions: 'You are a helpful assistant.',
    });
    expect(streamedParams?.maxOutputTokens).toBeUndefined();
    expect(streamedParams?.temperature).toBeUndefined();
  });
});
