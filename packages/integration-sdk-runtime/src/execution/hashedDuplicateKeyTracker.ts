import {
  IntegrationDuplicateKeyError,
  KeyNormalizationFunction,
} from '@jupiterone/integration-sdk-core';
import { DuplicateKeyTracker } from './duplicateKeyTracker';
import { HashedKeyTable } from './utils/hashedKeyTable';

const DEFAULT_INITIAL_CAPACITY = 1 << 16;

/**
 * Tracks a 128-bit MurmurHash3 fingerprint of each normalized key instead of the key itself, using ~16 bytes per key
 * in an open-addressing table. Keys cannot be listed back, so `getEncounteredKeys` is unsupported.
 */
export class HashedDuplicateKeyTracker implements DuplicateKeyTracker {
  private readonly normalizationFunction: KeyNormalizationFunction;
  private readonly originalKeys = new Map<string, string>();
  private readonly table: HashedKeyTable;

  constructor(params?: {
    normalizationFunction?: KeyNormalizationFunction;
    initialCapacity?: number;
  }) {
    this.normalizationFunction =
      params?.normalizationFunction || ((_key) => _key);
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

  registerKey(_key: string) {
    const normalizedKey = this.normalizationFunction(_key);
    const { size } = this.table;
    this.table.add(normalizedKey);
    if (this.table.size === size) {
      throw new IntegrationDuplicateKeyError(
        `Duplicate _key detected (_key=${_key})`,
      );
    }

    if (normalizedKey !== _key) {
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
