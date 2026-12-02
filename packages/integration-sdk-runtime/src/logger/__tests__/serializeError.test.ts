import * as http from 'http';
import { inspect } from 'util';

import {
  IntegrationError,
  IntegrationErrorEventName,
  IntegrationProviderAPIError,
  IntegrationProviderAuthenticationError,
  IntegrationStep,
} from '@jupiterone/integration-sdk-core';

import { createIntegrationLogger } from '../index';
import { redactCredentials, serializeError } from '../serializeError';

const BEARER_SECRET = 'bearer-secret-0123456789';
const TOKEN_SECRET = 'token-secret-0123456789';
const XKEY_SECRET = 'xkey-secret-0123456789';
const QUERY_SECRET = 'query-secret-0123456789';
const PASSWORD_SECRET = 'password-secret-0123456789';
const SECRETS = [
  BEARER_SECRET,
  TOKEN_SECRET,
  XKEY_SECRET,
  QUERY_SECRET,
  PASSWORD_SECRET,
];

interface AxiosResponseShape {
  status: number;
  statusText: string;
  headers: http.IncomingHttpHeaders;
  config: object;
  request: http.ClientRequest;
  data: unknown;
}

class AxiosError extends Error {
  readonly isAxiosError = true;
  readonly status: number;

  constructor(
    message: string,
    readonly code: string,
    readonly config: object,
    readonly request: http.ClientRequest,
    readonly response: AxiosResponseShape,
  ) {
    super(message);
    this.name = 'AxiosError';
    this.status = response.status;
  }
}

let server: http.Server;
let baseUrl: string;

beforeAll(async () => {
  server = http.createServer((_req, res) => {
    res.statusCode = 401;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'unauthorized' }));
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('test server has no port');
  }
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function createAxiosShapedError(): Promise<AxiosError> {
  const url = `${baseUrl}/v1/users?api_key=${QUERY_SECRET}`;
  const headers = {
    Accept: 'application/json',
    Authorization: `Token token=${TOKEN_SECRET}`,
    'X-Api-Key': XKEY_SECRET,
  };
  const config = {
    url,
    method: 'get',
    headers: { ...headers, Authorization: `Bearer ${BEARER_SECRET}` },
    auth: { username: 'user', password: PASSWORD_SECRET },
  };

  return new Promise((resolve, reject) => {
    const request = http.request(url, { headers }, (response) => {
      response.resume();
      response.on('end', () =>
        resolve(
          new AxiosError(
            'Request failed with status code 401',
            'ERR_BAD_REQUEST',
            config,
            request,
            {
              status: 401,
              statusText: 'Unauthorized',
              headers: response.headers,
              config,
              request,
              data: { error: 'unauthorized' },
            },
          ),
        ),
      );
    });
    request.on('error', reject);
    request.end();
  });
}

function expectNoSecrets(serialized: string) {
  for (const secret of SECRETS) {
    expect(serialized).not.toContain(secret);
  }
}

