// @ts-check
import eslint from '@eslint/js';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';
import tseslint from 'typescript-eslint';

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
);
