import {
  MappedRelationship,
  Relationship,
} from '@jupiterone/integration-sdk-core';

import { IntegrationLogger } from '../logger';

/**
 * A "super node" is an entity that is connected to an unusually large number of
 * relationships (edges). They are expensive for the JupiterOne graph to ingest
 * and query, and are almost always a sign of a modeling problem in the
 * integration (e.g. relating every resource to a single account/project entity,
 * or fanning thousands of findings into a single shared entity).
 *
 * When the number of edges connected to a single entity key exceeds this
 * threshold, we emit an error log so the team owning the integration can find
 * and fix the offending relationship.
 */
export const DEFAULT_SUPER_NODE_RELATIONSHIP_THRESHOLD = 50_000;

/**
 * The maximum number of distinct entity keys we will track at once.
 *
 * Edge counts are kept in a single `Map`, which throws `RangeError` near V8's
 * ~16.7M entry ceiling. We stop tracking *new* keys before reaching that limit
 * so a pathologically large integration can never crash the upload through this
 * diagnostic. Existing keys continue to accumulate. This is a crash guard, not
 * a memory guarantee — memory remains proportional to the number of distinct
 * entity keys, comparable to the duplicate key tracker.
 */
const MAX_TRACKED_ENTITY_KEYS = 16_000_000;

function isMappedRelationship(
  relationship: Relationship,
): relationship is MappedRelationship {
  return !!(relationship as MappedRelationship)._mapping;
}

/**
 * Reads the super node threshold, allowing it to be overridden per-environment
 * via the `SUPER_NODE_RELATIONSHIP_THRESHOLD` environment variable.
 */
export function getSuperNodeRelationshipThreshold(): number {
  const fromEnv = process.env.SUPER_NODE_RELATIONSHIP_THRESHOLD;

  if (fromEnv !== undefined) {
    const parsed = Number(fromEnv);
    if (Number.isInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }

  return DEFAULT_SUPER_NODE_RELATIONSHIP_THRESHOLD;
}

export interface SuperNodeDetectorParams {
  threshold?: number;
}

/**
 * Detects super nodes while relationships are being uploaded to the persister.
 *
 * A single instance is shared across the entire synchronization job (both the
 * per-step streaming uploads and the end-of-run batch upload flow funnel
 * through `uploadGraphObjectData`), so edge counts accumulate globally across
 * every flushed batch instead of being reset per file/batch.
 *
 * Counting is bounded: once an entity key crosses the threshold it is reported
 * exactly once and moved to a small `Set`, so we stop tracking its exact count.
 */
export class SuperNodeDetector {
  private readonly edgeCountByEntityKey = new Map<string, number>();
  private readonly reportedSuperNodeKeys = new Set<string>();
  private readonly threshold: number;
  private trackingCapped = false;
  private disabled = false;

  constructor(params: SuperNodeDetectorParams = {}) {
    this.threshold = params.threshold ?? getSuperNodeRelationshipThreshold();
  }

  /**
   * Counts each endpoint of the provided relationships and logs an error the
   * first time an entity key exceeds the super node threshold.
   *
   * For explicit relationships both `_fromEntityKey` and `_toEntityKey` are
   * counted (a super node may be either the source or the target of its edges).
   * For mapped relationships only `_mapping.sourceEntityKey` is reliably known
   * — the target entity is resolved downstream by the mapper via target filter
   * keys, so it cannot be counted here.
   *
   * The `logger` is passed in per call so the emitted log carries the most
   * specific context available at the moment (e.g. the `stepId`/`uploadId` of
   * the upload that pushed the entity over the threshold).
   *
   * This is a best-effort diagnostic: any unexpected failure is swallowed so it
   * can never break the upload it is observing.
   */
  countRelationships(
    relationships: Relationship[],
    logger: IntegrationLogger,
  ): void {
    if (this.disabled) {
      return;
    }

    try {
      for (const relationship of relationships) {
        if (isMappedRelationship(relationship)) {
          this.countEndpoint(
            relationship._mapping?.sourceEntityKey,
            relationship,
            logger,
          );
        } else {
          this.countEndpoint(relationship._fromEntityKey, relationship, logger);
          this.countEndpoint(relationship._toEntityKey, relationship, logger);
        }
      }
    } catch (err) {
      // Never let super node detection break an upload. Disable further work
      // so we don't repeatedly log the same failure for every batch.
      this.disabled = true;
      logger.warn(
        { err },
        'Super node detection failed unexpectedly and has been disabled for the remainder of this job.',
      );
    }
  }

  private countEndpoint(
    entityKey: string | undefined,
    relationship: Relationship,
    logger: IntegrationLogger,
  ): void {
    if (!entityKey) {
      return;
    }

    // Already reported as a super node; stop counting to avoid duplicate logs
    // and unbounded memory growth for the hottest keys.
    if (this.reportedSuperNodeKeys.has(entityKey)) {
      return;
    }

    const currentCount = this.edgeCountByEntityKey.get(entityKey);

    if (currentCount === undefined) {
      // New key. Don't grow the map past the crash guard.
      if (this.edgeCountByEntityKey.size >= MAX_TRACKED_ENTITY_KEYS) {
        this.warnTrackingCapped(logger);
        return;
      }
      this.edgeCountByEntityKey.set(entityKey, 1);
      return;
    }

    const edgeCount = currentCount + 1;

    if (edgeCount >= this.threshold) {
      this.reportedSuperNodeKeys.add(entityKey);
      // Free the counter slot; further edges short-circuit on the reported set.
      this.edgeCountByEntityKey.delete(entityKey);
      this.logSuperNode(entityKey, edgeCount, relationship, logger);
    } else {
      this.edgeCountByEntityKey.set(entityKey, edgeCount);
    }
  }

  private warnTrackingCapped(logger: IntegrationLogger): void {
    if (this.trackingCapped) {
      return;
    }
    this.trackingCapped = true;
    logger.warn(
      { maxTrackedEntityKeys: MAX_TRACKED_ENTITY_KEYS },
      'Super node detection reached its tracking capacity; some entities will ' +
        'no longer be evaluated for this job. Super node detection may be incomplete.',
    );
  }

  private logSuperNode(
    entityKey: string,
    edgeCount: number,
    relationship: Relationship,
    logger: IntegrationLogger,
  ): void {
    const mapped = isMappedRelationship(relationship);
    const otherEndpointKey = mapped
      ? relationship._mapping?.targetEntity?._key
      : relationship._fromEntityKey === entityKey
        ? relationship._toEntityKey
        : relationship._fromEntityKey;

    logger.error(
      {
        // The entity that is connected to too many edges.
        superNodeEntityKey: entityKey,
        // The number of edges counted for this entity once it crossed the
        // threshold. Counting stops here, so this is `>= threshold`, not the
        // final total.
        edgeCount,
        threshold: this.threshold,
        // A sample of one of the edges connected to the super node, to help
        // identify which step/relationship type is generating it.
        sampleRelationshipKey: relationship._key,
        sampleRelationshipType: relationship._type,
        sampleRelationshipOtherEndpointKey: otherEndpointKey,
        isMappedRelationship: mapped,
      },
      'Super node detected while uploading relationships to the persister. ' +
        `An entity is connected to ${this.threshold} or more relationships (edges), ` +
        'which is expensive to ingest and query and usually indicates a graph ' +
        'modeling problem in the integration. The integration context, account, ' +
        'and instance are included in this log entry.',
    );
  }
}
