import {
  Entity,
  Relationship,
  GraphObjectIteratee,
  IntegrationError,
} from '@jupiterone/integration-sdk-core';
import { readTextFromPath, WalkDirectoryIterateeInput } from '../../fileSystem';
import { FlushedEntityData } from '../types';

import { buildIndexDirectoryPath } from './path';
import { iterateParsedGraphFiles } from '../..';
import pMap from 'p-map';

interface BaseIterateCollectionIndexParams<GraphObject> {
  type: string;
  iteratee: GraphObjectIteratee<GraphObject>;
  options?: BaseIterateCollectionIndexOptionsParams;
}

interface IterateCollectionIndexParams<GraphObject>
  extends BaseIterateCollectionIndexParams<GraphObject> {
  collectionType: 'entities' | 'relationships';
}

interface BaseIterateCollectionIndexOptionsParams {
  concurrency?: number;
}

/**
 * Iterates through graph files.
 * If concurrency is specified, it'll process the graph objects concurrently.
 * @param type
 * @param collectionType
 * @param concurrency
 * @param iteratee
 */
async function iterateCollectionTypeIndex<T extends Entity | Relationship>({
  type,
  collectionType,
  options,
  iteratee,
}: IterateCollectionIndexParams<T>) {
  const path = buildIndexDirectoryPath({
    collectionType,
    type,
  });

  await iterateParsedGraphFiles(async (data) => {
    await pMap(
      (data[collectionType] as T[]) || [],
      (graphObj) => iteratee(graphObj),
      { concurrency: options?.concurrency ?? 1 },
    );
  }, path);
}

export async function iterateEntityTypeIndex<T extends Entity = Entity>({
  type,
  iteratee,
  options,
}: BaseIterateCollectionIndexParams<T>) {
  await iterateCollectionTypeIndex({
    type,
    iteratee,
    options,
    collectionType: 'entities',
  });
}

export async function iterateRelationshipTypeIndex<
  T extends Relationship = Relationship,
>({ type, iteratee, options }: BaseIterateCollectionIndexParams<T>) {
  await iterateCollectionTypeIndex({
    type,
    iteratee,
    options,
    collectionType: 'relationships',
  });
}

export async function readGraphObjectFile<T>({
  filePath,
}: WalkDirectoryIterateeInput): Promise<T> {
  return (await readParsedGraphObjectFile<T>(filePath)).data;
}

async function readParsedGraphObjectFile<T>(filePath: string) {
  try {
    const text = await readTextFromPath(filePath);
    return { data: JSON.parse(text) as T, bytes: text.length };
  } catch (err) {
    throw new IntegrationError({
      code: 'INVALID_FILE_DATA',
      message: `Failed to read integration file at '${filePath}'`,
      cause: err,
    });
  }
}

type CachedEntityFile = { entities: Promise<Entity[]>; bytes?: number };

/**
 * LRU of parsed entity files for `findEntity`, capped by decoded file length; files are written once under unique names, so entries never go stale.
 */
class EntityFileCache {
  maxBytes = 8 * 1024 * 1024;
  private bytes = 0;
  private readonly files = new Map<string, CachedEntityFile>();

  read(filePath: string): Promise<Entity[]> {
    const hit = this.files.get(filePath);
    if (hit) {
      this.files.delete(filePath);
      this.files.set(filePath, hit);
      return hit.entities;
    }
    const entry: CachedEntityFile = {
      entities: readParsedGraphObjectFile<FlushedEntityData>(filePath).then(
        ({ data, bytes }) => {
          if (this.files.get(filePath) !== entry) return data.entities;
          if (bytes > this.maxBytes) {
            this.files.delete(filePath);
          } else {
            entry.bytes = bytes;
            this.bytes += bytes;
            this.evict();
          }
          return data.entities;
        },
        (err) => {
          if (this.files.get(filePath) === entry) this.files.delete(filePath);
          throw err;
        },
      ),
    };
    this.files.set(filePath, entry);
    return entry.entities;
  }

  clear() {
    this.files.clear();
    this.bytes = 0;
  }

  private evict() {
    for (const [filePath, { bytes }] of this.files) {
      if (this.bytes <= this.maxBytes) return;
      if (bytes === undefined) continue;
      this.files.delete(filePath);
      this.bytes -= bytes;
    }
  }
}

export const entityFileCache = new EntityFileCache();
