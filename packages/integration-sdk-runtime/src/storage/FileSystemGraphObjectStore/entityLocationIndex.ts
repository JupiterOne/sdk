import { HashedKeyTable } from '../../execution/utils/hashedKeyTable';

/**
 * Maps each flushed entity `_key` to its file and position by key fingerprint, storing each file path once.
 * Callers must check the `_key` they read back, since a fingerprint collision returns another entity's location.
 */
export class EntityLocationIndex {
  private readonly table: HashedKeyTable;
  private readonly graphDataPaths: string[] = [];

  constructor(initialCapacity = 1 << 16) {
    this.table = new HashedKeyTable(2, initialCapacity);
  }

  set(_key: string, graphDataPath: string, index: number) {
    if (this.graphDataPaths[this.graphDataPaths.length - 1] !== graphDataPath) {
      this.graphDataPaths.push(graphDataPath);
    }
    const offset = this.table.add(_key);
    this.table.slots[offset] = this.graphDataPaths.length - 1;
    this.table.slots[offset + 1] = index;
  }

  get(_key: string) {
    const offset = this.table.find(_key);
    if (offset === -1) return undefined;
    return {
      graphDataPath: this.graphDataPaths[this.table.slots[offset]],
      index: this.table.slots[offset + 1],
    };
  }
}
