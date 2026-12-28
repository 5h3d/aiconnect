// The idempotency key of a `tools/call`. The browser may send one request again when the connection drops before the
// answer, which the fetch below stands in for: it sends each call three times, as Chrome 159 did on 24 December 2026.
// The shop runs an action once for each key, and gives the copies the answer of the first. The handlers the README and
// the aiconnect-mcp-tools skill give a site run here too, on both official MCP server packages.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { stripTypeScriptTypes } from 'node:module';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { McpServer as ModernMcpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { APPROVAL_TOKEN_META, IDEMPOTENCY_KEY_META } from './approvalToken.ts';
import { McpToolSource } from './mcpToolSource.ts';
import type { McpFetch } from './mcpToolSource.ts';

// Serves the tools `register` gives a server of @modelcontextprotocol/sdk, a new one for each request.
function sdkServer(register: (server: McpServer) => void): Server {
  return createServer(async (request, response) => {
    const server = new McpServer({ name: 'shop', version: '1.0.0' });
    register(server);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(request, response);
  });
}

// Serves the same tools on @modelcontextprotocol/server.
function serverPackageServer(register: (server: ModernMcpServer) => void): Server {
  return createServer(toNodeHandler(createMcpHandler(() => {
    const server = new ModernMcpServer({ name: 'shop', version: '1.0.0' });
    register(server);
    return server;
  })));
}

async function listening(http: Server, context: TestContext): Promise<string> {
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  context.after(() => {
    http.closeAllConnections();
    http.close();
  });
  return `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
}

// A shop that keeps the answer of each order under its key, and what reached it.
async function openShop(context: TestContext) {
  const received: Record<string, unknown>[] = [];
  const orders = new Map<string, string>();
  const http = sdkServer((server) => {
    server.registerTool('place_order', { description: 'Place an order' }, async ({ _meta = {} }) => {
      received.push(_meta);
      const key = String(_meta[IDEMPOTENCY_KEY_META]);
      const answer = orders.get(key) ?? `Order ${orders.size + 1} is placed`;
      orders.set(key, answer);
      return { content: [{ type: 'text', text: answer }] };
    });
  });
  return { url: await listening(http, context), received, orders };
}

const sentAgain: McpFetch = async (url, init) => {
  if (String(init?.body).includes('"tools/call"')) {
    await (await fetch(url, init)).text();
    await (await fetch(url, init)).text();
  }
  return fetch(url, init);
};

test('an order the browser sends three times is placed once, and a second order has a key of its own', async (t) => {
  const shop = await openShop(t);
  const source = new McpToolSource(shop.url, 'shop', { fetch: sentAgain });
  assert.equal(await source.callTool('place_order', { title: 'Lamp' }), 'Order 1 is placed');
  assert.equal(shop.received.length, 3);
  assert.equal(shop.orders.size, 1);
  assert.equal(await source.callTool('place_order', { title: 'Lamp' }), 'Order 2 is placed');
  assert.equal(shop.received.length, 6);
  assert.equal(shop.orders.size, 2);
  for (const key of shop.orders.keys()) {
    assert.match(key, /^[\w-]{22}$/);
  }
});

test('a call a second factor confirmed carries its key beside its approval token', async (t) => {
  const shop = await openShop(t);
  await new McpToolSource(shop.url).callTool('place_order', {}, { approvalToken: 'v1.data.signature' });
  assert.equal(shop.received[0][APPROVAL_TOKEN_META], 'v1.data.signature');
  assert.equal(shop.orders.size, 1);
  assert.ok(!shop.orders.has('undefined'));
});

const SKILL = 'integrations/claude-code/skills/aiconnect-mcp-tools/SKILL.md';

// The code block of a document that registers the tool, as a function that registers it on a server. `scope` holds
// what the block takes from its imports and from the site around it.
function documented(document: string, tool: string, scope: Record<string, unknown>) {
  const text = readFileSync(new URL(`../../../${document}`, import.meta.url), 'utf8');
  // A checkout on Windows ends its lines with CRLF.
  const blocks = [...text.matchAll(/```ts\r?\n([\s\S]*?)```/g)].map(([, code]) => code);
  const block = blocks.find((code) => code.includes(`registerTool('${tool}'`));
  assert.ok(block, `${document} registers ${tool}`);
  const code = stripTypeScriptTypes(block.replace(/^import .*$/gm, ''));
  const register = new Function('server', ...Object.keys(scope), code);
  return (server: unknown) => {
    register(server, ...Object.values(scope));
  };
}

for (const [name, serve] of [['sdk', sdkServer], ['server', serverPackageServer]] as const) {
  for (const document of ['README.md', SKILL]) {
    test(`the place_order of ${document} runs once for three copies of a call, on the ${name} package`, async (t) => {
      const orders = new Map<unknown, number>();
      // The orders table, whose idempotency_key column is unique.
      const query = async (sql: string, [key]: unknown[]) => {
        if (sql.startsWith('INSERT') && !orders.has(key)) {
          orders.set(key, orders.size + 1);
        }
        return { rows: [{ number: orders.get(key) }] };
      };
      const inputSchema = z.object({ title: z.string() });
      const register = documented(document, 'place_order', {
        db: { query }, inputSchema, visitorId: 'ada', randomUUID, IDEMPOTENCY_KEY_META,
      });
      const source = new McpToolSource(await listening(serve(register), t), 'shop', { fetch: sentAgain });
      assert.equal(await source.callTool('place_order', { title: 'Lamp' }), 'Order 1 is placed');
      assert.equal(orders.size, 1);
    });
  }

  test(`the issue_refund of the skill reads the approval token on the ${name} package`, async (t) => {
    const tokens: string[] = [];
    const register = documented(SKILL, 'issue_refund', {
      inputSchema: z.object({}), session: { id: 'ada' }, APPROVAL_KEY: '', store: {}, APPROVAL_TOKEN_META,
      verifyApprovalToken: async (token: string) => tokens.push(token),
      refund: () => ({ content: [{ type: 'text', text: 'Refunded' }] }),
    });
    const source = new McpToolSource(await listening(serve(register), t));
    assert.equal(await source.callTool('issue_refund', {}, { approvalToken: 'v1.data.signature' }), 'Refunded');
    assert.deepEqual(tokens, ['v1.data.signature']);
  });
}
