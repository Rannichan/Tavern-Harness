import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['android/**', 'build/**', 'dist/**', 'node_modules/**', 'release/**', 'tmp/**'],
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      globals: globals.browser,
    },
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'no-constant-condition': ['error', { checkLoops: false }],
      'no-debugger': 'error',
    },
  },
  {
    files: ['vite.config.ts'],
    languageOptions: {
      parser: tseslint.parser,
      globals: globals.node,
    },
    rules: {
      'no-constant-condition': ['error', { checkLoops: false }],
      'no-debugger': 'error',
    },
  },
  {
    files: ['server/**/*.{js,mjs}', 'electron/**/*.{js,cjs,mjs}', 'scripts/**/*.{js,mjs}', 'bin/**/*.{js,mjs}', '*.mjs'],
    languageOptions: {
      globals: globals.node,
    },
    rules: {
      'no-constant-condition': ['error', { checkLoops: false }],
      'no-debugger': 'error',
    },
  },
);