describe('serializeError', () => {
  test('util.inspect of the fixture includes every secret', async () => {
    const wrapped = new Error('Provider authentication failed', {
      cause: await createAxiosShapedError(),
    });

    const inspected = inspect(wrapped, false, 10);

    for (const secret of SECRETS) {
      expect(inspected).toContain(secret);
    }
  });

  test('native Error with an axios cause keeps no secret', async () => {
    const axiosErr = await createAxiosShapedError();
    const wrapped = new Error('Provider authentication failed', {
      cause: axiosErr,
    });

    const serialized = serializeError(wrapped);

    expectNoSecrets(JSON.stringify(serialized));
    expect(serialized).toEqual({
      name: 'Error',
      message: 'Provider authentication failed',
      stack: wrapped.stack,
      cause: {
        name: 'AxiosError',
        message: 'Request failed with status code 401',
        code: 'ERR_BAD_REQUEST',
        stack: axiosErr.stack,
        status: 401,
        statusText: 'Unauthorized',
        method: 'get',
        url: `${baseUrl}/v1/users`,
      },
    });
  });

  test('IntegrationError with an axios cause keeps no secret', async () => {
    const axiosErr = await createAxiosShapedError();
    const wrapped = new IntegrationProviderAuthenticationError({
      cause: axiosErr,
      endpoint: `${baseUrl}/v1/users?api_key=${QUERY_SECRET}`,
      status: 401,
      statusText: 'Unauthorized',
    });

    const serialized = serializeError(wrapped);

    expectNoSecrets(JSON.stringify(serialized));
    expect(serialized).toMatchObject({
      name: 'Error',
      code: 'PROVIDER_AUTHENTICATION_ERROR',
      message: expect.stringContaining('401 Unauthorized'),
      stack: expect.stringContaining('Caused By: AxiosError'),
      status: 401,
      statusText: 'Unauthorized',
      endpoint: `${baseUrl}/v1/users`,
      cause: {
        name: 'AxiosError',
        status: 401,
        method: 'get',
        url: `${baseUrl}/v1/users`,
      },
    });
  });

  test('stops after five causes and on a cycle', () => {
    const errors = Array.from({ length: 8 }, (_, i) => new Error(`e${i}`));
    errors.forEach((err, i) => {
      err.cause = errors[i + 1];
    });
    const cyclic = new Error('a');
    cyclic.cause = new Error('b', { cause: cyclic });

    let depth = 0;
    let node = serializeError(errors[0]);
    while (typeof node === 'object' && node?.cause) {
      node = node.cause;
      depth++;
    }

    expect(depth).toBe(5);
    expect(serializeError(cyclic)).toEqual({
      name: 'Error',
      message: 'a',
      stack: cyclic.stack,
      cause: { name: 'Error', message: 'b', stack: expect.any(String) },
    });
  });

  test('reads status, method and url from got and fetch style errors', () => {
    const gotStyle = Object.assign(new Error('Response code 403'), {
      name: 'HTTPError',
      code: 'ERR_NON_2XX_3XX_RESPONSE',
      options: {
        method: 'GET',
        url: new URL(`https://user:${PASSWORD_SECRET}@api.example.com/a?k=v`),
        headers: { authorization: `Bearer ${BEARER_SECRET}` },
      },
      response: { statusCode: 403, statusMessage: 'Forbidden' },
    });
    const fetchStyle = Object.assign(new Error('fetch failed'), {
      response: {
        status: 500,
        statusText: 'Internal Server Error',
        url: 'https://api.example.com/b?token=x#frag',
      },
    });

    expect(serializeError(gotStyle)).toMatchObject({
      status: 403,
      statusText: 'Forbidden',
      method: 'GET',
      url: 'https://api.example.com/a',
    });
    expectNoSecrets(JSON.stringify(serializeError(gotStyle)));
    expect(serializeError(fetchStyle)).toMatchObject({
      status: 500,
      statusText: 'Internal Server Error',
      url: 'https://api.example.com/b',
    });
  });

  test('keeps code and signal', () => {
    const err = Object.assign(new Error('killed'), {
      code: 'ERR_CHILD',
      signal: 'SIGKILL',
    });

    expect(serializeError(err)).toEqual({
      name: 'Error',
      message: 'killed',
      stack: err.stack,
      code: 'ERR_CHILD',
      signal: 'SIGKILL',
    });
  });

  test('redacts credentials in message and stack', () => {
    const err = new IntegrationError({
      code: 'X',
      message: `failed with Authorization: Bearer ${BEARER_SECRET}`,
    });

    const serialized = serializeError(err);

    expectNoSecrets(JSON.stringify(serialized));
    expect(serialized).toMatchObject({
      message: 'failed with Authorization: [REDACTED]',
    });
  });

  test('stackless objects keep only allowlisted fields', async () => {
    const axiosErr = await createAxiosShapedError();
    const plain = {
      message: 'plain',
      config: axiosErr.config,
      request: axiosErr.request,
      response: { status: 401 },
    };

    const serialized = serializeError(plain);

    expectNoSecrets(JSON.stringify(serialized));
    expect(serialized).toEqual({
      message: 'plain',
      status: 401,
      method: 'get',
      url: `${baseUrl}/v1/users`,
    });
  });

  test('passes through empty values and scrubs strings', () => {
    expect(serializeError(undefined)).toBeUndefined();
    expect(serializeError(null)).toBeNull();
    expect(serializeError(`Bearer ${BEARER_SECRET}`)).toBe('Bearer [REDACTED]');
  });
});

