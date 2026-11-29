import { THEME_STORAGE_KEY } from './config.js';
import { dom } from './dom.js';

const VALID_THEMES = new Set(['normal', 'bw']);

export function getSavedTheme() {
    try {
        const stored = localStorage.getItem(THEME_STORAGE_KEY);
        return VALID_THEMES.has(stored) ? stored : 'normal';
    } catch {
        return 'normal';
    }
}

function updateThemeButtonUI(themeName) {
    const btn = dom.navThemeBtn;
    if (!btn) return;

    const isBw = themeName === 'bw';
    const labelEl = btn.querySelector('.nav-label');
    btn.classList.toggle('active', isBw);
    btn.setAttribute('aria-pressed', isBw ? 'true' : 'false');
    btn.title = isBw ? 'Switch to Normal theme' : 'Switch to Black & White theme';
    if (labelEl) {
        labelEl.textContent = isBw ? 'Normal' : 'B&W';
    }
}

export function applyTheme(themeName, { persist = true } = {}) {
    const safeTheme = VALID_THEMES.has(themeName) ? themeName : 'normal';

    if (safeTheme === 'normal') {
        document.documentElement.removeAttribute('data-theme');
    } else {
        document.documentElement.setAttribute('data-theme', safeTheme);
    }

    if (persist) {
        try {
            localStorage.setItem(THEME_STORAGE_KEY, safeTheme);
        } catch {}
    }

    updateThemeButtonUI(safeTheme);
}

export function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') || 'normal';
    applyTheme(current === 'bw' ? 'normal' : 'bw');
}

export function initTheme() {
    applyTheme(getSavedTheme(), { persist: false });
}