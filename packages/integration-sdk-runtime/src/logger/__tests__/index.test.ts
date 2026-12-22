import Logger from 'bunyan';
import { Writable } from 'stream';

import {
  DisabledStepReason,
  IntegrationErrorEventName,
  IntegrationInfoEventName,
  IntegrationInvocationConfig,
  IntegrationLocalConfigFieldMissingError,
  IntegrationProviderAPIError,
  IntegrationProviderAuthenticationError,
  IntegrationProviderAuthorizationError,
  IntegrationStep,
  IntegrationValidationError,
  IntegrationWarnEventName,
  PublishEventLevel,
  SynchronizationJob,
  UNEXPECTED_ERROR_CODE,
  UNEXPECTED_ERROR_REASON,
} from '@jupiterone/integration-sdk-core';

import {
  createErrorEventDescription,
  createIntegrationLogger,
  HOST_NOT_FOUND_ERROR_CODE,
  HOST_NOT_FOUND_ERROR_REASON,
  IntegrationLogger,
  INVALID_RESPONSE_FORMAT_ERROR_CODE,
  INVALID_RESPONSE_FORMAT_ERROR_REASON,
  NETWORK_CONNECTION_ERROR_CODE,
  NETWORK_CONNECTION_ERROR_REASON,
  PROVIDER_AUTH_ERROR_HELP,
  REQUEST_TIMEOUT_ERROR_CODE,
  REQUEST_TIMEOUT_ERROR_REASON,
} from '../../logger';

const invocationConfig = {} as IntegrationInvocationConfig;
const name = 'integration-logger';

describe('isHandledError', () => {
  const integrationLogger = createIntegrationLogger({
    name,
    invocationConfig,
  });

  test('error() tracks args[0].err property', () => {
    const err = new Error('Something bad');
    integrationLogger.error({ err });
    expect(integrationLogger.isHandledError(err)).toBe(true);
  });

  test('error() tracks args[0]', () => {
    const err = new Error('Something bad');
    integrationLogger.error(err);
    expect(integrationLogger.isHandledError(err)).toBe(true);
  });

  test('warn() tracks args[0].err property', () => {
    const err = new Error('Something bad');
    integrationLogger.warn({ err });
    expect(integrationLogger.isHandledError(err)).toBe(true);
  });

  test('warn() tracks args[0]', () => {
    const err = new Error('Something bad');
    integrationLogger.warn(err);
    expect(integrationLogger.isHandledError(err)).toBe(true);
  });
});

describe('logger.trace', () => {
  test('includes verbose: true for downstream verbose log pruning', () => {
    const integrationLogger = createIntegrationLogger({
      name,
      invocationConfig,
    });
    const stream = (integrationLogger as any)._logger.streams[0]
      .stream as Logger.RingBuffer;

    integrationLogger.trace();
    expect(stream.records).toEqual([]);

    integrationLogger.trace({ stuff: 'yo!' }, 'Me message');
    integrationLogger.trace(Error('Yo!'), 'Me message');
    integrationLogger.trace('formatit', 'Me message');

    expect(stream.records).toEqual([
      expect.objectContaining({
        stuff: 'yo!',
        verbose: true,
        msg: 'Me message',
      }),
      expect.objectContaining({
        err: expect.objectContaining({
          message: 'Yo!',
        }),
        verbose: true,
        msg: 'Me message',
      }),
      expect.objectContaining({
        verbose: true,
        msg: 'formatit Me message',
      }),
    ]);
  });

  test('logger.child.trace', () => {
    const integrationLogger = createIntegrationLogger({
      name,
      invocationConfig,
    });
    const childLogger = integrationLogger.child({
      mostuff: 'smile',
    });
    const stream = (childLogger as any)._logger.streams[0]
      .stream as Logger.RingBuffer;

    integrationLogger.trace();
    childLogger.trace();
    expect(stream.records).toEqual([]);

    integrationLogger.trace({ stuff: 'parents right?' }, 'Dad joke');
    childLogger.trace({ stuff: 'yo!' }, 'Me message');
    expect(stream.records).toEqual([
      expect.objectContaining({
        stuff: 'parents right?',
        verbose: true,
        msg: 'Dad joke',
      }),
      expect.objectContaining({
        stuff: 'yo!',
        mostuff: 'smile',
        verbose: true,
        msg: 'Me message',
      }),
    ]);
    expect(stream.records[0].mostuff).toBeUndefined();
  });
});