describe('redactCredentials', () => {
  test.each([
    [`Authorization: Bearer ${BEARER_SECRET}`, 'Authorization: [REDACTED]'],
    [`authorization: 'Basic dXNlcjpwYXNz'`, `authorization: '[REDACTED]'`],
    [
      `Proxy-Authorization: Basic dXNlcjpwYXNz\r\nHost: x`,
      'Proxy-Authorization: [REDACTED]\r\nHost: x',
    ],
    [`"Authorization":"SSWS ${TOKEN_SECRET}"`, '"Authorization":"[REDACTED]"'],
    [`X-Api-Key: ${XKEY_SECRET}\r\n`, 'X-Api-Key: [REDACTED]\r\n'],
    [`'x-api-key': '${XKEY_SECRET}'`, `'x-api-key': '[REDACTED]'`],
    [`API-KEY: ${XKEY_SECRET}`, 'API-KEY: [REDACTED]'],
    [
      `sent Bearer ${BEARER_SECRET} upstream`,
      'sent Bearer [REDACTED] upstream',
    ],
    [`sent bearer ${BEARER_SECRET}`, 'sent bearer [REDACTED]'],
    ['sent Basic dXNlcjpwYXNzd29yZA==', 'sent Basic [REDACTED]'],
    [`sent SSWS ${TOKEN_SECRET}`, 'sent SSWS [REDACTED]'],
    [`sent Token token=${TOKEN_SECRET}`, 'sent Token token=[REDACTED]'],
    [`sent token token="${TOKEN_SECRET}"`, 'sent token token=[REDACTED]'],
    [
      `GET https://api.example.com/a?api_key=${QUERY_SECRET}&page=2`,
      'GET https://api.example.com/a?api_key=[REDACTED]&page=2',
    ],
    [
      `GET https://user:${PASSWORD_SECRET}@api.example.com/a`,
      'GET https://[REDACTED]@api.example.com/a',
    ],
  ])('%s', (input, expected) => {
    expect(redactCredentials(input)).toBe(expected);
  });

  test('leaves ordinary text alone', () => {
    const text = 'Bearer token expired; Token refresh failed at step 3';
    expect(redactCredentials(text)).toBe(text);
  });
});

describe('IntegrationLogger', () => {
  const step: IntegrationStep = {
    id: 'step',
    name: 'Step',
    entities: [],
    relationships: [],
    executionHandler: jest.fn(),
  };

  function createCapturedLogger() {
    const write = jest.spyOn(
      jest.requireActual('bunyan').RingBuffer.prototype,
      'write',
    );
    const logLevel = process.env.LOG_LEVEL;
    process.env.LOG_LEVEL = 'trace';
    const logger = createIntegrationLogger({ name: 'serialize-error' });
    process.env.LOG_LEVEL = logLevel;
    const events: unknown[] = [];
    logger.on('event', (event) => events.push(event));
    const records = () => write.mock.calls.map(([record]) => record);
    return { logger, events, records };
  }

  test('every error path keeps no secret', async () => {
    const { logger, events, records } = createCapturedLogger();
    const axiosErr = await createAxiosShapedError();
    const integrationErr = new IntegrationProviderAPIError({
      cause: axiosErr,
      endpoint: `${baseUrl}/v1/users`,
      status: 401,
      statusText: `Unauthorized Bearer ${BEARER_SECRET}`,
    });

    logger.error({ err: axiosErr }, 'error with field');
    logger.error(axiosErr, 'error as first argument');
    logger.warn({ err: new Error('wrapped', { cause: axiosErr }) }, 'warn');
    logger.trace(axiosErr, 'trace');
    logger.stepFailure(step, integrationErr);
    logger.validationFailure(integrationErr);
    logger.publishErrorEvent({
      name: IntegrationErrorEventName.UnexpectedError,
      description: `failed: Authorization: Token token=${TOKEN_SECRET}`,
    });

    expect(records()).toHaveLength(8);
    expectNoSecrets(JSON.stringify(records()) + JSON.stringify(events));
    expect(records()).toContainEqual(
      expect.objectContaining({
        msg: 'error with field',
        err: expect.objectContaining({ name: 'AxiosError', status: 401 }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        description: 'failed: Authorization: [REDACTED]',
      }),
    );
  });
});
