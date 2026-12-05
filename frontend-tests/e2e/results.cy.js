describe('results dashboard', () => {
  beforeEach(() => cy.openSample());

  it('shows the headline numbers of the saved analysis', () => {
    cy.get('#pageTitle').should('have.text', 'pallets/click');
    cy.get('#statTopRisk').should('have.text', '0.60');
    cy.get('#statTopRiskFile').should('contain', 'types.py');
    cy.get('#statBestScore').should('have.text', '0.813');
    cy.get('#statBestModel').should('contain', 'Random Forest');
  });

  it('lists the riskiest files first with a band and reasons', () => {
    cy.get('#riskTableBody tr').first().within(() => {
      cy.get('.path').should('have.text', 'src/click/types.py');
      cy.get('.band .pill').should('have.text', 'Serious');
      cy.get('.score .num').should('have.text', '0.602');
    });
    cy.get('#riskTableBody tr').first().find('.file').invoke('text').should('match', /functions|lines of code/i);
  });

  it('filters files by path', () => {
    cy.get('#riskSearch').type('termui');
    cy.get('#riskTableBody tr').should('have.length', 3);
    cy.get('#riskRowCount').should('have.text', '3 of 30 files');
    cy.get('#riskSearch').clear().type('no-such-file');
    cy.get('#riskTableBody').should('contain', 'No files match that filter.');
    cy.get('#riskSearch').clear();
    cy.get('#riskTableBody tr').should('have.length', 30);
  });

  it('sorts by file name and by risk', () => {
    cy.get('#riskTableHead th[data-sort="file_path"] .sort').click();
    cy.get('#riskTableHead th[data-sort="file_path"]').should('have.attr', 'aria-sort', 'ascending');
    cy.get('#riskTableBody .path').then($p => {
      const paths = [...$p].map(el => el.textContent);
      expect(paths).to.deep.equal([...paths].sort((a, b) => a.localeCompare(b)));
    });
    cy.get('#riskTableHead th[data-sort="risk_score"] .sort').click();
    cy.get('#riskTableBody .score .num').then($s => {
      const scores = [...$s].map(el => Number(el.textContent));
      expect(scores).to.deep.equal([...scores].sort((a, b) => b - a));
    });
  });

  it('switches between the four views from the sidebar', () => {
    cy.get('.nav-item[data-view="architecture"]').click();
    cy.location('hash').should('eq', '#architecture');
    cy.get('[data-view-panel="architecture"]').should('be.visible');
    cy.get('[data-view-panel="risk"]').should('not.be.visible');
    cy.get('#cyclesList .cycle-card').should('have.length', 2);

    cy.get('.nav-item[data-view="model"]').click();
    cy.get('[data-view-panel="model"]').should('be.visible');
    cy.get('#metricTable tbody tr').should('have.length', 2);
    cy.get('#featureImportance .bar-row').should('have.length', 8);

    cy.get('.nav-item[data-view="pull-requests"]').click();
    cy.get('[data-view-panel="pull-requests"]').should('be.visible');
    cy.get('.nav-item[data-view="pull-requests"]').should('have.attr', 'aria-current', 'page');

    cy.get('.nav-item[data-view="risk"]').click();
    cy.get('[data-view-panel="risk"]').should('be.visible');
  });

  it('opens and closes the Ask AI dialog', () => {
    cy.get('#riskTableBody .ai-btn').first().click();
    cy.get('#recModal').should('be.visible');
    cy.get('#recBody').should('contain', 'AI recommendations need the live version');
    cy.get('#recClose').click();
    cy.get('#recModal').should('not.be.visible');

    cy.get('#riskTableBody .ai-btn').first().click();
    cy.get('#recModal').should('be.visible');
    cy.get('body').type('{esc}');
    cy.get('#recModal').should('not.be.visible');
  });

  it('switches theme from the sidebar', () => {
    cy.document().then(doc => {
      const start = doc.documentElement.getAttribute('data-theme') || 'light';
      cy.get('#themeToggle').click();
      cy.get('html').should('have.attr', 'data-theme', start === 'dark' ? 'light' : 'dark');
    });
  });
});
