(() => {
  const root = document.documentElement;
  const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
  const storageKey = 'green-intelligence.theme';
  const isTheme = value => value === 'light' || value === 'dark';
  let preference;
  try {
    const stored = window.localStorage.getItem(storageKey);
    if (isTheme(stored)) preference = stored;
  } catch {
    // The theme remains available when the browser blocks storage.
  }

  function updateTheme() {
    const theme = preference ?? (systemTheme.matches ? 'dark' : 'light');
    const changed = root.dataset.theme !== theme;
    root.dataset.theme = theme;
    const toggle = document.getElementById('theme-toggle');
    if (toggle) {
      const target = theme === 'dark' ? 'claro' : 'oscuro';
      toggle.querySelector('span').textContent = `Modo ${target}`;
      toggle.title = `Activar modo ${target}`;
      toggle.setAttribute('aria-label',toggle.title);
    }
    if (changed) window.dispatchEvent(new Event('green-theme-change'));
  }

  updateTheme();
  systemTheme.addEventListener('change',updateTheme);
  window.addEventListener('storage',event => {
    if (event.key !== storageKey && event.key !== null) return;
    preference = isTheme(event.newValue) ? event.newValue : undefined;
    updateTheme();
  });
  document.addEventListener('DOMContentLoaded',() => {
    document.getElementById('theme-toggle').addEventListener('click',() => {
      preference = root.dataset.theme === 'dark' ? 'light' : 'dark';
      try {
        window.localStorage.setItem(storageKey,preference);
      } catch {
        // Keep the selected theme for the current page.
      }
      updateTheme();
    });
    updateTheme();
  });
})();
