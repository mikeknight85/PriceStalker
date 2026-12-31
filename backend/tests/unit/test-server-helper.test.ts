import { afterEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { startTestServer } from '../helpers/test-server';

describe('startTestServer', () => {
  let server: Server | undefined;

  afterEach(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  });

  // Listening on all interfaces lets another process on the machine answer
  // requests meant for the test; see the helper.
  it('binds the same loopback address it tells tests to call', async () => {
    const started = await startTestServer((_req, res) => res.end('own server'));
    server = started.server;

    const { address, port } = server.address() as AddressInfo;
    expect(address).toBe('127.0.0.1');
    expect(started.baseUrl).toBe(`http://127.0.0.1:${port}`);
    expect(await (await fetch(started.baseUrl)).text()).toBe('own server');
  });
});
