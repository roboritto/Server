import { dom } from './dom.js';
import { RESUME_MIN_SECONDS, playerState } from './player-state.js';
import { closeVideoTracksMenu } from './player-tracks.js';
import {
    setPrepareOverlay,
    setPlayerError,
    getBestResumeSeconds,
    persistMovieProgress,
    getActivePlaybackSecondsForHandoff,
    saveActivePlaybackProgress,
    refreshCurrentPlayButton
} from './player-helpers.js';

const EXTERNAL_IFRAME_LOAD_TIMEOUT_MS = 12000;

let externalSourceMod = null;
let externalMessageListenerBound = false;
let externalLoadTimeoutTimer = null;
let activeMovieForExternal = null;
let externalResumeGuardSec = 0;
let externalResumeGuardUntil = 0;
const failedServerKeys = new Set(); // `${providerId}:${serverId}`
const failedProviderIds = new Set();
const unsandboxedProviderIds = new Set(); // Remember providers that reject sandbox for this session
let sandboxFallbackBtn = null;

let onStopLocal = () => {};
let onClearActiveDirect = () => {};
let onCloseModal = () => {};
let onVideoEnded = () => {};

export function initExternalCallbacks(callbacks = {}) {
    if (typeof callbacks.onStopLocal === 'function') {
        onStopLocal = callbacks.onStopLocal;
    }
    if (typeof callbacks.onClearActiveDirect === 'function') {
        onClearActiveDirect = callbacks.onClearActiveDirect;
    }
    if (typeof callbacks.onCloseModal === 'function') {
        onCloseModal = callbacks.onCloseModal;
    }
    if (typeof callbacks.onVideoEnded === 'function') {
        onVideoEnded = callbacks.onVideoEnded;
    }
}

export function initPlayerExtensions() {
    playerState.extensionsReadyPromise = (async () => {
        try {
            const res = await fetch('/api/extensions', { cache: 'no-store' });
            if (!res.ok) return;
            const ext = await res.json();
            playerState.hasExternalSubtitles = Boolean(ext?.subtitles);
            if (ext?.sources) {
                try {
                    let mod = await import('./addons/providers.js');
                    if (typeof mod?.getAvailableExternalProviders !== 'function') {
                        mod = await import(`./addons/providers.js?v=${Date.now()}`);
                    }
                    externalSourceMod = mod;
                    refreshCurrentPlayButton();
                } catch (err) {
                    console.error('Failed to load ./addons/providers.js:', err);
                }
            } else {
                console.warn('[/api/extensions] sources=false — static/js/addons/providers.js not found by server.');
            }
        } catch {
            // Static / public build without optional local extensions
        }
    })();
    return playerState.extensionsReadyPromise;
}

export function getAvailableExternalProviders(movie) {
    return externalSourceMod?.getAvailableExternalProviders?.(movie) || [];
}

export function getExternalProviderById(providerId) {
    return externalSourceMod?.getExternalProviderById?.(providerId) || null;
}

export function getProviderShortLabel(provider) {
    return externalSourceMod?.getProviderShortLabel?.(provider) || '';
}

export function resetExternalProviderFailure(providerId) {
    failedProviderIds.delete(providerId);
    Array.from(failedServerKeys).forEach((k) => {
        if (k.startsWith(`${providerId}:`)) failedServerKeys.delete(k);
    });
}

export function setActiveExternalMovie(movie) {
    activeMovieForExternal = movie || null;
}

function ensureSandboxFallbackButton() {
    if (sandboxFallbackBtn) return sandboxFallbackBtn;
    const headerEl = dom.videoPlayerSources?.parentElement;
    if (!headerEl) return null;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'video-sandbox-fallback-btn hidden';
    btn.textContent = 'Blocked? Disable shield';
    btn.title = 'Embed shield is active — click to reload this source without sandbox if playback is blocked';
    btn.addEventListener('click', () => {
        if (
            playerState.playbackMode !== 'iframe' ||
            !activeMovieForExternal ||
            !playerState.activeProviderId
        ) {
            return;
        }
        const provider = getExternalProviderById(playerState.activeProviderId);
        if (!provider) return;

        const handoffSec = getActivePlaybackSecondsForHandoff();
        unsandboxedProviderIds.add(provider.id);
        syncSandboxFallbackButton(false);
        loadExternalProviderSource(
            activeMovieForExternal,
            provider,
            playerState.activeServerId || '',
            { disableSandbox: true, resumeSecondsOverride: handoffSec }
        );
    });

    headerEl.appendChild(btn);
    sandboxFallbackBtn = btn;
    return btn;
}

