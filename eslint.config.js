const tseslint = require('typescript-eslint');

/**
 * What this service must never have, enforced where it can be. The rest -
 * which db.ts exports may be used where - is tests/architecture.
 */
const FORBIDDEN_IN_SRC = [
  {
    name: 'pg',
    message: 'Only src/database/ may reach the driver. Everything else goes through withTenant() or asSystem() (research R-203).',
  },
  { name: 'typeorm', message: 'No ORM (research R-202).' },
  { name: '@prisma/client', message: 'No ORM (research R-202).' },
  { name: 'drizzle-orm', message: 'No ORM (research R-202).' },
  { name: 'ioredis', message: 'No cache.' },
  { name: 'redis', message: 'No cache.' },
  { name: 'bullmq', message: 'No job library.' },
  { name: 'pg-boss', message: 'No job library.' },
];

module.exports = tseslint.config(
  { ignores: ['node_modules/', 'dist/', 'build/', 'coverage/', '*.min.js'] },
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { paths: FORBIDDEN_IN_SRC }] },
  },
  {
    // The single permitted exception, declared last so it wins.
    files: ['src/database/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { paths: FORBIDDEN_IN_SRC.filter((p) => p.name !== 'pg') }],
    },
  },
  { files: ['tests/**/*.ts'], rules: { '@typescript-eslint/no-unused-vars': 'off' } },
  {
    files: ['*.js', 'tests/sequencer.js'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
);
