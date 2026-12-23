import { state } from './state.js';
import { dom } from './dom.js';
import { parseLinkArray } from './utils.js';
import {
    SHARED_MOVIE_PROGRESS_KEY,
    RESUME_MIN_SECONDS,
    PROGRESS_SAVE_INTERVAL_MS,
    playerState,
    isIosDevice,
    isHttpLink,
    isDirectVideoUrl,
    isLinkFlaggedBroken
} from './player-state.js';
import {
    getResumeSecondsForSource,
    persistWatchProgress,
    saveCurrentPlaybackProgress
} from './player-progress.js';
import { renderMobileHeaderTrackSelectors } from './player-tracks.js';

let lastSharedProgressSaveAt = 0;
let onRefreshPlayButton = () => {};

export function initPlayerHelperCallbacks(callbacks = {}) {
    if (typeof callbacks.onRefreshPlayButton === 'function') {
        onRefreshPlayButton = callbacks.onRefreshPlayButton;
    }
}

export function refreshCurrentPlayButton() {
    onRefreshPlayButton();
}

export function setPrepareOverlay(visible, statusText = '', percent = 0, { showCancel = false } = {}) {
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

export function setPlayerError(message = '') {
    if (!dom.videoPlayerError) return;
    dom.videoPlayerError.textContent = message;
    dom.videoPlayerError.classList.toggle('hidden', !message);
}

export function hideServerSelect() {
    if (!dom.videoServerSelect) return;
    dom.videoServerSelect.classList.add('hidden');
    dom.videoServerSelect.innerHTML = '';
    dom.videoServerSelect.onchange = null;
}

export function applyPlayerModeForDevice() {
    const useNative = isIosDevice();
    playerState.useNativePlayer = useNative;
    dom.videoPlayerModal?.classList.toggle('native-mobile-player', useNative);
    if (dom.localVideoPlayer) {
        dom.localVideoPlayer.controls = useNative;
    }
    renderMobileHeaderTrackSelectors();
}

export function getPlayableLinksForMovie(movie) {
    const allLinks = parseLinkArray(movie?.link).filter(
        (entry) => !isLinkFlaggedBroken(movie?.movie_id, entry, state.brokenLinks)
    );
    const localPaths = state.isDemoMode
        ? []
        : allLinks.filter((entry) => !isHttpLink(entry));
    const directUrls = allLinks.filter((entry) => isDirectVideoUrl(entry));
    return { localPaths, directUrls };
}

export function getEffectiveMediaDuration() {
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

export function getBestResumeSeconds(movieId, primarySourceKey, totalDuration = 0) {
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

export function persistMovieProgress(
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

export function getActivePlaybackSecondsForHandoff() {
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

export function saveActivePlaybackProgress({ force = true } = {}) {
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