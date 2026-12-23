import { state } from './state.js';
import { dom } from './dom.js';
import { parseLinkArray, sleep } from './utils.js';
import { openModal, closeModal } from './navigation.js';
import {
    VIDEO_SEEK_STEP_SECONDS,
    FULLSCREEN_CONTROLS_HIDE_MS,
    SHARED_MOVIE_PROGRESS_KEY,
    RESUME_MIN_SECONDS,
    RESUME_COMPLETE_RATIO,
    PROGRESS_SAVE_INTERVAL_MS,
    PLAYER_PLAY_SVG,
    PLAYER_PAUSE_SVG,
    PLAYER_VOL_ON_SVG,
    PLAYER_VOL_OFF_SVG,
    PLAYER_FS_ENTER_SVG,
    PLAYER_FS_EXIT_SVG,
    playerState,
    isIosDevice,
    isMobileOsDevice,
    isHttpLink,
    getDirectVideoExtension,
    isDirectVideoUrl,
    isLinkFlaggedBroken,
    formatVideoTime,
    syncSeekBarMetrics
} from './player-state.js';
import {
    getResumeSecondsForSource,
    updatePlayButtonForMovie as updateLocalPlayButtonForMovie,
    persistWatchProgress,
    saveCurrentPlaybackProgress,
    hideResumeBanner,
    showResumeBanner
} from './player-progress.js';
import {
    initTrackCallbacks,
    clearVideoSubtitleTracks,
    isTracksMenuOpen,
    closeVideoTracksMenu,
    toggleVideoTracksMenu,
    renderVideoTracksMenu,
    renderMobileHeaderTrackSelectors,
    applySelectedSubtitleTrack,
    handleManualSrtUpload,
    fetchCachedOnlineSubtitles,
    tryAutoResolveBurnSubtitle
} from './player-tracks.js';

let externalSourceMod = null;

function getAvailableOnlineProviders(movie) {
    return externalSourceMod?.getAvailableOnlineProviders?.(movie) || [];
}

function getOnlineProviderById(providerId) {
    return externalSourceMod?.getOnlineProviderById?.(providerId) || null;
}

function getProviderShortLabel(provider) {
    return externalSourceMod?.getProviderShortLabel?.(provider) || '';
}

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

export {
    isTracksMenuOpen,
    closeVideoTracksMenu,
    toggleVideoTracksMenu,
    handleManualSrtUpload
};

const PREPARE_POLL_MS = 700;

const PLAYER_VIDEO_BW_SVG = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="12" r="9"></circle>
        <path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor" stroke="none"></path>
    </svg>
`;
const PLAYER_VIDEO_COLOR_SVG = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="8.5" r="4.5"></circle>
        <circle cx="8.5" cy="14.5" r="4.5"></circle>
        <circle cx="15.5" cy="14.5" r="4.5"></circle>
    </svg>
`;

let activePrepareJobId = '';
let isVideoColorForced = false;
let fullscreenControlsTimer = null;
let isHoveringVideoControls = false;
let controlsRevealedByTouchAt = 0;
let activeHlsInstance = null;

function stopRemoteHlsPlayback({ keepCaching = true } = {}) {
    playerState.remoteHlsOffsetSec = 0;
    playerState.remoteHlsIsVod = false;
    if (activeHlsInstance) {
        try {
            activeHlsInstance.destroy();
        } catch {}
        activeHlsInstance = null;
    }
    if (playerState.remoteHlsSessionId && playerState.ticket) {
        const sid = playerState.remoteHlsSessionId;
        const tkt = playerState.ticket;
        const keepParam = keepCaching ? '&keep_caching=1' : '';
        playerState.remoteHlsSessionId = '';
        fetch(
            `/api/remote-stream/hls/stop?session_id=${encodeURIComponent(sid)}&ticket=${encodeURIComponent(tkt)}${keepParam}`,
            { method: 'POST', keepalive: true }
        ).catch(() => {});
    } else {
        playerState.remoteHlsSessionId = '';
    }
}

let activeDirectMovie = null;
let activeDirectUrls = [];
let activeDirectUrl = '';
const failedDirectUrls = new Set();

function getPlayableLinksForMovie(movie) {
    const allLinks = parseLinkArray(movie?.link).filter(
        (entry) => !isLinkFlaggedBroken(movie?.movie_id, entry, state.brokenLinks)
    );
    const localPaths = state.isDemoMode
        ? []
        : allLinks.filter((entry) => !isHttpLink(entry));
    const directUrls = allLinks.filter((entry) => isDirectVideoUrl(entry));
    return { localPaths, directUrls };
}

function hideServerSelect() {
    if (!dom.videoServerSelect) return;
    dom.videoServerSelect.classList.add('hidden');
    dom.videoServerSelect.innerHTML = '';
    dom.videoServerSelect.onchange = null;
}

function formatDirectLinkOptionLabel(url, index, isFailed = false) {
    let host = '';
    let fileName = '';
    try {
        const parsed = new URL(url);
        host = parsed.hostname.replace(/^www\./i, '');
        const lastSeg = decodeURIComponent(
            parsed.pathname.split('/').filter(Boolean).pop() || ''
        );
        if (lastSeg) fileName = lastSeg;
    } catch {}

    let shortName = fileName || host || `Link ${index + 1}`;
    if (shortName.length > 34) {
        shortName = `${shortName.slice(0, 18)}...${shortName.slice(-13)}`;
    }
    const base =
        host && fileName
            ? `${index + 1}. ${host} — ${shortName}`
            : `${index + 1}. ${shortName}`;
    return isFailed ? `${base} (Failed)` : base;
}

function syncDirectSourcePillState(markActive = false) {
    if (!dom.videoPlayerSources) return;
    const directPill = dom.videoPlayerSources.querySelector(
        '.video-source-pill[data-source-type="direct"]'
    );
    if (!directPill) return;

    const allFailed =
        activeDirectUrls.length > 0 &&
        activeDirectUrls.every((url) => failedDirectUrls.has(url));
    directPill.classList.toggle('is-failed', allFailed);

    if (markActive) {
        dom.videoPlayerSources
            .querySelectorAll('.video-source-pill')
            .forEach((btn) => btn.classList.remove('active'));
        directPill.classList.add('active');
    }
}

function renderDirectLinkSelector(movie, directUrls, currentUrl) {
    if (!dom.videoServerSelect) return;
    const urls = Array.isArray(directUrls) ? directUrls : [];

    if (urls.length <= 1) {
        hideServerSelect();
        return;
    }

    dom.videoServerSelect.innerHTML = '';
    urls.forEach((url, idx) => {
        const opt = document.createElement('option');
        opt.value = url;
        opt.textContent = formatDirectLinkOptionLabel(url, idx, failedDirectUrls.has(url));
        opt.selected = url === currentUrl;
        dom.videoServerSelect.appendChild(opt);
    });

    dom.videoServerSelect.onchange = () => {
        const pickedUrl = dom.videoServerSelect.value;
        if (!pickedUrl) return;
        const handoffSec = getActivePlaybackSecondsForHandoff();
        failedDirectUrls.delete(pickedUrl);
        syncDirectSourcePillState(true);
        loadDirectRemoteVideoSource(movie.movie_id, pickedUrl, {
            movie,
            directUrls: urls,
            resumeSecondsOverride: handoffSec
        });
    };
    dom.videoServerSelect.classList.remove('hidden');
}

function failoverFromCurrentDirectSource(reason = '') {
    if (playerState.playbackMode !== 'local' || !activeDirectUrl) return false;

    const handoffSec = getActivePlaybackSecondsForHandoff();
    if (handoffSec >= RESUME_MIN_SECONDS) {
        playerState.lastKnownPlaybackSec = handoffSec;
        persistMovieProgress(
            playerState.movieId,
            activeDirectUrl,
            handoffSec,
            getEffectiveMediaDuration(),
            { force: true }
        );
    }

    const failedUrl = activeDirectUrl;
    failedDirectUrls.add(failedUrl);

    // 1. Cycle to the next untried non-broken direct link
    const currentIdx = activeDirectUrls.indexOf(failedUrl);
    const orderedUrls =
        currentIdx >= 0
            ? [...activeDirectUrls.slice(currentIdx + 1), ...activeDirectUrls.slice(0, currentIdx)]
            : activeDirectUrls;

    const nextUrl = orderedUrls.find((url) => !failedDirectUrls.has(url));
    if (nextUrl && activeDirectMovie) {
        const nextNum = activeDirectUrls.indexOf(nextUrl) + 1;
        console.warn(
            `[Direct] Link ${currentIdx + 1} failed (${reason}). Cycling to Direct link ${nextNum}/${activeDirectUrls.length}...`
        );
        loadDirectRemoteVideoSource(activeDirectMovie.movie_id, nextUrl, {
            movie: activeDirectMovie,
            directUrls: activeDirectUrls,
            statusMessage: `Direct link ${currentIdx + 1} failed — trying ${nextNum}/${activeDirectUrls.length}...`,
            resumeSecondsOverride: handoffSec
        });
        return true;
    }

    // 2. All direct links failed -> mark Direct pill failed and move to the first online provider
    syncDirectSourcePillState(false);
    renderDirectLinkSelector(activeDirectMovie, activeDirectUrls, failedUrl);

    if (activeDirectMovie) {
        const providers = getAvailableOnlineProviders(activeDirectMovie);
        const nextProvider = providers.find((p) => !failedProviderIds.has(p.id));
        if (nextProvider) {
            console.warn(
                `[Direct] All ${activeDirectUrls.length} direct link(s) failed (${reason}). Failing over to "${getProviderShortLabel(nextProvider)}"...`
            );
            syncActiveOnlinePill(nextProvider.id);
            loadOnlineProviderSource(activeDirectMovie, nextProvider, '', {
                resumeSecondsOverride: handoffSec
            });
            return true;
        }
    }

    // 3. No fallback providers available
    setPrepareOverlay(false);
    playerState.isLoadingSource = false;
    setPlayerError(
        reason
            ? `All direct links failed (${reason}). Try downloading the movie instead.`
            : 'All direct links failed to play. Try downloading the movie instead.'
    );
    return false;
}

