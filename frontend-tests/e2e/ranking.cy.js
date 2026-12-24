beforeEach(() => cy.viewport(1440, 900));

const ready = () => {
  cy.openSample();
  cy.get('#rankStage .rk-row', { timeout: 15000 }).filter(':visible').should('have.length', 8);
};

describe('ranking in motion', () => {
  it('ends on the eight riskiest files in the same order as the list', () => {
    ready();
    cy.get('#rankStage .rk-row').filter(':visible').then(($rows) => {
      const sorted = [...$rows].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
      const shown = sorted.map((el) => el.querySelector('.rk-path').textContent);
      cy.get('#riskTableBody .path').then(($p) => {
        expect(shown).to.deep.equal([...$p].slice(0, 8).map((el) => el.textContent));
      });
    });
  });

  it('moves through time with the keyboard', () => {
    ready();
    cy.get('#titleAside [role="slider"]').as('time').should('have.attr', 'aria-valuenow', '100');
    cy.get('@time').focus().trigger('keydown', { key: 'Home' });
    cy.get('@time').should('have.attr', 'aria-valuenow', '0').and('have.attr', 'aria-valuetext');
    cy.get('@time').trigger('keydown', { key: 'End' });
    cy.get('@time').should('have.attr', 'aria-valuenow', '100');
  });

  it('opens a file, explains the score and goes back with Escape', () => {
    ready();
    cy.contains('#rankStage .rk-row', 'types.py').click();
    cy.get('#rankStage .rk-name').should('be.visible').and('contain', 'types.py');
    cy.get('#rankStage .rk-whys li').should('have.length', 3);
    cy.get('#rankStage .rk-big').should('contain', '0.60');
    cy.get('body').type('{esc}');
    cy.get('#rankStage .rk-name').should('not.be.visible');
    cy.get('#rankStage .rk-row').filter(':visible').should('have.length', 8);
  });

  it('hides the timeline on the other views', () => {
    ready();
    cy.get('.nav-item[data-view="model"]').click();
    cy.get('#titleAside [role="slider"]').should('not.be.visible');
  });

  ['light', 'dark'].forEach((theme) => {
    it(`fits a phone on every view, ${theme}`, () => {
      cy.viewport(375, 812);
      cy.visit('/?sample', { onBeforeLoad: (win) => win.localStorage.setItem('evomind-theme', theme) });
      cy.get('#results').should('be.visible');
      ['risk', 'architecture', 'model', 'pull-requests', 'review', 'quality'].forEach((view) => {
        cy.window().then((win) => { win.location.hash = view; });
        cy.get(`[data-view-panel="${view}"]`).should('be.visible');
        cy.wait(600);
        cy.document().its('documentElement').should((el) => { expect(el.scrollWidth).to.be.at.most(el.clientWidth); });
      });
    });
  });
});