describe('createIntegrationLogger', () => {
  let addSerializers: jest.Mock;

  beforeEach(() => {
    addSerializers = jest.fn();
    jest.spyOn(Logger, 'createLogger').mockReturnValue({
      addSerializers,
    } as unknown as Logger);
  });

  test('installs expected properties', () => {
    createIntegrationLogger({ name, invocationConfig });

    expect(Logger.createLogger).toHaveBeenCalledWith({
      name: 'integration-logger',
      level: 'info',
      serializers: {
        err: expect.any(Function),
      },
    });
  });

  test('allows pretty option to be specified', () => {
    createIntegrationLogger({
      name,
      invocationConfig,
      pretty: true,
    });

    expect(Logger.createLogger).toHaveBeenCalledTimes(1);
    expect(Logger.createLogger).toHaveBeenCalledWith({
      name: 'integration-logger',
      level: 'info',
      serializers: {
        err: expect.any(Function),
      },
      streams: [{ stream: expect.any(Writable) }],
    });
  });

  test('adds provided serializers', () => {
    createIntegrationLogger({
      name,
      invocationConfig,
      serializers: {},
    });

    expect(addSerializers).toHaveBeenCalledTimes(1);
    expect(addSerializers).toHaveBeenCalledWith({
      integrationInstanceConfig: expect.any(Function),
      instance: expect.any(Function),
    });
  });

  describe('integrationInstanceConfig serializer', () => {
    test('is a function', () => {
      createIntegrationLogger({ name, invocationConfig });

      expect(addSerializers).toHaveBeenNthCalledWith(1, {
        integrationInstanceConfig: expect.any(Function),
        instance: expect.any(Function),
      });
    });

    test('handles undefined config', () => {
      createIntegrationLogger({ name, invocationConfig });
      const serializer = addSerializers.mock.calls[0][0]
        .integrationInstanceConfig as Function;
      expect(serializer(undefined)).toEqual(undefined);
    });

    test('handles null config', () => {
      createIntegrationLogger({ name, invocationConfig });
      const serializer = addSerializers.mock.calls[0][0]
        .integrationInstanceConfig as Function;

      expect(serializer(null)).toEqual(null);
    });

    test('masks everything when field metadata not provided', () => {
      createIntegrationLogger({ name, invocationConfig });
      const serializer = addSerializers.mock.calls[0][0]
        .integrationInstanceConfig as Function;

      expect(serializer({ anything: 'bob', everything: 'jane' })).toEqual({
        anything: '***',
        everything: '***',
      });
    });

    test('shows unmasked data', () => {
      createIntegrationLogger({
        name,
        invocationConfig: {
          ...invocationConfig,
          instanceConfigFields: {
            masked: {
              mask: true,
            },
            unmasked: {
              mask: false,
            },
          },
        },
      });
      const serializer = addSerializers.mock.calls[0][0]
        .integrationInstanceConfig as Function;

      expect(
        serializer({
          anything: 'bob',
          masked: 'this is secret',
          unmasked: 'this is clear',
        }),
      ).toEqual({
        anything: '***',
        masked: '***',
        unmasked: 'this is clear',
      });
    });
  });
});

