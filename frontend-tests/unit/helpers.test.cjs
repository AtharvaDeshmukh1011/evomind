const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('../../backend/evomind/api/static/js/helpers.js');

test('bandFor maps scores to the four risk bands', () => {
  assert.equal(h.bandFor(0.9).label, 'Critical');
  assert.equal(h.bandFor(0.66).label, 'Critical');
  assert.equal(h.bandFor(0.659).label, 'Serious');
  assert.equal(h.bandFor(0.5).label, 'Serious');
  assert.equal(h.bandFor(0.4).label, 'Watch');
  assert.equal(h.bandFor(0.33).label, 'Watch');
  assert.equal(h.bandFor(0.1).label, 'Low');
  assert.equal(h.bandFor(0).label, 'Low');
});

test('bandPill renders the band label with its pill class', () => {
  assert.equal(h.bandPill(0.8), '<span class="pill neg">Critical</span>');
  assert.equal(h.bandPill(0.55), '<span class="pill warn">Serious</span>');
  assert.equal(h.bandPill(0.4), '<span class="pill ">Watch</span>');
  assert.equal(h.bandPill(0.05), '<span class="pill pos">Low</span>');
});

test('escapeHtml escapes every HTML special character', () => {
  assert.equal(h.escapeHtml(`<a href="x">Tom & 'Jerry'</a>`), '&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;');
  assert.equal(h.escapeHtml('plain text'), 'plain text');
  assert.equal(h.escapeHtml(42), '42');
});

test('displayPath turns backslashes into forward slashes', () => {
  assert.equal(h.displayPath('src\\click\\core.py'), 'src/click/core.py');
  assert.equal(h.displayPath('src/click/core.py'), 'src/click/core.py');
});

test('fmtDate formats an ISO date as day, short month and year', () => {
  assert.equal(h.fmtDate('2024-03-07T12:00:00Z'), '7 Mar 2024');
});

test('repoName extracts owner/repo from URLs and paths', () => {
  assert.equal(h.repoName('https://github.com/pallets/click'), 'pallets/click');
  assert.equal(h.repoName('https://github.com/pallets/click.git'), 'pallets/click');
  assert.equal(h.repoName('https://github.com/pallets/click/'), 'pallets/click');
  assert.equal(h.repoName('git@github.com:psf/requests.git'), 'psf/requests');
  assert.equal(h.repoName('C:\\code\\repos\\flask'), 'repos/flask');
  assert.equal(h.repoName('/home/me/django/'), 'me/django');
});

test('formatValue keeps integers and rounds decimals to one place', () => {
  assert.equal(h.formatValue(1234), (1234).toLocaleString());
  assert.equal(h.formatValue(7), '7');
  assert.equal(h.formatValue(3.14159), '3.1');
});

test('plural adds an s except for exactly one', () => {
  assert.equal(h.plural(0, 'file'), '0 files');
  assert.equal(h.plural(1, 'file'), '1 file');
  assert.equal(h.plural(2, 'file'), '2 files');
});

test('shortPath keeps short paths and trims long ones to the last two parts', () => {
  assert.equal(h.shortPath('src/core.py'), 'src/core.py');
  assert.equal(h.shortPath('django/contrib/admin/templatetags/admin_list.py'), '…/templatetags/admin_list.py');
  assert.equal(h.shortPath('a_very_long_folder_name/another_long_file_name.py'), 'a_very_long_folder_name/another_long_file_name.py');
  assert.equal(h.shortPath('a\\b\\c.py', 3), '…/b/c.py');
});

test('savedFile finds the saved analysis for the four demo repositories', () => {
  assert.equal(h.savedFile('https://github.com/pallets/click'), '/static/sample-analysis.json');
  assert.equal(h.savedFile('https://github.com/Pallets/Flask'), '/static/samples/pallets__flask.json');
  assert.equal(h.savedFile('psf/requests'), '/static/samples/psf__requests.json');
  assert.equal(h.savedFile('https://github.com/django/django.git'), '/static/samples/django__django.json');
  assert.equal(h.savedFile('https://github.com/numpy/numpy'), null);
  assert.equal(h.SAVED_REPOS.length, 4);
});

test('MODEL_LABEL and FEATURE_LABEL name every model and all 16 features', () => {
  assert.equal(h.MODEL_LABEL.random_forest, 'Random Forest');
  assert.equal(h.MODEL_LABEL.logistic_regression_baseline, 'Logistic Regression');
  assert.equal(Object.keys(h.FEATURE_LABEL).length, 16);
  assert.equal(h.FEATURE_LABEL.num_prior_bug_fixes, 'Past bug fixes');
});

test('sortRows sorts numbers and strings both ways and puts missing values last', () => {
  const rows = [
    { path: 'b.py', score: 0.2 },
    { path: 'a.py', score: null },
    { path: 'c.py', score: 0.9 },
    { path: 'd.py' },
  ];
  assert.deepEqual(h.sortRows(rows, 'score', 'desc').map(r => r.path), ['c.py', 'b.py', 'a.py', 'd.py']);
  assert.deepEqual(h.sortRows(rows, 'score', 'asc').map(r => r.path), ['b.py', 'c.py', 'a.py', 'd.py']);
  assert.deepEqual(h.sortRows(rows, 'path', 'asc').map(r => r.path), ['a.py', 'b.py', 'c.py', 'd.py']);
  assert.deepEqual(h.sortRows(rows, 'path', 'desc').map(r => r.path), ['d.py', 'c.py', 'b.py', 'a.py']);
});

test('sortRows does not change the original array', () => {
  const rows = [{ v: 2 }, { v: 1 }];
  h.sortRows(rows, 'v', 'asc');
  assert.deepEqual(rows, [{ v: 2 }, { v: 1 }]);
});

test('matches filters paths without caring about case or slash direction', () => {
  assert.equal(h.matches('src\\Click\\Core.py', 'click/core'), true);
  assert.equal(h.matches('src/click/core.py', 'click\\core'), true);
  assert.equal(h.matches('src/click/core.py', 'flask'), false);
  assert.equal(h.matches('src/click/core.py', ''), true);
});

test('trendText marks rising, falling, steady and missing trends', () => {
  assert.equal(h.trendText(0.15), '<span class="up num">+0.15</span>');
  assert.equal(h.trendText(-0.1), '<span class="down num">−0.10</span>');
  assert.equal(h.trendText(0.01), '<span class="muted">Steady</span>');
  assert.equal(h.trendText(-0.02), '<span class="muted">Steady</span>');
  assert.equal(h.trendText(null), '<span class="muted">—</span>');
  assert.equal(h.trendText(undefined), '<span class="muted">—</span>');
});

test('helpers are also exposed on globalThis for the browser', () => {
  assert.equal(globalThis.EvoHelpers, h);
});
