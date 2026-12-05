const { defineConfig } = require('cypress');

module.exports = defineConfig({
  e2e: {
    baseUrl: 'http://localhost:4173',
    specPattern: 'frontend-tests/e2e/**/*.cy.js',
    supportFile: 'frontend-tests/support/e2e.js',
    fixturesFolder: false,
    screenshotsFolder: 'frontend-tests/screenshots',
    videosFolder: 'frontend-tests/videos',
    video: false,
    viewportWidth: 1440,
    viewportHeight: 900,
    defaultCommandTimeout: 10000,
  },
});
