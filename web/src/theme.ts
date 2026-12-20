export type ThemePreference = 'system' | 'light' | 'dark';

const KEY = 'msghub-theme';
const media = window.matchMedia('(prefers-color-scheme: dark)');

export function getThemePreference(): ThemePreference {
  try {
    const value = localStorage.getItem(KEY);
    if (value === 'light' || value === 'dark') return value;
  } catch {
    // localStorage unavailable
  }
  return 'system';
}

function apply(pref: ThemePreference) {
  const dark = pref === 'dark' || (pref === 'system' && media.matches);
  const theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
  const color = dark ? '#1b1b20' : '#ffffff';
  document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
    // An explicit choice overrides the system-scoped meta tags.
    if (pref === 'system')
      meta.setAttribute(
        'content',
        meta.getAttribute('media')?.includes('dark') ? '#1b1b20' : '#ffffff',
      );
    else meta.setAttribute('content', color);
  });
}

export function setThemePreference(pref: ThemePreference) {
  try {
    if (pref === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, pref);
  } catch {
    // localStorage unavailable; the choice lasts for this page only
  }
  apply(pref);
}

export function initTheme() {
  apply(getThemePreference());
  media.addEventListener('change', () => apply(getThemePreference()));
}