describe('step event publishing', () => {
  test('writes logs for stepEnd, stepStart, and stepFailure events', () => {
    const logger = createIntegrationLogger({ name, invocationConfig });

    const infoSpy = jest.spyOn(logger, 'debug');
    const errorSpy = jest.spyOn(logger, 'error');

    const step: IntegrationStep = {
      id: 'a',
      name: 'Mochi',
      entities: [],
      relationships: [],
      dependsOn: [],
      executionHandler: jest.fn(),
    };

    logger.stepStart(step);
    logger.stepSuccess(step);

    expect(infoSpy).toHaveBeenCalledTimes(2);
    expect(infoSpy).toHaveBeenNthCalledWith(1, `Starting step "Mochi"...`);
    expect(infoSpy).toHaveBeenNthCalledWith(2, `Completed step "Mochi".`);

    const error = new IntegrationLocalConfigFieldMissingError('ripperoni');
    logger.stepFailure(step, error);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenNthCalledWith(
      1,
      {
        err: error,
        code: 'LOCAL_CONFIG_FIELD_MISSING',
        errorId: expect.any(String),
      },
      expect.stringContaining(
        `Step "Mochi" failed to complete due to error. (errorCode="${error.code}"`,
      ),
    );
  });

  test('posts events via api client if synchronizationContext is registered', () => {
    const onEmitEvent = jest.fn();

    const logger = createIntegrationLogger({
      name,
      invocationConfig,
    });

    logger.on('event', onEmitEvent);

    const step: IntegrationStep = {
      id: 'a',
      name: 'Mochi',
      entities: [],
      relationships: [],
      dependsOn: [],
      executionHandler: jest.fn(),
    };

    logger.stepStart(step);
    logger.stepSuccess(step);
    logger.stepSkip(step, DisabledStepReason.API_VERSION);
    logger.stepSkip(step, DisabledStepReason.BETA);
    logger.stepSkip(step, DisabledStepReason.PERMISSION);
    logger.stepSkip(step, DisabledStepReason.CONFIG);
    logger.stepSkip(step, DisabledStepReason.USER_CONFIG);
    logger.stepSkip(step, DisabledStepReason.NONE);

    // just use some error that contains a code
    const error = new IntegrationLocalConfigFieldMissingError('ripperoni');
    logger.stepFailure(step, error);

    expect(onEmitEvent).toHaveBeenCalledTimes(8);
    expect(onEmitEvent).toHaveBeenNthCalledWith(1, {
      name: 'step_start',
      level: PublishEventLevel.Info,
      description: 'Starting step "Mochi"...',
    });
    expect(onEmitEvent).toHaveBeenNthCalledWith(2, {
      name: 'step_end',
      level: PublishEventLevel.Info,
      description: 'Completed step "Mochi".',
    });
    expect(onEmitEvent).toHaveBeenNthCalledWith(3, {
      name: 'step_skip',
      level: PublishEventLevel.Info,
      description:
        'Skipped step "Mochi". This step is disabled due to a limitation in the third party API version that is being used.  Please review documentation for this integration for further information.',
    });
    expect(onEmitEvent).toHaveBeenNthCalledWith(4, {
      name: 'step_skip',
      level: PublishEventLevel.Info,
      description:
        'Skipped step "Mochi". Beta feature, please contact support to enable.',
    });
    expect(onEmitEvent).toHaveBeenNthCalledWith(5, {
      name: 'step_skip',
      level: PublishEventLevel.Info,
      description:
        'Skipped step "Mochi". The required permission was not provided to perform this step.',
    });
    expect(onEmitEvent).toHaveBeenNthCalledWith(6, {
      name: 'step_skip',
      level: PublishEventLevel.Info,
      description:
        'Skipped step "Mochi". Step was disabled via configuration. Please contact support to enable.',
    });
    expect(onEmitEvent).toHaveBeenNthCalledWith(7, {
      name: 'step_skip',
      level: PublishEventLevel.Info,
      description:
        'Skipped step "Mochi". Step was disabled via configuration. Update instance config to enable.',
    });
    expect(onEmitEvent).toHaveBeenNthCalledWith(8, {
      name: 'step_failure',
      level: PublishEventLevel.Error,
      description: expect.stringMatching(
        new RegExp(
          `Step "Mochi" failed to complete due to error. \\(errorCode="${error.code}", reason="ripperoni"\\)$`,
        ),
      ),
    });
  });
});

describe('provider auth error details', () => {
  const step: IntegrationStep = {
    id: 'a',
    name: 'Mochi',
    entities: [],
    relationships: [],
    dependsOn: [],
    executionHandler: jest.fn(),
  };

  let onEmitEvent: jest.MockedFunction<any>;
  let logger: IntegrationLogger;

  beforeEach(() => {
    onEmitEvent = jest.fn();
    logger = createIntegrationLogger({
      name,
      invocationConfig,
    });
    logger.on('event', onEmitEvent);
  });

  const errorDetails = {
    endpoint: 'https://cute.af',
    status: 403,
    statusText: 'Forbidden',
  };

  [
    {
      error: new IntegrationProviderAuthenticationError(errorDetails),
      expectedReason:
        'Provider authentication failed at https://cute.af: 403 Forbidden',
    },
    {
      error: new IntegrationProviderAuthorizationError(errorDetails),
      expectedReason:
        'Provider authorization failed at https://cute.af: 403 Forbidden',
    },
  ].forEach(({ error, expectedReason }) => {
    test(`stepFailure adds additional information to the log message if an ${error.code} error is provided`, () => {
      logger.stepFailure(step, error);

      expect(onEmitEvent).toHaveBeenCalledWith({
        name: 'step_failure',
        level: PublishEventLevel.Error,
        description: expect.stringMatching(
          new RegExp(
            '^Step "Mochi" failed to complete due to error.' +
              PROVIDER_AUTH_ERROR_HELP +
              ` \\(errorCode="${error.code}", reason="${expectedReason}"\\)$`,
          ),
        ),
      });
    });

    test(`validationFailure adds additional information to the log message if an ${error.code} error is provided`, () => {
      logger.validationFailure(error);

      expect(onEmitEvent).toHaveBeenCalledWith({
        name: 'validation_failure',
        level: PublishEventLevel.Error,
        description: expect.stringMatching(
          new RegExp(
            '^Error occurred while validating integration configuration.' +
              PROVIDER_AUTH_ERROR_HELP +
              ` \\(errorCode="${error.code}", reason="${expectedReason}"\\)$`,
          ),
        ),
      });
    });
  });
});

