import {
    THEME_STORAGE_KEY,
    CUSTOM_THEME_STORAGE_KEY,
    CUSTOM_THEME_VARS_KEY
} from './config.js';
import { state } from './state.js';
import { dom } from './dom.js';
import { openModal } from './navigation.js';
import {
    clamp,
    createColorWheel,
    generatePaletteFromColor,
    getContrastInk,
    mixColors,
    parseHexColor,
    relativeLuminance,
    rgbaToCss,
    rgbaToHex,
    shiftColorBrightness
} from './color-wheel.js';

export const THEMES = [
    {
        id: 'normal',
        name: 'Normal',
        gradient: 'linear-gradient(135deg, #38bdf8 0%, #3b82f6 45%, #1e293b 78%, #0f172a 100%)'
    },
    {
        id: 'bw',
        name: 'Black & White',
        gradient: 'linear-gradient(135deg, #ffffff 0%, #a3a3a3 45%, #262626 78%, #090909 100%)'
    },
    {
        id: 'matcha-latte',
        name: 'Matcha Latte',
        gradient: 'linear-gradient(135deg, #F7F3E3 0%, #DCE6B8 25%, #A9C97A 50%, #5E8F4A 75%, #24452C 100%)'
    },
    {
        id: 'mango-tango',
        name: 'Mango Tango',
        gradient: 'linear-gradient(135deg, #FFF1B8 0%, #FFC24B 25%, #FF8A3D 50%, #F2545B 75%, #8E1F4A 100%)'
    },
    {
        id: 'grape-soda',
        name: 'Grape Soda',
        gradient: 'linear-gradient(135deg, #F3E8FF 0%, #C084FC 25%, #9333EA 50%, #6B21A8 75%, #2E1065 100%)'
    },
    {
        id: 'cherry-cola',
        name: 'Cherry Cola',
        gradient: 'linear-gradient(135deg, #FFE4E1 0%, #F28882 25%, #C0262E 50%, #6E0F1A 75%, #2A0A0D 100%)'
    },
    {
        id: 'rose-gold',
        name: 'Rosé Gold',
        gradient: 'linear-gradient(135deg, #FFF4EC 0%, #F8D7C9 25%, #E8A598 50%, #C27C7E 75%, #7A4A57 100%)'
    },
    {
        id: 'volcanic',
        name: 'Volcanic',
        gradient: 'linear-gradient(135deg, #0D0D0D 0%, #3A0A0A 25%, #A10E0E 50%, #FF4D1C 75%, #FFB347 100%)'
    },
    {
        id: 'cotton-candy',
        name: 'Cotton Candy',
        gradient: 'linear-gradient(135deg, #FFD6EC 0%, #FFB3DE 25%, #D6B8FF 50%, #A9C8FF 75%, #C9F2FF 100%)'
    },
    {
        id: 'deep-ocean',
        name: 'Deep Ocean',
        gradient: 'linear-gradient(135deg, #E0F7FF 0%, #7FD4F5 25%, #2A8FD8 50%, #1446A0 75%, #0A1A4A 100%)'
    },
    {
        id: 'coral-reef',
        name: 'Coral Reef',
        gradient: 'linear-gradient(135deg, #FFE5D9 0%, #FFB4A2 25%, #FF6F61 50%, #E63E6D 75%, #6B1E4F 100%)'
    },
    {
        id: 'sea-glass',
        name: 'Sea Glass',
        gradient: 'linear-gradient(135deg, #F2FFF9 0%, #C7F2E3 25%, #8FD9C4 50%, #5DA7A2 75%, #2F5D62 100%)'
    },
    {
        id: 'desert-sand',
        name: 'Desert Sand',
        gradient: 'linear-gradient(135deg, #FFF5E1 0%, #F6D6A8 25%, #E8A96D 50%, #B5674D 75%, #5E3023 100%)'
    },
    {
        id: 'aurora-night',
        name: 'Aurora Night',
        gradient: 'linear-gradient(135deg, #0B1033 0%, #3B1E8A 25%, #2E8BC0 50%, #4FFEB4 75%, #D6FFE9 100%)'
    }
];

