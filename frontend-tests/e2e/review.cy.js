describe('AI review on the online demo', () => {
  beforeEach(() => {
    cy.openSample();
    cy.get('.nav-item[data-view="review"]').click();
  });

  it('shows the saved review with its tested fix and no key form', () => {
    cy.get('#reviewForm').should('not.be.visible');
    cy.get('#prReviewSection').should('not.be.visible');
    cy.get('#reviewStatus').should('contain', 'saved example review');
    cy.get('#navReviewCount').should('have.text', '1');
    cy.get('#reviewResults .finding').should('have.length', 1).first().within(() => {
      cy.get('.loc').should('contain', 'src/click/_compat.py:470');
      cy.get('.code .ln.hit').should('contain', 'os.replace');
      cy.get('.fix-area').should('contain', 'Fix verified');
      cy.get('.fix-area .ln.add').should('have.length.greaterThan', 0);
      cy.get('[data-fix]').should('not.exist');
    });
  });
});