describe('sync upload logging', () => {
  test('posts events to api client', () => {
    const onEmitEvent = jest.fn();

    const logger = createIntegrationLogger({
      name,
      invocationConfig,
    });
    logger.on('event', onEmitEvent);

    const job = { id: 'test-job-id' } as SynchronizationJob;

    logger.synchronizationUploadStart(job);
    logger.synchronizationUploadEnd(job);

    expect(onEmitEvent).toHaveBeenCalledTimes(2);
    expect(onEmitEvent).toHaveBeenNthCalledWith(1, {
      name: 'sync_upload_start',
      level: PublishEventLevel.Info,
      description: 'Uploading collected data for synchronization...',
    });
    expect(onEmitEvent).toHaveBeenNthCalledWith(2, {
      name: 'sync_upload_end',
      level: PublishEventLevel.Info,
      description: 'Upload complete.',
    });
  });
});

describe('validation failure logging', () => {
  test('unexpected error', () => {
    const logger = createIntegrationLogger({
      name,
      invocationConfig,
    });

    const onEmitEvent = jest.fn();
    logger.on('event', onEmitEvent);

    const errorSpy = jest.spyOn(logger, 'error');

    const error = new Error('WAT?');
    const expectedDescriptionRegex = new RegExp(
      `Error occurred while validating integration configuration. \\(errorCode="UNEXPECTED_ERROR", reason="An unexpected error .*?"\\)$`,
    );

    logger.validationFailure(error);

    expect(onEmitEvent).toHaveBeenCalledTimes(1);
    expect(onEmitEvent).toHaveBeenNthCalledWith(1, {
      name: 'validation_failure',
      level: PublishEventLevel.Error,
      description: expect.stringMatching(expectedDescriptionRegex),
    });

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(
      { errorId: expect.any(String), err: error },
      expect.stringMatching(expectedDescriptionRegex),
    );
  });

  test('expected user error', () => {
    const logger = createIntegrationLogger({
      name,
      invocationConfig,
    });

    const onEmitEvent = jest.fn();
    logger.on('event', onEmitEvent);

    const warnSpy = jest.spyOn(logger, 'warn');

    const error = new IntegrationValidationError('Bad Mochi');
    const expectedDescriptionRegex = new RegExp(
      `Error occurred while validating integration configuration. \\(errorCode="${error.code}", reason="Bad Mochi"\\)$`,
    );

    logger.validationFailure(error);

    expect(onEmitEvent).toHaveBeenCalledTimes(1);
    expect(onEmitEvent).toHaveBeenNthCalledWith(1, {
      name: 'validation_failure',
      level: PublishEventLevel.Error,
      description: expect.stringMatching(expectedDescriptionRegex),
    });

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      {
        errorId: expect.any(String),
        err: error,
        code: 'CONFIG_VALIDATION_ERROR',
      },
      expect.stringMatching(expectedDescriptionRegex),
    );
  });
});

