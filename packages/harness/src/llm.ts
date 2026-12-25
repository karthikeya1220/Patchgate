import type { ChatMessage, LLMToolCall } from './context.js';
import type { ToolName } from './events.js';

export interface ToolDefinitionSpec {
  name: ToolName;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LLMResponse {
  thought?: string;
  toolCalls: LLMToolCall[];
  model?: string;
  usage?: {
    inputTokens: number;
    outputTokens: number;
  };
}

export interface LLMClient {
  complete(messages: ChatMessage[], tools: ToolDefinitionSpec[]): Promise<LLMResponse>;
}

export interface OpenRouterClientOptions {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
}

interface OpenAIChatCompletionResponse {
  model?: string;
  choices?: Array<{
    message?: {
      content?: string | null;
      tool_calls?: Array<{
        id?: string;
        type?: string;
        function?: {
          name?: string;
          arguments?: string;
        };
      }>;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
}

export class OpenRouterClient implements LLMClient {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly baseUrl: string;

  constructor(options: OpenRouterClientOptions = {}) {
    const apiKey = options.apiKey ?? process.env['OPENROUTER_API_KEY'];
    if (!apiKey) {
      throw new Error(
        'Missing OPENROUTER_API_KEY. Set it in your environment or pass --mock for dry-run mode.',
      );
    }
    this.apiKey = apiKey;
    this.model =
      options.model ?? process.env['LLM_MODEL'] ?? 'anthropic/claude-sonnet-4';
    this.baseUrl = (
      options.baseUrl ?? 'https://openrouter.ai/api/v1'
    ).replace(/\/+$/, '');
  }

  async complete(
    messages: ChatMessage[],
    tools: ToolDefinitionSpec[],
  ): Promise<LLMResponse> {
    const openAIMessages = messages.map((msg) => {
      switch (msg.role) {
        case 'system':
        case 'user':
          return { role: msg.role, content: msg.content };
        case 'assistant':
          return {
            role: 'assistant',
            content: msg.content || null,
            ...(msg.toolCalls && msg.toolCalls.length > 0
              ? {
                  tool_calls: msg.toolCalls.map((tc) => ({
                    id: tc.id,
                    type: 'function' as const,
                    function: {
                      name: tc.name,
                      arguments: JSON.stringify(tc.args),
                    },
                  })),
                }
              : {}),
          };
        case 'tool':
          return {
            role: 'tool',
            tool_call_id: msg.toolCallId,
            content: msg.content,
          };
      }
    });

    const body = {
      model: this.model,
      messages: openAIMessages,
      tools: tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      })),
      tool_choice: 'auto',
    };

    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errorText = await res.text();
      throw new Error(`OpenRouter API error (${res.status}): ${errorText}`);
    }

    const data = (await res.json()) as OpenAIChatCompletionResponse;
    const message = data.choices?.[0]?.message;
    const toolCalls: LLMToolCall[] = [];

    for (const [idx, tc] of (message?.tool_calls ?? []).entries()) {
      const name = tc.function?.name as ToolName | undefined;
      if (!name) continue;
      let args: Record<string, unknown> = {};
      if (tc.function?.arguments) {
        const parsed: unknown = JSON.parse(tc.function.arguments);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          args = parsed as Record<string, unknown>;
        }
      }
      toolCalls.push({
        id: tc.id ?? `call_${Date.now()}_${idx}`,
        name,
        args,
      });
    }

    const usage =
      data.usage?.prompt_tokens !== undefined &&
      data.usage?.completion_tokens !== undefined
        ? {
            inputTokens: data.usage.prompt_tokens,
            outputTokens: data.usage.completion_tokens,
          }
        : undefined;

    return {
      thought: message?.content ?? undefined,
      toolCalls,
      model: data.model ?? this.model,
      usage,
    };
  }
}

export class MockLLMClient implements LLMClient {
  private readonly script: LLMResponse[];
  private cursor = 0;

  constructor(script?: LLMResponse[]) {
    this.script = script ?? MockLLMClient.defaultScript();
  }

  static defaultScript(): LLMResponse[] {
    return [
      {
        thought: 'Inspect repository layout first.',
        model: 'mock/sprint1-scripted',
        usage: { inputTokens: 120, outputTokens: 25 },
        toolCalls: [{ id: 'mock_1', name: 'list_files', args: {} }],
      },
      {
        thought: 'Attempt an edit on a missing file (failure 1 of 3 for doom-loop demo).',
        model: 'mock/sprint1-scripted',
        usage: { inputTokens: 180, outputTokens: 30 },
        toolCalls: [
          {
            id: 'mock_2',
            name: 'read_file',
            args: { path: '__nonexistent_file__.ts', startLine: 1, endLine: 20 },
          },
        ],
      },
      {
        thought: 'Retry missing file (failure 2 of 3).',
        model: 'mock/sprint1-scripted',
        usage: { inputTokens: 200, outputTokens: 30 },
        toolCalls: [
          {
            id: 'mock_3',
            name: 'read_file',
            args: { path: '__nonexistent_file__.ts', startLine: 1, endLine: 20 },
          },
        ],
      },
      {
        thought: 'Retry missing file (failure 3 of 3 — triggers doom-loop reset).',
        model: 'mock/sprint1-scripted',
        usage: { inputTokens: 220, outputTokens: 30 },
        toolCalls: [
          {
            id: 'mock_4',
            name: 'read_file',
            args: { path: '__nonexistent_file__.ts', startLine: 1, endLine: 20 },
          },
        ],
      },
      {
        thought: 'After reset, run a harmless command to verify the sandbox works.',
        model: 'mock/sprint1-scripted',
        usage: { inputTokens: 250, outputTokens: 30 },
        toolCalls: [
          {
            id: 'mock_5',
            name: 'run_command',
            args: { command: 'echo "mock check ok"' },
          },
        ],
      },
      {
        thought: 'Attempt finish_task; verification hook runs and gates completion.',
        model: 'mock/sprint1-scripted',
        usage: { inputTokens: 280, outputTokens: 35 },
        toolCalls: [
          {
            id: 'mock_6',
            name: 'finish_task',
            args: { summary: 'Mock run completed successfully after doom-loop recovery and verification.' },
          },
        ],
      },
    ];
  }

  async complete(): Promise<LLMResponse> {
    const next = this.script[this.cursor];
    this.cursor += 1;
    if (!next) {
      return {
        thought: 'Script exhausted; finishing task.',
        model: 'mock/sprint1-scripted',
        usage: { inputTokens: 50, outputTokens: 15 },
        toolCalls: [
          {
            id: `mock_end_${this.cursor}`,
            name: 'finish_task',
            args: { summary: 'Completed after mock script exhausted.' },
          },
        ],
      };
    }
    return next;
  }
}
