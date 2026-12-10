import { createTestEntity } from '@jupiterone/integration-sdk-private-test-utils';
import { randomUUID as uuid } from 'crypto';
import { createApiClient, getApiBaseUrl } from '../../api';
import { createMockIntegrationLogger } from '../../../test/util/fixtures';
import { postCalls } from '../../../test/util/request';
import { uploadDataChunk } from '..';
import {
  batchGraphObjectsBySizeInBytes,
  getSizeOfObject,
  serializeGraphObject,
  serializeGraphObjects,
} from '../batchBySize';

jest.mock('@lifeomic/attempt', () =>
  require('../../../test/util/attemptWithoutDelays'),
);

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
  const apiClient = createApiClient({
    apiBaseUrl: getApiBaseUrl(),
    account: uuid(),
  });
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