const THEME_MAP = new Map(THEMES.map((t) => [t.id, t]));
const CUSTOM_ROLES = ['bg', 'surface', 'accent', 'highlight', 'text'];

const DEFAULT_CUSTOM_PALETTE = {
    bg: { r: 22, g: 24, b: 44, a: 1 },
    surface: { r: 35, g: 39, b: 68, a: 0.92 },
    accent: { r: 124, g: 92, b: 255, a: 1 },
    highlight: { r: 255, g: 214, b: 120, a: 1 },
    text: { r: 248, g: 250, b: 252, a: 1 }
};

const CUSTOM_CSS_VAR_NAMES = [
    '--bg-primary',
    '--bg-surface',
    '--bg-surface-hover',
    '--bg-black',
    '--border-color',
    '--border-hover',
    '--text-primary',
    '--text-white',
    '--text-secondary',
    '--text-light',
    '--text-muted',
    '--text-dim',
    '--accent-blue',
    '--accent-blue-hover',
    '--accent-sky',
    '--accent-contrast',
    '--highlight-contrast',
    '--btn-disabled'
];

let serverDefaultTheme = normalizeServerDefaultTheme(window.__DEFAULT_THEME__);
let customPalette = loadCustomPalette();
let activeRole = 'bg';
let colorWheelInstance = null;
let customEditorBound = false;
let isSavingDefaultTheme = false;

function normalizeServerDefaultTheme(raw) {
    const id = typeof raw?.theme_id === 'string' ? raw.theme_id : 'normal';
    const validId = id === 'custom' || THEME_MAP.has(id) ? id : 'normal';
    return {
        theme_id: validId,
        custom_palette: validId === 'custom' && raw?.custom_palette
            ? clonePalette(raw.custom_palette)
            : null,
        custom_vars: validId === 'custom' && raw?.custom_vars
            ? raw.custom_vars
            : null
    };
}

function clonePalette(src) {
    const out = {};
    CUSTOM_ROLES.forEach((role) => {
        const c = src?.[role] || DEFAULT_CUSTOM_PALETTE[role];
        out[role] = {
            r: Math.round(clamp(Number(c.r) || 0, 0, 255)),
            g: Math.round(clamp(Number(c.g) || 0, 0, 255)),
            b: Math.round(clamp(Number(c.b) || 0, 0, 255)),
            a: clamp(Number.isFinite(Number(c.a)) ? Number(c.a) : 1, 0, 1)
        };
    });
    return out;
}

function loadCustomPalette() {
    try {
        const raw = localStorage.getItem(CUSTOM_THEME_STORAGE_KEY);
        if (raw) return clonePalette(JSON.parse(raw));
    } catch {}

    if (serverDefaultTheme?.custom_palette) {
        return clonePalette(serverDefaultTheme.custom_palette);
    }
    return clonePalette(DEFAULT_CUSTOM_PALETTE);
}

function buildCustomGradient(palette) {
    return `linear-gradient(135deg, ${rgbaToCss(palette.highlight)} 0%, ${rgbaToCss(palette.accent)} 35%, ${rgbaToCss(palette.surface)} 70%, ${rgbaToCss(palette.bg)} 100%)`;
}

