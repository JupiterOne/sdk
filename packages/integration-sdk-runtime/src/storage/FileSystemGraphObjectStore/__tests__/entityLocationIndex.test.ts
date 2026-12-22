import { EntityLocationIndex } from '../entityLocationIndex';
import { murmurHash3x86128 } from '../../../execution/utils/hashedKeyTable';

describe('EntityLocationIndex', () => {
  test('keeps both locations when two keys probe from the same slot', () => {
    const homeSlot = (key: string) => {
      const out = new Uint32Array(4);
      murmurHash3x86128(key, out);
      return out[1] & 3;
    };
    const first = 'key-0';
    let second = 1;
    while (homeSlot(`key-${second}`) !== homeSlot(first)) second++;

    const index = new EntityLocationIndex(4);
    index.set(first, 'a.json', 1);
    index.set(`key-${second}`, 'b.json', 2);

    expect(index.get(first)).toEqual({ graphDataPath: 'a.json', index: 1 });
    expect(index.get(`key-${second}`)).toEqual({
      graphDataPath: 'b.json',
      index: 2,
    });
  });

  test('keeps every location while the table grows and stores each path once', () => {
    const index = new EntityLocationIndex(2);
    const keys = Array.from({ length: 50_000 }, (_, i) => `key-${i}`);
    keys.forEach((key, i) =>
      index.set(key, `file-${Math.floor(i / 500)}.json`, i % 500),
    );

    keys.forEach((key, i) =>
      expect(index.get(key)).toEqual({
        graphDataPath: `file-${Math.floor(i / 500)}.json`,
        index: i % 500,
      }),
    );
    expect(index.get('unknown')).toBeUndefined();
    expect((index as any).graphDataPaths).toHaveLength(100);
  });

  test('overwrites the location of a key set twice', () => {
    const index = new EntityLocationIndex();
    index.set('key', 'a.json', 1);
    index.set('key', 'b.json', 2);

    expect(index.get('key')).toEqual({ graphDataPath: 'b.json', index: 2 });
  });
});
