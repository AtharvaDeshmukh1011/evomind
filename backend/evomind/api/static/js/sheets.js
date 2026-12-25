(() => {
  const M = window.EvoMotion;
  const PAGES = [['risk', 'Ranking'], ['architecture', 'Architecture'], ['model', 'Model'], ['pull-requests', 'Pull requests'], ['review', 'AI review'], ['quality', 'Quality']];
  const EASE = 'cubic-bezier(0.3, 0.7, 0.2, 1)';
  const FLY = 460, HOT = 0.5;
  const page = document.documentElement;
  const main = document.querySelector('.main');
  const header = document.querySelector('.shell');
  const wide = document.getElementById('sheetsOpen');
  const phone = document.getElementById('menuToggle');
  const tools = document.querySelector('#sidebar .bottom');

  const box = document.createElement('div');
  box.className = 'sheets';
  box.id = 'sheets';
  box.hidden = true;
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', 'All pages');
  box.setAttribute('data-lenis-prevent', '');
  box.innerHTML = `<p class="sheets-name" aria-hidden="true">All pages</p>
    <button class="sheets-close" type="button" aria-label="Close all pages"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
    <nav class="sheets-grid" aria-label="All pages">${PAGES.map(([view, name]) => `<a class="leaf" href="#${view}" data-leaf="${view}"><span class="leaf-title">${name}</span><span class="leaf-pic"></span><span class="leaf-fact"></span></a>`).join('')}</nav>
    <div class="sheets-tools"></div>`;
  document.body.append(box);
  const grid = box.querySelector('.sheets-grid');
  const shut = box.querySelector('.sheets-close');
  const leaves = [...grid.children];
  const leafOf = (view) => leaves.find((el) => el.dataset.leaf === view);

  [...tools.children].forEach((from) => {
    const copy = from.cloneNode(true);
    copy.dataset.of = from.id;
    copy.removeAttribute('id');
    copy.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
    box.querySelector('.sheets-tools').append(copy);
    if (from.tagName !== 'BUTTON') return;
    const label = copy.querySelector('.label');
    const sync = () => {
      const text = from.querySelector('.label').textContent;
      if (label.textContent !== text) label.textContent = text;
      if (from.hasAttribute('aria-pressed')) copy.setAttribute('aria-pressed', from.getAttribute('aria-pressed'));
    };
    copy.addEventListener('click', () => from.click());
    new MutationObserver(sync).observe(from, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-pressed'] });
    sync();
  });

})();