initTrackCallbacks({
    onReloadStream: reloadStreamForTrackChange,
    onControlsActivity: showFullscreenControls
});

// --- UI Helpers ---
function setPrepareOverlay(visible, statusText = '', percent = 0, { showCancel = false } = {}) {
    if (!dom.videoPrepareOverlay) return;
    dom.videoPrepareOverlay.classList.toggle('hidden', !visible);
    if (!visible) {
        dom.videoPrepareHint?.classList.add('hidden');
        dom.videoPrepareCancelBtn?.classList.add('hidden');
        return;
    }

    const clamped = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
    if (dom.videoPrepareStatus && statusText) {
        dom.videoPrepareStatus.textContent = statusText;
    }
    if (dom.videoPrepareBarFill) {
        dom.videoPrepareBarFill.style.width = `${clamped}%`;
    }
    if (dom.videoPreparePercent) {
        dom.videoPreparePercent.textContent = `${clamped}%`;
    }
    dom.videoPrepareHint?.classList.toggle('hidden', !showCancel);
    dom.videoPrepareCancelBtn?.classList.toggle('hidden', !showCancel);
}

function setPlayerError(message = '') {
    if (!dom.videoPlayerError) return;
    dom.videoPlayerError.textContent = message;
    dom.videoPlayerError.classList.toggle('hidden', !message);
}

function notifyServerCancelPrepare(ticket) {
    if (!ticket) return;
    fetch(`/api/local-files/stream-stop?ticket=${encodeURIComponent(ticket)}`, {
        method: 'POST',
        keepalive: true
    }).catch(() => {});
}

export function updatePlayButtonForMovie(movie) {
    updateLocalPlayButtonForMovie(movie);
    if (!dom.openPlayModalBtn || !movie) return;

    const { localPaths, directUrls } = getPlayableLinksForMovie(movie);
    const onlineProviders = getAvailableOnlineProviders(movie);

    if (localPaths.length > 0) {
        const resumeSec = getBestResumeSeconds(movie.movie_id, localPaths[0], 0);
        const labelSpan = dom.openPlayModalBtn.querySelector('span');
        if (labelSpan && resumeSec >= RESUME_MIN_SECONDS) {
            labelSpan.textContent = 'Resume';
            dom.openPlayModalBtn.title = `Resume local video (${formatVideoTime(resumeSec)})`;
        }
        dom.openPlayModalBtn.classList.remove('hidden');
        return;
    }

    if (directUrls.length > 0) {
        const resumeSec = getBestResumeSeconds(movie.movie_id, directUrls[0], 0);
        const labelSpan = dom.openPlayModalBtn.querySelector('span');
        if (labelSpan) {
            labelSpan.textContent = resumeSec >= RESUME_MIN_SECONDS ? 'Resume' : 'Play';
        }
        dom.openPlayModalBtn.title =
            resumeSec >= RESUME_MIN_SECONDS
                ? `Resume direct stream (${formatVideoTime(resumeSec)})`
                : 'Play direct ad-free video';
        dom.openPlayModalBtn.classList.remove('hidden');
        return;
    }

    if (onlineProviders.length > 0) {
        const primary = onlineProviders[0];
        const resumeSec = getBestResumeSeconds(
            movie.movie_id,
            `online:${primary.id}`,
            0
        );
        const labelSpan = dom.openPlayModalBtn.querySelector('span');
        if (labelSpan) {
            labelSpan.textContent = resumeSec >= RESUME_MIN_SECONDS ? 'Resume' : 'Play';
        }
        dom.openPlayModalBtn.title =
            resumeSec >= RESUME_MIN_SECONDS
                ? `Resume online (${formatVideoTime(resumeSec)})`
                : `Stream online via ${getProviderShortLabel(primary)}`;
        dom.openPlayModalBtn.classList.remove('hidden');
    } else {
        dom.openPlayModalBtn.classList.add('hidden');
    }
}

function refreshCurrentPlayButton() {
    if (!state.currentMovieId) return;
    const movie = state.moviesDatabase.find(
        (m) => String(m.movie_id) === String(state.currentMovieId)
    );
    if (movie) updatePlayButtonForMovie(movie);
}

let lastSharedProgressSaveAt = 0;
let onlineResumeGuardSec = 0;
let onlineResumeGuardUntil = 0;

function getBestResumeSeconds(movieId, primarySourceKey, totalDuration = 0) {
    if (!movieId) return 0;
    const sharedSec = getResumeSecondsForSource(
        movieId,
        SHARED_MOVIE_PROGRESS_KEY,
        totalDuration
    );
    if (sharedSec >= RESUME_MIN_SECONDS) return sharedSec;
    if (primarySourceKey) {
        return getResumeSecondsForSource(movieId, primarySourceKey, totalDuration);
    }
    return 0;
}

function persistMovieProgress(
    movieId,
    sourceKey,
    currentSec,
    duration,
    { force = false } = {}
) {
    if (!movieId) return;
    const now = Date.now();
    if (sourceKey) {
        persistWatchProgress(movieId, sourceKey, currentSec, duration, { force });
    }
    if (force || now - lastSharedProgressSaveAt >= PROGRESS_SAVE_INTERVAL_MS) {
        lastSharedProgressSaveAt = now;
        persistWatchProgress(movieId, SHARED_MOVIE_PROGRESS_KEY, currentSec, duration, {
            force: true
        });
    }
}

function getActivePlaybackSecondsForHandoff() {
    if (playerState.playbackMode === 'local' && dom.localVideoPlayer) {
        const livePos =
            (playerState.remoteHlsOffsetSec || 0) +
            (dom.localVideoPlayer.currentTime || 0);
        if (!playerState.isLoadingSource && livePos >= RESUME_MIN_SECONDS) {
            return livePos;
        }
    }
    return playerState.lastKnownPlaybackSec >= RESUME_MIN_SECONDS
        ? playerState.lastKnownPlaybackSec
        : 0;
}

function saveActivePlaybackProgress({ force = true } = {}) {
    if (!playerState.movieId) return;

    if (playerState.playbackMode === 'local') {
        if (!playerState.filePath) return;
        const pos = getActivePlaybackSecondsForHandoff();
        if (pos >= RESUME_MIN_SECONDS) {
            playerState.lastKnownPlaybackSec = pos;
            persistMovieProgress(
                playerState.movieId,
                playerState.filePath,
                pos,
                getEffectiveMediaDuration(),
                { force }
            );
        } else {
            saveCurrentPlaybackProgress({ force });
        }
        return;
    }

    if (playerState.playbackMode === 'iframe' && playerState.activeSourceKey) {
        const pos = playerState.lastKnownPlaybackSec || 0;
        if (pos >= RESUME_MIN_SECONDS) {
            persistMovieProgress(
                playerState.movieId,
                playerState.activeSourceKey,
                pos,
                playerState.duration,
                { force }
            );
        }
    }
}

