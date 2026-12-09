import http from 'node:http';
import { AddressInfo } from 'node:net';
import fetch from 'node-fetch';
import { BaseAPIClient } from '../client';
import { retryableRequestError } from '../errors';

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

test('reads a large error body without stalling', async () => {
  const body = 'x'.repeat(200_000);
  handler = (_req, res) => {
    res.writeHead(500);
    res.end(body);
  };
  const response = await fetch(baseUrl);

  const error = await retryableRequestError({
    endpoint: '/',
    response,
    logger,
    logErrorBody: false,
  });

  expect((error.cause as any).bodyError).toHaveLength(body.length);
});

test('aborts a timed-out attempt so it cannot retry in the background', async () => {
  let requests = 0;
  const closedBeforeResponse: number[] = [];
  handler = (req, res) => {
    const n = ++requests;
    if (n === 1) {
      res.on('close', () => {
        if (!res.writableEnded) closedBeforeResponse.push(n);
      });
      // Answers with a retryable error only after the client timed out.
      setTimeout(() => !res.destroyed && res.writeHead(503).end(), 300);
      return;
    }
    res.writeHead(200).end('{}');
  };
  const client = new TestClient({
    baseUrl,
    logger,
    integrationConfig: {},
    retryOptions: { timeout: 100, delay: 1, timeoutMaxAttempts: 1 },
  });

  const response = await client['retryableRequest']('/');
  await sleep(500);

  expect(response.status).toBe(200);
  expect(closedBeforeResponse).toEqual([1]);
  expect(requests).toBe(2);
});

test('rate limit throttling sleeps outside the attempt timeout', async () => {
  let requests = 0;
  handler = (_req, res) => {
    requests++;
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

  const response = await client['retryableRequest']('/');

  expect(response.status).toBe(200);
  expect(requests).toBe(1);
});
