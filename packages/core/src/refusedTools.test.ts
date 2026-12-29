// Tests of the tools a chat offers the connected account: one the account refuses is left out and named once in the
// console, and the others go out.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withoutRefusedTools } from './refusedTools.ts';
import type { ChatRequest, JsonSchema, ToolChoice, ToolDefinition } from './types.ts';

const text = { type: 'string' };
const object = (properties: JsonSchema, more: JsonSchema = {}): JsonSchema => ({ type: 'object', properties, ...more });
const plain = object({ q: text });
const tool = (name: string, inputSchema: JsonSchema = plain) => ({ name, description: 'Search the shop', inputSchema });

// The tools and options that go out when `tools` are offered to an account, and what the console reads.
function offer(
  tools: ChatRequest['tools'], { account = 'Claude', toolChoice }: { account?: string; toolChoice?: ToolChoice } = {},
) {
  const written: string[] = [];
  const request: ChatRequest = { messages: [], tools, options: { toolChoice, maxTokens: 300 } };
  const sent = withoutRefusedTools(request, account, (message) => written.push(message));
  return { request, sent, names: sent.tools?.map(({ name }) => name), written };
}

test('a tool Claude refuses is left out, the others stay, and the console names it with the reason', () => {
  const refused: [name: string, inputSchema: JsonSchema, reason: string][] = [
    ['by_union', { type: 'object', oneOf: [plain, plain] }, 'oneOf at the root'],
    ['by_either', { ...plain, anyOf: [{ required: ['q'] }] }, 'anyOf at the root'],
    ['by_rule', { ...plain, allOf: [{ required: ['q'] }] }, 'allOf at the root'],
    ['by_page', object({ q: text, 'page[size]': { type: 'integer' } }), 'field "page[size]"'],
    ['by_odata', object({ $filter: text }), 'field "$filter"'],
    ['by_code', object({ 'postal code': text }), 'field "postal code"'],
    ['by_size', object({ größe: text }), 'field "größe"'],
    ['by_name', object({ 名称: text }), 'field "名称"'],
    ['by_long_field', object({ ['a'.repeat(65)]: text }), 'and 64 characters at most'],
    ['shop.find', plain, 'its name'],
  ];
  for (const [name, inputSchema, reason] of refused) {
    const { names, written } = offer([tool('before'), tool(name, inputSchema), tool('after')]);

    assert.deepEqual(names, ['before', 'after'], name);
    assert.equal(written.length, 1, name);
    assert.ok(written[0]?.includes(`"${name}"`) && written[0].includes(reason), written[0]);
  }
});

test('a tool Claude takes goes out, and the request stays the same object', () => {
  const $defs = { Address: object({ 'postal code': text }) };
  const { request, sent, written } = offer([
    tool('nested', object({ filter: object({ $filter: text }) })),
    tool('by_reference', object({ address: { $ref: '#/$defs/Address' } }, { $defs })),
    tool('choice', object({ by: { anyOf: [text, { type: 'number' }] } })),
    tool('odd_values', object({ sort: { type: 'string', enum: ['größe', 'price[asc]'] } })),
    tool('longest-field', object({ ['a'.repeat(64)]: text, 'a.b-c_1': text })),
    tool('n'.repeat(100)), tool('no_input', { type: 'object' }),
  ]);

  assert.equal(sent, request);
  assert.deepEqual(written, []);
});

// A site in plain JavaScript can give such a list. The wallet decides about the tool, as it does without these rules.
test('a tool without an input schema goes out, and stops no question', () => {
  const { request, sent } = offer([tool('plain'), { name: 'no_schema', description: 'Say hello' } as ToolDefinition]);

  assert.equal(sent, request);
});

test('ChatGPT is not offered a tool with a dot in its name, and another account is offered every tool', () => {
  const union = { type: 'object', oneOf: [plain] };
  const tools = [tool('shop.look'), tool('union', union), tool('size', object({ größe: text }))];

  const chatGpt = offer(tools, { account: 'ChatGPT' });
  assert.deepEqual(chatGpt.names, ['union', 'size']);
  assert.match(chatGpt.written[0] ?? '', /"shop\.look".*ChatGPT/);
  for (const account of ['Auto', 'Gemini']) {
    const { request, sent } = offer(tools, { account });
    assert.equal(sent, request);
  }
});

test('the console names a tool once, however many questions the chat sends', () => {
  const offered = [tool('asked.twice')];

  assert.equal(offer(offered).written.length, 1);
  assert.equal(offer(offered).written.length, 0);
});

test('a chat whose only tool is refused asks without tools and without a tool choice', () => {
  const { sent } = offer([tool('only.one')], { toolChoice: 'auto' });

  assert.equal(sent.tools, undefined);
  assert.deepEqual(sent.options, { maxTokens: 300, toolChoice: undefined, parallelToolCalls: undefined });
});

test('a call the app forces on a refused tool goes out as it is, since no answer without the tool fits it', () => {
  const forced = offer([tool('forced.one'), tool('other')], { toolChoice: { name: 'forced.one' } });
  assert.equal(forced.sent, forced.request);
  assert.deepEqual(forced.written, []);

  const required = offer([tool('required.one')], { toolChoice: 'required' });
  assert.equal(required.sent, required.request);

  assert.deepEqual(offer([tool('left.one'), tool('other')], { toolChoice: { name: 'other' } }).names, ['other']);
  assert.deepEqual(offer([tool('left.two'), tool('other')], { toolChoice: 'required' }).names, ['other']);
});