function computeCustomCssVars(palette) {
    const { bg, surface, accent, highlight, text } = palette;
    const isLightSurface = relativeLuminance(surface) > 0.42;
    const isLightAccent = relativeLuminance(accent) > 0.42;

    const surfaceHover = shiftColorBrightness(surface, isLightSurface ? -0.1 : 0.14);
    const bgBlack = shiftColorBrightness(bg, -0.45);
    const border = mixColors(surface, text, 0.24, Math.max(0.35, surface.a));
    const borderHover = mixColors(accent, highlight, 0.45, 0.85);
    const accentHover = shiftColorBrightness(accent, isLightAccent ? -0.14 : 0.16);
    const btnDisabled = mixColors(bg, surface, 0.55, 0.85);

    return {
        '--bg-primary': rgbaToCss(bg),
        '--bg-surface': rgbaToCss(surface),
        '--bg-surface-hover': rgbaToCss(surfaceHover),
        '--bg-black': rgbaToCss({ ...bgBlack, a: 1 }),
        '--border-color': rgbaToCss(border),
        '--border-hover': rgbaToCss(borderHover),
        '--text-primary': rgbaToCss(text),
        '--text-white': rgbaToCss({ ...text, a: Math.max(text.a, 0.95) }),
        '--text-secondary': rgbaToCss({ ...text, a: text.a * 0.86 }),
        '--text-light': rgbaToCss({ ...text, a: text.a * 0.78 }),
        '--text-muted': rgbaToCss({ ...text, a: text.a * 0.64 }),
        '--text-dim': rgbaToCss({ ...text, a: text.a * 0.46 }),
        '--accent-blue': rgbaToCss(accent),
        '--accent-blue-hover': rgbaToCss(accentHover),
        '--accent-sky': rgbaToCss(highlight),
        '--accent-contrast': getContrastInk(accent),
        '--highlight-contrast': getContrastInk(highlight),
        '--btn-disabled': rgbaToCss(btnDisabled)
    };
}

function applyCustomVarsToDom(palette, { persist = true } = {}) {
    const vars = computeCustomCssVars(palette);
    const rootStyle = document.documentElement.style;
    Object.entries(vars).forEach(([key, val]) => {
        rootStyle.setProperty(key, val);
    });

    if (persist) {
        try {
            localStorage.setItem(CUSTOM_THEME_STORAGE_KEY, JSON.stringify(palette));
            localStorage.setItem(CUSTOM_THEME_VARS_KEY, JSON.stringify(vars));
        } catch {}
    }
}

function clearCustomVarsFromDom() {
    const rootStyle = document.documentElement.style;
    CUSTOM_CSS_VAR_NAMES.forEach((key) => rootStyle.removeProperty(key));
}

export function getSavedTheme() {
    try {
        const stored = localStorage.getItem(THEME_STORAGE_KEY);
        if (stored === 'custom' || THEME_MAP.has(stored)) return stored;
    } catch {}

    return serverDefaultTheme?.theme_id || 'normal';
}

export function getCurrentThemeId() {
    const attr = document.documentElement.getAttribute('data-theme');
    if (attr === 'custom' || (attr && THEME_MAP.has(attr))) return attr;
    return 'normal';
}

function palettesEqual(a, b) {
    if (!a || !b) return false;
    return CUSTOM_ROLES.every((role) => {
        const ca = a[role];
        const cb = b[role];
        if (!ca || !cb) return false;
        return (
            ca.r === cb.r &&
            ca.g === cb.g &&
            ca.b === cb.b &&
            Math.abs(ca.a - cb.a) < 0.005
        );
    });
}

function isCurrentThemeServerDefault() {
    const activeId = getCurrentThemeId();
    if (activeId !== serverDefaultTheme.theme_id) return false;
    if (activeId === 'custom') {
        return palettesEqual(customPalette, serverDefaultTheme.custom_palette);
    }
    return true;
}

function syncDefaultThemeControls() {
    const alreadyDefault = isCurrentThemeServerDefault();

    if (dom.setDefaultThemeBtn) {
        dom.setDefaultThemeBtn.disabled = isSavingDefaultTheme || alreadyDefault;
        dom.setDefaultThemeBtn.classList.toggle('is-saved-default', alreadyDefault);
        dom.setDefaultThemeBtn.textContent = isSavingDefaultTheme
            ? 'Saving Default...'
            : alreadyDefault
                ? 'Current Server Default ✓'
                : 'Set Current as Default';
    }

    if (dom.customSetDefaultBtn) {
        const customIsDefault =
            serverDefaultTheme.theme_id === 'custom' &&
            palettesEqual(customPalette, serverDefaultTheme.custom_palette);
        dom.customSetDefaultBtn.disabled = isSavingDefaultTheme || customIsDefault;
        dom.customSetDefaultBtn.classList.toggle('is-saved-default', customIsDefault);
        dom.customSetDefaultBtn.textContent = isSavingDefaultTheme
            ? 'Saving...'
            : customIsDefault
                ? 'Default ✓'
                : 'Set as Default';
    }

    if (dom.themeOptionsGrid) {
        dom.themeOptionsGrid.querySelectorAll('.theme-swatch-card').forEach((card) => {
            const isDef = card.dataset.themeId === serverDefaultTheme.theme_id;
            card.classList.toggle('is-server-default', isDef);
        });
    }
}

