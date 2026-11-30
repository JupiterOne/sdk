import {
  MappedRelationship,
  Relationship,
  RelationshipDirection,
} from '@jupiterone/integration-sdk-core';

import { createIntegrationLogger } from '../../logger';
import {
  DEFAULT_SUPER_NODE_RELATIONSHIP_THRESHOLD,
  getSuperNodeRelationshipThreshold,
  SuperNodeDetector,
} from '../superNodeDetector';

function createLogger() {
  return createIntegrationLogger({ name: 'test' });
}

function explicitRelationship(
  fromKey: string,
  toKey: string,
  index: number,
): Relationship {
  return {
    _key: `${fromKey}|has|${toKey}|${index}`,
    _type: 'thing_has_other',
    _class: 'HAS',
    _fromEntityKey: fromKey,
    _toEntityKey: toKey,
  };
}

function mappedRelationship(
  sourceEntityKey: string,
  index: number,
): MappedRelationship {
  return {
    _key: `${sourceEntityKey}|mapped|${index}`,
    _type: 'thing_is_other',
    _class: 'IS',
    _mapping: {
      relationshipDirection: RelationshipDirection.FORWARD,
      sourceEntityKey,
      targetFilterKeys: [['_key']],
      targetEntity: { _key: `target:${index}` },
    },
  };
}

describe('SuperNodeDetector', () => {
  test('does not log when no entity key crosses the threshold', () => {
    const logger = createLogger();
    const errorSpy = jest.spyOn(logger, 'error');
    const detector = new SuperNodeDetector({ threshold: 50 });

    // Every endpoint is unique, so no single entity accumulates enough edges.
    const relationships = Array.from({ length: 100 }, (_, i) =>
      explicitRelationship(`from:${i}`, `to:${i}`, i),
    );

    detector.countRelationships(relationships, logger);

    expect(errorSpy).not.toHaveBeenCalled();
  });

  test('logs once for a super node on the "to" side', () => {
    const logger = createLogger();
    const errorSpy = jest.spyOn(logger, 'error');
    const detector = new SuperNodeDetector({ threshold: 50 });

    const relationships = Array.from({ length: 200 }, (_, i) =>
      explicitRelationship(`from:${i}`, 'to:super', i),
    );

    detector.countRelationships(relationships, logger);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const [payload, message] = errorSpy.mock.calls[0];
    expect(payload).toMatchObject({
      superNodeEntityKey: 'to:super',
      edgeCount: 50,
      threshold: 50,
      sampleRelationshipType: 'thing_has_other',
      isMappedRelationship: false,
    });
    expect(message).toContain('Super node detected');
  });

  test('logs for a super node on the "from" side', () => {
    const logger = createLogger();
    const errorSpy = jest.spyOn(logger, 'error');
    const detector = new SuperNodeDetector({ threshold: 50 });

    const relationships = Array.from({ length: 60 }, (_, i) =>
      explicitRelationship('from:super', `to:${i}`, i),
    );

    detector.countRelationships(relationships, logger);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0][0]).toMatchObject({
      superNodeEntityKey: 'from:super',
    });
  });

  test('accumulates counts across multiple countRelationships calls', () => {
    const logger = createLogger();
    const errorSpy = jest.spyOn(logger, 'error');
    const detector = new SuperNodeDetector({ threshold: 50 });

    for (let batch = 0; batch < 5; batch++) {
      const relationships = Array.from({ length: 10 }, (_, i) =>
        explicitRelationship(`from:${batch}:${i}`, 'to:super', batch * 10 + i),
      );
      detector.countRelationships(relationships, logger);
    }

    // 5 batches * 10 = 50 edges to 'to:super' => crosses threshold exactly once.
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  test('logs only once even when far more edges follow', () => {
    const logger = createLogger();
    const errorSpy = jest.spyOn(logger, 'error');
    const detector = new SuperNodeDetector({ threshold: 10 });

    const relationships = Array.from({ length: 1000 }, (_, i) =>
      explicitRelationship(`from:${i}`, 'to:super', i),
    );

    detector.countRelationships(relationships, logger);

    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  test('counts the source entity key of mapped relationships', () => {
    const logger = createLogger();
    const errorSpy = jest.spyOn(logger, 'error');
    const detector = new SuperNodeDetector({ threshold: 25 });

    const relationships = Array.from({ length: 30 }, (_, i) =>
      mappedRelationship('source:super', i),
    );

    detector.countRelationships(relationships, logger);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0][0]).toMatchObject({
      superNodeEntityKey: 'source:super',
      isMappedRelationship: true,
    });
  });

  test('never throws out of countRelationships and disables itself on failure', () => {
    const logger = createLogger();
    const errorSpy = jest.spyOn(logger, 'error');
    const warnSpy = jest.spyOn(logger, 'warn');
    const detector = new SuperNodeDetector({ threshold: 1 });

    // A `null` element throws when we probe `_mapping`, exercising the
    // defensive catch. This must not propagate to the caller (the upload).
    const relationships = [
      null as unknown as Relationship,
      explicitRelationship('from', 'to', 0),
    ];

    expect(() =>
      detector.countRelationships(relationships, logger),
    ).not.toThrow();
    expect(warnSpy).toHaveBeenCalledTimes(1);

    // After a failure the detector is disabled and does no further work.
    detector.countRelationships(
      [explicitRelationship('from', 'to:super', 1)],
      logger,
    );
    expect(errorSpy).not.toHaveBeenCalled();
  });

  test('ignores relationships with missing endpoint keys', () => {
    const logger = createLogger();
    const errorSpy = jest.spyOn(logger, 'error');
    const detector = new SuperNodeDetector({ threshold: 2 });

    const relationships: Relationship[] = Array.from(
      { length: 10 },
      (_, i) => ({
        _key: `rel:${i}`,
        _type: 'thing_has_other',
        _class: 'HAS',
        _fromEntityKey: '',
        _toEntityKey: undefined as unknown as string,
      }),
    );

    detector.countRelationships(relationships, logger);

    expect(errorSpy).not.toHaveBeenCalled();
  });
});

describe('getSuperNodeRelationshipThreshold', () => {
  const originalEnv = process.env.SUPER_NODE_RELATIONSHIP_THRESHOLD;

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.SUPER_NODE_RELATIONSHIP_THRESHOLD;
    } else {
      process.env.SUPER_NODE_RELATIONSHIP_THRESHOLD = originalEnv;
    }
  });

  test('defaults to 50,000', () => {
    delete process.env.SUPER_NODE_RELATIONSHIP_THRESHOLD;
    expect(getSuperNodeRelationshipThreshold()).toBe(
      DEFAULT_SUPER_NODE_RELATIONSHIP_THRESHOLD,
    );
    expect(DEFAULT_SUPER_NODE_RELATIONSHIP_THRESHOLD).toBe(50_000);
  });

  test('honors a valid environment override', () => {
    process.env.SUPER_NODE_RELATIONSHIP_THRESHOLD = '1000';
    expect(getSuperNodeRelationshipThreshold()).toBe(1000);
  });

  test('falls back to the default for an invalid override', () => {
    process.env.SUPER_NODE_RELATIONSHIP_THRESHOLD = 'not-a-number';
    expect(getSuperNodeRelationshipThreshold()).toBe(
      DEFAULT_SUPER_NODE_RELATIONSHIP_THRESHOLD,
    );
  });
});