function syncSandboxFallbackButton(visible) {
    const btn = visible ? ensureSandboxFallbackButton() : sandboxFallbackBtn;
    if (!btn) return;
    btn.classList.toggle('hidden', !visible);
}

function clearExternalLoadTimeout() {
    if (externalLoadTimeoutTimer) {
        clearTimeout(externalLoadTimeoutTimer);
        externalLoadTimeoutTimer = null;
    }
}

export function resetExternalFailoverState() {
    clearExternalLoadTimeout();
    externalResumeGuardSec = 0;
    externalResumeGuardUntil = 0;
    failedServerKeys.clear();
    failedProviderIds.clear();
    dom.videoPlayerSources
        ?.querySelectorAll('.video-source-pill.is-failed')
        .forEach((btn) => btn.classList.remove('is-failed'));

    const providerSelect = dom.videoPlayerSources?.querySelector('.video-provider-select');
    if (providerSelect) {
        providerSelect.classList.remove('is-failed');
        providerSelect.querySelectorAll('option[data-provider-id]').forEach((opt) => {
            if (opt.dataset.baseLabel) {
                opt.textContent = opt.dataset.baseLabel;
            }
        });
    }
}

function syncActiveExternalPill(providerId) {
    if (!dom.videoPlayerSources) return;

    dom.videoPlayerSources.querySelectorAll('.video-source-pill').forEach((btn) => {
        btn.classList.remove('active');
    });

    const providerSelect = dom.videoPlayerSources.querySelector('.video-provider-select');
    if (!providerSelect) return;

    const options = Array.from(providerSelect.querySelectorAll('option[data-provider-id]'));
    options.forEach((opt) => {
        const pid = opt.dataset.providerId || '';
        const baseLabel = opt.dataset.baseLabel || opt.textContent;
        opt.textContent = failedProviderIds.has(pid) ? `${baseLabel} (Failed)` : baseLabel;
    });

    if (providerId) {
        providerSelect.value = providerId;
        providerSelect.classList.add('active');
    }

    const allFailed =
        options.length > 0 &&
        options.every((opt) => failedProviderIds.has(opt.dataset.providerId || ''));
    providerSelect.classList.toggle('is-failed', allFailed);
}

export function failoverToFirstExternalProvider(movie, handoffSec = 0, reason = '') {
    if (!movie) return false;
    const providers = getAvailableExternalProviders(movie);
    const nextProvider = providers.find((p) => !failedProviderIds.has(p.id));
    if (!nextProvider) return false;

    console.warn(
        `[Direct] Falling back to "${getProviderShortLabel(nextProvider)}"${reason ? ` (${reason})` : ''}...`
    );
    syncActiveExternalPill(nextProvider.id);
    loadExternalProviderSource(movie, nextProvider, '', {
        resumeSecondsOverride: handoffSec
    });
    return true;
}

