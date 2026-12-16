import { IntegrationStep } from '@jupiterone/integration-sdk-core';

import { createIntegrationLogger } from '../../logger';
import { FileSystemGraphObjectStore } from '../../storage';
import {
  buildStepDependencyGraph,
  executeStepDependencyGraph,
} from '../dependencyGraph';
import { InMemoryDuplicateKeyTracker } from '../duplicateKeyTracker';
import { LOCAL_INTEGRATION_INSTANCE } from '../instance';
import { MemoryDataStore } from '../jobState';
import { getDefaultStepStartStates } from '../step';

jest.mock('fs');
// jest.setup.ts replaces bunyan's streams, which hides what LOG_LEVEL does.
jest.unmock('bunyan');

const originalLevel = process.env.LOG_LEVEL;

afterEach(() => {
  jest.restoreAllMocks();
  if (originalLevel === undefined) {
    delete process.env.LOG_LEVEL;
  } else {
    process.env.LOG_LEVEL = originalLevel;
  }
});

test('should log step summaries, and no other info logs, when LOG_LEVEL is error', async () => {
  const lines: string[] = [];
  jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    lines.push(String(chunk));
    return true;
  });
  process.env.LOG_LEVEL = 'error';

  const base = { entities: [], relationships: [] };
  const steps: IntegrationStep[] = [
    {
      ...base,
      id: 'a',
      name: 'a',
      executionHandler: ({ logger }) => {
        logger.info('from the step');
      },
    },
    {
      ...base,
      id: 'b',
      name: 'b',
      executionHandler: () => {
        throw new Error('boom');
      },
    },
  ];

  await executeStepDependencyGraph({
    executionContext: {
      logger: createIntegrationLogger({ name: 'quiet' }),
      instance: LOCAL_INTEGRATION_INSTANCE,
      executionConfig: {},
      executionHistory: { current: { startedOn: Date.now() } },
    },
    inputGraph: buildStepDependencyGraph(steps),
    stepStartStates: getDefaultStepStartStates(steps),
    duplicateKeyTracker: new InMemoryDuplicateKeyTracker(),
    graphObjectStore: new FileSystemGraphObjectStore(),
    dataStore: new MemoryDataStore(),
  });

  const infoMessages = lines
    .map((line) => JSON.parse(line))
    .filter(({ level }) => level === 30)
    .map(({ msg, stepId }) => `${stepId}: ${msg}`);
  expect(infoMessages.sort()).toEqual([
    'a: Step summary',
    'b: Failed step summary',
  ]);
});
