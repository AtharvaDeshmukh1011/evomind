fetch('/static/sample-analysis.json', { method: 'HEAD' })
  .then(r => { if (r.ok) document.getElementById('sampleLink').hidden = false; })
  .catch(() => {});

if (new URLSearchParams(location.search).has('sample')) {
  sheet.classList.add('loading');
  fetch('/static/sample-analysis.json')
    .then(r => r.json())
    .then(data => {
      currentRepo = data.repo;
      savedOnly = true;
      document.getElementById('repo').value = data.repo;
      document.getElementById('stamp').textContent = 'Saved analysis';
      sheet.classList.remove('loading');
      render(data);
      document.dispatchEvent(new CustomEvent('evo:result', { detail: data }));
    })
    .catch(() => {
      sheet.classList.remove('loading');
      showError('The saved analysis could not be loaded.');
      if (!lastData) setScanForm(true);
    });
}
