(function (root) {
  const STATUS_BANDS = [
    { min: 0.66, label: 'Critical', pill: 'neg' },
    { min: 0.50, label: 'Serious',  pill: 'warn' },
    { min: 0.33, label: 'Watch',    pill: '' },
    { min: 0,    label: 'Low',      pill: 'pos' },
  ];
  function bandFor(score) {
    return STATUS_BANDS.find(b => score >= b.min);
  }
  function bandPill(score) {
    const b = bandFor(score);
    return `<span class="pill ${b.pill}">${b.label}</span>`;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  }
  function displayPath(p) {
    return String(p).replace(/\\/g, '/');
  }
  function fmtDate(iso) {
    return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  function repoName(repo) {
    const s = String(repo).replace(/\.git$/, '').replace(/[\\/]+$/, '');
    const m = s.match(/github\.com[/:]([^/]+\/[^/]+)$/);
    if (m) return m[1];
    return s.split(/[\\/]/).slice(-2).join('/');
  }
  function formatValue(v) {
    return Number.isInteger(v) ? v.toLocaleString() : v.toFixed(1);
  }
  function plural(n, word) {
    return `${n} ${word}${n === 1 ? '' : 's'}`;
  }
  function shortPath(p, max = 30) {
    const parts = displayPath(p).split('/');
    return displayPath(p).length <= max || parts.length < 3 ? displayPath(p) : `…/${parts.slice(-2).join('/')}`;
  }

  const SAVED_REPOS = ['pallets/click', 'pallets/flask', 'psf/requests', 'django/django'];
  function savedFile(repo) {
    const slug = repoName(repo).toLowerCase();
    if (!SAVED_REPOS.includes(slug)) return null;
    return slug === 'pallets/click' ? '/static/sample-analysis.json' : `/static/samples/${slug.replace('/', '__')}.json`;
  }

  const MODEL_LABEL = { random_forest: 'Random Forest', logistic_regression_baseline: 'Logistic Regression' };
  const FEATURE_LABEL = {
    num_commits: 'Commits', num_authors: 'Distinct authors', lines_added_total: 'Lines added', lines_removed_total: 'Lines removed',
    churn: 'Churn', num_prior_bug_fixes: 'Past bug fixes', age_days: 'Age (days)', recency_days: 'Days since last change',
    loc: 'Lines of code', sloc: 'Source lines', avg_cyclomatic_complexity: 'Avg complexity', max_cyclomatic_complexity: 'Max complexity',
    function_count: 'Functions', maintainability_index: 'Maintainability', halstead_volume: 'Halstead volume', halstead_difficulty: 'Halstead difficulty',
  };

  function sortRows(rows, key, dir) {
    return [...rows].sort((a, b) => {
      const av = a[key], bv = b[key];
      if (av === null || av === undefined) return (bv === null || bv === undefined) ? 0 : 1;
      if (bv === null || bv === undefined) return -1;
      const cmp = typeof av === 'string' ? av.localeCompare(bv) : av - bv;
      return dir === 'asc' ? cmp : -cmp;
    });
  }
  function matches(path, filter) {
    return displayPath(path).toLowerCase().includes(filter.replace(/\\/g, '/'));
  }
  function trendText(delta) {
    if (delta === null || delta === undefined) return '<span class="muted">—</span>';
    if (delta > 0.02) return `<span class="up num">+${delta.toFixed(2)}</span>`;
    if (delta < -0.02) return `<span class="down num">−${Math.abs(delta).toFixed(2)}</span>`;
    return '<span class="muted">Steady</span>';
  }

  const helpers = {
    STATUS_BANDS, bandFor, bandPill, escapeHtml, displayPath, fmtDate, repoName, formatValue, plural, shortPath,
    SAVED_REPOS, savedFile, MODEL_LABEL, FEATURE_LABEL, sortRows, matches, trendText,
  };
  root.EvoHelpers = helpers;
  if (typeof module !== 'undefined' && module.exports) module.exports = helpers;
})(typeof globalThis !== 'undefined' ? globalThis : this);