describe('createErrorEventDescription', () => {
  test('supplies default reason if an error without a code is provided', () => {
    const error = new Error('soba');

    const { description } = createErrorEventDescription(error, 'testing');
    expect(description).toEqual(
      `testing (errorCode="${UNEXPECTED_ERROR_CODE}", reason="${UNEXPECTED_ERROR_REASON}")`,
    );
  });

  test('displays code and message from error if error is an integration error', () => {
    const error = new IntegrationValidationError('soba');

    const { description } = createErrorEventDescription(error, 'testing');
    expect(description).toEqual(
      `testing (errorCode="${error.code}", reason="soba")`,
    );
  });

  test('displays code and redacted message from a subclass whose name does not start with "Integration"', () => {
    class RateLimitError extends IntegrationProviderAPIError {}
    class ServiceNowAPIError extends RateLimitError {}
    const error = new ServiceNowAPIError({
      endpoint: '/api/now/table/sys_user',
      status: 'ENOTFOUND',
      statusText: 'refused Authorization: Bearer s3cret-token-value',
    });

    const { description } = createErrorEventDescription(error, 'testing');
    expect(description).toEqual(
      `testing (errorCode="PROVIDER_API_ERROR", reason="${error.message.replace('Bearer s3cret-token-value', '[REDACTED]')}")`,
    );
    expect(description).not.toContain('s3cret');
  });

  test('does not treat a non-integration error with a code as an integration error', () => {
    class VendorError extends Error {
      code = 'SOME_VENDOR_ERROR';
      fatal = false;
    }

    const { description } = createErrorEventDescription(
      new VendorError('internal detail'),
      'testing',
    );
    expect(description).toEqual(
      `testing (errorCode="${UNEXPECTED_ERROR_CODE}", reason="${UNEXPECTED_ERROR_REASON}")`,
    );
  });

  function errorWith(
    message: string,
    props: Record<string, unknown>,
    ErrorClass: new (message: string) => Error = Error,
  ) {
    return Object.assign(new ErrorClass(message), props);
  }

  test.each([
    [
      'lifeomic/attempt timeout',
      errorWith('Retry timeout (attemptNum: 0, timeout: 182000)', {
        code: 'ATTEMPT_TIMEOUT',
      }),
      REQUEST_TIMEOUT_ERROR_CODE,
      REQUEST_TIMEOUT_ERROR_REASON,
    ],
    [
      'AWS SDK TimeoutError',
      errorWith('Connection timed out after 13000ms', {
        name: 'TimeoutError',
        code: 'TimeoutError',
      }),
      REQUEST_TIMEOUT_ERROR_CODE,
      REQUEST_TIMEOUT_ERROR_REASON,
    ],
    [
      'ETIMEDOUT',
      errorWith('connect ETIMEDOUT 10.0.0.1:443', { code: 'ETIMEDOUT' }),
      REQUEST_TIMEOUT_ERROR_CODE,
      REQUEST_TIMEOUT_ERROR_REASON,
    ],
    [
      'ECONNRESET',
      errorWith('read ECONNRESET', { code: 'ECONNRESET' }),
      NETWORK_CONNECTION_ERROR_CODE,
      NETWORK_CONNECTION_ERROR_REASON,
    ],
    [
      'undici fetch failed with a cause',
      errorWith(
        'fetch failed',
        { cause: errorWith('connect ECONNREFUSED', { code: 'ECONNREFUSED' }) },
        TypeError,
      ),
      NETWORK_CONNECTION_ERROR_CODE,
      NETWORK_CONNECTION_ERROR_REASON,
    ],
    [
      'undici fetch failed with an ENOTFOUND cause',
      errorWith(
        'fetch failed',
        { cause: errorWith('getaddrinfo ENOTFOUND x', { code: 'ENOTFOUND' }) },
        TypeError,
      ),
      HOST_NOT_FOUND_ERROR_CODE,
      HOST_NOT_FOUND_ERROR_REASON,
    ],
    [
      'undici fetch failed with a connect timeout cause',
      errorWith(
        'fetch failed',
        { cause: errorWith('x', { code: 'UND_ERR_CONNECT_TIMEOUT' }) },
        TypeError,
      ),
      REQUEST_TIMEOUT_ERROR_CODE,
      REQUEST_TIMEOUT_ERROR_REASON,
    ],
    [
      'undici fetch failed without a cause',
      new TypeError('fetch failed'),
      NETWORK_CONNECTION_ERROR_CODE,
      NETWORK_CONNECTION_ERROR_REASON,
    ],
    [
      'undici fetch failed with codeless causes past the depth limit',
      errorWith(
        'fetch failed',
        {
          cause: new Error('1', {
            cause: new Error('2', {
              cause: new Error('3', { cause: new Error('4') }),
            }),
          }),
        },
        TypeError,
      ),
      NETWORK_CONNECTION_ERROR_CODE,
      NETWORK_CONNECTION_ERROR_REASON,
    ],
    [
      'undici terminated with a body cut short',
      errorWith(
        'terminated',
        {
          cause: errorWith('x', {
            code: 'UND_ERR_RES_CONTENT_LENGTH_MISMATCH',
          }),
        },
        TypeError,
      ),
      NETWORK_CONNECTION_ERROR_CODE,
      NETWORK_CONNECTION_ERROR_REASON,
    ],
    [
      'an axios network error with a connection cause',
      errorWith('Network Error', {
        code: 'ERR_NETWORK',
        cause: errorWith('connect ECONNREFUSED', { code: 'ECONNREFUSED' }),
      }),
      NETWORK_CONNECTION_ERROR_CODE,
      NETWORK_CONNECTION_ERROR_REASON,
    ],
    [
      'undici terminated',
      new TypeError('terminated'),
      NETWORK_CONNECTION_ERROR_CODE,
      NETWORK_CONNECTION_ERROR_REASON,
    ],
    [
      'ENOTFOUND',
      errorWith('getaddrinfo ENOTFOUND example.com', { code: 'ENOTFOUND' }),
      HOST_NOT_FOUND_ERROR_CODE,
      HOST_NOT_FOUND_ERROR_REASON,
    ],
    [
      'ENOTFOUND in a nested cause',
      new Error('outer', {
        cause: new Error('middle', {
          cause: errorWith('getaddrinfo ENOTFOUND example.com', {
            code: 'ENOTFOUND',
          }),
        }),
      }),
      HOST_NOT_FOUND_ERROR_CODE,
      HOST_NOT_FOUND_ERROR_REASON,
    ],
    [
      'HTML parsed as JSON (Node 18)',
      new SyntaxError('Unexpected token < in JSON at position 0'),
      INVALID_RESPONSE_FORMAT_ERROR_CODE,
      INVALID_RESPONSE_FORMAT_ERROR_REASON,
    ],
    [
      'HTML parsed as JSON (Node 20)',
      new SyntaxError(
        `Unexpected token '<', "<!DOCTYPE "... is not valid JSON`,
      ),
      INVALID_RESPONSE_FORMAT_ERROR_CODE,
      INVALID_RESPONSE_FORMAT_ERROR_REASON,
    ],
    [
      'node-fetch invalid json body',
      errorWith(
        'invalid json response body at https://example.com reason: Unexpected token < in JSON at position 0',
        { name: 'FetchError', type: 'invalid-json' },
      ),
      INVALID_RESPONSE_FORMAT_ERROR_CODE,
      INVALID_RESPONSE_FORMAT_ERROR_REASON,
    ],
  ])(
    'maps %s to a specific reason without the error message',
    (_label, error, expectedCode, expectedReason) => {
      const { description } = createErrorEventDescription(error, 'testing');
      expect(description).toEqual(
        `testing (errorCode="${expectedCode}", reason="${expectedReason}")`,
      );
      expect(description).not.toContain(error.message);
    },
  );

  test.each([
    [
      'a TypeError from a code bug',
      new TypeError("Cannot read properties of undefined (reading 'x')"),
    ],
    [
      'an unrelated SyntaxError',
      new SyntaxError('Unexpected end of JSON input'),
    ],
    ['a JSX parse error', new SyntaxError("Unexpected token '<'")],
    [
      'undici fetch failed with a certificate cause',
      errorWith(
        'fetch failed',
        { cause: errorWith('x', { code: 'SELF_SIGNED_CERT_IN_CHAIN' }) },
        TypeError,
      ),
    ],
    [
      'undici fetch failed with a protocol cause',
      errorWith(
        'fetch failed',
        { cause: errorWith('write EPROTO', { code: 'EPROTO' }) },
        TypeError,
      ),
    ],
    [
      'a cause getter that throws',
      Object.defineProperty(new Error('x'), 'cause', {
        get() {
          throw new Error('boom');
        },
      }),
    ],
    [
      'a cause chain deeper than the limit',
      new Error('1', {
        cause: new Error('2', {
          cause: new Error('3', {
            cause: new Error('4', {
              cause: errorWith('x', { code: 'ENOTFOUND' }),
            }),
          }),
        }),
      }),
    ],
  ])('keeps the generic reason for %s', (_label, error) => {
    const { description } = createErrorEventDescription(error, 'testing');
    expect(description).toEqual(
      `testing (errorCode="${UNEXPECTED_ERROR_CODE}", reason="${UNEXPECTED_ERROR_REASON}")`,
    );
  });
});