async function handleSetDefaultTheme() {
    if (!state.isAdmin || state.isDemoMode || isSavingDefaultTheme) return;

    const themeId = getCurrentThemeId();
    const payload = {
        theme_id: themeId,
        custom_palette: themeId === 'custom' ? clonePalette(customPalette) : null,
        custom_vars: themeId === 'custom' ? computeCustomCssVars(customPalette) : null
    };

    isSavingDefaultTheme = true;
    syncDefaultThemeControls();

    try {
        const res = await fetch('/api/admin/default-theme', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-api-token': state.serverApiToken
            },
            body: JSON.stringify(payload)
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            throw new Error(data.detail || 'Could not save default theme.');
        }

        serverDefaultTheme = normalizeServerDefaultTheme(data.default_theme || payload);
        window.__DEFAULT_THEME__ = serverDefaultTheme;
    } catch (error) {
        console.error('Set default theme error:', error);
        alert(error.message || 'Could not save default theme.');
    } finally {
        isSavingDefaultTheme = false;
        syncDefaultThemeControls();
    }
}

function updateThemeUI(themeId) {
    const isCustom = themeId === 'custom';
    const theme = isCustom
        ? { id: 'custom', name: 'Custom', gradient: buildCustomGradient(customPalette) }
        : (THEME_MAP.get(themeId) || THEMES[0]);

    if (dom.navThemeSwatch) {
        dom.navThemeSwatch.style.background = theme.gradient;
    }
    if (dom.navThemeBtn) {
        dom.navThemeBtn.title = `Theme: ${theme.name}`;
    }

    if (dom.themeOptionsGrid) {
        dom.themeOptionsGrid.querySelectorAll('.theme-swatch-card').forEach((card) => {
            const isSelected = card.dataset.themeId === theme.id;
            card.classList.toggle('active', isSelected);
            card.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
            if (card.dataset.themeId === 'custom') {
                card.style.background = buildCustomGradient(customPalette);
            }
        });
    }

    syncDefaultThemeControls();
}

function showThemePresetsView() {
    dom.themeCustomView?.classList.add('hidden');
    dom.themePresetsView?.classList.remove('hidden');
}

function showCustomThemeView() {
    dom.themePresetsView?.classList.add('hidden');
    dom.themeCustomView?.classList.remove('hidden');
    initCustomEditor();
    applyTheme('custom');
    syncCustomEditorControls({ syncWheel: true, syncHex: true });
}

function syncRoleDots() {
    dom.customRoleTabs?.forEach((tab) => {
        const role = tab.dataset.role;
        const isSelected = role === activeRole;
        tab.classList.toggle('active', isSelected);
        tab.setAttribute('aria-selected', isSelected ? 'true' : 'false');
        const dot = tab.querySelector('.custom-role-dot');
        if (dot && customPalette[role]) {
            dot.style.backgroundColor = rgbaToCss(customPalette[role]);
        }
    });
}

function syncCustomEditorControls({ syncWheel = true, syncHex = true } = {}) {
    const color = customPalette[activeRole];
    if (!color) return;

    syncRoleDots();

    if (syncWheel && colorWheelInstance) {
        colorWheelInstance.setRgb(color.r, color.g, color.b);
    }

    const alphaPct = Math.round(clamp(color.a, 0, 1) * 100);
    if (dom.customColorPreview) {
        dom.customColorPreview.style.backgroundColor = rgbaToCss(color);
    }
    if (dom.customAlphaTrack) {
        dom.customAlphaTrack.style.background = `linear-gradient(90deg, rgba(${color.r}, ${color.g}, ${color.b}, 0) 0%, rgb(${color.r}, ${color.g}, ${color.b}) 100%)`;
    }
    if (dom.customAlphaSlider) dom.customAlphaSlider.value = String(alphaPct);
    if (dom.customAlphaLabel) dom.customAlphaLabel.textContent = `${alphaPct}%`;

    if (syncHex && dom.customHexInput) {
        dom.customHexInput.value = rgbaToHex(color);
    }
    if (dom.customRInput) dom.customRInput.value = String(color.r);
    if (dom.customGInput) dom.customGInput.value = String(color.g);
    if (dom.customBInput) dom.customBInput.value = String(color.b);
    if (dom.customAInput) dom.customAInput.value = String(alphaPct);
}

