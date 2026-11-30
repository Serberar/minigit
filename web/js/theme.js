// Tema claro u oscuro. "system" sigue la preferencia del sistema; la elección se recuerda en este navegador.
const KEY = 'minigit.theme';

export function getTheme() {
  const saved = localStorage.getItem(KEY);
  return saved === 'light' || saved === 'dark' ? saved : 'system';
}

export function setTheme(theme) {
  if (theme === 'light' || theme === 'dark') localStorage.setItem(KEY, theme);
  else localStorage.removeItem(KEY);
  applyTheme();
}

export function applyTheme() {
  const theme = getTheme();
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

export function toggleTheme() {
  const dark = getTheme() === 'dark' || (getTheme() === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  setTheme(dark ? 'light' : 'dark');
}