describe('publishMetric', () => {
  test('emits a "metric" event when called', () => {
    const onEmitMetric = jest.fn();

    const logger = createIntegrationLogger({
      name,
      invocationConfig,
    });

    logger.on('metric', onEmitMetric);

    logger.publishMetric({
      name: 'metric',
      value: 1000,
      unit: 'Milliseconds',
    });

    expect(onEmitMetric).toHaveBeenCalledWith({
      name: 'metric',
      value: 1000,
      unit: 'Milliseconds',
      timestamp: expect.any(Number),
    });
  });

  test('emits a "metric" event when called with child logger', () => {
    const onEmitMetric = jest.fn();

    const logger = createIntegrationLogger({
      name,
      invocationConfig,
    });

    logger.on('metric', onEmitMetric);

    logger.child({}).publishMetric({
      name: 'metric',
      value: 1000,
      unit: 'Milliseconds',
    });

    expect(onEmitMetric).toHaveBeenCalledWith({
      name: 'metric',
      value: 1000,
      unit: 'Milliseconds',
      timestamp: expect.any(Number),
    });
  });

  test('logs the metric', () => {
    const logger = createIntegrationLogger({
      name,
      invocationConfig,
    });

    const debugSpy = jest.spyOn(logger, 'debug');

    logger.publishMetric({
      name: 'metric',
      value: 1000,
      unit: 'Milliseconds',
    });

    expect(debugSpy).toHaveBeenCalledTimes(1);
    expect(debugSpy).toHaveBeenCalledWith(
      {
        metric: {
          name: 'metric',
          value: 1000,
          unit: 'Milliseconds',
          timestamp: expect.any(Number),
        },
      },
      'Collected metric.',
    );
  });

  test('should allow disabling logging when metric published', () => {
    const logger = createIntegrationLogger({
      name,
      invocationConfig,
    });

    const infoSpy = jest.spyOn(logger, 'info');

    logger.publishMetric(
      {
        name: 'metric',
        value: 1000,
        unit: 'Milliseconds',
      },
      {
        logMetric: false,
      },
    );

    expect(infoSpy).toHaveBeenCalledTimes(0);
  });
});

