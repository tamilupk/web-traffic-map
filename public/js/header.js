// Shared navigation for the authenticated pages.
{
  const header = document.querySelector('.site-header');
  const user = Auth.getUser();
  header.innerHTML = `
    <a href="/" class="brand"><img src="/favicon.svg" alt="" width="30" height="30">Traffic Map</a>
    <nav aria-label="Main">
      <a href="/">Overview</a>
      <a href="/threat-analysis">Threats</a>
      ${user?.is_admin ? '<a href="/admin">Access</a>' : ''}
    </nav>
    <div class="header-actions">
      ${location.pathname === '/' ? `
        <span id="sync-status">Connecting…</span>
        <button class="icon" id="refresh-data" title="Refresh traffic" aria-label="Refresh traffic">
          <svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2 6M20 4v7h-7"/></svg>
        </button>` : ''}
      <details class="account">
        <summary aria-label="Account menu"></summary>
        <div><span></span><button type="button">Sign out</button></div>
      </details>
    </div>`;
  const active = header.querySelector('nav a[href="' + location.pathname + '"]');
  if (active) active.setAttribute('aria-current', 'page');
  const account = header.querySelector('.account');
  const name = user?.display_name || user?.email || 'Account';
  account.querySelector('summary').textContent = name[0].toUpperCase();
  account.querySelector('span').textContent = user?.email || name;
  account.querySelector('button').addEventListener('click', () => Auth.logout());
  document.addEventListener('click', event => {
    if (!account.contains(event.target)) account.open = false;
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') account.open = false;
  });
}
