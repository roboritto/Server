import { state } from './state.js';
import { dom } from './dom.js';
import { getAuthHeaders } from './api.js';
import {
    RESUME_MIN_SECONDS,
    RESUME_COMPLETE_RATIO,
    playerState,
    getDirectVideoExtension,
    formatVideoTime,
    syncSeekBarMetrics
} from './player-state.js';
import { showResumeBanner } from './player-progress.js';
import {
    clearVideoSubtitleTracks,
    closeVideoTracksMenu,
    renderVideoTracksMenu,
    renderMobileHeaderTrackSelectors,
    applySelectedSubtitleTrack,
    fetchCachedExternalSubtitles
} from './player-tracks.js';
import {
    setPrepareOverlay,
    setPlayerError,
    hideServerSelect,
    getEffectiveMediaDuration,
    getBestResumeSeconds,
    persistMovieProgress,
    getActivePlaybackSecondsForHandoff,
    saveActivePlaybackProgress
} from './player-helpers.js';
import { syncVideoControlIcons } from './player-controls.js';

let activeHlsInstance = null;
let activeDirectMovie = null;
let activeDirectUrls = [];
let activeDirectUrl = '';
const failedDirectUrls = new Set();

let onStopExternal = () => {};
let onStopLocal = () => {};
let onFailoverToExternal = () => false;

export function initDirectCallbacks(callbacks = {}) {
    if (typeof callbacks.onStopExternal === 'function') {
        onStopExternal = callbacks.onStopExternal;
    }
    if (typeof callbacks.onStopLocal === 'function') {
        onStopLocal = callbacks.onStopLocal;
    }
    if (typeof callbacks.onFailoverToExternal === 'function') {
        onFailoverToExternal = callbacks.onFailoverToExternal;
    }
}

export function setActiveDirectContext(movie, directUrls = []) {
    activeDirectMovie = movie || null;
    activeDirectUrls = Array.isArray(directUrls) ? directUrls : [];
    activeDirectUrl = '';
    failedDirectUrls.clear();
}

export function clearActiveDirectUrl() {
    activeDirectUrl = '';
}

export function clearFailedDirectUrls() {
    failedDirectUrls.clear();
}

export function areAllDirectUrlsFailed(urls) {
    return Array.isArray(urls) && urls.length > 0 && urls.every((url) => failedDirectUrls.has(url));
}

export function resetDirectState() {
    activeDirectMovie = null;
    activeDirectUrls = [];
    activeDirectUrl = '';
    failedDirectUrls.clear();
}

export function stopRemoteHlsPlayback({ keepCaching = true } = {}) {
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

    // 2. All direct links failed -> mark Direct pill failed and hand off to external sources if available
    syncDirectSourcePillState(false);
    renderDirectLinkSelector(activeDirectMovie, activeDirectUrls, failedUrl);

    if (activeDirectMovie && onFailoverToExternal(activeDirectMovie, handoffSec, reason)) {
        return true;
    }

    // 3. No fallback sources available
    setPrepareOverlay(false);
    playerState.isLoadingSource = false;
    setPlayerError(
        reason
            ? `All direct links failed (${reason}). Try downloading the movie instead.`
            : 'All direct links failed to play. Try downloading the movie instead.'
    );
    return false;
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

export async function seekRemoteHlsTo(targetSec) {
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

export async function loadDirectRemoteVideoSource(
    movieId,
    remoteUrl,
    { movie = null, directUrls = null, statusMessage = '', resumeSecondsOverride = null } = {}
) {
    if (!dom.localVideoPlayer || !remoteUrl) return;

    saveActivePlaybackProgress({ force: true });

    const requestId = ++playerState.streamRequestId;
    playerState.playbackMode = 'local';
    playerState.isLoadingSource = true;
    onStopExternal();
    onStopLocal();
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
    playerState.externalSubtitles = [];
    playerState.externalSubtitleResults = [];
    playerState.externalSubtitleStatus = '';
    playerState.externalSubtitleSearching = false;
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
        const [ticketRes, cachedExternalSubs] = await Promise.all([
            !state.isDemoMode && state.serverApiToken
                ? fetch('/api/remote-stream/ticket', {
                      method: 'POST',
                      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                      body: JSON.stringify({
                          movie_id: String(movieId),
                          url: remoteUrl
                      })
                  })
                : Promise.resolve(null),
            fetchCachedExternalSubtitles(movieId)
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

        playerState.externalSubtitles = cachedExternalSubs;
        if (playerState.externalSubtitles.length > 0) {
            playerState.selectedSubtitleValue = `external:${playerState.externalSubtitles[0].id}`;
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

                // iOS WebKit safeguard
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