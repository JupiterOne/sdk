import http from 'node:http';
import { AddressInfo } from 'node:net';
import fetch from 'node-fetch';
import { BaseAPIClient } from '../client';
import { retryableRequestError } from '../errors';
import { RequestOptions } from '../types';

class TestClient extends BaseAPIClient {
  getAuthorizationHeaders() {
    return {};
  }
}

const logger = { info: jest.fn(), error: jest.fn(), warn: jest.fn() } as any;

let server: http.Server;
let baseUrl: string;
let handler: http.RequestListener;
const openSockets = new Set<import('node:net').Socket>();

beforeEach(async () => {
  server = http.createServer((req, res) => handler(req, res));
  server.on('connection', (s) => {
    openSockets.add(s);
    s.on('close', () => openSockets.delete(s));
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  openSockets.forEach((s) => s.destroy());
  await new Promise((resolve) => server.close(resolve));
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('keeps 64 KB of a 900 KB error body and frees the connection', async () => {
  const body = 'x'.repeat(900_000);
  handler = (req, res) =>
    req.url === '/next' ? res.end('ok') : res.writeHead(500).end(body);
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const response = await fetch(baseUrl, { agent });

  const error = await retryableRequestError({
    endpoint: '/',
    response,
    logger,
    logErrorBody: false,
  });

  expect((error.cause as any).bodyError).toHaveLength(64 * 1024);
  const next = await fetch(`${baseUrl}/next`, { agent, timeout: 2000 });
  expect(await next.text()).toBe('ok');
  agent.destroy();
});

test('stops reading an endless error body after 1 MB', async () => {
  handler = (_req, res) => {
    res.writeHead(500);
    const chunk = 'x'.repeat(64 * 1024);
    const write = () => res.write(chunk) && setImmediate(write);
    res.on('drain', write);
    write();
  };
  const response = await fetch(baseUrl);

  const error = await retryableRequestError({
    endpoint: '/',
    response,
    logger,
    logErrorBody: false,
  });

  expect((error.cause as any).bodyError).toHaveLength(64 * 1024);
});

class SignalIgnoringClient extends TestClient {
  protected request(endpoint: string, options?: RequestOptions) {
    return super.request(endpoint, options);
  }
}

test.each([
  { name: 'base request', Client: TestClient, closed: [1] },
  {
    name: 'request override that ignores the signal',
    Client: SignalIgnoringClient,
    closed: [],
  },
])(
  'stops a timed-out attempt from retrying in the background ($name)',
  async ({ Client, closed }) => {
    let requests = 0;
    const closedBeforeResponse: number[] = [];
    handler = (req, res) => {
      const n = ++requests;
      if (n === 1) {
        res.on('close', () => {
          if (!res.writableEnded) closedBeforeResponse.push(n);
        });
        // Answers with a retryable error only after the client timed out.
        setTimeout(() => !res.destroyed && res.writeHead(503).end(), 1000);
        return;
      }
      res.writeHead(200).end('{}');
    };
    const client = new Client({
      baseUrl,
      logger,
      integrationConfig: {},
      retryOptions: { timeout: 500, delay: 1, timeoutMaxAttempts: 1 },
    });

    const response = await client['retryableRequest']('/');
    await sleep(1200);

    expect(response.status).toBe(200);
    expect(closedBeforeResponse).toEqual(closed);
    expect(requests).toBe(2);
  },
);

test('rate limit throttling waits before the next request, outside the attempt timeout', async () => {
  const sentAt: number[] = [];
  handler = (_req, res) => {
    sentAt.push(Date.now());
    res
      .writeHead(200, {
        'ratelimit-limit': '100',
        'ratelimit-remaining': '1',
        'ratelimit-reset': '0',
      })
      .end('{}');
  };
  const client = new TestClient({
    baseUrl,
    logger,
    integrationConfig: {},
    retryOptions: { timeout: 200, timeoutMaxAttempts: 0 },
    rateLimitThrottling: { threshold: 0.5, resetMode: 'remaining_epoch_s' },
  });

  const first = await client['retryableRequest']('/');
  expect(Date.now() - sentAt[0]).toBeLessThan(500);
  await first.json();
  const second = await client['retryableRequest']('/');

  expect(second.status).toBe(200);
  expect(sentAt).toHaveLength(2);
  expect(sentAt[1] - sentAt[0]).toBeGreaterThanOrEqual(900);
});

test.each([
  { name: 'retry after an error', firstAttempt: 'error' },
  { name: 'cycle restarted after a timeout', firstAttempt: 'hang' },
])(
  'a $name waits for a rate-limit reset seen by another request',
  async ({ firstAttempt }) => {
    const sentAt: Record<string, number[]> = { '/a': [], '/b': [] };
    handler = (req, res) => {
      const times = sentAt[req.url as string];
      times.push(Date.now());
      if (req.url === '/a') {
        res
          .writeHead(200, {
            'ratelimit-limit': '100',
            'ratelimit-remaining': '1',
            'ratelimit-reset': '0',
          })
          .end('{}');
      } else if (times.length === 1) {
        if (firstAttempt === 'error') {
          setTimeout(() => res.writeHead(503).end(), 200);
        }
      } else {
        res.writeHead(200).end('{}');
      }
    };
    const client = new TestClient({
      baseUrl,
      logger,
      integrationConfig: {},
      retryOptions: { timeout: 400, delay: 1, timeoutMaxAttempts: 1 },
      rateLimitThrottling: { threshold: 0.5, resetMode: 'remaining_epoch_s' },
    });

    const b = client['retryableRequest']('/b');
    await sleep(50);
    await (await client['retryableRequest']('/a')).json();
    expect((await b).status).toBe(200);

    expect(sentAt['/b']).toHaveLength(2);
    expect(sentAt['/b'][1] - sentAt['/a'][0]).toBeGreaterThanOrEqual(900);
  },
);