function failoverFromCurrentExternalSource(reason = '') {
    if (
        playerState.playbackMode !== 'iframe' ||
        !activeMovieForExternal ||
        !playerState.activeProviderId
    ) {
        return;
    }

    clearExternalLoadTimeout();

    const handoffSec = getActivePlaybackSecondsForHandoff();
    if (handoffSec >= RESUME_MIN_SECONDS && playerState.activeSourceKey) {
        playerState.lastKnownPlaybackSec = handoffSec;
        persistMovieProgress(
            playerState.movieId,
            playerState.activeSourceKey,
            handoffSec,
            playerState.duration,
            { force: true }
        );
    }

    const currentProvider = getExternalProviderById(playerState.activeProviderId);
    const currentServerId = playerState.activeServerId || '';

    // 0. Retry without sandbox
    if (
        currentProvider?.sandboxFallback &&
        playerState.sandboxActive &&
        !unsandboxedProviderIds.has(currentProvider.id)
    ) {
        unsandboxedProviderIds.add(currentProvider.id);
        syncSandboxFallbackButton(false);
        loadExternalProviderSource(
            activeMovieForExternal,
            currentProvider,
            currentServerId,
            { disableSandbox: true, resumeSecondsOverride: handoffSec }
        );
        return;
    }

    // 1. Try remaining untried servers on the same provider first
    if (currentProvider) {
        failedServerKeys.add(`${currentProvider.id}:${currentServerId}`);
        const servers = Array.isArray(currentProvider.servers) ? currentProvider.servers : [];
        const nextServer = servers.find(
            (srv) => !failedServerKeys.has(`${currentProvider.id}:${srv.id}`)
        );

        if (nextServer) {
            loadExternalProviderSource(activeMovieForExternal, currentProvider, nextServer.id, {
                resumeSecondsOverride: handoffSec
            });
            return;
        }

        failedProviderIds.add(currentProvider.id);
    }

    // 2. Move on to the next untried provider (priority order)
    const providers = getAvailableExternalProviders(activeMovieForExternal);
    const currentIdx = providers.findIndex((p) => p.id === playerState.activeProviderId);
    const orderedCandidates =
        currentIdx >= 0
            ? [...providers.slice(currentIdx + 1), ...providers.slice(0, currentIdx)]
            : providers;

    const nextProvider = orderedCandidates.find((p) => !failedProviderIds.has(p.id));
    if (nextProvider) {
        syncActiveExternalPill(nextProvider.id);
        loadExternalProviderSource(activeMovieForExternal, nextProvider, '', {
            resumeSecondsOverride: handoffSec
        });
        return;
    }

    // 3. Every external provider failed
    syncActiveExternalPill(playerState.activeProviderId);
    setPrepareOverlay(false);
    setPlayerError(
        reason
            ? `All external streaming sources failed (${reason}). Try another source manually or download the movie.`
            : 'All external streaming sources failed to respond for this movie. Try another source manually or download the movie.'
    );
}

function isMessageFromActiveExternalIframe(event) {
    const iframeWin = dom.externalVideoIframe?.contentWindow;
    if (iframeWin && event.source === iframeWin) {
        return true;
    }
    if (!playerState.activeProviderOrigin || !event.origin) {
        return false;
    }
    if (event.origin === playerState.activeProviderOrigin) {
        return true;
    }
    try {
        const expectedRoot = new URL(playerState.activeProviderOrigin).hostname
            .replace(/^www\./i, '')
            .toLowerCase()
            .split('.')
            .slice(-2)
            .join('.');
        const actualRoot = new URL(event.origin).hostname
            .replace(/^www\./i, '')
            .toLowerCase()
            .split('.')
            .slice(-2)
            .join('.');
        return Boolean(expectedRoot && expectedRoot === actualRoot);
    } catch {
        return false;
    }
}

function handleExternalPlayerMessage(event) {
    if (
        playerState.playbackMode !== 'iframe' ||
        !playerState.activeProviderId ||
        !dom.videoPlayerModal ||
        dom.videoPlayerModal.classList.contains('hidden')
    ) {
        return;
    }

    if (!isMessageFromActiveExternalIframe(event)) {
        return;
    }

    const provider = getExternalProviderById(playerState.activeProviderId);
    const parsed = provider?.parseMessage?.(event);
    if (!parsed) return;

    if (parsed.movieId && String(parsed.movieId) !== String(playerState.movieId)) {
        return;
    }

    if (parsed.kind === 'ready') {
        clearExternalLoadTimeout();
        syncSandboxFallbackButton(false);
        setPrepareOverlay(false);
        return;
    }

    if (parsed.kind === 'error') {
        failoverFromCurrentExternalSource(parsed.message || 'provider reported error');
        return;
    }

    if (parsed.kind === 'exit') {
        const exitPos =
            parsed.currentTime >= RESUME_MIN_SECONDS
                ? parsed.currentTime
                : playerState.lastKnownPlaybackSec;
        if (exitPos >= RESUME_MIN_SECONDS && playerState.activeSourceKey) {
            playerState.lastKnownPlaybackSec = exitPos;
            persistMovieProgress(
                playerState.movieId,
                playerState.activeSourceKey,
                exitPos,
                playerState.duration,
                { force: true }
            );
        }
        clearExternalLoadTimeout();
        onCloseModal();
        return;
    }

    if (parsed.kind === 'ended') {
        playerState.lastKnownPlaybackSec = 0;
        persistMovieProgress(
            playerState.movieId,
            playerState.activeSourceKey,
            0,
            parsed.duration || playerState.duration,
            { force: true }
        );
        refreshCurrentPlayButton();
        onVideoEnded();
        return;
    }

    if (parsed.kind === 'progress') {
        clearExternalLoadTimeout();
        syncSandboxFallbackButton(false);
        if (parsed.duration > 0) playerState.duration = parsed.duration;
        if (parsed.currentTime > 0 && playerState.activeSourceKey) {
            const withinStartupGuard =
                externalResumeGuardSec >= RESUME_MIN_SECONDS &&
                Date.now() < externalResumeGuardUntil &&
                parsed.currentTime < 5;
            if (!withinStartupGuard) {
                if (parsed.currentTime >= 5) {
                    externalResumeGuardSec = 0;
                }
                playerState.lastKnownPlaybackSec = parsed.currentTime;
                persistMovieProgress(
                    playerState.movieId,
                    playerState.activeSourceKey,
                    parsed.currentTime,
                    playerState.duration
                );
            }
        }
    }
}

