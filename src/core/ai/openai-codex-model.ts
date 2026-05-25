import { wrapLanguageModel } from 'ai';
import type {
  LanguageModelV3,
  LanguageModelV3Content,
  LanguageModelV3FinishReason,
  LanguageModelV3GenerateResult,
  LanguageModelV3StreamPart,
  LanguageModelV3StreamResult,
  LanguageModelV3Usage,
  SharedV3ProviderMetadata,
  SharedV3ProviderOptions,
  SharedV3Warning,
} from '@ai-sdk/provider';

const DEFAULT_CODEX_INSTRUCTIONS = 'You are a helpful assistant.';

function withCodexProviderOptions(providerOptions?: SharedV3ProviderOptions): SharedV3ProviderOptions {
  const next = { ...(providerOptions ?? {}) } as Record<string, any>;
  const openai = { ...(next.openai ?? {}) };
  if (openai.store !== false) openai.store = false;
  if (typeof openai.instructions !== 'string' || openai.instructions.trim().length === 0) {
    openai.instructions = DEFAULT_CODEX_INSTRUCTIONS;
  }
  next.openai = openai;
  return next as SharedV3ProviderOptions;
}

function emptyUsage(): LanguageModelV3Usage {
  return {
    inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: undefined, text: undefined, reasoning: undefined },
  };
}

function isPassthroughContent(part: LanguageModelV3StreamPart): boolean {
  return (
    part.type === 'tool-call' ||
    part.type === 'tool-result' ||
    part.type === 'tool-approval-request' ||
    part.type === 'file' ||
    part.type === 'source'
  );
}

async function collectStreamAsGenerateResult(
  result: LanguageModelV3StreamResult,
): Promise<LanguageModelV3GenerateResult> {
  const content: LanguageModelV3Content[] = [];
  const warnings: SharedV3Warning[] = [];
  const textParts = new Map<string, { text: string; providerMetadata?: SharedV3ProviderMetadata }>();
  const reasoningParts = new Map<string, { text: string; providerMetadata?: SharedV3ProviderMetadata }>();
  let finishReason: LanguageModelV3FinishReason = { unified: 'other', raw: undefined };
  let usage = emptyUsage();
  let providerMetadata: SharedV3ProviderMetadata | undefined;
  let response: LanguageModelV3GenerateResult['response'] = result.response
    ? { headers: result.response.headers }
    : undefined;

  const flushText = (id: string, providerMetadata?: SharedV3ProviderMetadata) => {
    const part = textParts.get(id);
    if (!part) return;
    content.push({
      type: 'text',
      text: part.text,
      providerMetadata: providerMetadata ?? part.providerMetadata,
    });
    textParts.delete(id);
  };

  const flushReasoning = (id: string, providerMetadata?: SharedV3ProviderMetadata) => {
    const part = reasoningParts.get(id);
    if (!part) return;
    content.push({
      type: 'reasoning',
      text: part.text,
      providerMetadata: providerMetadata ?? part.providerMetadata,
    });
    reasoningParts.delete(id);
  };

  for await (const part of result.stream) {
    switch (part.type) {
      case 'stream-start': {
        warnings.push(...part.warnings);
        break;
      }
      case 'response-metadata': {
        response = {
          ...(response ?? {}),
          id: part.id,
          timestamp: part.timestamp,
          modelId: part.modelId,
        };
        break;
      }
      case 'text-start': {
        textParts.set(part.id, { text: '', providerMetadata: part.providerMetadata });
        break;
      }
      case 'text-delta': {
        const current = textParts.get(part.id) ?? { text: '', providerMetadata: part.providerMetadata };
        current.text += part.delta;
        current.providerMetadata = part.providerMetadata ?? current.providerMetadata;
        textParts.set(part.id, current);
        break;
      }
      case 'text-end': {
        flushText(part.id, part.providerMetadata);
        break;
      }
      case 'reasoning-start': {
        reasoningParts.set(part.id, { text: '', providerMetadata: part.providerMetadata });
        break;
      }
      case 'reasoning-delta': {
        const current = reasoningParts.get(part.id) ?? { text: '', providerMetadata: part.providerMetadata };
        current.text += part.delta;
        current.providerMetadata = part.providerMetadata ?? current.providerMetadata;
        reasoningParts.set(part.id, current);
        break;
      }
      case 'reasoning-end': {
        flushReasoning(part.id, part.providerMetadata);
        break;
      }
      case 'finish': {
        finishReason = part.finishReason;
        usage = part.usage;
        providerMetadata = part.providerMetadata;
        break;
      }
      case 'error': {
        throw part.error instanceof Error ? part.error : new Error(String(part.error));
      }
      default: {
        if (isPassthroughContent(part)) content.push(part as LanguageModelV3Content);
      }
    }
  }

  for (const id of [...textParts.keys()]) flushText(id);
  for (const id of [...reasoningParts.keys()]) flushReasoning(id);

  return {
    content,
    finishReason,
    usage,
    providerMetadata,
    request: result.request,
    response,
    warnings,
  };
}

export function wrapOpenAICodexLanguageModel(model: LanguageModelV3): LanguageModelV3 {
  return wrapLanguageModel({
    model,
    providerId: 'openai-codex',
    middleware: {
      specificationVersion: 'v3',
      transformParams: async ({ params }) => {
        const { maxOutputTokens: _maxOutputTokens, temperature: _temperature, ...next } = params;
        return {
          ...next,
          providerOptions: withCodexProviderOptions(params.providerOptions),
        };
      },
      wrapGenerate: async ({ doStream }) => collectStreamAsGenerateResult(await doStream()),
    },
  });
}
