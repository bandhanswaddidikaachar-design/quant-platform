/**
 * Render a canonical `Conversation` back to a caller dialect, and build the
 * Bifrost-routed request envelope.
 *
 * The Bifrost envelope references ONLY `route.virtualKeyId`. It never contains
 * a raw provider key, an `authorization` header, or any provider secret
 * material; the router swaps the virtual key for the real credential
 * server-side.
 */

import type {
  BifrostRequest,
  BifrostRoute,
  Conversation,
  ConversationParams,
  Dialect,
  JsonValue,
  Part,
  ToolSpec,
  Turn,
} from './types.js';
import { DEFAULT_MAX_TOKENS } from './normalize.js';

function commonParams(params: ConversationParams): Record<string, unknown> {
  return {
    ...(params.temperature === undefined ? {} : { temperature: params.temperature }),
    ...(params.topP === undefined ? {} : { top_p: params.topP }),
    ...(params.stream === undefined ? {} : { stream: params.stream }),
    ...(params.stop === undefined ? {} : { stop: [...params.stop] }),
  };
}

function renderToolChoice(params: ConversationParams): unknown {
  const choice = params.toolChoice;
  if (choice === undefined) return undefined;
  if (typeof choice === 'string') return choice;
  return { type: 'function', function: { name: choice.name } };
}

function renderResponseFormat(params: ConversationParams): unknown {
  return params.responseFormat === 'json_object' ? { type: 'json_object' } : undefined;
}

function argumentsToWire(value: JsonValue): string {
  return JSON.stringify(value ?? {});
}

