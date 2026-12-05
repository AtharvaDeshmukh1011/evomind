describe('front page', () => {
  beforeEach(() => cy.visit('/'));

  it('shows the repository form and the four saved examples', () => {
    cy.get('#introRepo').should('be.visible');
    cy.get('#analyzeStamp').should('be.visible').and('have.text', 'ANALYZE');
    cy.get('[data-example]').should('have.length', 4);
    cy.get('#staticNote').should('be.visible');
    cy.get('#results').should('not.be.visible');
  });

  it('fills the input when an example is clicked', () => {
    cy.contains('[data-example]', 'psf/requests').click();
    cy.get('#introRepo').should('have.value', 'https://github.com/psf/requests');
  });

  it('explains that the demo only has saved repositories', () => {
    cy.get('#introRepo').type('https://github.com/numpy/numpy');
    cy.get('#analyzeStamp').click();
    cy.get('#introError', { timeout: 15000 }).should('be.visible').and('contain', 'saved analyses only');
    cy.get('#results').should('not.be.visible');
  });

  it('does nothing when the input is empty', () => {
    cy.get('#analyzeStamp').click();
    cy.get('#introRepo').should('be.focused');
    cy.get('#introError').should('not.be.visible');
  });

  it('switches between light and dark theme', () => {
    cy.document().then(doc => {
      const start = doc.documentElement.getAttribute('data-theme') || 'light';
      const next = start === 'dark' ? 'light' : 'dark';
      cy.get('#frontTheme').click();
      cy.get('html').should('have.attr', 'data-theme', next);
      cy.window().then(win => expect(win.localStorage.getItem('evomind-theme')).to.equal(next));
      cy.get('#frontTheme').click();
      cy.get('html').should('have.attr', 'data-theme', start);
    });
  });
});
