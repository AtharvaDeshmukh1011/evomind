Cypress.Commands.add('openSample', () => {
  cy.visit('/?sample');
  cy.get('#results').should('be.visible');
  cy.get('#riskTableBody tr').should('have.length', 30);
});
