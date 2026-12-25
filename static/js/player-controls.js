import { dom } from './dom.js';
import {
    VIDEO_SEEK_STEP_SECONDS,
    FULLSCREEN_CONTROLS_HIDE_MS,
    PLAYER_PLAY_SVG,
    PLAYER_PAUSE_SVG,
    PLAYER_VOL_ON_SVG,
    PLAYER_VOL_OFF_SVG,
    PLAYER_FS_ENTER_SVG,
    PLAYER_FS_EXIT_SVG,
    playerState,
    isMobileOsDevice,
    formatVideoTime,
    syncSeekBarMetrics
} from './player-state.js';
import { hideResumeBanner } from './player-progress.js';
import { isTracksMenuOpen, closeVideoTracksMenu } from './player-tracks.js';
import {
    getEffectiveMediaDuration,
    persistMovieProgress,
    saveActivePlaybackProgress,
    refreshCurrentPlayButton
} from './player-helpers.js';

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

let isVideoColorForced = false;
let fullscreenControlsTimer = null;
let isHoveringVideoControls = false;
let controlsRevealedByTouchAt = 0;
let onSeekRemoteHls = async () => {};
let onVideoEnded = () => {};

export function initControlCallbacks(callbacks = {}) {
    if (typeof callbacks.onSeekRemoteHls === 'function') {
        onSeekRemoteHls = callbacks.onSeekRemoteHls;
    }
    if (typeof callbacks.onVideoEnded === 'function') {
        onVideoEnded = callbacks.onVideoEnded;
    }
}

// --- Fullscreen (Native + Pseudo-Fullscreen) & Auto-Hide Controls ---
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

export function setPseudoFullscreen(enabled) {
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

export function clearFullscreenControlsTimer() {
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

export function syncVideoColorButton() {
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

export function resetVideoColorMode() {
    isVideoColorForced = false;
    syncVideoColorButton();
}

export function toggleVideoColorMode() {
    isVideoColorForced = !isVideoColorForced;
    syncVideoColorButton();
    dom.videoColorBtn?.blur();
    showFullscreenControls();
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
    onVideoEnded();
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
        onSeekRemoteHls(0);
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
            onSeekRemoteHls(clampedSec);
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