describe('#publishEvent', () => {
  test('should support publishEvent(...) function', () => {
    const onEmitEvent = jest.fn();

    const logger = createIntegrationLogger({
      name,
      invocationConfig,
    });

    logger.on('event', onEmitEvent);

    logger.publishEvent({
      name: 'the name',
      description: 'the description',
    });

    expect(onEmitEvent).toHaveBeenCalledTimes(1);
    expect(onEmitEvent).toHaveBeenCalledWith({
      name: 'the name',
      level: PublishEventLevel.Info,
      description: 'the description',
    });
  });

  test('should support publishInfoEvent(...) function', () => {
    const onEmitEvent = jest.fn();

    const logger = createIntegrationLogger({
      name,
      invocationConfig,
    });

    logger.on('event', onEmitEvent);

    logger.publishInfoEvent({
      name: IntegrationInfoEventName.Stats,
      description: 'the description',
    });

    expect(onEmitEvent).toHaveBeenCalledTimes(1);
    expect(onEmitEvent).toHaveBeenCalledWith({
      name: IntegrationInfoEventName.Stats,
      level: PublishEventLevel.Info,
      description: 'the description',
    });
  });

  test.each(Object.keys(IntegrationWarnEventName))(
    'should support publishWarnEvent(...) function using %p event type',
    (key) => {
      const onEmitEvent = jest.fn();

      const logger = createIntegrationLogger({
        name,
        invocationConfig,
      });

      logger.on('event', onEmitEvent);
      logger.publishWarnEvent({
        name: IntegrationWarnEventName[key],
        description: 'the description',
      });

      expect(onEmitEvent).toHaveBeenCalledTimes(1);
      expect(onEmitEvent).toHaveBeenCalledWith({
        name: IntegrationWarnEventName[key],
        level: PublishEventLevel.Warn,
        description: 'the description',
      });
    },
  );

  test.each(Object.keys(IntegrationErrorEventName))(
    'should support publishErrorEvent(...) function using %p event type',
    (key) => {
      const onEmitEvent = jest.fn();

      const logger = createIntegrationLogger({
        name,
        invocationConfig,
      });

      logger.on('event', onEmitEvent);
      logger.publishErrorEvent({
        name: IntegrationErrorEventName[key],
        description: 'the description',
      });

      expect(onEmitEvent).toHaveBeenCalledTimes(1);

      expect(onEmitEvent).toHaveBeenCalledWith({
        name: IntegrationErrorEventName[key],
        level: PublishEventLevel.Error,
        description: 'the description',
      });
    },
  );
});

