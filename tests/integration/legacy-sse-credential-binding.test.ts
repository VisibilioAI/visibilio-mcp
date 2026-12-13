import { describe, it, expect, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import { buildHttpApp } from '../../src/http-app.js';
import type { BaseSettings } from '../../src/config.js';

const baseSettings: BaseSettings = {
  gatewayUrl: 'https://gateway.test',
  timeoutMs: 30_000,
};

const OWNER = {
  user: { id: 42, email: 'owner@example.com', name: 'Owner Example' },
  organizations: [{ id: 158, name: 'Example', role: 'owner' }],
  default_organization_id: 158,
};

const OTHER_USER = {
  user: { id: 99, email: 'other@example.com', name: 'Other User' },
  organizations: [{ id: 158, name: 'Example', role: 'member' }],
  default_organization_id: 158,
};

function gatewayFetchByUser(usersByCredential: Record<string, unknown>): typeof fetch {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    const bearer = String(
      (init?.headers as Record<string, string> | undefined)?.Authorization ?? ''
    ).replace(/^Bearer /, '');
    const me = usersByCredential[bearer];
    const status =
      path === '/api/v2/auth/me' ? (me ? 200 : 401) : path === '/api/v2/products' ? 200 : 404;
    const body =
      path === '/api/v2/auth/me'
        ? (me ?? { error: 'Unauthorized' })
        : path === '/api/v2/products'
          ? { data: [] }
          : {};
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => null },
      text: async () => JSON.stringify(body),
      json: async () => body,
    } as unknown as Response;
  }) as unknown as typeof fetch;
}

interface LegacySseSession {
  readonly baseUrl: string;
  readonly messagesPath: string;
  readonly nextEvent: () => Promise<string>;
  readonly close: () => Promise<void>;
}

async function openLegacySseSession(
  usersByCredential: Record<string, unknown>,
  credential: string
): Promise<LegacySseSession> {
  const { app } = buildHttpApp({ baseSettings, fetch: gatewayFetchByUser(usersByCredential) });
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const abort = new AbortController();
  const stream = await fetch(`${baseUrl}/sse`, {
    headers: { Authorization: `Bearer ${credential}`, Accept: 'text/event-stream' },
    signal: abort.signal,
  });
  const reader = stream.body!.getReader();
  const decoder = new TextDecoder();
  const buffer = { text: '' };
  const nextEvent = async (): Promise<string> => {
    while (!buffer.text.includes('\n\n')) {
      const { value, done } = await reader.read();
      if (done) throw new Error('SSE stream ended');
      buffer.text += decoder.decode(value, { stream: true });
    }
    const end = buffer.text.indexOf('\n\n');
    const event = buffer.text.slice(0, end);
    buffer.text = buffer.text.slice(end + 2);
    return event;
  };
  const endpointEvent = await nextEvent();
  const messagesPath = /^data: (.+)$/m.exec(endpointEvent)![1]!.trim();
  const close = async () => {
    abort.abort();
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
  };
  return { baseUrl, messagesPath, nextEvent, close };
}

function postMessage(session: LegacySseSession, credential: string | null) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (credential) headers.Authorization = `Bearer ${credential}`;
  return fetch(`${session.baseUrl}${session.messagesPath}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'test-client', version: '0.0.0' },
      },
    }),
  });
}

describe('Legacy SSE transport — POST /messages is bound to the credential that opened the session', () => {
  it('a message without a credential is refused with 401 and a bearer challenge', async () => {
    const session = await openLegacySseSession({ vsk_owner: OWNER }, 'vsk_owner');
    try {
      const response = await postMessage(session, null);

      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toMatch(/^Bearer /);
    } finally {
      await session.close();
    }
  });

  it("a message with another user's valid credential is refused with 401", async () => {
    const session = await openLegacySseSession(
      { vsk_owner: OWNER, vsk_other: OTHER_USER },
      'vsk_owner'
    );
    try {
      const response = await postMessage(session, 'vsk_other');

      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ error: 'invalid_credential' });
    } finally {
      await session.close();
    }
  });

  it('a message with a credential the gateway rejects is refused with 401', async () => {
    const session = await openLegacySseSession({ vsk_owner: OWNER }, 'vsk_owner');
    try {
      const response = await postMessage(session, 'vsk_revoked');

      expect(response.status).toBe(401);
    } finally {
      await session.close();
    }
  });

  // Regression guard — already passes; locks in current behavior so future refactors cannot regress.
  it('a message with the credential that opened the session is accepted and answered on the stream', async () => {
    const session = await openLegacySseSession({ vsk_owner: OWNER }, 'vsk_owner');
    try {
      const response = await postMessage(session, 'vsk_owner');

      expect(response.status).toBe(202);
      const answer = await session.nextEvent();
      expect(answer).toContain('"id":1');
      expect(answer).toContain('"serverInfo"');
    } finally {
      await session.close();
    }
  });

  // Regression guard — already passes; locks in current behavior so future refactors cannot regress.
  it('a renewed token of the same user is accepted, as on Streamable HTTP', async () => {
    const session = await openLegacySseSession({ vat_old: OWNER, vat_new: OWNER }, 'vat_old');
    try {
      const response = await postMessage(session, 'vat_new');

      expect(response.status).toBe(202);
    } finally {
      await session.close();
    }
  });
});
