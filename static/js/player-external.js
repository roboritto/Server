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

const ONLINE_IFRAME_LOAD_TIMEOUT_MS = 12000;

let externalSourceMod = null;
let onlineMessageListenerBound = false;
let onlineLoadTimeoutTimer = null;
let activeMovieForOnline = null;
let onlineResumeGuardSec = 0;
let onlineResumeGuardUntil = 0;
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
            const res = await fetch('/api/extensions');
            if (!res.ok) return;
            const ext = await res.json();
            playerState.hasExternalSubtitles = Boolean(ext?.subtitles);
            if (ext?.sources) {
                externalSourceMod = await import('./addons/providers.js');
                refreshCurrentPlayButton();
            }
        } catch {
            // Static / public build without optional local extensions
        }
    })();
    return playerState.extensionsReadyPromise;
}

export function getAvailableOnlineProviders(movie) {
    return externalSourceMod?.getAvailableOnlineProviders?.(movie) || [];
}

export function getOnlineProviderById(providerId) {
    return externalSourceMod?.getOnlineProviderById?.(providerId) || null;
}

export function getProviderShortLabel(provider) {
    return externalSourceMod?.getProviderShortLabel?.(provider) || '';
}

export function isOnlineProviderFailed(providerId) {
    return failedProviderIds.has(providerId);
}

export function resetOnlineProviderFailure(providerId) {
    failedProviderIds.delete(providerId);
    Array.from(failedServerKeys).forEach((k) => {
        if (k.startsWith(`${providerId}:`)) failedServerKeys.delete(k);
    });
}

export function setActiveOnlineMovie(movie) {
    activeMovieForOnline = movie || null;
}

