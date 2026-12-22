import {
  IntegrationDuplicateKeyError,
  KeyNormalizationFunction,
} from '@jupiterone/integration-sdk-core';
import { DuplicateKeyTracker, RegisterKeyOptions } from './duplicateKeyTracker';
import { BigMap } from './utils/bigMap';
import { HashedKeyTable } from './utils/hashedKeyTable';

const DEFAULT_INITIAL_CAPACITY = 1 << 16;
/**
 * Entries per `Map` shard of the original keys. A single `Map` throws `RangeError: Map maximum size exceeded` past
 * 2^24 (~16.7M) entries, which a run that normalizes most of its keys reaches.
 */
const DEFAULT_ORIGINAL_KEYS_MAP_KEY_SPACE = 2_000_000;

/**
 * Tracks a 128-bit MurmurHash3 fingerprint of each normalized key instead of the key itself, using ~16 bytes per key
 * in an open-addressing table. Keys cannot be listed back, so `getEncounteredKeys` is unsupported.
 */
export class HashedDuplicateKeyTracker implements DuplicateKeyTracker {
  private readonly normalizationFunction: KeyNormalizationFunction;
  private readonly originalKeys: BigMap<string, string>;
  private readonly table: HashedKeyTable;

  constructor(params?: {
    normalizationFunction?: KeyNormalizationFunction;
    initialCapacity?: number;
    originalKeysMapKeySpace?: number;
  }) {
    this.normalizationFunction =
      params?.normalizationFunction || ((_key) => _key);
    const originalKeysMapKeySpace =
      params?.originalKeysMapKeySpace ?? DEFAULT_ORIGINAL_KEYS_MAP_KEY_SPACE;
    if (
      !Number.isInteger(originalKeysMapKeySpace) ||
      originalKeysMapKeySpace < 1
    ) {
      throw new Error('originalKeysMapKeySpace must be a positive integer');
    }
    this.originalKeys = new BigMap<string, string>(originalKeysMapKeySpace);
    this.table = new HashedKeyTable(
      0,
      params?.initialCapacity ?? DEFAULT_INITIAL_CAPACITY,
    );
  }

  getEncounteredKeys(): string[][] {
    throw new Error(
      'HashedDuplicateKeyTracker stores key fingerprints and cannot list encountered keys',
    );
  }

  registerKey(_key: string, options?: RegisterKeyOptions) {
    const normalizedKey = this.normalizationFunction(_key);
    const { size } = this.table;
    this.table.add(normalizedKey);
    if (this.table.size === size) {
      throw new IntegrationDuplicateKeyError(
        `Duplicate _key detected (_key=${_key})`,
      );
    }

    // Only `findEntity` reads the original key back, so relationship keys are not kept: with mixed-case keys they
    // made up most of this map's memory.
    if (normalizedKey !== _key && !options?.isRelationship) {
      this.originalKeys.set(normalizedKey, _key);
    }
  }

  getGraphObjectMetadata(_key: string): string | undefined {
    const normalizedKey = this.normalizationFunction(_key);
    if (this.table.find(normalizedKey) === -1) {
      return undefined;
    }
    return this.originalKeys.get(normalizedKey) ?? normalizedKey;
  }

  hasKey(_key: string) {
    return this.table.find(this.normalizationFunction(_key)) !== -1;
  }
}
