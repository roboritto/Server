import { state } from './state.js';
import { dom } from './dom.js';
import { sleep } from './utils.js';
import { getAuthHeaders } from './api.js';
import {
    RESUME_MIN_SECONDS,
    RESUME_COMPLETE_RATIO,
    playerState,
    syncSeekBarMetrics
} from './player-state.js';
import { hideResumeBanner, showResumeBanner } from './player-progress.js';
import {
    clearVideoSubtitleTracks,
    closeVideoTracksMenu,
    renderVideoTracksMenu,
    renderMobileHeaderTrackSelectors,
    applySelectedSubtitleTrack,
    fetchCachedExternalSubtitles,
    tryAutoResolveBurnSubtitle
} from './player-tracks.js';
import {
    setPrepareOverlay,
    setPlayerError,
    hideServerSelect,
    getBestResumeSeconds,
    saveActivePlaybackProgress
} from './player-helpers.js';
import {
    clearFullscreenControlsTimer,
    syncVideoControlIcons
} from './player-controls.js';

const PREPARE_POLL_MS = 700;

let activePrepareJobId = '';
let onStopExternal = () => {};
let onClearActiveDirect = () => {};
let onStopRemoteHls = () => {};
let onCloseModal = () => {};

export function initLocalCallbacks(callbacks = {}) {
    if (typeof callbacks.onStopExternal === 'function') {
        onStopExternal = callbacks.onStopExternal;
    }
    if (typeof callbacks.onClearActiveDirect === 'function') {
        onClearActiveDirect = callbacks.onClearActiveDirect;
    }
    if (typeof callbacks.onStopRemoteHls === 'function') {
        onStopRemoteHls = callbacks.onStopRemoteHls;
    }
    if (typeof callbacks.onCloseModal === 'function') {
        onCloseModal = callbacks.onCloseModal;
    }
}

function notifyServerCancelPrepare(ticket) {
    if (!ticket) return;
    fetch(`/api/local-files/stream-stop?ticket=${encodeURIComponent(ticket)}`, {
        method: 'POST',
        keepalive: true
    }).catch(() => {});
}

export function stopLocalVideoPlayback() {
    activePrepareJobId = '';
    onStopRemoteHls();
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

export async function reloadStreamForTrackChange({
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

    onCloseModal();
}

export async function loadLocalVideoSource(
    movieId,
    filePath,
    { resumeSecondsOverride = null } = {}
) {
    if (!dom.localVideoPlayer) return;

    saveActivePlaybackProgress({ force: true });

    const requestId = ++playerState.streamRequestId;
    playerState.playbackMode = 'local';
    playerState.isLoadingSource = true;
    onStopExternal();
    onClearActiveDirect();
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
    playerState.externalSubtitles = [];
    playerState.externalSubtitleResults = [];
    playerState.externalSubtitleStatus = '';
    playerState.externalSubtitleSearching = false;
    playerState.subtitleOffsetSeconds = 0;
    renderVideoTracksMenu();
    renderMobileHeaderTrackSelectors();
    setPlayerError('');
    setPrepareOverlay(true, 'Checking video format...', 0);

    try {
        const [response, cachedExternalSubs] = await Promise.all([
            fetch('/api/local-files/stream-ticket', {
                method: 'POST',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                body: JSON.stringify({
                    movie_id: String(movieId),
                    path: filePath
                })
            }),
            fetchCachedExternalSubtitles(movieId)
        ]);

        const data = await response.json().catch(() => ({}));
        if (requestId !== playerState.streamRequestId) return;

        if (!response.ok) {
            throw new Error(data.detail || 'Could not start video stream.');
        }

        playerState.ticket = data.ticket;
        playerState.duration = Number(data.duration) || 0;
        playerState.serverSubtitles = Array.isArray(data.subtitles) ? data.subtitles : [];
        playerState.externalSubtitles = cachedExternalSubs;
        playerState.audioTracks = Array.isArray(data.audio_tracks) ? data.audio_tracks : [];
        playerState.selectedAudioTrackIndex = 0;

        const defaultIdx = Number.isInteger(data.default_subtitle_index)
            ? data.default_subtitle_index
            : -1;
        const defaultSub = defaultIdx >= 0
            ? playerState.serverSubtitles.find((sub) => sub.index === defaultIdx)
            : null;

        if (defaultSub) {
            const needsExternalReplacement =
                (defaultSub.render_mode === 'burn' && !defaultSub.pgs_canvas) ||
                (playerState.useNativePlayer && defaultSub.render_mode === 'burn');

            if (needsExternalReplacement) {
                setPrepareOverlay(true, 'Finding external text subtitle...', 10);
                const resolvedExternal = await tryAutoResolveBurnSubtitle(
                    movieId,
                    filePath,
                    defaultSub.language || 'en'
                );
                if (requestId !== playerState.streamRequestId) return;

                if (resolvedExternal) {
                    playerState.selectedSubtitleValue = `external:${resolvedExternal.id}`;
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
        } else if (playerState.externalSubtitles.length > 0) {
            playerState.selectedSubtitleValue = `external:${playerState.externalSubtitles[0].id}`;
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