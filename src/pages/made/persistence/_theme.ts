import type { WatchTheme } from "./_watch-model";

const STORAGE_KEY = "persistence:theme";

function readStoredTheme(): WatchTheme | null {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === "day" || value === "night" ? value : null;
  } catch {
    return null;
  }
}

function saveStoredTheme(theme: WatchTheme): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Ignore storage restriction errors
  }
}

export function initThemeToggle(button: HTMLButtonElement | null, onChange?: (theme: WatchTheme) => void): WatchTheme {
  const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
  let current: WatchTheme = readStoredTheme() ?? (darkQuery.matches ? "night" : "day");

  const apply = (theme: WatchTheme, persist: boolean): void => {
    current = theme;
    document.documentElement.dataset.theme = theme;
    if (persist) {
      saveStoredTheme(theme);
    }
    if (button) {
      const isNight = theme === "night";
      button.textContent = isNight ? "☀️ Day mode" : "🌙 Night mode";
      button.setAttribute("aria-pressed", String(isNight));
    }
    onChange?.(theme);
  };

  apply(current, false);

  button?.addEventListener("click", () => {
    apply(current === "night" ? "day" : "night", true);
  });

  darkQuery.addEventListener("change", (ev) => {
    if (readStoredTheme() === null) {
      apply(ev.matches ? "night" : "day", false);
    }
  });

  return current;
}