function ensureExternalMessageListener() {
    if (externalMessageListenerBound) return;
    externalMessageListenerBound = true;
    window.addEventListener('message', handleExternalPlayerMessage);
}

function renderProviderServerSelector(provider, movie, activeServerId) {
    if (!dom.videoServerSelect) return;
    const servers = Array.isArray(provider?.servers) ? provider.servers : [];

    if (servers.length <= 1) {
        dom.videoServerSelect.classList.add('hidden');
        dom.videoServerSelect.innerHTML = '';
        dom.videoServerSelect.onchange = null;
        return;
    }

    dom.videoServerSelect.innerHTML = '';
    servers.forEach((srv) => {
        const opt = document.createElement('option');
        opt.value = srv.id;
        opt.textContent = srv.label;
        opt.selected = srv.id === activeServerId;
        dom.videoServerSelect.appendChild(opt);
    });

    dom.videoServerSelect.onchange = () => {
        const handoffSec = getActivePlaybackSecondsForHandoff();
        loadExternalProviderSource(movie, provider, dom.videoServerSelect.value, {
            resumeSecondsOverride: handoffSec
        });
    };
    dom.videoServerSelect.classList.remove('hidden');
}

export function stopExternalIframePlayback() {
    clearExternalLoadTimeout();
    externalResumeGuardSec = 0;
    externalResumeGuardUntil = 0;
    playerState.activeProviderId = '';
    playerState.activeProviderOrigin = '';
    playerState.activeServerId = '';
    playerState.activeSourceKey = '';
    playerState.sandboxActive = false;
    syncSandboxFallbackButton(false);

    dom.videoPlayerModal?.classList.remove('is-iframe-mode');

    const providerSelect = dom.videoPlayerSources?.querySelector('.video-provider-select');
    if (providerSelect) {
        providerSelect.classList.remove('active');
        const placeholderOpt = providerSelect.querySelector('option[value=""]');
        if (placeholderOpt) {
            providerSelect.value = '';
        }
    }

    if (dom.videoServerSelect) {
        dom.videoServerSelect.classList.add('hidden');
        dom.videoServerSelect.innerHTML = '';
        dom.videoServerSelect.onchange = null;
    }
    if (dom.externalVideoIframe) {
        dom.externalVideoIframe.classList.add('hidden');
        dom.externalVideoIframe.removeAttribute('sandbox');
        dom.externalVideoIframe.src = 'about:blank';
        dom.externalVideoIframe.removeAttribute('src');
    }
}

