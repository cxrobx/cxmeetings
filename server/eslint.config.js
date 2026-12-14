import globals from 'globals';

export default [
  {
    files: ['web/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: { ...globals.browser, marked: 'readonly', DOMPurify: 'readonly', hljs: 'readonly' },
    },
    rules: {
      'no-redeclare': 'error',
      'no-undef': 'error',
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
    },
  },
];