function stopOnlineIframePlayback() {
    clearOnlineLoadTimeout();
    playerState.activeProviderId = '';
    playerState.activeProviderOrigin = '';
    playerState.activeServerId = '';
    playerState.activeSourceKey = '';
    playerState.sandboxActive = false;
    syncSandboxFallbackButton(false);

    dom.videoPlayerModal?.classList.remove('is-iframe-mode');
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

function applyPlayerModeForDevice() {
    const useNative = isIosDevice();
    playerState.useNativePlayer = useNative;
    dom.videoPlayerModal?.classList.toggle('native-mobile-player', useNative);
    if (dom.localVideoPlayer) {
        dom.localVideoPlayer.controls = useNative;
    }
    renderMobileHeaderTrackSelectors();
}

function stopLocalVideoPlayback() {
    activePrepareJobId = '';
    stopRemoteHlsPlayback();
    hideResumeBanner();
    setPrepareOverlay(false);
    clearFullscreenControlsTimer();
    dom.videoPlayerStage?.classList.remove('controls-hidden');
    clearVideoSubtitleTracks();
    if (playerState.ticket) {
        notifyServerCancelPrepare(playerState.ticket);
    }
    if (!dom.localVideoPlayer) return;
    dom.localVideoPlayer.onerror = null;
    dom.localVideoPlayer.pause();
    dom.localVideoPlayer.removeAttribute('src');
    dom.localVideoPlayer.load();
    syncVideoControlIcons();
    syncSeekBarMetrics(0, 0);
}

// --- Faststart MP4 Preparation & Mounting ---
async function prepareAndMountStream(
    requestId,
    resumeSeconds,
    { showResumeNotice = true, autoPlay = true } = {}
) {
    if (!dom.localVideoPlayer || !playerState.ticket) return;

    activePrepareJobId = '';
    playerState.isLoadingSource = true;
    setPlayerError('');
    hideResumeBanner();
    setPrepareOverlay(true, 'Checking server cache...', 0);

    const prepRes = await fetch(
        `/api/local-files/prepare?ticket=${encodeURIComponent(playerState.ticket)}&audio_track=${playerState.selectedAudioTrackIndex}&burn_sub=${playerState.burnSubTrackIndex}`,
        { method: 'POST' }
    );
    const prepData = await prepRes.json().catch(() => ({}));
    if (requestId !== playerState.streamRequestId) return;

    if (!prepRes.ok || prepData.status === 'error') {
        throw new Error(prepData.error || prepData.detail || 'Could not prepare video.');
    }

    let streamUrl = prepData.stream_url || '';

    if (prepData.status === 'preparing' && prepData.job_id) {
        activePrepareJobId = prepData.job_id;
        setPrepareOverlay(
            true,
            prepData.mode_label || 'Caching video once for all devices...',
            prepData.progress || 0,
            { showCancel: true }
        );

        while (requestId === playerState.streamRequestId) {
            await sleep(PREPARE_POLL_MS);
            if (requestId !== playerState.streamRequestId) return;

            const pollRes = await fetch(
                `/api/local-files/prepare-status?ticket=${encodeURIComponent(playerState.ticket)}&job_id=${encodeURIComponent(prepData.job_id)}`
            );
            const pollData = await pollRes.json().catch(() => ({}));
            if (requestId !== playerState.streamRequestId) return;

            if (!pollRes.ok || pollData.status === 'error') {
                activePrepareJobId = '';
                throw new Error(pollData.error || pollData.detail || 'Video preparation failed.');
            }
            if (pollData.status === 'cancelled') {
                activePrepareJobId = '';
                return;
            }
            if (pollData.status === 'ready' && pollData.stream_url) {
                activePrepareJobId = '';
                streamUrl = pollData.stream_url;
                break;
            }
            setPrepareOverlay(
                true,
                pollData.mode_label || 'Caching video once for all devices...',
                pollData.progress || 0,
                { showCancel: true }
            );
        }
    }

    if (requestId !== playerState.streamRequestId || !streamUrl) return;

    setPrepareOverlay(false);

    dom.localVideoPlayer.onerror = () => {
        if (requestId !== playerState.streamRequestId) return;
        playerState.isLoadingSource = false;
        setPlayerError('Your browser could not play this video file. Try downloading it instead.');
    };

    const onMetadataReady = () => {
        if (requestId !== playerState.streamRequestId) return;

        const mediaDur = Number.isFinite(dom.localVideoPlayer.duration) && dom.localVideoPlayer.duration > 0
            ? dom.localVideoPlayer.duration
            : playerState.duration;
        if (mediaDur > 0) playerState.duration = mediaDur;

        const safeResume = resumeSeconds >= RESUME_MIN_SECONDS &&
            (mediaDur <= 0 || resumeSeconds / mediaDur < RESUME_COMPLETE_RATIO)
            ? (mediaDur > 0 ? Math.min(resumeSeconds, Math.max(0, mediaDur - 5)) : resumeSeconds)
            : 0;

        if (safeResume >= RESUME_MIN_SECONDS) {
            try {
                dom.localVideoPlayer.currentTime = safeResume;
            } catch {}

            // iOS WebKit safeguard: re-apply once playable if currentTime snapped back to 0
            dom.localVideoPlayer.addEventListener(
                'canplay',
                () => {
                    if (requestId !== playerState.streamRequestId) return;
                    if (Math.abs((dom.localVideoPlayer.currentTime || 0) - safeResume) > 3) {
                        try {
                            dom.localVideoPlayer.currentTime = safeResume;
                        } catch {}
                    }
                },
                { once: true }
            );

            syncSeekBarMetrics(safeResume, mediaDur);
            if (showResumeNotice) {
                showResumeBanner(safeResume);
            }
        } else {
            syncSeekBarMetrics(0, mediaDur);
        }

        playerState.isLoadingSource = false;
        if (autoPlay) {
            dom.localVideoPlayer.play().catch(() => syncVideoControlIcons());
        } else {
            syncVideoControlIcons();
        }
    };

    dom.localVideoPlayer.addEventListener('loadedmetadata', onMetadataReady, { once: true });
    dom.localVideoPlayer.src = streamUrl;
    applySelectedSubtitleTrack();
}

async function reloadStreamForTrackChange({
    nextBurnIndex = playerState.burnSubTrackIndex,
    nextAudioIndex = playerState.selectedAudioTrackIndex
} = {}) {
    if (!playerState.ticket || !dom.localVideoPlayer) return;

    const resumeAt = dom.localVideoPlayer.currentTime || 0;
    const wasPaused = dom.localVideoPlayer.paused;
    const requestId = ++playerState.streamRequestId;

    playerState.burnSubTrackIndex = nextBurnIndex;
    playerState.selectedAudioTrackIndex = nextAudioIndex;
    clearVideoSubtitleTracks();
    dom.localVideoPlayer.pause();

    try {
        await prepareAndMountStream(requestId, resumeAt, {
            showResumeNotice: false,
            autoPlay: !wasPaused
        });
    } catch (error) {
        if (requestId !== playerState.streamRequestId) return;
        playerState.isLoadingSource = false;
        setPrepareOverlay(false);
        console.error('Track switch error:', error);
        setPlayerError(error.message || 'Could not switch audio or subtitle track.');
    }
}

export async function handleAudioTrackChange() {
    if (!dom.videoAudioSelect || !playerState.ticket) return;
    const nextAudio = parseInt(dom.videoAudioSelect.value, 10) || 0;
    if (nextAudio === playerState.selectedAudioTrackIndex) return;
    await reloadStreamForTrackChange({ nextAudioIndex: nextAudio });
}

export async function handleBurnSubChange() {
    if (!dom.videoBurnSubSelect || !playerState.ticket) return;
    const nextBurn = parseInt(dom.videoBurnSubSelect.value, 10);
    const safeBurn = Number.isNaN(nextBurn) ? -1 : nextBurn;
    if (safeBurn === playerState.burnSubTrackIndex) return;
    await reloadStreamForTrackChange({ nextBurnIndex: safeBurn });
}

export async function handleCancelPrepareClick(event) {
    event?.stopPropagation();
    const ticket = playerState.ticket;
    const jobId = activePrepareJobId;
    activePrepareJobId = '';

    if (ticket && jobId) {
        try {
            await fetch(
                `/api/local-files/prepare-cancel?ticket=${encodeURIComponent(ticket)}&job_id=${encodeURIComponent(jobId)}`,
                { method: 'POST' }
            );
        } catch {}
    }

    closeVideoPlayerModal();
}

// --- Fullscreen (Native + iOS Pseudo-Fullscreen) & Auto-Hide Controls ---
function isNativeVideoFullscreen() {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    return Boolean(
        fsEl &&
        (fsEl === dom.videoPlayerStage || fsEl === dom.localVideoPlayer)
    );
}

function isVideoInFullscreen() {
    return isNativeVideoFullscreen() || playerState.isPseudoFullscreen;
}

function setPseudoFullscreen(enabled) {
    const next = Boolean(enabled);
    if (playerState.isPseudoFullscreen === next) return;

    playerState.isPseudoFullscreen = next;
    dom.videoPlayerModal?.classList.toggle('is-pseudo-fullscreen', next);
    dom.videoPlayerStage?.classList.toggle('is-pseudo-fullscreen', next);
    document.body.classList.toggle('video-pseudo-fullscreen-open', next);

    if (!next) {
        clearFullscreenControlsTimer();
        isHoveringVideoControls = false;
        dom.videoPlayerStage?.classList.remove('controls-hidden');
        try {
            screen.orientation?.unlock?.();
        } catch {}
    } else {
        try {
            screen.orientation?.lock?.('landscape')?.catch?.(() => {});
        } catch {}
    }

    syncVideoControlIcons();
    if (next) {
        showFullscreenControls();
    }
}

export function exitPseudoFullscreenIfActive() {
    if (!playerState.isPseudoFullscreen) return false;
    setPseudoFullscreen(false);
    return true;
}

function clearFullscreenControlsTimer() {
    if (fullscreenControlsTimer) {
        clearTimeout(fullscreenControlsTimer);
        fullscreenControlsTimer = null;
    }
}

export function showFullscreenControls() {
    if (playerState.useNativePlayer) return;
    clearFullscreenControlsTimer();
    dom.videoPlayerStage?.classList.remove('controls-hidden');

    if (
        !isVideoInFullscreen() ||
        !dom.localVideoPlayer ||
        dom.localVideoPlayer.paused ||
        playerState.isScrubbing ||
        isHoveringVideoControls ||
        isTracksMenuOpen()
    ) {
        return;
    }

    fullscreenControlsTimer = setTimeout(() => {
        if (
            isVideoInFullscreen() &&
            dom.localVideoPlayer &&
            !dom.localVideoPlayer.paused &&
            !playerState.isScrubbing &&
            !isHoveringVideoControls &&
            !isTracksMenuOpen()
        ) {
            dom.videoPlayerStage?.classList.add('controls-hidden');
        }
    }, FULLSCREEN_CONTROLS_HIDE_MS);
}

export function handleStageTouchStart(event) {
    if (playerState.useNativePlayer) return;
    const wasHidden = Boolean(
        dom.videoPlayerStage?.classList.contains('controls-hidden')
    );
    if (
        wasHidden &&
        dom.localVideoPlayer &&
        event?.target === dom.localVideoPlayer
    ) {
        controlsRevealedByTouchAt = Date.now();
    }
    showFullscreenControls();
}

export function setControlsHoverState(isHovered) {
    if (playerState.useNativePlayer) return;
    if (!window.matchMedia('(hover: hover)').matches) return;
    isHoveringVideoControls = Boolean(isHovered);
    showFullscreenControls();
}

export function handleFullscreenChange() {
    if (playerState.useNativePlayer) return;
    if (!isVideoInFullscreen()) {
        clearFullscreenControlsTimer();
        isHoveringVideoControls = false;
        dom.videoPlayerStage?.classList.remove('controls-hidden');
        try {
            screen.orientation?.unlock?.();
        } catch {}
        syncVideoControlIcons();
        return;
    }
    syncVideoControlIcons();
    showFullscreenControls();
}

export function syncVideoControlIcons() {
    if (!dom.localVideoPlayer || playerState.useNativePlayer) return;
    if (dom.videoPlayPauseBtn) {
        dom.videoPlayPauseBtn.innerHTML = dom.localVideoPlayer.paused
            ? PLAYER_PLAY_SVG
            : PLAYER_PAUSE_SVG;
    }
    if (dom.videoMuteBtn) {
        dom.videoMuteBtn.innerHTML = dom.localVideoPlayer.muted
            ? PLAYER_VOL_OFF_SVG
            : PLAYER_VOL_ON_SVG;
    }
    if (dom.videoFullscreenBtn) {
        const inFs = isVideoInFullscreen();
        dom.videoFullscreenBtn.innerHTML = inFs ? PLAYER_FS_EXIT_SVG : PLAYER_FS_ENTER_SVG;
        dom.videoFullscreenBtn.title = inFs ? 'Exit Fullscreen' : 'Fullscreen';
        dom.videoFullscreenBtn.setAttribute('aria-label', inFs ? 'Exit Fullscreen' : 'Toggle Fullscreen');
    }
    if (isVideoInFullscreen()) {
        showFullscreenControls();
    }
}

// --- Transport, Seeking & Keyboard Shortcuts ---
export function handleVideoSurfaceClick() {
    if (playerState.useNativePlayer) return;
    if (Date.now() - controlsRevealedByTouchAt < 500) {
        controlsRevealedByTouchAt = 0;
        return;
    }
    if (isVideoInFullscreen() && dom.videoPlayerStage?.classList.contains('controls-hidden')) {
        showFullscreenControls();
        return;
    }
    if (isTracksMenuOpen()) {
        closeVideoTracksMenu();
        return;
    }
    toggleVideoPlayPause();
}

function getEffectiveMediaDuration() {
    const rawDur =
        dom.localVideoPlayer &&
        Number.isFinite(dom.localVideoPlayer.duration) &&
        dom.localVideoPlayer.duration > 0
            ? dom.localVideoPlayer.duration
            : 0;

    if (playerState.remoteHlsSessionId) {
        const encodedEnd = (playerState.remoteHlsOffsetSec || 0) + rawDur;
        return playerState.duration > 0
            ? Math.max(playerState.duration, encodedEnd)
            : encodedEnd;
    }

    return rawDur > 0 ? rawDur : playerState.duration;
}

export function handleVideoLoadedMetadata() {
    if (!dom.localVideoPlayer) return;
    if (
        !playerState.remoteHlsSessionId &&
        Number.isFinite(dom.localVideoPlayer.duration) &&
        dom.localVideoPlayer.duration > 0
    ) {
        playerState.duration = dom.localVideoPlayer.duration;
    }
    const currentPos = (playerState.remoteHlsOffsetSec || 0) + (dom.localVideoPlayer.currentTime || 0);
    syncSeekBarMetrics(currentPos, getEffectiveMediaDuration());
    syncVideoControlIcons();
}

export function handleVideoTimeUpdate() {
    if (playerState.isScrubbing || !dom.localVideoPlayer) return;
    const currentSec = (playerState.remoteHlsOffsetSec || 0) + (dom.localVideoPlayer.currentTime || 0);
    const totalDur = getEffectiveMediaDuration();

    if (!playerState.useNativePlayer) {
        syncSeekBarMetrics(currentSec, totalDur);
    }

    if (!playerState.isLoadingSource && !dom.localVideoPlayer.paused) {
        if (currentSec > 0) {
            playerState.lastKnownPlaybackSec = currentSec;
        }
        persistMovieProgress(
            playerState.movieId,
            playerState.filePath,
            currentSec,
            totalDur
        );
    }
}

export function handleVideoPause() {
    syncVideoControlIcons();
    saveActivePlaybackProgress({ force: true });
    refreshCurrentPlayButton();
}

export function handleVideoSeeked() {
    if (playerState.isLoadingSource) return;
    hideResumeBanner();
    saveActivePlaybackProgress({ force: true });
    refreshCurrentPlayButton();
}

export function handleVideoEnded() {
    syncVideoControlIcons();
    hideResumeBanner();
    if (!playerState.movieId || !playerState.filePath) return;

    playerState.lastKnownPlaybackSec = 0;
    persistMovieProgress(
        playerState.movieId,
        playerState.filePath,
        0,
        playerState.duration,
        { force: true }
    );
    refreshCurrentPlayButton();
}

export function handleStartOverClick(event) {
    event?.stopPropagation();
    hideResumeBanner();
    if (!dom.localVideoPlayer || !playerState.movieId || !playerState.filePath) return;

    playerState.lastKnownPlaybackSec = 0;
    persistMovieProgress(
        playerState.movieId,
        playerState.filePath,
        0,
        playerState.duration,
        { force: true }
    );
    refreshCurrentPlayButton();

    if (playerState.remoteHlsSessionId && playerState.remoteHlsOffsetSec > 0) {
        seekRemoteHlsTo(0);
        return;
    }

    dom.localVideoPlayer.currentTime = 0;
    syncSeekBarMetrics(0, getEffectiveMediaDuration());
    dom.localVideoPlayer.play().catch(() => {});
}

export function savePlaybackProgressOnExit() {
    if (!dom.videoPlayerModal || dom.videoPlayerModal.classList.contains('hidden')) return;
    saveActivePlaybackProgress({ force: true });
}

export function handleVideoSeekInput() {
    if (!dom.videoSeekSlider) return;
    playerState.isScrubbing = true;
    showFullscreenControls();
    if (dom.videoCurrentTime) {
        dom.videoCurrentTime.textContent = formatVideoTime(dom.videoSeekSlider.value);
    }
}

function commitVideoSeek(targetSec) {
    if (!dom.localVideoPlayer) return;
    hideResumeBanner();

    const totalDur = getEffectiveMediaDuration();
    const clampedSec = Math.max(0, totalDur > 0 ? Math.min(totalDur, targetSec) : targetSec);

    if (playerState.remoteHlsSessionId && !playerState.remoteHlsIsVod) {
        const offset = playerState.remoteHlsOffsetSec || 0;
        const encodedDur =
            Number.isFinite(dom.localVideoPlayer.duration) && dom.localVideoPlayer.duration > 0
                ? dom.localVideoPlayer.duration
                : 0;
        const encodedEnd = offset + encodedDur;

        if (clampedSec >= offset && encodedDur > 0 && clampedSec <= encodedEnd - 1) {
            dom.localVideoPlayer.currentTime = clampedSec - offset;
            syncSeekBarMetrics(clampedSec, totalDur);
            playerState.lastKnownPlaybackSec = clampedSec;
            persistMovieProgress(
                playerState.movieId,
                playerState.filePath,
                clampedSec,
                totalDur,
                { force: true }
            );
            refreshCurrentPlayButton();
        } else {
            seekRemoteHlsTo(clampedSec);
        }
        return;
    }

    dom.localVideoPlayer.currentTime = clampedSec;
    syncSeekBarMetrics(clampedSec, totalDur);
    playerState.lastKnownPlaybackSec = clampedSec;
    persistMovieProgress(
        playerState.movieId,
        playerState.filePath,
        clampedSec,
        totalDur,
        { force: true }
    );
    refreshCurrentPlayButton();
}

export function handleVideoSeekCommit() {
    playerState.isScrubbing = false;
    showFullscreenControls();
    if (!dom.videoSeekSlider || !dom.localVideoPlayer) return;

    const targetSec = Math.max(0, Number(dom.videoSeekSlider.value) || 0);
    dom.videoSeekSlider.blur();
    commitVideoSeek(targetSec);
}

function seekVideoByDelta(deltaSeconds) {
    if (!dom.localVideoPlayer) return;
    const currentPos = (playerState.remoteHlsOffsetSec || 0) + (dom.localVideoPlayer.currentTime || 0);
    commitVideoSeek(currentPos + deltaSeconds);
}

export function toggleVideoPlayPause() {
    if (!dom.localVideoPlayer) return;
    if (dom.localVideoPlayer.paused) {
        dom.localVideoPlayer.play().catch(() => {});
    } else {
        dom.localVideoPlayer.pause();
    }
    syncVideoControlIcons();
    showFullscreenControls();
}

export function toggleVideoMute() {
    if (!dom.localVideoPlayer) return;
    dom.localVideoPlayer.muted = !dom.localVideoPlayer.muted;
    syncVideoControlIcons();
    showFullscreenControls();
}

function syncVideoColorButton() {
    dom.localVideoPlayer?.classList.toggle('video-force-color', isVideoColorForced);
    if (!dom.videoColorBtn) return;

    dom.videoColorBtn.classList.toggle('active', isVideoColorForced);
    dom.videoColorBtn.setAttribute('aria-pressed', isVideoColorForced ? 'true' : 'false');
    dom.videoColorBtn.innerHTML = isVideoColorForced
        ? PLAYER_VIDEO_COLOR_SVG
        : PLAYER_VIDEO_BW_SVG;
    const label = isVideoColorForced ? 'Switch video to B&W' : 'Watch video in Color';
    dom.videoColorBtn.title = label;
    dom.videoColorBtn.setAttribute('aria-label', label);
}

export function toggleVideoColorMode() {
    isVideoColorForced = !isVideoColorForced;
    syncVideoColorButton();
    dom.videoColorBtn?.blur();
    showFullscreenControls();
}

export function toggleVideoFullscreen() {
    const stage = dom.videoPlayerStage;
    if (!stage) return;

    if (playerState.isPseudoFullscreen) {
        setPseudoFullscreen(false);
        return;
    }

    if (document.fullscreenElement || document.webkitFullscreenElement) {
        (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
        return;
    }

    if (stage.requestFullscreen) {
        stage
            .requestFullscreen()
            .then(() => {
                if (isMobileOsDevice()) {
                    try {
                        screen.orientation?.lock?.('landscape')?.catch?.(() => {});
                    } catch {}
                }
            })
            .catch(() => {
                setPseudoFullscreen(true);
            });
    } else if (stage.webkitRequestFullscreen) {
        try {
            stage.webkitRequestFullscreen();
        } catch {
            setPseudoFullscreen(true);
        }
    } else {
        setPseudoFullscreen(true);
    }
}

export function handleVideoPlayerKeydown(event) {
    if (
        playerState.playbackMode !== 'local' ||
        playerState.useNativePlayer ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
    ) {
        return;
    }

    const activeEl = document.activeElement;
    if (
        activeEl &&
        (activeEl.tagName === 'TEXTAREA' ||
            activeEl.tagName === 'SELECT' ||
            activeEl.isContentEditable ||
            (activeEl.tagName === 'INPUT' && activeEl.type !== 'range'))
    ) {
        return;
    }

    const key = event.key;
    if (event.code === 'Space' || key === ' ') {
        event.preventDefault();
        toggleVideoPlayPause();
    } else if (key === 'ArrowLeft') {
        event.preventDefault();
        seekVideoByDelta(-VIDEO_SEEK_STEP_SECONDS);
        showFullscreenControls();
    } else if (key === 'ArrowRight') {
        event.preventDefault();
        seekVideoByDelta(VIDEO_SEEK_STEP_SECONDS);
        showFullscreenControls();
    } else if (key === 'f' || key === 'F') {
        event.preventDefault();
        toggleVideoFullscreen();
        showFullscreenControls();
    } else if (key === 'm' || key === 'M') {
        event.preventDefault();
        toggleVideoMute();
    }
}

const ONLINE_IFRAME_LOAD_TIMEOUT_MS = 12000;

let onlineMessageListenerBound = false;
let onlineLoadTimeoutTimer = null;
let activeMovieForOnline = null;
let failedServerKeys = new Set(); // `${providerId}:${serverId}`
let failedProviderIds = new Set();
const unsandboxedProviderIds = new Set(); // Remember providers that reject sandbox for this session
let sandboxFallbackBtn = null;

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

function resetOnlineFailoverState() {
    clearOnlineLoadTimeout();
    failedServerKeys.clear();
    failedProviderIds.clear();
    dom.videoPlayerSources
        ?.querySelectorAll('.video-source-pill.is-failed')
        .forEach((btn) => btn.classList.remove('is-failed'));
}

function syncActiveOnlinePill(providerId) {
    if (!dom.videoPlayerSources) return;
    dom.videoPlayerSources.querySelectorAll('.video-source-pill').forEach((btn) => {
        const isMatch = btn.dataset.providerId === providerId;
        btn.classList.toggle('active', isMatch);
        if (btn.dataset.providerId) {
            btn.classList.toggle('is-failed', failedProviderIds.has(btn.dataset.providerId));
        }
    });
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
        'All online streaming sources failed to respond for this movie. Try another source manually or download the movie.'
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
        closeVideoPlayerModal();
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

async function loadOnlineProviderSource(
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
    stopLocalVideoPlayback();
    activeDirectUrl = '';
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

function mountCachedRemoteMp4(
    streamUrl,
    requestId,
    resumeAt,
    { showResumeNotice = true, onError = null } = {}
) {
    if (!dom.localVideoPlayer || !streamUrl) return;
    const video = dom.localVideoPlayer;

    video.onerror = () => {
        if (requestId !== playerState.streamRequestId) return;
        if (typeof onError === 'function') {
            onError();
            return;
        }
        setPrepareOverlay(false);
        playerState.isLoadingSource = false;
        setPlayerError('Could not play cached video file.');
    };

    const onMetadataReady = () => {
        if (requestId !== playerState.streamRequestId) return;
        setPrepareOverlay(false);

        const mediaDur =
            Number.isFinite(video.duration) && video.duration > 0
                ? video.duration
                : playerState.duration;
        if (mediaDur > 0) playerState.duration = mediaDur;

        const safeResume =
            resumeAt >= RESUME_MIN_SECONDS &&
            (mediaDur <= 0 || resumeAt / mediaDur < RESUME_COMPLETE_RATIO)
                ? (mediaDur > 0 ? Math.min(resumeAt, Math.max(0, mediaDur - 5)) : resumeAt)
                : 0;

        if (safeResume >= RESUME_MIN_SECONDS) {
            try {
                video.currentTime = safeResume;
            } catch {}

            // iOS WebKit safeguard
            video.addEventListener(
                'canplay',
                () => {
                    if (requestId !== playerState.streamRequestId) return;
                    if (Math.abs((video.currentTime || 0) - safeResume) > 3) {
                        try {
                            video.currentTime = safeResume;
                        } catch {}
                    }
                },
                { once: true }
            );

            syncSeekBarMetrics(safeResume, mediaDur);
            if (showResumeNotice) showResumeBanner(safeResume);
        } else {
            syncSeekBarMetrics(0, mediaDur);
        }

        playerState.isLoadingSource = false;
        video.play().catch(() => syncVideoControlIcons());
        applySelectedSubtitleTrack();
    };

    video.addEventListener('loadedmetadata', onMetadataReady, { once: true });
    video.src = streamUrl;
}

function mountHlsStream(
    playlistUrl,
    requestId,
    resumeSeconds,
    { showResumeNotice = true, seekTargetSec = 0 } = {}
) {
    if (!dom.localVideoPlayer) return;

    const video = dom.localVideoPlayer;
    const onReady = () => {
        if (requestId !== playerState.streamRequestId) return;
        setPrepareOverlay(false);
        playerState.isLoadingSource = false;

        if (seekTargetSec >= RESUME_MIN_SECONDS) {
            try {
                video.currentTime = seekTargetSec;
            } catch {}

            // iOS WebKit safeguard for native HLS resume
            video.addEventListener(
                'canplay',
                () => {
                    if (requestId !== playerState.streamRequestId) return;
                    if (Math.abs((video.currentTime || 0) - seekTargetSec) > 4) {
                        try {
                            video.currentTime = seekTargetSec;
                        } catch {}
                    }
                },
                { once: true }
            );
        }

        if (resumeSeconds >= RESUME_MIN_SECONDS && showResumeNotice) {
            showResumeBanner(resumeSeconds);
        }
        video.play().catch(() => syncVideoControlIcons());
        applySelectedSubtitleTrack();
    };

    if (window.Hls && window.Hls.isSupported()) {
        const hls = new window.Hls({
            enableWorker: true,
            startPosition: seekTargetSec >= RESUME_MIN_SECONDS ? seekTargetSec : 0,
            fragLoadPolicy: {
                default: {
                    maxTimeToFirstByteMs: 35000,
                    maxLoadTimeMs: 60000,
                    timeoutRetry: { maxNumRetry: 2, retryDelayMs: 500, maxRetryDelayMs: 2000 },
                    errorRetry: { maxNumRetry: 3, retryDelayMs: 500, maxRetryDelayMs: 3000 }
                }
            }
        });
        activeHlsInstance = hls;
        hls.on(window.Hls.Events.MANIFEST_PARSED, onReady);
        hls.on(window.Hls.Events.ERROR, (_evt, data) => {
            if (requestId !== playerState.streamRequestId) return;
            if (data?.fatal) {
                if (activeDirectUrl) {
                    failoverFromCurrentDirectSource('HLS playback error');
                    return;
                }
                setPrepareOverlay(false);
                playerState.isLoadingSource = false;
                setPlayerError('Live HLS transcode encountered a playback error.');
            }
        });
        hls.loadSource(playlistUrl);
        hls.attachMedia(video);
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.addEventListener('loadedmetadata', onReady, { once: true });
        video.onerror = () => {
            if (requestId !== playerState.streamRequestId) return;
            if (activeDirectUrl) {
                failoverFromCurrentDirectSource('native HLS playback error');
            }
        };
        video.src = playlistUrl;
    } else {
        if (activeDirectUrl) {
            failoverFromCurrentDirectSource('HLS not supported');
            return;
        }
        setPrepareOverlay(false);
        playerState.isLoadingSource = false;
        setPlayerError('Your browser does not support HLS playback.');
    }
}

async function seekRemoteHlsTo(targetSec) {
    if (!dom.localVideoPlayer || !playerState.ticket) return;
    const requestId = ++playerState.streamRequestId;
    playerState.isLoadingSource = true;

    stopRemoteHlsPlayback({ keepCaching: false });
    clearVideoSubtitleTracks();
    dom.localVideoPlayer.onerror = null;
    dom.localVideoPlayer.pause();
    dom.localVideoPlayer.removeAttribute('src');
    dom.localVideoPlayer.load();

    syncSeekBarMetrics(targetSec, playerState.duration);
    await startLiveFfmpegFallbackForRemote(requestId, targetSec, {
        showResumeNotice: false,
        statusText: `Seeking to ${formatVideoTime(targetSec)}...`
    });
}

async function startLiveFfmpegFallbackForRemote(
    requestId,
    resumeSeconds,
    { showResumeNotice = true, statusText = '' } = {}
) {
    if (!playerState.ticket || state.isDemoMode) {
        if (activeDirectUrl) {
            failoverFromCurrentDirectSource('incompatible codec and FFmpeg unavailable');
            return;
        }
        setPrepareOverlay(false);
        playerState.isLoadingSource = false;
        setPlayerError('This video codec (e.g., HEVC/x265 or MKV) is not supported natively by this browser.');
        return;
    }

    setPrepareOverlay(
        true,
        statusText || 'Incompatible codec (HEVC/MKV) — starting live FFmpeg stream...',
        30
    );

    try {
        const tmdbDur = (Number(activeDirectMovie?.runtime) || 0) * 60;
        const startParam = resumeSeconds > 1 ? `&start=${Math.floor(resumeSeconds)}` : '';
        const hintParam = tmdbDur > 0 ? `&duration_hint=${Math.floor(tmdbDur)}` : '';
        const res = await fetch(
            `/api/remote-stream/hls/start?ticket=${encodeURIComponent(playerState.ticket)}${startParam}${hintParam}`,
            { method: 'POST' }
        );
        const data = await res.json().catch(() => ({}));
        if (requestId !== playerState.streamRequestId) return;

        if (!res.ok || (!data.playlist_url && !data.stream_url)) {
            throw new Error(data.detail || 'Could not start live FFmpeg stream.');
        }

        if (data.cached && data.stream_url) {
            playerState.remoteHlsSessionId = '';
            playerState.remoteHlsOffsetSec = 0;
            playerState.remoteHlsIsVod = false;
            mountCachedRemoteMp4(data.stream_url, requestId, resumeSeconds, {
                showResumeNotice
            });
            return;
        }

        const probedDur = Number(data.duration) || 0;
        if (probedDur > 0) {
            playerState.duration = probedDur;
        } else if (playerState.duration <= 0 && tmdbDur > 0) {
            playerState.duration = tmdbDur;
        }

        const isVod = Boolean(data.is_vod);
        playerState.remoteHlsSessionId = data.session_id || '';
        playerState.remoteHlsIsVod = isVod;
        playerState.remoteHlsOffsetSec = isVod ? 0 : (Number(data.start_offset) || 0);

        const vodSeekTarget =
            (isVod || data.reused) &&
            playerState.remoteHlsOffsetSec === 0 &&
            resumeSeconds >= RESUME_MIN_SECONDS
                ? resumeSeconds
                : 0;

        syncSeekBarMetrics(
            vodSeekTarget || playerState.remoteHlsOffsetSec,
            playerState.duration
        );

        mountHlsStream(data.playlist_url, requestId, resumeSeconds, {
            showResumeNotice,
            seekTargetSec: vodSeekTarget
        });
    } catch (error) {
        if (requestId !== playerState.streamRequestId) return;
        console.error('Remote HLS fallback error:', error);
        failoverFromCurrentDirectSource(error.message || 'FFmpeg transcode failed');
    }
}

async function loadDirectRemoteVideoSource(
    movieId,
    remoteUrl,
    { movie = null, directUrls = null, statusMessage = '', resumeSecondsOverride = null } = {}
) {
    if (!dom.localVideoPlayer || !remoteUrl) return;

    saveActivePlaybackProgress({ force: true });

    const requestId = ++playerState.streamRequestId;
    playerState.playbackMode = 'local';
    playerState.isLoadingSource = true;
    stopOnlineIframePlayback();
    stopLocalVideoPlayback();
    closeVideoTracksMenu();

    if (movie) activeDirectMovie = movie;
    if (Array.isArray(directUrls)) activeDirectUrls = directUrls;
    activeDirectUrl = remoteUrl;

    syncDirectSourcePillState(true);
    renderDirectLinkSelector(activeDirectMovie, activeDirectUrls, remoteUrl);

    playerState.movieId = String(movieId);
    playerState.filePath = remoteUrl;
    playerState.ticket = '';
    playerState.duration = 0;
    playerState.burnSubTrackIndex = -1;
    playerState.selectedSubtitleValue = '';
    playerState.audioTracks = [];
    playerState.selectedAudioTrackIndex = 0;
    playerState.isScrubbing = false;
    playerState.lastProgressSaveAt = 0;
    playerState.lastSavedPosition = -1;
    playerState.serverSubtitles = [];
    playerState.onlineSubtitles = [];
    playerState.onlineSubtitleResults = [];
    playerState.onlineSubtitleStatus = '';
    playerState.onlineSubtitleSearching = false;
    playerState.subtitleOffsetSeconds = 0;
    renderVideoTracksMenu();
    renderMobileHeaderTrackSelectors();
    setPlayerError('');
    setPrepareOverlay(
        true,
        statusMessage || 'Connecting to direct video stream...',
        20
    );

    try {
        const [ticketRes, cachedOnlineSubs] = await Promise.all([
            !state.isDemoMode && state.serverApiToken
                ? fetch('/api/remote-stream/ticket', {
                      method: 'POST',
                      headers: {
                          'Content-Type': 'application/json',
                          'x-api-token': state.serverApiToken
                      },
                      body: JSON.stringify({
                          movie_id: String(movieId),
                          url: remoteUrl
                      })
                  })
                : Promise.resolve(null),
            fetchCachedOnlineSubtitles(movieId)
        ]);

        if (requestId !== playerState.streamRequestId) return;

        let cachedStreamUrl = '';
        if (ticketRes && ticketRes.ok) {
            const ticketData = await ticketRes.json().catch(() => ({}));
            playerState.ticket = ticketData.ticket || '';
            if (ticketData.cached && ticketData.cached_stream_url) {
                cachedStreamUrl = ticketData.cached_stream_url;
            }
        }

        playerState.onlineSubtitles = cachedOnlineSubs;
        if (playerState.onlineSubtitles.length > 0) {
            playerState.selectedSubtitleValue = `online:${playerState.onlineSubtitles[0].id}`;
        }
        renderVideoTracksMenu();
        renderMobileHeaderTrackSelectors();

        const resumeAt =
            resumeSecondsOverride !== null && resumeSecondsOverride >= RESUME_MIN_SECONDS
                ? resumeSecondsOverride
                : getBestResumeSeconds(movieId, remoteUrl, 0);
        playerState.lastKnownPlaybackSec = resumeAt;

        // Instant cache hit: play finalized faststart MP4 from .stream_cache/
        if (cachedStreamUrl) {
            setPrepareOverlay(true, 'Loading cached video...', 85);
            mountCachedRemoteMp4(cachedStreamUrl, requestId, resumeAt, {
                showResumeNotice: true,
                onError: () => {
                    const livePos = Math.max(resumeAt, getActivePlaybackSecondsForHandoff());
                    startLiveFfmpegFallbackForRemote(requestId, livePos);
                }
            });
            return;
        }
        const ext = getDirectVideoExtension(remoteUrl);

        if (ext === 'm3u8') {
            mountHlsStream(remoteUrl, requestId, resumeAt, {
                showResumeNotice: true,
                seekTargetSec: resumeAt
            });
            return;
        }

        if (ext === 'mkv') {
            await startLiveFfmpegFallbackForRemote(requestId, resumeAt);
            return;
        }

        // Direct MP4 / M4V / WebM / MOV: try native browser playback first, auto-fallback on HEVC failure
        let fallbackTriggered = false;
        const triggerFallback = () => {
            if (fallbackTriggered || requestId !== playerState.streamRequestId) return;
            fallbackTriggered = true;
            const livePos = Math.max(resumeAt, getActivePlaybackSecondsForHandoff());
            playerState.lastKnownPlaybackSec = livePos;
            dom.localVideoPlayer.onerror = null;
            dom.localVideoPlayer.pause();
            dom.localVideoPlayer.removeAttribute('src');
            dom.localVideoPlayer.load();
            startLiveFfmpegFallbackForRemote(requestId, livePos);
        };

        dom.localVideoPlayer.onerror = () => {
            triggerFallback();
        };

        const onMetadataReady = () => {
            if (requestId !== playerState.streamRequestId || fallbackTriggered) return;

            if (dom.localVideoPlayer.videoWidth === 0 || dom.localVideoPlayer.videoHeight === 0) {
                triggerFallback();
                return;
            }

            setPrepareOverlay(false);
            const mediaDur = Number.isFinite(dom.localVideoPlayer.duration) && dom.localVideoPlayer.duration > 0
                ? dom.localVideoPlayer.duration
                : 0;
            if (mediaDur > 0) playerState.duration = mediaDur;

            const safeResume =
                resumeAt >= RESUME_MIN_SECONDS &&
                (mediaDur <= 0 || resumeAt / mediaDur < RESUME_COMPLETE_RATIO)
                    ? (mediaDur > 0 ? Math.min(resumeAt, Math.max(0, mediaDur - 5)) : resumeAt)
                    : 0;

            if (safeResume >= RESUME_MIN_SECONDS) {
                try {
                    dom.localVideoPlayer.currentTime = safeResume;
                } catch {}
                syncSeekBarMetrics(safeResume, mediaDur);
                showResumeBanner(safeResume);
            } else {
                syncSeekBarMetrics(0, mediaDur);
            }

            playerState.isLoadingSource = false;
            dom.localVideoPlayer.play().catch(() => syncVideoControlIcons());
            applySelectedSubtitleTrack();
        };

        dom.localVideoPlayer.addEventListener('loadedmetadata', onMetadataReady, { once: true });
        dom.localVideoPlayer.src = remoteUrl;
    } catch (error) {
        if (requestId !== playerState.streamRequestId) return;
        console.error('Direct remote video stream error:', error);
        failoverFromCurrentDirectSource(error.message || 'Direct stream load failed');
    }
}

// --- Modal Lifecycle & Source Loading ---
async function loadLocalVideoSource(
    movieId,
    filePath,
    { resumeSecondsOverride = null } = {}
) {
    if (!dom.localVideoPlayer) return;

    saveActivePlaybackProgress({ force: true });

    const requestId = ++playerState.streamRequestId;
    playerState.playbackMode = 'local';
    playerState.isLoadingSource = true;
    stopOnlineIframePlayback();
    activeDirectUrl = '';
    hideServerSelect();
    stopLocalVideoPlayback();
    closeVideoTracksMenu();

    playerState.movieId = String(movieId);
    playerState.filePath = filePath;
    playerState.ticket = '';
    playerState.duration = 0;
    playerState.burnSubTrackIndex = -1;
    playerState.selectedSubtitleValue = '';
    playerState.audioTracks = [];
    playerState.selectedAudioTrackIndex = 0;
    playerState.isScrubbing = false;
    playerState.lastProgressSaveAt = 0;
    playerState.lastSavedPosition = -1;
    playerState.serverSubtitles = [];
    playerState.onlineSubtitles = [];
    playerState.onlineSubtitleResults = [];
    playerState.onlineSubtitleStatus = '';
    playerState.onlineSubtitleSearching = false;
    playerState.subtitleOffsetSeconds = 0;
    renderVideoTracksMenu();
    renderMobileHeaderTrackSelectors();
    setPlayerError('');
    setPrepareOverlay(true, 'Checking video format...', 0);

    try {
        const [response, cachedOnlineSubs] = await Promise.all([
            fetch('/api/local-files/stream-ticket', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-api-token': state.serverApiToken
                },
                body: JSON.stringify({
                    movie_id: String(movieId),
                    path: filePath
                })
            }),
            fetchCachedOnlineSubtitles(movieId)
        ]);

        const data = await response.json().catch(() => ({}));
        if (requestId !== playerState.streamRequestId) return;

        if (!response.ok) {
            throw new Error(data.detail || 'Could not start video stream.');
        }

        playerState.ticket = data.ticket;
        playerState.duration = Number(data.duration) || 0;
        playerState.serverSubtitles = Array.isArray(data.subtitles) ? data.subtitles : [];
        playerState.onlineSubtitles = cachedOnlineSubs;
        playerState.audioTracks = Array.isArray(data.audio_tracks) ? data.audio_tracks : [];
        playerState.selectedAudioTrackIndex = 0;

        const defaultIdx = Number.isInteger(data.default_subtitle_index)
            ? data.default_subtitle_index
            : -1;
        const defaultSub = defaultIdx >= 0
            ? playerState.serverSubtitles.find((sub) => sub.index === defaultIdx)
            : null;

        if (defaultSub) {
            const needsOnlineReplacement =
                (defaultSub.render_mode === 'burn' && !defaultSub.pgs_canvas) ||
                (playerState.useNativePlayer && defaultSub.render_mode === 'burn');

            if (needsOnlineReplacement) {
                setPrepareOverlay(true, 'Finding online text subtitle...', 10);
                const resolvedOnline = await tryAutoResolveBurnSubtitle(
                    movieId,
                    filePath,
                    defaultSub.language || 'en'
                );
                if (requestId !== playerState.streamRequestId) return;

                if (resolvedOnline) {
                    playerState.selectedSubtitleValue = `online:${resolvedOnline.id}`;
                    playerState.burnSubTrackIndex = -1;
                } else if (playerState.useNativePlayer) {
                    // Never burn subtitles on iOS — stay on the single Universal MP4
                    const fallbackTextSub = playerState.serverSubtitles.find(
                        (s) => s.render_mode !== 'burn'
                    );
                    playerState.selectedSubtitleValue = fallbackTextSub
                        ? `server:${fallbackTextSub.index}`
                        : '';
                    playerState.burnSubTrackIndex = -1;
                } else {
                    playerState.selectedSubtitleValue = `server:${defaultSub.index}`;
                    playerState.burnSubTrackIndex = defaultSub.index;
                }
            } else {
                playerState.selectedSubtitleValue = `server:${defaultSub.index}`;
                playerState.burnSubTrackIndex = -1;
            }
        } else if (playerState.onlineSubtitles.length > 0) {
            playerState.selectedSubtitleValue = `online:${playerState.onlineSubtitles[0].id}`;
            playerState.burnSubTrackIndex = -1;
        } else {
            playerState.selectedSubtitleValue = '';
            playerState.burnSubTrackIndex = -1;
        }
        
        renderVideoTracksMenu();
        renderMobileHeaderTrackSelectors();

        const resumeAt =
            resumeSecondsOverride !== null && resumeSecondsOverride >= RESUME_MIN_SECONDS
                ? resumeSecondsOverride
                : getBestResumeSeconds(movieId, filePath, playerState.duration);
        playerState.lastKnownPlaybackSec = resumeAt;
        syncSeekBarMetrics(resumeAt, playerState.duration);
        await prepareAndMountStream(requestId, resumeAt, { showResumeNotice: true, autoPlay: true });
    } catch (error) {
        if (requestId !== playerState.streamRequestId) return;
        playerState.isLoadingSource = false;
        setPrepareOverlay(false);
        console.error('Local video stream error:', error);
        setPlayerError(error.message || 'Failed to load local video.');
    }
}

export function openVideoPlayerForCurrentMovie() {
    if (!state.currentMovieId || !dom.videoPlayerModal) return;

    const movie = state.moviesDatabase.find((m) => String(m.movie_id) === String(state.currentMovieId));
    if (!movie) return;

    const { localPaths, directUrls } = getPlayableLinksForMovie(movie);
    const onlineProviders = getAvailableOnlineProviders(movie);

    if (localPaths.length === 0 && directUrls.length === 0 && onlineProviders.length === 0) return;

    playerState.manualSubtitles = [];
    isVideoColorForced = false;
    syncVideoColorButton();
    applyPlayerModeForDevice();
    resetOnlineFailoverState();
    activeMovieForOnline = movie;
    activeDirectMovie = movie;
    activeDirectUrls = directUrls;
    activeDirectUrl = '';
    failedDirectUrls.clear();
    hideServerSelect();

    if (dom.videoPlayerTitle) {
        dom.videoPlayerTitle.textContent = movie.title || `Movie #${movie.movie_id}`;
    }

    const allSources = [
        ...localPaths.map((relPath, idx) => ({
            type: 'local',
            label: localPaths.length > 1 ? `Local ${idx + 1}` : 'Local',
            title: relPath.split(/[\\/]/).pop() || `Local ${idx + 1}`,
            relPath
        })),
        ...(directUrls.length > 0
            ? [
                  {
                      type: 'direct',
                      label: directUrls.length > 1 ? `Direct (${directUrls.length})` : 'Direct',
                      title:
                          directUrls.length > 1
                              ? `${directUrls.length} direct ad-free streams (switch via dropdown)`
                              : 'Direct ad-free stream',
                      urls: directUrls
                  }
              ]
            : []),
        ...onlineProviders.map((provider) => ({
            type: 'online',
            providerId: provider.id,
            label: getProviderShortLabel(provider),
            title: provider.hasAds
                ? `${provider.name} (contains ads)`
                : `${provider.name} (ad-free)`,
            hasAds: Boolean(provider.hasAds),
            provider
        }))
    ];

    if (dom.videoPlayerSources) {
        dom.videoPlayerSources.innerHTML = '';
        const showSourcePills = allSources.length > 1 || onlineProviders.length > 0;

        if (showSourcePills) {
            dom.videoPlayerSources.classList.remove('hidden');
            allSources.forEach((src, idx) => {
                const pillBtn = document.createElement('button');
                pillBtn.type = 'button';
                pillBtn.className = `video-source-pill${idx === 0 ? ' active' : ''}`;
                pillBtn.title = src.title;
                pillBtn.dataset.sourceType = src.type;
                if (src.type === 'online') {
                    pillBtn.dataset.providerId = src.providerId;
                }

                const labelSpan = document.createElement('span');
                labelSpan.textContent = src.label;
                pillBtn.appendChild(labelSpan);

                if (src.hasAds) {
                    const adTag = document.createElement('span');
                    adTag.className = 'video-source-ad-badge';
                    adTag.textContent = 'Ads';
                    pillBtn.appendChild(adTag);
                }

                pillBtn.addEventListener('click', () => {
                    const isFailedOnline =
                        src.type === 'online' && failedProviderIds.has(src.providerId);
                    const isFailedDirect =
                        src.type === 'direct' &&
                        src.urls.every((url) => failedDirectUrls.has(url));

                    if (pillBtn.classList.contains('active') && !isFailedOnline && !isFailedDirect) {
                        return;
                    }
                    dom.videoPlayerSources
                        .querySelectorAll('.video-source-pill')
                        .forEach((btn) => btn.classList.remove('active'));
                    pillBtn.classList.add('active');

                                        const handoffSec = getActivePlaybackSecondsForHandoff();
                    if (src.type === 'local') {
                        loadLocalVideoSource(movie.movie_id, src.relPath, {
                            resumeSecondsOverride: handoffSec
                        });
                    } else if (src.type === 'direct') {
                        failedDirectUrls.clear();
                        pillBtn.classList.remove('is-failed');
                        loadDirectRemoteVideoSource(movie.movie_id, src.urls[0], {
                            movie,
                            directUrls: src.urls,
                            resumeSecondsOverride: handoffSec
                        });
                    } else {
                        failedProviderIds.delete(src.providerId);
                        Array.from(failedServerKeys).forEach((k) => {
                            if (k.startsWith(`${src.providerId}:`)) failedServerKeys.delete(k);
                        });
                        pillBtn.classList.remove('is-failed');
                        loadOnlineProviderSource(movie, src.provider, '', {
                            resumeSecondsOverride: handoffSec
                        });
                    }
                });

                dom.videoPlayerSources.appendChild(pillBtn);
            });
        } else {
            dom.videoPlayerSources.classList.add('hidden');
        }
    }

    openModal(dom.videoPlayerModal);

    const initialSource = allSources[0];
    if (initialSource.type === 'local') {
        loadLocalVideoSource(movie.movie_id, initialSource.relPath);
    } else if (initialSource.type === 'direct') {
        loadDirectRemoteVideoSource(movie.movie_id, initialSource.urls[0], {
            movie,
            directUrls: initialSource.urls
        });
    } else {
        loadOnlineProviderSource(movie, initialSource.provider);
    }
}

export function closeVideoPlayerModal() {
    saveActivePlaybackProgress({ force: true });
    playerState.streamRequestId++;
    playerState.playbackMode = 'local';
    playerState.isLoadingSource = false;
    if (document.fullscreenElement || document.webkitFullscreenElement) {
        (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
    }
    setPseudoFullscreen(false);
    resetOnlineFailoverState();
    activeDirectMovie = null;
    activeDirectUrls = [];
    activeDirectUrl = '';
    failedDirectUrls.clear();
    hideServerSelect();
    activeMovieForOnline = null;
    stopOnlineIframePlayback();
    stopLocalVideoPlayback();

    playerState.movieId = '';
    playerState.filePath = '';
    playerState.ticket = '';
    playerState.duration = 0;
    playerState.burnSubTrackIndex = -1;
    playerState.selectedSubtitleValue = '';
    playerState.audioTracks = [];
    playerState.selectedAudioTrackIndex = 0;
    playerState.isScrubbing = false;
    playerState.lastProgressSaveAt = 0;
    playerState.lastSavedPosition = -1;
    playerState.lastKnownPlaybackSec = 0;
    onlineResumeGuardSec = 0;
    onlineResumeGuardUntil = 0;
    playerState.serverSubtitles = [];
    playerState.onlineSubtitles = [];
    playerState.onlineSubtitleResults = [];
    playerState.onlineSubtitleStatus = '';
    playerState.onlineSubtitleSearching = false;
    playerState.subtitleOffsetSeconds = 0;
    playerState.manualSubtitles = [];
    isVideoColorForced = false;
    syncVideoColorButton();
    closeVideoTracksMenu();
    renderVideoTracksMenu();
    renderMobileHeaderTrackSelectors();
    if (dom.srtFileInput) dom.srtFileInput.value = '';
    setPlayerError('');
    refreshCurrentPlayButton();
    closeModal(dom.videoPlayerModal);
}