function updateActiveRoleColor(nextColor, { syncWheel = false, syncHex = true } = {}) {
    customPalette[activeRole] = {
        r: Math.round(clamp(nextColor.r, 0, 255)),
        g: Math.round(clamp(nextColor.g, 0, 255)),
        b: Math.round(clamp(nextColor.b, 0, 255)),
        a: clamp(nextColor.a, 0, 1)
    };

    if (getCurrentThemeId() !== 'custom') {
        document.documentElement.setAttribute('data-theme', 'custom');
        try {
            localStorage.setItem(THEME_STORAGE_KEY, 'custom');
        } catch {}
    }

    applyCustomVarsToDom(customPalette, { persist: true });
    updateThemeUI('custom');
    syncCustomEditorControls({ syncWheel, syncHex });
}

function initCustomEditor() {
    if (customEditorBound) return;
    customEditorBound = true;

    if (dom.customColorWheel) {
        colorWheelInstance = createColorWheel(dom.customColorWheel, {
            onChange: ({ r, g, b }) => {
                const currentAlpha = customPalette[activeRole]?.a ?? 1;
                updateActiveRoleColor({ r, g, b, a: currentAlpha }, { syncWheel: false, syncHex: true });
            }
        });
    }

    dom.customThemeBackBtn?.addEventListener('click', showThemePresetsView);

    dom.customRoleTabs?.forEach((tab) => {
        tab.addEventListener('click', () => {
            const role = tab.dataset.role;
            if (!CUSTOM_ROLES.includes(role)) return;
            activeRole = role;
            syncCustomEditorControls({ syncWheel: true, syncHex: true });
        });
    });

    dom.customAlphaSlider?.addEventListener('input', () => {
        const pct = clamp(parseInt(dom.customAlphaSlider.value, 10) || 0, 0, 100);
        const cur = customPalette[activeRole];
        updateActiveRoleColor({ ...cur, a: pct / 100 }, { syncWheel: false, syncHex: true });
    });

    const handleRgbInput = () => {
        const cur = customPalette[activeRole];
        const r = clamp(parseInt(dom.customRInput?.value, 10) || 0, 0, 255);
        const g = clamp(parseInt(dom.customGInput?.value, 10) || 0, 0, 255);
        const b = clamp(parseInt(dom.customBInput?.value, 10) || 0, 0, 255);
        updateActiveRoleColor({ r, g, b, a: cur.a }, { syncWheel: true, syncHex: true });
    };
    dom.customRInput?.addEventListener('input', handleRgbInput);
    dom.customGInput?.addEventListener('input', handleRgbInput);
    dom.customBInput?.addEventListener('input', handleRgbInput);

    dom.customAInput?.addEventListener('input', () => {
        const raw = dom.customAInput.value.trim();
        if (raw === '') return;
        const pct = clamp(parseInt(raw, 10) || 0, 0, 100);
        const cur = customPalette[activeRole];
        updateActiveRoleColor({ ...cur, a: pct / 100 }, { syncWheel: false, syncHex: true });
    });

    dom.customHexInput?.addEventListener('input', () => {
        const raw = dom.customHexInput.value.trim();
        const cleaned = raw.replace(/^#/, '');
        if (cleaned.length !== 6 && cleaned.length !== 8) return;
        const parsed = parseHexColor(raw, customPalette[activeRole].a);
        if (parsed) {
            updateActiveRoleColor(parsed, { syncWheel: true, syncHex: false });
        }
    });

    dom.customHexInput?.addEventListener('change', () => {
        const parsed = parseHexColor(dom.customHexInput.value, customPalette[activeRole].a);
        if (parsed) {
            updateActiveRoleColor(parsed, { syncWheel: true, syncHex: true });
        } else {
            syncCustomEditorControls({ syncWheel: false, syncHex: true });
        }
    });

    dom.customAutoPaletteBtn?.addEventListener('click', () => {
        const baseColor = customPalette[activeRole];
        customPalette = generatePaletteFromColor(baseColor);
        applyCustomVarsToDom(customPalette, { persist: true });
        updateThemeUI('custom');
        syncCustomEditorControls({ syncWheel: true, syncHex: true });
    });

    dom.customResetThemeBtn?.addEventListener('click', () => {
        customPalette = clonePalette(DEFAULT_CUSTOM_PALETTE);
        applyCustomVarsToDom(customPalette, { persist: true });
        updateThemeUI('custom');
        syncCustomEditorControls({ syncWheel: true, syncHex: true });
    });

    dom.setDefaultThemeBtn?.addEventListener('click', handleSetDefaultTheme);
    dom.customSetDefaultBtn?.addEventListener('click', handleSetDefaultTheme);
}

export function renderThemeOptions() {
    if (!dom.themeOptionsGrid) return;
    dom.themeOptionsGrid.innerHTML = '';

    const activeId = getCurrentThemeId();

    const makeCard = ({ id, name, gradient, onClick, isCustom = false }) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `theme-swatch-card${id === activeId ? ' active' : ''}${isCustom ? ' theme-swatch-custom' : ''}`;
        btn.dataset.themeId = id;
        btn.style.background = gradient;
        btn.title = name;
        btn.setAttribute('aria-label', `${name} theme`);
        btn.setAttribute('aria-pressed', id === activeId ? 'true' : 'false');

        const labelContent = isCustom
            ? `<span>${name}</span>
               <svg class="theme-swatch-edit-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                   <path d="M12 20h9"></path>
                   <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
               </svg>`
            : name;

        const isServerDefault = id === serverDefaultTheme.theme_id;
        btn.className = `theme-swatch-card${id === activeId ? ' active' : ''}${isCustom ? ' theme-swatch-custom' : ''}${isServerDefault ? ' is-server-default' : ''}`;
        
        btn.innerHTML = `
            <span class="theme-swatch-default-badge">Default</span>
            <span class="theme-swatch-check" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                    <polyline points="20 6 9 17 4 12"></polyline>
                </svg>
            </span>
            <span class="theme-swatch-label">${labelContent}</span>
        `;

        btn.addEventListener('click', onClick);
        return btn;
    };

    THEMES.forEach((theme) => {
        dom.themeOptionsGrid.appendChild(
            makeCard({
                id: theme.id,
                name: theme.name,
                gradient: theme.gradient,
                onClick: () => applyTheme(theme.id)
            })
        );
    });

    dom.themeOptionsGrid.appendChild(
        makeCard({
            id: 'custom',
            name: 'Custom',
            gradient: buildCustomGradient(customPalette),
            isCustom: true,
            onClick: () => showCustomThemeView()
        })
    );
}

export function applyTheme(themeId, { persist = true } = {}) {
    const isCustom = themeId === 'custom';
    const safeId = isCustom || THEME_MAP.has(themeId) ? themeId : 'normal';

    if (safeId === 'normal') {
        clearCustomVarsFromDom();
        document.documentElement.removeAttribute('data-theme');
    } else if (safeId === 'custom') {
        document.documentElement.setAttribute('data-theme', 'custom');
        applyCustomVarsToDom(customPalette, { persist });
    } else {
        clearCustomVarsFromDom();
        document.documentElement.setAttribute('data-theme', safeId);
    }

    if (persist) {
        try {
            localStorage.setItem(THEME_STORAGE_KEY, safeId);
        } catch {}
    }

    updateThemeUI(safeId);
}

export function openThemeModal() {
    if (!dom.themeModal) return;
    if (dom.themeOptionsGrid && dom.themeOptionsGrid.children.length === 0) {
        renderThemeOptions();
    } else {
        updateThemeUI(getCurrentThemeId());
    }
    showThemePresetsView();
    openModal(dom.themeModal);
}

export function initTheme() {
    renderThemeOptions();
    initCustomEditor();
    applyTheme(getSavedTheme(), { persist: false });
}