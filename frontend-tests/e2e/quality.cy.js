beforeEach(() => cy.viewport(1240, 900));

const visit = (theme, live, prepare) => {
  cy.visit('/?sample#quality', {
    onBeforeLoad(win) {
      win.localStorage.setItem('evomind-theme', theme || 'light');
      win.localStorage.setItem('evomind-sound', 'off');
      if (live) win.EVOMIND_API = '/live';
      if (prepare) prepare(win);
    },
  });
  cy.get('#results').should('be.visible');
};

const run = (id, invented, falseAlarms, extra) => ({
  id, created: `2026-12-${10 + id}T09:30:00+00:00`, repo: 'https://github.com/pallets/click', kind: 'review', provider: 'openai',
  review_model: 'gpt-5.4-mini', check_model: 'gpt-5.5', routing: 'fixed', labelled_real: 0, labelled_false: 0,
  metrics: { findings: 12, confirmed: 5, unsure: 3, rejected: 4, unverified: 0, invented: 1, invented_rate: invented, false_alarm_rate: falseAlarms, tokens: 82000 },
  ...extra,
});
const RUNS = [
  run(4, 0, 0.2, { routing: 'auto', labelled_real: 3, labelled_false: 1 }),
  run(3, 0.08, 0.33, { kind: 'pr', repo: 'https://github.com/x/<img src=x onerror=alert(1)>' }),
  run(2, null, null),
  run(1, 0.17, 0.42),
];
const FEEDBACK = { real: 3, false: 1, precision: 0.75 };
const CONFIG = { enabled: true, fixes: true, tracking: true, providers: ['openai', 'groq'], routing: { openai: 'gpt-5.5' }, routing_default: ['openai'], models: {} };

const finding = (id, verdict, extra) => ({
  id, verdict, invented: false, path: 'src/click/core.py', line: 12, severity: 'high', category: 'logic', title: `Finding ${id}`,
  explanation: 'The value is read before it is set.', fix_hint: 'Set it first.', trigger: 'Call it with no arguments.',
  verdict_reason: 'The checker followed the call.', context: { start: 11, lines: ['def run():', '    return value'] }, ...extra,
});
const REVIEW = {
  run_id: 5, files_reviewed: 2, files_total: 18, tokens: 9000, verify_tokens: 3000, review_model: 'gpt-5.4-mini', check_model: 'gpt-5.5',
  learned_examples: 4, errors: [], routes: {}, metrics: {},
  findings: [finding(41, 'confirmed', { invented: true }), finding(42, 'unsure'), finding(43, 'rejected'), finding(null, 'confirmed')],
};
const stubLive = (quality) => {
  cy.intercept('GET', '/live/review/config', CONFIG);
  cy.intercept('GET', '/live/quality', quality).as('quality');
};
const noSideScroll = () => cy.document().its('documentElement').should((el) => { expect(el.scrollWidth).to.be.at.most(el.clientWidth); });

describe('quality view on the online demo', () => {
  it('shows the results on past bugs from the data file, weak numbers included', () => {
    visit();
    cy.request('/static/quality.json').its('body').then((data) => {
      const t = data.total;
      cy.get('#qualityHeadline').should('contain', `${t.files_top} of ${t.files} files`).and('contain', `${t.bugs_top} of the ${t.bugs} bugs`);
      cy.get('#qualityGap').should('contain', `lines of ${t.found} of the ${t.bugs} bugs`).and('contain', `same bug for ${t.same_bug}`);
      cy.get('#qualitySpread').should('contain', 'uneven between projects').and('contain', 'pallets/click');
      cy.get('#qualityBars .bar-row').should('have.length', 4);
      cy.get('#qualityPastTable tbody tr').should('have.length', data.repos.length);
      cy.contains('#qualityPastTable tr', 'pallets/click').should('contain', 'Not measured');
      const checked = data.repos.filter((r) => r.invented !== null).reduce((sum, r) => sum + r.findings, 0);
      cy.get('#qualityFoot').should('contain', `${checked} findings`);
    });
    cy.get('#qualityReviews').should('not.be.visible');
    cy.get('#qualityNote').should('be.visible').and('contain', 'run EvoMind locally');
    cy.get('#history').should('not.be.visible');
    cy.get('.nav-item[data-view="quality"]').should('have.attr', 'aria-current', 'page');
    cy.get('.nav-item[data-view="model"]').click();
    cy.get('#history').should('be.visible');
  });

  it('says so when the data file is missing', () => {
    visit('light', false, (win) => {
      const realFetch = win.fetch.bind(win);
      win.fetch = (url, options) => (url === '/static/quality.json' ? Promise.resolve(new win.Response('', { status: 404 })) : realFetch(url, options));
    });
    cy.get('#qualityPast').should('contain', 'could not be loaded');
  });

  it('fits a phone', () => {
    cy.viewport(375, 812);
    visit('dark');
    cy.get('#qualityHeadline').should('be.visible');
    noSideScroll();
  });
});

