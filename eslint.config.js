// ESLint flat config — SecureAssess (backend Node/TS, frontend React/TS, agent JS, e2e)
// Legacy `any`/unused noise is warn-level so real bugs stand out as errors;
// tighten to error per-folder as the counts come down (see docs/CODE-HEALTH.md).
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      'frontend/dist/**',
      'test-results/**',
      'playwright-report/**',
      'coverage/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['backend/**/*.ts', 'shared/**/*.ts', 'e2e/**/*.ts', 'playwright.config.ts'],
    languageOptions: { globals: { ...globals.node } },
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      'no-console': 'off', // server/agent logging is intentional
      // Lazy require() in health/setup avoids circular imports; keep visible.
      '@typescript-eslint/no-require-imports': 'warn',
      // Idempotent migration rollbacks intentionally swallow "already gone".
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  {
    files: ['frontend/src/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: ['website/**/*.js'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ['agent/**/*.js', 'scripts/**/*.mjs', 'installer/**/*.mjs', 'website/**/*.mjs'],
    languageOptions: {
      globals: { ...globals.node },
      sourceType: 'module',
    },
    rules: {
      'no-console': 'off',
      // Agent is plain CommonJS by design (zero deps, old-Node friendly).
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
    },
  },
);
