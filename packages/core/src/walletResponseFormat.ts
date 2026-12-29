// The answer format as the wallet's accounts take it. Claude refuses a JSON schema whose objects are not closed with
// `additionalProperties: false`, and JSON without a schema. ChatGPT reads a missing `strict` as true, and then refuses
// a schema with an open object or a field that may be left out. Google's `responseSchema` cannot close an object, and
// the formats of Anthropic and Google have no `strict`, so an app cannot say either in its call.

import type { ChatMessage, ChatRequest, JsonSchema } from './types.ts';

// The display name the wallet gives a Claude account. A site on Auto reads `Auto`, before the wallet picks an account.
const CLAUDE = 'Claude';

const JSON_INSTRUCTIONS = 'Answer with valid JSON only, with no text before or after it and no Markdown code fence.';

// The keywords that hold schemas by name and in a list, those that each add fields to one object, as every entry of
// `allOf` does, and those that `strict` cannot enforce.
const NAMED = ['properties', '$defs', 'definitions'];
const LISTED = ['anyOf', 'oneOf', 'allOf', 'prefixItems'];
const JOINING = ['properties', '$ref', 'anyOf', 'oneOf', 'if', 'dependentSchemas'];
const NOT_ENFORCED = ['oneOf', 'allOf', 'not', 'if', 'patternProperties'];

function isSchema(value: unknown): value is JsonSchema {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The schema with `change` applied to each schema directly inside it.
function withInner(schema: JsonSchema, change: (inner: JsonSchema) => JsonSchema): JsonSchema {
  const changed = (value: unknown) => (isSchema(value) ? change(value) : value);
  return Object.fromEntries(Object.entries(schema).map(([key, value]) => {
    if (NAMED.includes(key) && isSchema(value)) {
      return [key, Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, changed(inner)]))];
    }
    if (LISTED.includes(key) && Array.isArray(value)) {
      return [key, value.map(changed)];
    }
    return [key, key === 'items' ? changed(value) : value];
  }));
}

// Whether the schema joins several into one object, itself or anywhere inside, also in `$defs`. Closed, each part would
// refuse the fields of the others, and no answer would fit.
function joins(schema: JsonSchema): boolean {
  const parts = JOINING.filter((keyword) => keyword in schema).length;
  if (parts + (Array.isArray(schema.allOf) ? schema.allOf.length : 0) > 1) {
    return true;
  }
  return Object.entries(schema).some(([key, value]) => {
    const inside = NAMED.includes(key) && isSchema(value) ? Object.values(value) : [value].flat();
    return inside.some((inner) => isSchema(inner) && joins(inner));
  });
}

// Closes each object that names its fields and does not say whether it takes others.
function closed(schema: JsonSchema): JsonSchema {
  const inner = withInner(schema, closed);
  const named = isSchema(schema.properties) && Object.keys(schema.properties).length > 0;
  return named && !('additionalProperties' in schema) ? { ...inner, additionalProperties: false } : inner;
}

// Whether `strict` can hold an answer to the schema: each object is closed and requires every field it names.
function enforceable(schema: JsonSchema): boolean {
  if (NOT_ENFORCED.some((keyword) => keyword in schema)) {
    return false;
  }
  const fields = Object.keys(isSchema(schema.properties) ? schema.properties : {});
  const required = Array.isArray(schema.required) ? schema.required : [];
  const object = schema.properties !== undefined || [schema.type].flat().includes('object');
  if (object && (schema.additionalProperties !== false || fields.some((field) => !required.includes(field)))) {
    return false;
  }
  let all = true;
  withInner(schema, (inner) => {
    all &&= enforceable(inner);
    return inner;
  });
  return all;
}

function withJsonInstructions(messages: ChatMessage[]): ChatMessage[] {
  const first = messages[0];
  return first?.role === 'system'
    ? [{ ...first, content: `${first.content}\n\n${JSON_INSTRUCTIONS}` }, ...messages.slice(1)]
    : [{ role: 'system', content: JSON_INSTRUCTIONS }, ...messages];
}

// The chat as the account named `providerName` takes it.
export function withWalletFormat(request: ChatRequest, providerName: string): ChatRequest {
  const { responseFormat, ...options } = request.options ?? {};
  if (!responseFormat) {
    return request;
  }
  if (!responseFormat.schema) {
    return providerName === CLAUDE
      ? { ...request, messages: withJsonInstructions(request.messages), options } : request;
  }
  const { schema } = responseFormat;
  const format = { ...responseFormat, schema: joins(schema) ? schema : closed(schema) };
  if (format.strict === undefined && !enforceable(format.schema)) {
    format.strict = false;
  }
  return { ...request, options: { ...options, responseFormat: format } };
}