export async function loadExternalProviderSource(
    movie,
    provider,
    serverId = '',
    { disableSandbox = false, resumeSecondsOverride = null } = {}
) {
    if (!dom.externalVideoIframe || !movie || !provider) return;

    saveActivePlaybackProgress({ force: true });

    ensureExternalMessageListener();
    clearExternalLoadTimeout();
    const requestId = ++playerState.streamRequestId;
    onStopLocal();
    onClearActiveDirect();
    closeVideoTracksMenu();

    activeMovieForExternal = movie;

    const servers = Array.isArray(provider.servers) ? provider.servers : [];
    const chosenServer =
        servers.find((s) => s.id === serverId)?.id ||
        servers.find((s) => !failedServerKeys.has(`${provider.id}:${s.id}`))?.id ||
        servers[0]?.id ||
        '';

    const shouldDisableSandbox = Boolean(
        disableSandbox || unsandboxedProviderIds.has(provider.id)
    );

    playerState.playbackMode = 'iframe';
    playerState.movieId = String(movie.movie_id);
    playerState.filePath = '';
    playerState.ticket = '';
    playerState.duration = 0;
    playerState.activeProviderId = provider.id;
    playerState.activeServerId = chosenServer;
    playerState.activeSourceKey = `external:${provider.id}`;
    playerState.sandboxActive = false;
    syncSandboxFallbackButton(false);

    dom.videoPlayerModal?.classList.add('is-iframe-mode');
    syncActiveExternalPill(provider.id);
    renderProviderServerSelector(provider, movie, chosenServer);
    setPlayerError('');
    setPrepareOverlay(
        true,
        shouldDisableSandbox
            ? `Retrying ${getProviderShortLabel(provider)} without embed shield...`
            : `Connecting to ${getProviderShortLabel(provider)}...`,
        35
    );

    try {
        const resumeSeconds =
            resumeSecondsOverride !== null && resumeSecondsOverride >= RESUME_MIN_SECONDS
                ? resumeSecondsOverride
                : getBestResumeSeconds(movie.movie_id, playerState.activeSourceKey, 0);

        playerState.lastKnownPlaybackSec = resumeSeconds;
        externalResumeGuardSec = resumeSeconds;
        externalResumeGuardUntil = resumeSeconds >= RESUME_MIN_SECONDS ? Date.now() + 6000 : 0;

        const resolved = await provider.resolveSource({
            movie,
            server: chosenServer,
            resumeSeconds,
            disableSandbox: shouldDisableSandbox
        });
        if (requestId !== playerState.streamRequestId) return;

        if (!resolved?.url) {
            failoverFromCurrentExternalSource('empty stream url');
            return;
        }

        playerState.activeProviderOrigin = resolved.origin || new URL(resolved.url).origin;
        playerState.sandboxActive = Boolean(resolved.sandbox);

        // Clear src before updating sandbox so Chromium/WebKit always apply the new sandbox flags
        dom.externalVideoIframe.onload = null;
        dom.externalVideoIframe.onerror = null;
        dom.externalVideoIframe.removeAttribute('src');

        if (resolved.allow) {
            dom.externalVideoIframe.setAttribute('allow', resolved.allow);
        }
        if (resolved.referrerPolicy) {
            dom.externalVideoIframe.setAttribute('referrerpolicy', resolved.referrerPolicy);
        }
        if (resolved.sandbox) {
            dom.externalVideoIframe.setAttribute('sandbox', resolved.sandbox);
        } else {
            dom.externalVideoIframe.removeAttribute('sandbox');
        }

        syncSandboxFallbackButton(Boolean(playerState.sandboxActive && provider.sandboxFallback));
        dom.externalVideoIframe.classList.remove('hidden');

        dom.externalVideoIframe.onload = () => {
            if (requestId !== playerState.streamRequestId) return;
            clearExternalLoadTimeout();
            setPrepareOverlay(false);
            provider.onIframeLoad?.(dom.externalVideoIframe, {
                movie,
                resumeSeconds,
                origin: playerState.activeProviderOrigin
            });
        };

        dom.externalVideoIframe.onerror = () => {
            if (requestId !== playerState.streamRequestId) return;
            failoverFromCurrentExternalSource('iframe load error');
        };

        externalLoadTimeoutTimer = setTimeout(() => {
            if (requestId !== playerState.streamRequestId) return;
            failoverFromCurrentExternalSource('connection timed out');
        }, EXTERNAL_IFRAME_LOAD_TIMEOUT_MS);

        dom.externalVideoIframe.src = resolved.url;
    } catch (error) {
        if (requestId !== playerState.streamRequestId) return;
        console.error('External stream load error:', error);
        failoverFromCurrentExternalSource(error.message || 'resolve exception');
    }
}