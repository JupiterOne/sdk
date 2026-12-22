import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { removeStorageDirectory } from '../fileSystem';

// Uses the real filesystem: the point is that the storage directory itself is
// never removed, because in a Kubernetes job pod it is a volume mount point and
// `rmdir` on it fails with EBUSY.

let tmpRoot: string;
let storageDir: string;
const originalStorageEnv = process.env.JUPITERONE_INTEGRATION_STORAGE_DIRECTORY;

beforeEach(async () => {
  tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'j1-storage-'));
  storageDir = path.join(tmpRoot, '.j1-integration');
  process.env.JUPITERONE_INTEGRATION_STORAGE_DIRECTORY = storageDir;
});

afterEach(async () => {
  if (originalStorageEnv === undefined) {
    delete process.env.JUPITERONE_INTEGRATION_STORAGE_DIRECTORY;
  } else {
    process.env.JUPITERONE_INTEGRATION_STORAGE_DIRECTORY = originalStorageEnv;
  }
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

// Symlinks need admin rights or Developer Mode on Windows.
const canSymlink = process.platform !== 'win32';
// chmod doesn't restrict root, and doesn't make a directory read-only on
// Windows, so that test would pass without proving anything there.
const canMakeParentReadOnly =
  process.platform !== 'win32' && process.getuid?.() !== 0;

test('empties the storage directory but keeps the directory itself', async () => {
  await fs.mkdir(path.join(storageDir, 'graph', 'step-a'), { recursive: true });
  await fs.writeFile(path.join(storageDir, 'graph', 'step-a', 'e.json'), '{}');
  await fs.writeFile(path.join(storageDir, '.hidden'), '{}');
  await fs.mkdir(path.join(storageDir, 'key-tracker.db'));
  const { ino } = await fs.stat(storageDir);

  await removeStorageDirectory();

  const after = await fs.stat(storageDir);
  expect(after.isDirectory()).toBe(true);
  expect(after.ino).toBe(ino);
  expect(await fs.readdir(storageDir)).toEqual([]);
});

(canMakeParentReadOnly ? test : test.skip)(
  'works when the parent directory is read-only',
  async () => {
    // Mirrors a pod with readOnlyRootFilesystem: the workdir is read-only and
    // only the storage directory (a mounted volume) is writable.
    await fs.mkdir(path.join(storageDir, 'graph'), { recursive: true });
    await fs.writeFile(path.join(storageDir, 'graph', 'e.json'), '{}');
    await fs.chmod(tmpRoot, 0o555);

    try {
      await removeStorageDirectory();
    } finally {
      await fs.chmod(tmpRoot, 0o755);
    }

    expect(await fs.readdir(storageDir)).toEqual([]);
  },
);

(canSymlink ? test : test.skip)(
  'does not follow symlinks out of the storage directory',
  async () => {
    const outside = path.join(tmpRoot, 'outside');
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, 'keep.txt'), 'x');
    await fs.mkdir(storageDir);
    await fs.symlink(outside, path.join(storageDir, 'link'));

    await removeStorageDirectory();

    expect(await fs.readdir(storageDir)).toEqual([]);
    expect(await fs.readdir(outside)).toEqual(['keep.txt']);
  },
);

(canSymlink ? test : test.skip)(
  'empties a storage directory that is a symlink to a directory',
  async () => {
    const volume = path.join(tmpRoot, 'volume');
    await fs.mkdir(path.join(volume, 'graph'), { recursive: true });
    await fs.writeFile(path.join(volume, 'graph', 'e.json'), '{}');
    await fs.symlink(volume, storageDir);

    await removeStorageDirectory();

    expect((await fs.lstat(storageDir)).isSymbolicLink()).toBe(true);
    expect(await fs.readdir(volume)).toEqual([]);
  },
);

test('does nothing when the storage directory does not exist', async () => {
  await expect(removeStorageDirectory()).resolves.toBeUndefined();
  await expect(fs.stat(storageDir)).rejects.toMatchObject({ code: 'ENOENT' });
});
