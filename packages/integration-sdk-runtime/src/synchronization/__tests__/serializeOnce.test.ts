import { createTestEntity } from '@jupiterone/integration-sdk-private-test-utils';
import { vol } from 'memfs';
import { flushDataToDisk } from '../../storage/FileSystemGraphObjectStore/flushDataToDisk';
import { randomUUID as uuid } from 'crypto';
import { createApiClient, getApiBaseUrl } from '../../api';
import { createMockIntegrationLogger } from '../../../test/util/fixtures';
import { postCalls } from '../../../test/util/request';
import { uploadData, uploadDataChunk } from '..';
import path from 'path';
import { getRootStorageDirectory } from '../../fileSystem';
import {
  batchGraphObjectsBySizeInBytes,
  getSizeOfObject,
  serializeGraphObject,
  serializeGraphObjects,
} from '../batchBySize';

jest.mock('fs');
afterEach(() => vol.reset());

jest.mock('@lifeomic/attempt', () =>
  require('../../../test/util/attemptWithoutDelays'),
);

function createTestApiClient() {
  return createApiClient({ apiBaseUrl: getApiBaseUrl(), account: uuid() });
}

test('batch sizing and the upload body reuse the JSON written to disk, then drop it', async () => {
  const entities = [
    createTestEntity({ _type: 'test' }),
    createTestEntity({ _type: 'test' }),
  ];
  const apiClient = createTestApiClient();
  const postSpy = jest
    .spyOn(apiClient, 'post')
    .mockResolvedValue({ data: {} } as any);
  const stringify = jest.spyOn(JSON, 'stringify');
  const objectStringifies = () =>
    stringify.mock.calls.filter(([value]) => entities.includes(value)).length;

  const [{ graphDataPath }] = await flushDataToDisk({
    storageDirectoryPath: 'step',
    collectionType: 'entities',
    data: entities,
  });
  expect(objectStringifies()).toBe(2);

  await uploadData(
    {
      logger: createMockIntegrationLogger(),
      apiClient,
      job: { id: 'job' } as any,
    },
    'entities',
    entities,
  );
  expect(objectStringifies()).toBe(2);
  expect(postSpy.mock.calls[0][1]).toBe(
    vol.readFileSync(
      path.resolve(getRootStorageDirectory(), graphDataPath),
      'utf8',
    ),
  );

  serializeGraphObject(entities[0]);
  expect(objectStringifies()).toBe(3);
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
