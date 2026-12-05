describe('analysing a saved repository', () => {
  it('replays the scan for pallets/click and shows the results', () => {
    cy.visit('/');
    cy.contains('[data-example]', 'pallets/click').click();
    cy.get('#analyzeStamp').click();
    cy.contains('Mining commit history', { timeout: 10000 }).should('exist');
    cy.get('#results', { timeout: 40000 }).should('be.visible');
    cy.get('#pageTitle').should('have.text', 'pallets/click');
    cy.get('#riskTableBody tr').should('have.length', 30);
    cy.get('#statTopRisk').should('have.text', '0.60');
  });

  it('loads a different saved repository', () => {
    cy.visit('/');
    cy.contains('[data-example]', 'pallets/flask').click();
    cy.get('#analyzeStamp').click();
    cy.get('#results', { timeout: 40000 }).should('be.visible');
    cy.get('#pageTitle').should('have.text', 'pallets/flask');
    cy.get('#riskTableBody tr').should('have.length.greaterThan', 0);
  });
});
