// @ts-check
import eslint from '@eslint/js';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import fs from 'node:fs';
import path from 'node:path';

// Architecture guardrail (job 001). Existing violations are exempted per-file via
// scripts/arch/allowlist.json -> eslint["api-gateway"][<group>] (ratchet: only shrinks).
let archAllow = {};
try {
  archAllow = JSON.parse(
    fs.readFileSync(
      path.join(import.meta.dirname, '..', 'scripts', 'arch', 'allowlist.json'),
      'utf8',
    ),
  ).eslint?.['api-gateway'] ?? {};
} catch {
  /* allowlist optional */
}
const archIgnores = (group) => archAllow[group] ?? [];
const HTTP_EXCEPTIONS = [
  'NotFoundException',
  'ForbiddenException',
  'BadRequestException',
  'ConflictException',
  'UnauthorizedException',
  'HttpException',
];

export default tseslint.config(
  {
    ignores: ['eslint.config.mjs'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  eslintPluginPrettierRecommended,
  {
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.jest,
      },
      sourceType: 'commonjs',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-floating-promises': 'warn',
      '@typescript-eslint/no-unsafe-argument': 'warn',
      '@typescript-eslint/no-unsafe-assignment': 'warn',
      '@typescript-eslint/no-unsafe-call': 'warn',
      '@typescript-eslint/no-unsafe-member-access': 'warn',
      '@typescript-eslint/no-unsafe-return': 'warn',
      '@typescript-eslint/no-unnecessary-type-assertion': 'warn',
      '@typescript-eslint/unbound-method': 'warn',
      '@typescript-eslint/require-await': 'warn',
      '@typescript-eslint/no-misused-promises': 'warn',
      '@typescript-eslint/no-unused-vars': 'warn',
      "prettier/prettier": ["error", { endOfLine: "auto" }],
    },
  },
  {
    // Read-side session services must not reintroduce InterviewService ↔ Realtime cycles.
    files: [
      '**/stt-hotwords.service.ts',
      '**/session-query.service.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: './session-realtime.notifier',
              message:
                'Read-side services must not import SESSION_REALTIME_NOTIFIER',
            },
            {
              name: './interview.service',
              message: 'Read-side services must not import InterviewService',
            },
            {
              name: '../realtime/realtime.gateway',
              message: 'Read-side services must not import RealtimeGateway',
            },
            {
              name: '../realtime',
              message: 'Read-side services must not import realtime barrel',
            },
          ],
          patterns: [
            {
              group: ['**/session-realtime.notifier*', '**/realtime.gateway*', '**/interview.service*'],
              message:
                'Read-side services must not depend on realtime notifier, RealtimeGateway, or InterviewService',
            },
          ],
        },
      ],
    },
  },
  // ---- Architecture guardrails (job 001): controller -> use-case/service -> repository ----
  {
    // Controllers are transport only: no direct database access.
    files: ['src/**/*.controller.ts'],
    ignores: ['**/*.spec.ts', ...archIgnores('controller-no-database')],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/database', '**/database/**', 'pg', 'pg/**'],
              message: 'Controllers must not import database/** or pg; go through a service/use-case.',
            },
          ],
        },
      ],
    },
  },
  {
    // Services / use-cases hold business logic, never raw pg / DatabaseService (SQL lives in repositories).
    files: ['src/**/*.service.ts', 'src/**/application/**/*.ts', 'src/**/*.use-case.ts'],
    ignores: ['**/*.spec.ts', 'src/database/**', ...archIgnores('service-no-raw-db')],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          paths: [{ name: 'pg', message: 'Services/use-cases must not use pg directly; use a repository.' }],
          patterns: [
            {
              group: ['pg/**'],
              message: 'Services/use-cases must not use pg directly; use a repository.',
            },
            {
              group: ['**/database', '**/database/**', '**/database.service'],
              importNames: ['DatabaseService'],
              message: 'Services/use-cases must not inject DatabaseService; add a repository method.',
            },
          ],
        },
      ],
    },
  },
  {
    // Repositories: SQL only. No HTTP exceptions, no dependency on services.
    files: ['src/database/repositories/**/*.ts', 'src/**/*.repository.ts'],
    ignores: ['**/*.spec.ts', ...archIgnores('repository-purity')],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@nestjs/common',
              importNames: HTTP_EXCEPTIONS,
              message: 'Repositories must not throw HTTP exceptions; return null/boolean and let the service decide.',
            },
          ],
          patterns: [
            {
              regex: '^\.\.?/(?:.*/)?(?!database\.service)[^/]*\.service(?:\.js)?$',
              message: 'Repositories must not import services.',
            },
          ],
        },
      ],
    },
  },
  {
    // Domain is pure: only relative imports inside the domain (and node: builtins).
    files: ['src/**/domain/**/*.ts'],
    ignores: ['**/*.spec.ts', ...archIgnores('domain-pure')],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?!\.{1,2}/|node:|crypto$|util$|path$|events$|assert$).+',
              message: 'Domain code must not import frameworks/infrastructure packages.',
            },
            {
              regex: '/(database|infrastructure|application)(/|$)|\.service(\.js)?$',
              message: 'Domain code must not import infrastructure/application/services.',
            },
          ],
        },
      ],
    },
  },
);
