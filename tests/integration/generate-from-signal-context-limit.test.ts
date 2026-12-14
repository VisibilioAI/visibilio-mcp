import { describe, it, expect, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildServer } from '../../src/server.js';

const ME = {
  user: { id: 42, email: 'owner@example.com', name: 'Owner Example' },
  organizations: [{ id: 7, name: 'Primary Org', role: 'owner' }],
  default_organization_id: 7,
};

const GENERATE_PATH = '/api/v2/signals/70/generate';

function gateway() {
  const generateBodies: Array<Record<string, unknown>> = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === GENERATE_PATH) generateBodies.push(JSON.parse(String(init?.body)));
    const body =
      path === GENERATE_PATH
        ? { data: { execution_id: 'exec-9', state: 'running' } }
        : path === '/api/v2/auth/me'
          ? ME
          : { data: [] };
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      text: async () => JSON.stringify(body),
      json: async () => body,
    } as unknown as Response;
  }) as unknown as typeof fetch;
  return { fetchImpl, generateBodies };
}

async function connectedClient(fetchImpl: typeof fetch): Promise<Client> {
  const { server } = await buildServer({
    settings: { gatewayUrl: 'https://gateway.test', credential: 'vsk_test', timeoutMs: 30_000 },
    fetch: fetchImpl,
  });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  const client = new Client({ name: 'context-limit', version: '0.0.0' });
  await client.connect(ct);
  return client;
}

async function generate(
  client: Client,
  extra: Record<string, unknown>
): Promise<{ isError: boolean; text: string }> {
  try {
    const result = (await client.callTool({
      name: 'generate_from_signal',
      arguments: { signal_id: 70, output_types: ['linkedin_post'], ...extra },
    })) as { isError?: boolean; content?: Array<{ text?: string }> };
    return {
      isError: result.isError === true,
      text: result.content?.map((c) => c.text ?? '').join(' ') ?? '',
    };
  } catch (err) {
    return { isError: true, text: (err as Error).message };
  }
}

describe('generate_from_signal limits additional_context to 2000 characters', () => {
  it('refuses 2001 characters naming the field, and sends no request', async () => {
    const { fetchImpl, generateBodies } = gateway();
    const client = await connectedClient(fetchImpl);

    const result = await generate(client, { additional_context: 'a'.repeat(2001) });

    expect(result.isError).toBe(true);
    expect(result.text).toContain('additional_context');
    expect(generateBodies).toEqual([]);
    await client.close();
  });

  it('accepts exactly 2000 characters and passes them through unchanged', async () => {
    const { fetchImpl, generateBodies } = gateway();
    const client = await connectedClient(fetchImpl);
    const context = 'a'.repeat(2000);

    const result = await generate(client, { additional_context: context });

    expect(result.isError).toBe(false);
    expect(generateBodies).toEqual([
      { output_types: ['linkedin_post'], additional_context: context },
    ]);
    await client.close();
  });

  it('accepts an absent additional_context', async () => {
    const { fetchImpl, generateBodies } = gateway();
    const client = await connectedClient(fetchImpl);

    const result = await generate(client, {});

    expect(result.isError).toBe(false);
    expect(generateBodies).toEqual([{ output_types: ['linkedin_post'] }]);
    await client.close();
  });

  it('describes the limit to the caller', async () => {
    const { fetchImpl } = gateway();
    const client = await connectedClient(fetchImpl);

    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === 'generate_from_signal');
    const property = (tool?.inputSchema.properties ?? {}).additional_context as {
      maxLength?: number;
      description?: string;
    };

    expect(property.maxLength).toBe(2000);
    expect(property.description).toContain('2000 characters');
    await client.close();
  });
});