describe('#handleFailure', () => {
  test('should maintain onFailure implementation when calling logger.child()', () => {
    const onFailureSpy = jest.fn();
    const logger = createIntegrationLogger({
      name,
      invocationConfig,
      onFailure: onFailureSpy,
    });

    const childLogger = logger.child();

    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore
    // Property 'onFailure' is private and only accessible within class 'IntegrationLogger'.ts(2341)
    childLogger.onFailure({
      err: new Error(),
    });

    expect(onFailureSpy).toHaveBeenCalledTimes(1);
  });

  test('should invoke publishEvent', () => {
    const logger = createIntegrationLogger({
      name,
      invocationConfig,
    });

    const publishEventSpy = jest.spyOn(logger, 'publishEvent');

    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore
    // Property 'handleFailure' is private and only accessible within class 'IntegrationLogger'.ts(2341)
    logger.handleFailure({
      err: new Error(),
      errorId: 'SOME_ERROR_ID',
      eventName: 'step_failure',
      description: 'an error :(',
    });

    expect(publishEventSpy).toHaveBeenCalledTimes(1);
  });

  test('should log as error and invoke onFailure when error is meant to be handled by an operator', () => {
    const onFailureSpy = jest.fn();
    const logger = createIntegrationLogger({
      name,
      invocationConfig,
      onFailure: onFailureSpy,
    });

    const errorSpy = jest.spyOn(logger, 'error');

    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore
    // Property 'handleFailure' is private and only accessible within class 'IntegrationLogger'.ts(2341)
    logger.handleFailure({
      err: new Error(),
      errorId: 'SOME_ERROR_ID',
      eventName: 'step_failure',
      description: 'an error :(',
    });

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(onFailureSpy).toHaveBeenCalledTimes(1);
  });

  test('should log as warn and NOT invoke onFailure callback when error is meant to be handled by a user', () => {
    const onFailureSpy = jest.fn();
    const logger = createIntegrationLogger({
      name,
      invocationConfig,
      onFailure: onFailureSpy,
    });

    const warnSpy = jest.spyOn(logger, 'warn');

    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore
    // Property 'handleFailure' is private and only accessible within class 'IntegrationLogger'.ts(2341)
    logger.handleFailure({
      err: new IntegrationValidationError(''),
      errorId: 'SOME_ERROR_ID',
      eventName: 'step_failure',
      description: 'an error :(',
    });

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(onFailureSpy).not.toHaveBeenCalled();
  });

  test('should invoke handleFailure on validationFailure', () => {
    const logger = createIntegrationLogger({
      name,
      invocationConfig,
    });

    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore
    // Argument of type '"handleFailure"' is not assignable to parameter of type 'never'.ts(2769)
    const handleFailureSpy = jest.spyOn(logger, 'handleFailure');

    logger.validationFailure(new Error());

    expect(handleFailureSpy).toHaveBeenCalledTimes(1);
  });

  test('should invoke handleFailure on stepFailure', () => {
    const logger = createIntegrationLogger({
      name,
      invocationConfig,
    });

    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore
    // Argument of type '"handleFailure"' is not assignable to parameter of type 'never'.ts(2769)
    const handleFailureSpy = jest.spyOn(logger, 'handleFailure');

    logger.stepFailure(
      { id: 'step-id', name: 'step-name', entities: [], relationships: [] },
      new Error(),
    );

    expect(handleFailureSpy).toHaveBeenCalledTimes(1);
  });
});

describe('logged message metric emitting', () => {
  test('logger.error emits metric event', () => {
    const onEmitMetric = jest.fn();

    const logger = createIntegrationLogger({
      name,
      invocationConfig,
    });

    const infoSpy = jest.spyOn(logger, 'info');

    logger.on('metric', onEmitMetric);
    logger.error('expected');

    expect(infoSpy).toHaveBeenCalledTimes(0);
    expect(onEmitMetric).toBeCalledTimes(1);
    expect(onEmitMetric).toHaveBeenCalledWith({
      name: 'logged_error',
      value: 1,
      timestamp: expect.any(Number),
    });
  });

  test('logger.warn emits metric event', () => {
    const onEmitMetric = jest.fn();

    const logger = createIntegrationLogger({
      name,
      invocationConfig,
    });

    const infoSpy = jest.spyOn(logger, 'info');
    logger.on('metric', onEmitMetric);
    logger.warn('expected');

    expect(infoSpy).toHaveBeenCalledTimes(0);
    expect(onEmitMetric).toBeCalledTimes(1);
    expect(onEmitMetric).toHaveBeenCalledWith({
      name: 'logged_warn',
      value: 1,
      timestamp: expect.any(Number),
    });
  });
});