describe('quality view with a server', () => {
  it('lists the runs with trends and escapes their text', () => {
    stubLive({ enabled: true, runs: RUNS, feedback: FEEDBACK });
    visit('dark', true);
    cy.get('#qualityRuns tbody tr').should('have.length', 4);
    cy.get('#qualityRuns img').should('not.exist');
    cy.get('#qualityRuns tbody tr').first().should('contain', 'Auto').and('contain', '3 real, 1 false');
    cy.get('#qualityRuns tbody tr').eq(2).should('contain', '—');
    cy.get('#qualityKpis .quality-trend').should('have.length', 2).first()
      .should('have.attr', 'aria-label', 'Invented code went from 17% to 0% over 3 reviews');
    cy.get('#qualityKpis').should('contain', '75%');
    cy.viewport(375, 812);
    noSideScroll();
  });

  it('waits for three runs before drawing a trend', () => {
    stubLive({ enabled: true, runs: RUNS.slice(0, 2), feedback: { real: 0, false: 0, precision: null } });
    visit('light', true);
    cy.get('#qualityKpis').should('contain', 'Trend after 1 more review').and('contain', 'No findings labelled yet');
    cy.get('.quality-trend').should('not.exist');
  });

  it('explains the empty, switched-off and failed states', () => {
    stubLive({ enabled: true, runs: [], feedback: { real: 0, false: 0, precision: null } });
    visit('light', true);
    cy.get('#qualityEmpty').should('contain', 'No reviews yet');
    cy.intercept('GET', '/live/quality', { enabled: false, runs: [], feedback: { real: 0, false: 0, precision: null } });
    cy.get('#qualityEmpty a').click();
    cy.get('.nav-item[data-view="quality"]').click();
    cy.get('#qualityOff').should('contain', 'switched off');
    cy.intercept('GET', '/live/quality', { statusCode: 500, body: '' });
    cy.get('.nav-item[data-view="risk"]').click();
    cy.get('.nav-item[data-view="quality"]').click();
    cy.get('#qualityReviewsBody').should('contain', 'could not be loaded');
  });
});

describe('labels and model choice in AI review', () => {
  beforeEach(() => {
    stubLive({ enabled: true, runs: RUNS, feedback: FEEDBACK });
    cy.intercept('POST', '/live/review/plan', { files: Array.from({ length: 7 }, (_, i) => ({ path: `f${i}.py`, risk: 0.5 })), files_total: 70,
      estimate_tokens: 90000, review_model: 'gpt-5.4-mini', check_model: 'gpt-5.5',
      routes: { routing: 'auto', cheap_model: 'gpt-5.4-mini', strong_model: 'gpt-5.5', strong_paths: ['f0.py', 'f1.py', 'f2.py'] } }).as('plan');
    cy.intercept('POST', '/live/review/stream', { headers: { 'content-type': 'text/event-stream' }, body: `event: result\ndata: ${JSON.stringify(REVIEW)}\n\n` }).as('review');
    visit('light', true);
    cy.get('.nav-item[data-view="review"]').click();
  });

  it('uses auto routing by default only where it works and explains the plan', () => {
    cy.get('#reviewRouting').should('be.enabled').and('have.value', 'auto');
    cy.get('#reviewProvider').select('groq');
    cy.get('#reviewRouting').should('be.disabled').and('have.value', 'fixed');
    cy.get('#reviewRoutingNote').should('contain', 'works with OpenAI only');
    cy.get('#reviewProvider').select('openai');
    cy.get('#reviewRouting').should('have.value', 'auto');
    cy.get('#reviewPlanBtn').click();
    cy.wait('@plan').its('request.body.routing').should('eq', 'auto');
    cy.get('#reviewPlanText').should('contain', 'gpt-5.5 for the 3 riskiest and gpt-5.4-mini for the other 4');
  });

  it('saves, clears and reports a failed label', () => {
    cy.get('#reviewRouting').select('fixed');
    cy.get('#reviewPlanBtn').click();
    cy.get('#reviewKey').type('not-a-key');
    cy.get('#reviewStart').click();
    cy.wait('@review').its('request.body.routing').should('eq', 'fixed');
    cy.get('#reviewLearned').should('contain', '4 past answers');
    cy.get('#reviewResults .finding').should('have.length', 2);
    cy.get('#reviewResults .finding').eq(1).find('[data-label]').should('not.exist');
    cy.get('#reviewResults .finding').first().should('contain', 'quotes code that is not in the file');
    cy.get('#reviewResults details').each((d) => { d[0].open = true; });
    cy.intercept('POST', '/live/quality/feedback', { ok: true, feedback: FEEDBACK }).as('feedback');
    cy.get('[data-finding-id="41"] [data-label="real"]').click();
    cy.wait('@feedback').its('request.body').should('deep.equal', { finding_id: 41, label: 'real' });
    cy.get('[data-finding-id="41"] [data-label="real"]').should('have.attr', 'aria-pressed', 'true');
    cy.get('[data-finding-id="43"] [data-label="false"]').click();
    cy.wait('@feedback').its('request.body').should('deep.equal', { finding_id: 43, label: 'false' });
    cy.get('[data-finding-id="41"] [data-label="real"]').click();
    cy.wait('@feedback').its('request.body').should('deep.equal', { finding_id: 41, label: null });
    cy.get('[data-finding-id="41"] [data-label="real"]').should('have.attr', 'aria-pressed', 'false');
    cy.intercept('POST', '/live/quality/feedback', { statusCode: 404, body: { detail: 'That finding is not in the saved history.' } });
    cy.get('[data-finding-id="42"] [data-label="real"]').click();
    cy.get('[data-finding-id="42"] .error-text').should('contain', 'not in the saved history');
    cy.get('[data-finding-id="42"] [data-label="real"]').should('have.attr', 'aria-pressed', 'false');
    cy.viewport(375, 812);
    cy.get('#themeToggle').click({ force: true });
    noSideScroll();
  });
});
