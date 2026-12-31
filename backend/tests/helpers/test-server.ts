import http from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Starts an app on a free loopback port for a test to call over HTTP.
 *
 * The explicit 127.0.0.1 matters. `app.listen(0)` binds every interface, and
 * macOS will hand it a port that another process already holds on 127.0.0.1.
 * Requests to 127.0.0.1 then go to that more specific listener, so the test
 * gets a stranger's response (usually a 404) and its own app never sees the
 * request. Binding the address the tests call makes the OS skip taken ports.
 */
export async function startTestServer(
  app: http.RequestListener
): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}
