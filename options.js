const list = document.getElementById('site-list');

async function render() {
  const { sites = [] } = await browser.storage.local.get('sites');
  list.innerHTML = '';

  if (!sites.length) {
    const p = document.createElement('p');
    p.style.color = '#888';
    p.textContent = 'No saved sites.';
    list.appendChild(p);
    return;
  }

  sites.forEach(s => {
    const row = document.createElement('div');
    row.className = 'row';

    const img = document.createElement('img');
    img.src = s.faviconUrl || '';
    img.addEventListener('error', () => { img.style.visibility = 'hidden'; });

    const nameDiv = document.createElement('div');
    nameDiv.className = 'name';
    nameDiv.textContent = s.name;

    const urlDiv = document.createElement('div');
    urlDiv.className = 'url';
    urlDiv.textContent = s.url;

    nameDiv.appendChild(urlDiv);

    const btn = document.createElement('button');
    btn.textContent = 'Delete';
    btn.addEventListener('click', async () => {
      const { sites = [], activeId } = await browser.storage.local.get(['sites', 'activeId']);
      const newSites = sites.filter(x => x.id !== s.id);
      await browser.storage.local.set({
        sites: newSites,
        activeId: activeId === s.id ? null : activeId
      });
      render();
    });

    row.appendChild(img);
    row.appendChild(nameDiv);
    row.appendChild(btn);
    list.appendChild(row);
  });
}

document.getElementById('clear-all').addEventListener('click', async () => {
  if (!confirm('Delete all sites?')) return;
  await browser.storage.local.set({ sites: [], activeId: null });
  render();
});

render();