function ensureSandboxFallbackButton() {
    if (sandboxFallbackBtn) return sandboxFallbackBtn;
    const headerEl = dom.videoPlayerSources?.parentElement;
    if (!headerEl) return null;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'video-sandbox-fallback-btn hidden';
    btn.textContent = 'Blocked? Disable shield';
    btn.title = 'Popup shield is active — click to reload this provider without sandbox if playback is blocked';
    btn.addEventListener('click', () => {
        if (
            playerState.playbackMode !== 'iframe' ||
            !activeMovieForOnline ||
            !playerState.activeProviderId
        ) {
            return;
        }
        const provider = getOnlineProviderById(playerState.activeProviderId);
        if (!provider) return;

        const handoffSec = getActivePlaybackSecondsForHandoff();
        unsandboxedProviderIds.add(provider.id);
        syncSandboxFallbackButton(false);
        loadOnlineProviderSource(
            activeMovieForOnline,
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

function clearOnlineLoadTimeout() {
    if (onlineLoadTimeoutTimer) {
        clearTimeout(onlineLoadTimeoutTimer);
        onlineLoadTimeoutTimer = null;
    }
}

export function resetOnlineFailoverState() {
    clearOnlineLoadTimeout();
    onlineResumeGuardSec = 0;
    onlineResumeGuardUntil = 0;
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

function syncActiveOnlinePill(providerId) {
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

export function failoverToFirstOnlineProvider(movie, handoffSec = 0, reason = '') {
    if (!movie) return false;
    const providers = getAvailableOnlineProviders(movie);
    const nextProvider = providers.find((p) => !failedProviderIds.has(p.id));
    if (!nextProvider) return false;

    console.warn(
        `[Direct] Falling back to "${getProviderShortLabel(nextProvider)}"${reason ? ` (${reason})` : ''}...`
    );
    syncActiveOnlinePill(nextProvider.id);
    loadOnlineProviderSource(movie, nextProvider, '', {
        resumeSecondsOverride: handoffSec
    });
    return true;
}

function failoverFromCurrentOnlineSource(reason = '') {
    if (
        playerState.playbackMode !== 'iframe' ||
        !activeMovieForOnline ||
        !playerState.activeProviderId
    ) {
        return;
    }

    clearOnlineLoadTimeout();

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

    const currentProvider = getOnlineProviderById(playerState.activeProviderId);
    const currentServerId = playerState.activeServerId || '';

    // 0. Retry without sandbox
    if (
        currentProvider?.sandboxFallback &&
        playerState.sandboxActive &&
        !unsandboxedProviderIds.has(currentProvider.id)
    ) {
        unsandboxedProviderIds.add(currentProvider.id);
        syncSandboxFallbackButton(false);
        loadOnlineProviderSource(
            activeMovieForOnline,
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
            loadOnlineProviderSource(activeMovieForOnline, currentProvider, nextServer.id, {
                resumeSecondsOverride: handoffSec
            });
            return;
        }

        failedProviderIds.add(currentProvider.id);
    }

    // 2. Move on to the next untried provider (ad-free first)
    const providers = getAvailableOnlineProviders(activeMovieForOnline);
    const currentIdx = providers.findIndex((p) => p.id === playerState.activeProviderId);
    const orderedCandidates =
        currentIdx >= 0
            ? [...providers.slice(currentIdx + 1), ...providers.slice(0, currentIdx)]
            : providers;

    const nextProvider = orderedCandidates.find((p) => !failedProviderIds.has(p.id));
    if (nextProvider) {
        syncActiveOnlinePill(nextProvider.id);
        loadOnlineProviderSource(activeMovieForOnline, nextProvider, '', {
            resumeSecondsOverride: handoffSec
        });
        return;
    }

    // 3. Every online provider failed
    syncActiveOnlinePill(playerState.activeProviderId);
    setPrepareOverlay(false);
    setPlayerError(
        reason
            ? `All online streaming sources failed (${reason}). Try another source manually or download the movie.`
            : 'All online streaming sources failed to respond for this movie. Try another source manually or download the movie.'
    );
}

function isMessageFromActiveOnlineIframe(event) {
    const iframeWin = dom.onlineVideoIframe?.contentWindow;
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

function handleOnlinePlayerMessage(event) {
    if (
        playerState.playbackMode !== 'iframe' ||
        !playerState.activeProviderId ||
        !dom.videoPlayerModal ||
        dom.videoPlayerModal.classList.contains('hidden')
    ) {
        return;
    }

    if (!isMessageFromActiveOnlineIframe(event)) {
        return;
    }

    const provider = getOnlineProviderById(playerState.activeProviderId);
    const parsed = provider?.parseMessage?.(event);
    if (!parsed) return;

    if (parsed.movieId && String(parsed.movieId) !== String(playerState.movieId)) {
        return;
    }

    if (parsed.kind === 'ready') {
        clearOnlineLoadTimeout();
        syncSandboxFallbackButton(false);
        setPrepareOverlay(false);
        return;
    }

    if (parsed.kind === 'error') {
        failoverFromCurrentOnlineSource(parsed.message || 'provider reported error');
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
        clearOnlineLoadTimeout();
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
        clearOnlineLoadTimeout();
        syncSandboxFallbackButton(false);
        if (parsed.duration > 0) playerState.duration = parsed.duration;
        if (parsed.currentTime > 0 && playerState.activeSourceKey) {
            const withinStartupGuard =
                onlineResumeGuardSec >= RESUME_MIN_SECONDS &&
                Date.now() < onlineResumeGuardUntil &&
                parsed.currentTime < 5;
            if (!withinStartupGuard) {
                if (parsed.currentTime >= 5) {
                    onlineResumeGuardSec = 0;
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

function ensureOnlineMessageListener() {
    if (onlineMessageListenerBound) return;
    onlineMessageListenerBound = true;
    window.addEventListener('message', handleOnlinePlayerMessage);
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
        loadOnlineProviderSource(movie, provider, dom.videoServerSelect.value, {
            resumeSecondsOverride: handoffSec
        });
    };
    dom.videoServerSelect.classList.remove('hidden');
}

export function stopOnlineIframePlayback() {
    clearOnlineLoadTimeout();
    onlineResumeGuardSec = 0;
    onlineResumeGuardUntil = 0;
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
    if (dom.onlineVideoIframe) {
        dom.onlineVideoIframe.classList.add('hidden');
        dom.onlineVideoIframe.removeAttribute('sandbox');
        dom.onlineVideoIframe.src = 'about:blank';
        dom.onlineVideoIframe.removeAttribute('src');
    }
}

export async function loadOnlineProviderSource(
    movie,
    provider,
    serverId = '',
    { disableSandbox = false, resumeSecondsOverride = null } = {}
) {
    if (!dom.onlineVideoIframe || !movie || !provider) return;

    saveActivePlaybackProgress({ force: true });

    ensureOnlineMessageListener();
    clearOnlineLoadTimeout();
    const requestId = ++playerState.streamRequestId;
    onStopLocal();
    onClearActiveDirect();
    closeVideoTracksMenu();

    activeMovieForOnline = movie;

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
    playerState.activeSourceKey = `online:${provider.id}`;
    playerState.sandboxActive = false;
    syncSandboxFallbackButton(false);

    dom.videoPlayerModal?.classList.add('is-iframe-mode');
    syncActiveOnlinePill(provider.id);
    renderProviderServerSelector(provider, movie, chosenServer);
    setPlayerError('');
    setPrepareOverlay(
        true,
        shouldDisableSandbox
            ? `Retrying ${getProviderShortLabel(provider)} without popup shield...`
            : `Connecting to ${getProviderShortLabel(provider)}...`,
        35
    );

    try {
        const resumeSeconds =
            resumeSecondsOverride !== null && resumeSecondsOverride >= RESUME_MIN_SECONDS
                ? resumeSecondsOverride
                : getBestResumeSeconds(movie.movie_id, playerState.activeSourceKey, 0);

        playerState.lastKnownPlaybackSec = resumeSeconds;
        onlineResumeGuardSec = resumeSeconds;
        onlineResumeGuardUntil = resumeSeconds >= RESUME_MIN_SECONDS ? Date.now() + 6000 : 0;

        const resolved = await provider.resolveSource({
            movie,
            server: chosenServer,
            resumeSeconds,
            disableSandbox: shouldDisableSandbox
        });
        if (requestId !== playerState.streamRequestId) return;

        if (!resolved?.url) {
            failoverFromCurrentOnlineSource('empty stream url');
            return;
        }

        playerState.activeProviderOrigin = resolved.origin || new URL(resolved.url).origin;
        playerState.sandboxActive = Boolean(resolved.sandbox);

        // Clear src before updating sandbox so Chromium/WebKit always apply the new sandbox flags
        dom.onlineVideoIframe.onload = null;
        dom.onlineVideoIframe.onerror = null;
        dom.onlineVideoIframe.removeAttribute('src');

        if (resolved.allow) {
            dom.onlineVideoIframe.setAttribute('allow', resolved.allow);
        }
        if (resolved.referrerPolicy) {
            dom.onlineVideoIframe.setAttribute('referrerpolicy', resolved.referrerPolicy);
        }
        if (resolved.sandbox) {
            dom.onlineVideoIframe.setAttribute('sandbox', resolved.sandbox);
        } else {
            dom.onlineVideoIframe.removeAttribute('sandbox');
        }

        syncSandboxFallbackButton(Boolean(playerState.sandboxActive && provider.sandboxFallback));
        dom.onlineVideoIframe.classList.remove('hidden');

        dom.onlineVideoIframe.onload = () => {
            if (requestId !== playerState.streamRequestId) return;
            clearOnlineLoadTimeout();
            setPrepareOverlay(false);
            provider.onIframeLoad?.(dom.onlineVideoIframe, {
                movie,
                resumeSeconds,
                origin: playerState.activeProviderOrigin
            });
        };

        dom.onlineVideoIframe.onerror = () => {
            if (requestId !== playerState.streamRequestId) return;
            failoverFromCurrentOnlineSource('iframe load error');
        };

        onlineLoadTimeoutTimer = setTimeout(() => {
            if (requestId !== playerState.streamRequestId) return;
            failoverFromCurrentOnlineSource('connection timed out');
        }, ONLINE_IFRAME_LOAD_TIMEOUT_MS);

        dom.onlineVideoIframe.src = resolved.url;
    } catch (error) {
        if (requestId !== playerState.streamRequestId) return;
        console.error('Online stream load error:', error);
        failoverFromCurrentOnlineSource(error.message || 'resolve exception');
    }
}