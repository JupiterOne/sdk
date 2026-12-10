import { createTestEntity } from '@jupiterone/integration-sdk-private-test-utils';
import { randomUUID as uuid } from 'crypto';
import { createApiClient, getApiBaseUrl } from '../../api';
import { createMockIntegrationLogger } from '../../../test/util/fixtures';
import { postCalls } from '../../../test/util/request';
import { uploadData, uploadDataChunk } from '..';
import {
  batchGraphObjectsBySizeInBytes,
  getSizeOfObject,
  serializeGraphObject,
  serializeGraphObjects,
} from '../batchBySize';

jest.mock('@lifeomic/attempt', () =>
  require('../../../test/util/attemptWithoutDelays'),
);

function createTestApiClient() {
  return createApiClient({ apiBaseUrl: getApiBaseUrl(), account: uuid() });
}

test('batch sizing and the upload body share one JSON.stringify per object, dropped once the body is built', async () => {
  const entities = [createTestEntity(), createTestEntity()];
  const apiClient = createTestApiClient();
  const postSpy = jest
    .spyOn(apiClient, 'post')
    .mockResolvedValue({ data: {} } as any);
  const stringify = jest.spyOn(JSON, 'stringify');

  await uploadData(
    {
      logger: createMockIntegrationLogger(),
      apiClient,
      job: { id: 'job' } as any,
    },
    'entities',
    entities,
  );

  expect(stringify.mock.calls.map(([value]) => value)).toEqual(entities);
  serializeGraphObject(entities[0]);
  expect(stringify).toHaveBeenCalledTimes(3);
  expect(postSpy.mock.calls[0][1]).toBe(JSON.stringify({ entities }));
});

test('batches are sized as they are uploaded, not all up front', async () => {
  const entities = Array.from({ length: 20 }, () => createTestEntity());
  const apiClient = createTestApiClient();
  const stringify = jest.spyOn(JSON, 'stringify');
  let sizedBeforeFirstPost = 0;
  jest.spyOn(apiClient, 'post').mockImplementation(() => {
    sizedBeforeFirstPost ||= stringify.mock.calls.length;
    return Promise.resolve({ data: {} } as any);
  });

  await uploadData(
    {
      logger: createMockIntegrationLogger(),
      apiClient,
      job: { id: 'job' } as any,
    },
    'entities',
    entities,
    getSizeOfObject(entities[0]) + 1,
  );

  expect(sizedBeforeFirstPost).toBeLessThan(entities.length);
});

function entityWithRawData() {
  return createTestEntity({
    _rawData: [{ name: 'default', rawData: { big: 'x'.repeat(5000) } }],
  });
}

test('serializeGraphObjects matches JSON.stringify of the wrapped array', () => {
  const entities = [createTestEntity(), entityWithRawData()];
  entities.forEach(serializeGraphObject);
  expect(serializeGraphObjects('entities', entities)).toBe(
    JSON.stringify({ entities }),
  );
});

test('an object whose rawData is dropped for size is not sent with its cached JSON', () => {
  const entity = entityWithRawData();
  serializeGraphObject(entity);
  const limit = getSizeOfObject({ ...entity, _rawData: undefined }) + 100;

  const [[batched]] = batchGraphObjectsBySizeInBytes(
    [entity],
    limit,
    createMockIntegrationLogger(),
  );

  expect(serializeGraphObjects('entities', [batched])).not.toContain(
    '_rawData',
  );
});

test('a batch shrunk after a too-large error is re-serialized', async () => {
  const entity = entityWithRawData();
  const apiClient = createTestApiClient();
  const tooLarge = new Error('Request must be smaller than 6291456 bytes');
  tooLarge['code'] = 'RequestEntityTooLargeException';
  const postSpy = jest
    .spyOn(apiClient, 'post')
    .mockRejectedValueOnce(tooLarge)
    .mockResolvedValue({ data: {} } as any);

  await uploadDataChunk({
    logger: createMockIntegrationLogger(),
    apiClient,
    jobId: 'job',
    type: 'entities',
    batch: [entity],
  });

  const [, retried] = postCalls(postSpy);
  expect(JSON.stringify(entity)).toContain('TRUNCATED');
  expect(retried[1]).toEqual({ entities: [entity] });
});