function turnText(turn: Turn): string {
  return turn.parts
    .filter((part): part is Extract<Part, { kind: 'text' }> => part.kind === 'text')
    .map((part) => part.text)
    .join('\n');
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

function messagesTool(tool: ToolSpec): Record<string, unknown> {
  return {
    name: tool.name,
    ...(tool.description === undefined ? {} : { description: tool.description }),
    input_schema: tool.parameters,
  };
}

function renderMessages(conversation: Conversation): Record<string, unknown> {
  const messages: Record<string, unknown>[] = [];
  if (conversation.systemPrompt !== undefined && conversation.systemPrompt.length > 0) {
    messages.push({ role: 'system', content: conversation.systemPrompt });
  }

  for (const turn of conversation.turns) {
    if (turn.role === 'tool') {
      const content = turn.parts.map((part) => {
        if (part.kind === 'tool_result') {
          return {
            type: 'tool_result',
            tool_use_id: part.toolCallId,
            ...(part.name === undefined ? {} : { name: part.name }),
            content: part.content,
            ...(part.isError === undefined ? {} : { is_error: part.isError }),
          };
        }
        if (part.kind === 'text') return { type: 'text', text: part.text };
        if (part.kind === 'image') {
          return { type: 'image', source: { type: 'url', url: part.url } };
        }
        return { type: 'text', text: '' };
      });
      messages.push({ role: 'user', content });
      continue;
    }

    const content = turn.parts.map((part) => {
      switch (part.kind) {
        case 'text':
          return { type: 'text', text: part.text };
        case 'image':
          return { type: 'image', source: { type: 'url', url: part.url } };
        case 'tool_call':
          return {
            type: 'tool_use',
            id: part.toolCallId,
            name: part.name,
            input: part.arguments,
          };
        case 'thinking':
          return { type: 'thinking', thinking: part.text };
        case 'prefix':
          return { type: 'text', text: part.text };
        case 'tool_result':
          return { type: 'tool_result', tool_use_id: part.toolCallId, content: part.content };
        default:
          return { type: 'text', text: '' };
      }
    });
    messages.push({ role: turn.role, content });
  }

  return {
    ...commonParams(conversation.params),
    messages,
    ...(conversation.tools.length === 0 ? {} : { tools: conversation.tools.map(messagesTool) }),
    ...(conversation.params.maxTokens === undefined
      ? {}
      : { max_tokens: conversation.params.maxTokens }),
    ...(conversation.params.thinking === undefined
      ? {}
      : { thinking: { type: conversation.params.thinking } }),
    ...(conversation.params.reasoningEffort === undefined
      ? {}
      : { reasoning_effort: conversation.params.reasoningEffort }),
  };
}

// ---------------------------------------------------------------------------
// Chat Completions
// ---------------------------------------------------------------------------

function chatTool(tool: ToolSpec): Record<string, unknown> {
  return {
    type: 'function',
    function: {
      name: tool.name,
      ...(tool.description === undefined ? {} : { description: tool.description }),
      parameters: tool.parameters,
    },
  };
}

function renderChatCompletions(conversation: Conversation): Record<string, unknown> {
  const messages: Record<string, unknown>[] = [];
  if (conversation.systemPrompt !== undefined && conversation.systemPrompt.length > 0) {
    messages.push({ role: 'system', content: conversation.systemPrompt });
  }

  for (const turn of conversation.turns) {
    if (turn.role === 'user') {
      const imageParts = turn.parts.filter(
        (part): part is Extract<Part, { kind: 'image' }> => part.kind === 'image',
      );
      const textParts = turn.parts.filter(
        (part): part is Extract<Part, { kind: 'text' }> => part.kind === 'text',
      );
      if (imageParts.length === 0) {
        messages.push({ role: 'user', content: textParts.map((p) => p.text).join('\n') });
      } else {
        const content: Record<string, unknown>[] = [];
        for (const part of textParts) content.push({ type: 'text', text: part.text });
        for (const part of imageParts) {
          content.push({ type: 'image_url', image_url: { url: part.url } });
        }
        messages.push({ role: 'user', content });
      }
      continue;
    }

    if (turn.role === 'tool') {
      for (const part of turn.parts) {
        if (part.kind !== 'tool_result') continue;
        messages.push({
          role: 'tool',
          tool_call_id: part.toolCallId,
          ...(part.name === undefined ? {} : { name: part.name }),
          content: part.content,
        });
      }
      continue;
    }

    const thinking = turn.parts
      .filter((part): part is Extract<Part, { kind: 'thinking' }> => part.kind === 'thinking')
      .map((part) => part.text)
      .join('\n');
    let content = turnText(turn);
    if (conversation.params.prefix === true && conversation.params.prefixText !== undefined) {
      content = content.length === 0 ? conversation.params.prefixText : content;
    }
    const toolCalls = turn.parts
      .filter((part): part is Extract<Part, { kind: 'tool_call' }> => part.kind === 'tool_call')
      .map((part) => ({
        id: part.toolCallId,
        type: 'function',
        function: { name: part.name, arguments: argumentsToWire(part.arguments) },
      }));

    messages.push({
      role: 'assistant',
      content,
      ...(thinking.length === 0 ? {} : { reasoning_content: thinking }),
      ...(toolCalls.length === 0 ? {} : { tool_calls: toolCalls }),
    });
  }

  const toolChoice = renderToolChoice(conversation.params);
  const responseFormat = renderResponseFormat(conversation.params);
  return {
    ...commonParams(conversation.params),
    messages,
    ...(conversation.tools.length === 0 ? {} : { tools: conversation.tools.map(chatTool) }),
    ...(toolChoice === undefined ? {} : { tool_choice: toolChoice }),
    ...(responseFormat === undefined ? {} : { response_format: responseFormat }),
    ...(conversation.params.maxTokens === undefined
      ? {}
      : { max_tokens: conversation.params.maxTokens }),
    ...(conversation.params.reasoningEffort === undefined
      ? {}
      : { reasoning_effort: conversation.params.reasoningEffort }),
    ...(conversation.params.prefix === undefined
      ? {}
      : { prefix: conversation.params.prefix }),
    ...(conversation.params.prefixText === undefined
      ? {}
      : { prefix_text: conversation.params.prefixText }),
  };
}

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

function responsesTool(tool: ToolSpec): Record<string, unknown> {
  return {
    type: 'function',
    name: tool.name,
    ...(tool.description === undefined ? {} : { description: tool.description }),
    parameters: tool.parameters,
  };
}

function responsesContent(parts: readonly Part[]): Record<string, unknown>[] {
  const content: Record<string, unknown>[] = [];
  for (const part of parts) {
    if (part.kind === 'text') {
      content.push({ type: 'input_text', text: part.text });
    } else if (part.kind === 'image') {
      content.push({ type: 'input_image', image_url: part.url });
    }
  }
  return content;
}

function renderResponses(conversation: Conversation): Record<string, unknown> {
  const input: Record<string, unknown>[] = [];
  for (const turn of conversation.turns) {
    if (turn.role === 'user') {
      const content = responsesContent(turn.parts);
      if (content.length > 0) input.push({ type: 'message', role: 'user', content });
      continue;
    }

    if (turn.role === 'tool') {
      for (const part of turn.parts) {
        if (part.kind !== 'tool_result') continue;
        input.push({
          type: 'function_call_output',
          call_id: part.toolCallId,
          output: part.content,
        });
      }
      continue;
    }

    for (const part of turn.parts) {
      if (part.kind !== 'tool_call') continue;
      input.push({
        type: 'function_call',
        call_id: part.toolCallId,
        name: part.name,
        arguments: argumentsToWire(part.arguments),
      });
    }
    const content = responsesContent(turn.parts);
    if (content.length > 0) input.push({ type: 'message', role: 'assistant', content });
  }

  const toolChoice = renderToolChoice(conversation.params);
  return {
    ...commonParams(conversation.params),
    ...(conversation.systemPrompt === undefined
      ? {}
      : { instructions: conversation.systemPrompt }),
    input,
    ...(conversation.tools.length === 0 ? {} : { tools: conversation.tools.map(responsesTool) }),
    ...(toolChoice === undefined ? {} : { tool_choice: toolChoice }),
    ...(conversation.params.maxTokens === undefined
      ? {}
      : { max_output_tokens: conversation.params.maxTokens }),
    ...(conversation.params.reasoningEffort === undefined
      ? {}
      : { reasoning: { effort: conversation.params.reasoningEffort } }),
  };
}

// ---------------------------------------------------------------------------
// Public rendering API
// ---------------------------------------------------------------------------

/**
 * Render a canonical conversation back to a dialected wire body. The render is
 * a pure function: no ids are invented and no wire values are reordered.
 */
export function renderToDialect(conversation: Conversation, dialect: Dialect): unknown {
  switch (dialect) {
    case 'messages':
      return renderMessages(conversation);
    case 'chat_completions':
      return renderChatCompletions(conversation);
    case 'responses':
      return renderResponses(conversation);
    default:
      return renderMessages(conversation);
  }
}

/** Provider endpoint selected by a rendering dialect. */
export function bifrostEndpointFor(dialect: Dialect): string {
  switch (dialect) {
    case 'messages':
      return '/v1/messages';
    case 'chat_completions':
      return '/v1/chat/completions';
    case 'responses':
      return '/v1/responses';
    default:
      return '/v1/chat/completions';
  }
}

/**
 * Build the Bifrost-routed request. `dialect` selects the endpoint/body shape;
 * the route supplies the upstream model and virtual key. No secret is ever
 * placed in the body or in the headers.
 */
export function toBifrostRequest(
  conversation: Conversation,
  route: BifrostRoute,
  maxTokens?: number,
  dialect: Dialect = conversation.dialect,
): BifrostRequest {
  const budget = maxTokens ?? conversation.params.maxTokens ?? DEFAULT_MAX_TOKENS;
  return {
    kind: 'rendered',
    route,
    dialect,
    endpoint: bifrostEndpointFor(dialect),
    virtualKeyId: route.virtualKeyId,
    region: route.region,
    maxTokens: budget,
    stream: conversation.params.stream === true,
    headers: {
      'x-bf-vk': route.virtualKeyId,
      'x-bf-region': route.region,
    },
    body: renderToDialect(conversation, dialect),
  };
}
