/**
 * jest.config.js — Test configuration for Zip Arcade
 */
module.exports = {
  projects: [
    {
      displayName: 'electron',
      testEnvironment: 'node',
      testMatch: ['**/tests/electron/**/*.test.ts'],
      transform: {
        '^.+\\.tsx?$': ['ts-jest', {
          tsconfig: {
            module: 'CommonJS',
            target: 'ES2020',
            esModuleInterop: true,
            strict: false,
          }
        }]
      },
      moduleNameMapper: {
        '^electron$': '<rootDir>/tests/__mocks__/electron.ts',
      }
    }
  ],
  collectCoverageFrom: [
    'electron/**/*.ts',
    '!electron/main.ts',
    '!electron/preload.ts',
  ]
}
