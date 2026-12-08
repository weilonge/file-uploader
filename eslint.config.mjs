import tseslint from 'typescript-eslint';
import stylistic from '@stylistic/eslint-plugin';

export default [
  {
    files: ['**/*.ts', '**/*.tsx'],

    languageOptions: {
      parser: tseslint.parser,
    },

    plugins: {
      '@stylistic': stylistic,
    },

    rules: {
      curly: ['error', 'all'],

      '@stylistic/padding-line-between-statements': [
        'error',
        {
          blankLine: 'always',
          prev: '*',
          next: ['if', 'function', 'for', 'while', 'switch', 'try', 'return'],
        },
        {
          blankLine: 'always',
          prev: ['if', 'function', 'for', 'while', 'switch', 'try'],
          next: '*',
        },
        {
          blankLine: 'always',
          prev: 'multiline-expression',
          next: 'multiline-expression',
        },
      ],
    },
  },
];
