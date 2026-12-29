// The tools the connected account takes. ChatGPT and Claude refuse the whole request when one tool breaks a rule of
// theirs, though MCP allows the tool, so the visitor would read no answer to any question, also to one that needs no
// tool. Such a tool is left out, the chat goes on with the others, and the console tells the site which one and why.

import type { ChatRequest, ToolDefinition } from './types.ts';

// What of a tool an account refuses, or null for a tool it takes.
type Rule = (tool: ToolDefinition) => string | null;

function toolName({ name }: ToolDefinition): string | null {
  return /^[a-zA-Z0-9_-]+$/.test(name) ? null : 'its name may hold only the letters a to z, digits, _ and -';
}

function rootKeyword({ inputSchema }: ToolDefinition): string | null {
  const keyword = ['oneOf', 'anyOf', 'allOf'].find((key) => inputSchema?.[key]);
  return keyword ? `its input has ${keyword} at the root` : null;
}

// The rule holds for the fields at the top of a tool's input. A field deeper in it may have any name.
function fieldName({ inputSchema }: ToolDefinition): string | null {
  const field = Object.keys(inputSchema?.properties ?? {}).find((key) => !/^[a-zA-Z0-9_.-]{1,64}$/.test(key));
  return field === undefined ? null
    : `its field "${field}" may hold only the letters a to z, digits, _, . and -, and 64 characters at most`;
}

// By the display name the wallet gives the account. A site on Auto reads `Auto`, before the wallet picks an account.
const RULES = new Map<string, Rule[]>([
  ['ChatGPT', [toolName]],
  ['Claude', [toolName, rootKeyword, fieldName]],
]);

// The tools the console already named on this page, each with its account.
const told = new Set<string>();

function tell(providerName: string, name: string, reason: string, warn: (message: string) => void): void {
  const key = `${providerName} ${name}`;
  if (!told.has(key)) {
    told.add(key);
    warn(`AI Connect: the tool "${name}" is not offered to visitors who answer with ${providerName}, since it refuses `
      + `a chat that holds the tool: ${reason}. The chat goes on without it.`);
  }
}

// The chat with the tools the account named `providerName` takes. A call the app forces on a refused tool goes out as
// it is: the app asked for that call and nothing else, so it reads the refusal.
export function withoutRefusedTools(
  request: ChatRequest, providerName: string, warn: (message: string) => void = console.warn,
): ChatRequest {
  const { tools = [], options } = request;
  const rules = RULES.get(providerName) ?? [];
  const refused = new Map<ToolDefinition, string>();
  for (const tool of tools) {
    const reason = rules.map((rule) => rule(tool)).find((found) => found !== null);
    if (reason) {
      refused.set(tool, reason);
    }
  }
  const kept = tools.filter((tool) => !refused.has(tool));
  const choice = options?.toolChoice;
  const forced = choice === 'required' ? kept.length === 0
    : typeof choice === 'object' && !kept.some((tool) => tool.name === choice.name);
  if (refused.size === 0 || forced) {
    return request;
  }
  refused.forEach((reason, tool) => tell(providerName, tool.name, reason, warn));
  return kept.length > 0 ? { ...request, tools: kept }
    : { ...request, tools: undefined, options: { ...options, toolChoice: undefined, parallelToolCalls: undefined } };
}
