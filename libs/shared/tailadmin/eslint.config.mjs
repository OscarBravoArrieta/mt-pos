import nx from '@nx/eslint-plugin';
import baseConfig from '../../../eslint.config.mjs';

export default [
  ...nx.configs['flat/angular'],
  ...nx.configs['flat/angular-template'],
  ...baseConfig,
  {
    files: ['**/*.ts'],
    rules: {
      '@angular-eslint/directive-selector': [
        'error',
        {
          // TailAdmin usa atributos en kebab-case: button[ta-button], input[ta-input].
          type: 'attribute',
          prefix: 'ta',
          style: 'kebab-case',
        },
      ],
      '@angular-eslint/component-selector': [
        'error',
        {
          // Algunos componentes de TailAdmin se aplican como atributo (button[ta-button]).
          type: ['element', 'attribute'],
          prefix: 'ta',
          style: 'kebab-case',
        },
      ],
    },
  },
  {
    files: ['**/*.html'],
    // Override or add rules here
    rules: {},
  },
];
