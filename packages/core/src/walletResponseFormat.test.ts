// Tests of the answer format a chat asks the wallet for: a schema that names its fields is closed, `strict` is
// turned off only for a schema an account cannot enforce, and Claude is asked for JSON without a schema in words.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatRequest, ResponseFormat } from './types.ts';
import { withWalletFormat } from './walletResponseFormat.ts';

const name = { type: 'string' };
const age = { type: 'integer' };

function asked(responseFormat: ResponseFormat, providerName = 'ChatGPT'): ChatRequest {
  return withWalletFormat({ messages: [{ role: 'user', content: 'Invent a person.' }], options: { responseFormat } },
    providerName);
}

function formatOf(responseFormat: ResponseFormat, providerName?: string): ResponseFormat | undefined {
  return asked(responseFormat, providerName).options?.responseFormat;
}

test('a schema that names its fields goes out closed, as Google\'s responseSchema never is', () => {
  const schema = { type: 'object', properties: { name, age }, required: ['name', 'age'] };

  for (const account of ['ChatGPT', 'Claude', 'Auto']) {
    assert.deepEqual(formatOf({ type: 'json', schema }, account), {
      type: 'json', schema: { ...schema, additionalProperties: false },
    });
  }
  assert.equal('additionalProperties' in schema, false);
});

test('the objects inside a schema are closed too', () => {
  const pet = { type: 'object', properties: { name }, required: ['name'] };
  const closedPet = { ...pet, additionalProperties: false };
  const schema = {
    type: 'object',
    properties: {
      pets: { type: 'array', items: pet }, first: { anyOf: [pet, { type: 'null' }] }, best: { $ref: '#/$defs/pet' },
    },
    required: ['pets', 'first', 'best'],
    $defs: { pet },
  };

  assert.deepEqual(formatOf({ type: 'json', schema })?.schema, {
    type: 'object',
    properties: {
      pets: { type: 'array', items: closedPet },
      first: { anyOf: [closedPet, { type: 'null' }] },
      best: { $ref: '#/$defs/pet' },
    },
    required: ['pets', 'first', 'best'],
    $defs: { pet: closedPet },
    additionalProperties: false,
  });
});

test('an object left open on purpose, without named fields or joined from several schemas stays as it is', () => {
  const part = { type: 'object', properties: { name }, required: ['name'] };
  for (const schema of [
    { type: 'object', properties: { name }, required: ['name'], additionalProperties: true },
    { type: 'object', properties: {}, additionalProperties: { type: 'number' } },
    { type: 'object' },
    { allOf: [part, { type: 'object', properties: { age }, required: ['age'] }] },
    { ...part, anyOf: [{ required: ['name'] }] },
  ]) {
    assert.deepEqual(formatOf({ type: 'json', schema }), { type: 'json', schema, strict: false });
  }
});

// A closed part refuses the fields of the others, and then no answer fits the schema the app wrote.
test('a schema that joins objects stays as it is, wherever its parts stand', () => {
  const $defs = { animal: { type: 'object', properties: { name }, required: ['name'] } };
  const animal = { $ref: '#/$defs/animal' };
  const aged = { type: 'object', properties: { age }, required: ['age'] };
  for (const cat of [
    { allOf: [animal, aged] },
    { allOf: [animal], ...aged },
    { ...animal, ...aged },
    { ...animal, anyOf: [aged, { type: 'object' }] },
    { ...aged, if: { required: ['age'] }, then: { properties: { name } } },
    { type: 'object', additionalProperties: { ...animal, ...aged } },
  ]) {
    const schema = { type: 'object', properties: { cat }, required: ['cat'], $defs };
    assert.deepEqual(formatOf({ type: 'json', schema }), { type: 'json', schema, strict: false });
  }
});

test('one schema in allOf joins nothing, so the object it names is closed', () => {
  const animal = { type: 'object', properties: { name }, required: ['name'] };
  const schema = {
    type: 'object', properties: { cat: { allOf: [{ $ref: '#/$defs/animal' }] } }, required: ['cat'], $defs: { animal },
  };

  assert.deepEqual(formatOf({ type: 'json', schema })?.schema, {
    ...schema, additionalProperties: false, $defs: { animal: { ...animal, additionalProperties: false } },
  });
});

test('an object that names no field stays open inside a closed one, since closed it could hold nothing', () => {
  const schema = { type: 'object', properties: { extra: { type: 'object', properties: {} } }, required: ['extra'] };

  assert.deepEqual(formatOf({ type: 'json', schema }), {
    type: 'json', schema: { ...schema, additionalProperties: false }, strict: false,
  });
});

test('a field that may be left out turns strict off, unless the app set it', () => {
  const schema = { type: 'object', properties: { name, age }, required: ['name'], additionalProperties: false };

  assert.deepEqual(formatOf({ type: 'json', schema }), { type: 'json', schema, strict: false });
  assert.deepEqual(formatOf({ type: 'json', schema, strict: true }), { type: 'json', schema, strict: true });
});

test('a field named like a schema keyword is a field', () => {
  const schema = {
    type: 'object',
    properties: { properties: name, items: age },
    required: ['properties', 'items'],
    additionalProperties: false,
  };

  assert.deepEqual(formatOf({ type: 'json', schema }), { type: 'json', schema });
});

test('Claude is asked in words for JSON without a schema, and another account keeps the format', () => {
  const system = { role: 'system' as const, content: 'You invent people.' };
  const user = { role: 'user' as const, content: 'Invent a person.' };
  const options = { responseFormat: { type: 'json' as const }, maxTokens: 300 };

  const claude = withWalletFormat({ messages: [system, user], options }, 'Claude');
  assert.deepEqual(claude.options, { maxTokens: 300 });
  assert.match(String(claude.messages[0]?.content), /^You invent people\.\n\n.*JSON/s);
  assert.deepEqual(claude.messages.slice(1), [user]);

  const alone = withWalletFormat({ messages: [user], options }, 'Claude');
  assert.equal(alone.messages[0]?.role, 'system');
  assert.deepEqual(alone.messages.slice(1), [user]);

  const chatGpt = { messages: [system, user], options };
  assert.equal(withWalletFormat(chatGpt, 'ChatGPT'), chatGpt);
});

test('a chat without an answer format goes out as it is', () => {
  const request: ChatRequest = { messages: [], options: { temperature: 0 } };

  assert.equal(withWalletFormat(request, 'Claude'), request);
});
