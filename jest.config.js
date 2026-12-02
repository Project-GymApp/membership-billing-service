/**
 * Plain CommonJS rather than jest.config.ts: a TypeScript config file would
 * pull in ts-node purely to read this file, which is a dependency for nothing.
 *
 * Two projects so that `pnpm test:unit` starts no container: only the `infra`
 * project has the global setup that brings up PostgreSQL and RabbitMQ, and
 * Jest runs a project's global setup only when one of its tests is selected.
 */
const base = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: '.',
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
  testEnvironment: 'node',
  setupFilesAfterEnv: ['<rootDir>/tests/setup.ts'],
};

/** @type {import('jest').Config} */
module.exports = {
  collectCoverageFrom: ['src/**/*.ts'],
  coverageDirectory: 'coverage',
  // The secrets suite must never be lost in the scroll. Reported first.
  testSequencer: '<rootDir>/tests/sequencer.js',
  projects: [
    { ...base, displayName: 'unit', testMatch: ['<rootDir>/tests/unit/**/*.spec.ts'] },
    {
      ...base,
      displayName: 'infra',
      testMatch: ['<rootDir>/tests/**/*.spec.ts'],
      testPathIgnorePatterns: ['/node_modules/', '<rootDir>/tests/unit/'],
      globalSetup: '<rootDir>/tests/global-setup.ts',
      globalTeardown: '<rootDir>/tests/global-teardown.ts',
    },
  ],
};
