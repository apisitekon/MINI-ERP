// ====================================================
// Shared page chrome for the vibe*.html pages: the portal's light/dark/system switch
// (same localStorage key 'ds-theme' as index.html), toasts, and the signed-in user chip.
// ====================================================

export function initThemeSwitch(root = document) {
  const html = document.documentElement;
  const buttons = root.querySelectorAll('[data-theme-set]');
  const mark = mode => buttons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.themeSet === mode)));
  mark(html.dataset.theme || 'auto');
  buttons.forEach(b => b.addEventListener('click', () => {
    const mode = b.dataset.themeSet;
    if (mode === 'auto') delete html.dataset.theme; else html.dataset.theme = mode;
    try { mode === 'auto' ? localStorage.removeItem('ds-theme') : localStorage.setItem('ds-theme', mode); } catch (e) { /* private mode */ }
    mark(mode);
  }));
}

export function toast(message, type = 'info', ms = 3200) {
  let wrap = document.querySelector('.toast-wrap');
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.className = 'toast-wrap';
    wrap.setAttribute('role', 'status');
    wrap.setAttribute('aria-live', 'polite');
    document.body.appendChild(wrap);
  }
  const el = document.createElement('div');
  el.className = `toast${type === 'error' ? ' is-error' : ''}`;
  el.textContent = message;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

// Fills <div id="user-chip"> with the avatar, name and a sign-out button.
export function renderUserChip(el, user, onSignOut) {
  el.replaceChildren();
  if (!user) return;
  if (user.photoURL) {
    const img = document.createElement('img');
    img.src = user.photoURL;
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    el.appendChild(img);
  }
  const name = document.createElement('span');
  name.textContent = user.displayName || user.email || '';
  const out = document.createElement('button');
  out.type = 'button';
  out.className = 'btn btn-ghost btn-sm';
  out.innerHTML = '<span class="material-symbols-outlined" aria-hidden="true">logout</span>ออกจากระบบ';
  out.addEventListener('click', onSignOut);
  el.append(name, out);
}

export function formatThaiDate(date) {
  if (!date) return '';
  return date.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' });
}
