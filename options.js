const list = document.getElementById('site-list');

async function render() {
  const { sites = [] } = await browser.storage.local.get('sites');
  list.innerHTML = '';
  if (!sites.length) {
    list.innerHTML = '<p style="color:#888">No saved sites.</p>';
    return;
  }
  sites.forEach(s => {
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<img src="${s.faviconUrl || ''}" onerror="this.style.visibility='hidden'">
      <div class="name">${s.name}<div class="url">${s.url}</div></div>`;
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
