import { state } from './state.js';
import { dom } from './dom.js';
import { openModal, closeModal } from './navigation.js';
import {
    RESUME_MIN_SECONDS,
    playerState,
    formatVideoTime
} from './player-state.js';
import {
    updatePlayButtonForMovie as updateLocalPlayButtonForMovie
} from './player-progress.js';
import {
    initTrackCallbacks,
    isTracksMenuOpen,
    closeVideoTracksMenu,
    toggleVideoTracksMenu,
    renderVideoTracksMenu,
    renderMobileHeaderTrackSelectors,
    handleManualSrtUpload
} from './player-tracks.js';
import {
    initPlayerHelperCallbacks,
    refreshCurrentPlayButton,
    setPlayerError,
    hideServerSelect,
    applyPlayerModeForDevice,
    getPlayableLinksForMovie,
    getBestResumeSeconds,
    getActivePlaybackSecondsForHandoff,
    saveActivePlaybackProgress
} from './player-helpers.js';
import {
    initControlCallbacks,
    setPseudoFullscreen,
    exitPseudoFullscreenIfActive,
    showFullscreenControls,
    handleStageTouchStart,
    setControlsHoverState,
    handleFullscreenChange,
    syncVideoControlIcons,
    resetVideoColorMode,
    toggleVideoColorMode,
    handleVideoSurfaceClick,
    handleVideoLoadedMetadata,
    handleVideoTimeUpdate,
    handleVideoPause,
    handleVideoSeeked,
    handleVideoEnded,
    handleStartOverClick,
    savePlaybackProgressOnExit,
    handleVideoSeekInput,
    handleVideoSeekCommit,
    toggleVideoPlayPause,
    toggleVideoMute,
    toggleVideoFullscreen,
    handleVideoPlayerKeydown
} from './player-controls.js';
import {
    initLocalCallbacks,
    stopLocalVideoPlayback,
    reloadStreamForTrackChange,
    handleAudioTrackChange,
    handleBurnSubChange,
    handleCancelPrepareClick,
    loadLocalVideoSource
} from './player-local.js';
import {
    initDirectCallbacks,
    stopRemoteHlsPlayback,
    setActiveDirectContext,
    clearActiveDirectUrl,
    clearFailedDirectUrls,
    areAllDirectUrlsFailed,
    resetDirectState,
    seekRemoteHlsTo,
    loadDirectRemoteVideoSource
} from './player-direct.js';
import {
    initExternalCallbacks,
    initPlayerExtensions,
    getAvailableOnlineProviders,
    getProviderShortLabel,
    isOnlineProviderFailed,
    resetOnlineProviderFailure,
    resetOnlineFailoverState,
    setActiveOnlineMovie,
    failoverToFirstOnlineProvider,
    stopOnlineIframePlayback,
    loadOnlineProviderSource
} from './player-external.js';

export {
    isTracksMenuOpen,
    closeVideoTracksMenu,
    toggleVideoTracksMenu,
    handleManualSrtUpload,
    handleAudioTrackChange,
    handleBurnSubChange,
    handleCancelPrepareClick,
    exitPseudoFullscreenIfActive,
    showFullscreenControls,
    handleStageTouchStart,
    setControlsHoverState,
    handleFullscreenChange,
    syncVideoControlIcons,
    toggleVideoColorMode,
    handleVideoSurfaceClick,
    handleVideoLoadedMetadata,
    handleVideoTimeUpdate,
    handleVideoPause,
    handleVideoSeeked,
    handleVideoEnded,
    handleStartOverClick,
    savePlaybackProgressOnExit,
    handleVideoSeekInput,
    handleVideoSeekCommit,
    toggleVideoPlayPause,
    toggleVideoMute,
    toggleVideoFullscreen,
    handleVideoPlayerKeydown
};

// --- Wire Module Callbacks (Acyclic Dependency Graph) ---
initPlayerHelperCallbacks({
    onRefreshPlayButton: () => {
        if (!state.currentMovieId) return;
        const movie = state.moviesDatabase.find(
            (m) => String(m.movie_id) === String(state.currentMovieId)
        );
        if (movie) updatePlayButtonForMovie(movie);
    }
});

initTrackCallbacks({
    onReloadStream: reloadStreamForTrackChange,
    onControlsActivity: showFullscreenControls
});

initControlCallbacks({
    onSeekRemoteHls: seekRemoteHlsTo
});

initLocalCallbacks({
    onStopExternal: stopOnlineIframePlayback,
    onClearActiveDirect: clearActiveDirectUrl,
    onStopRemoteHls: stopRemoteHlsPlayback,
    onCloseModal: closeVideoPlayerModal
});

initDirectCallbacks({
    onStopExternal: stopOnlineIframePlayback,
    onStopLocal: stopLocalVideoPlayback,
    onFailoverToExternal: failoverToFirstOnlineProvider
});

initExternalCallbacks({
    onStopLocal: stopLocalVideoPlayback,
    onClearActiveDirect: clearActiveDirectUrl,
    onCloseModal: closeVideoPlayerModal
});

initPlayerExtensions();

// --- Play Button & Modal Lifecycle ---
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

export function openVideoPlayerForCurrentMovie() {
    if (!state.currentMovieId || !dom.videoPlayerModal) return;

    const movie = state.moviesDatabase.find((m) => String(m.movie_id) === String(state.currentMovieId));
    if (!movie) return;

    const { localPaths, directUrls } = getPlayableLinksForMovie(movie);
    const onlineProviders = getAvailableOnlineProviders(movie);

    if (localPaths.length === 0 && directUrls.length === 0 && onlineProviders.length === 0) return;

    playerState.manualSubtitles = [];
    resetVideoColorMode();
    applyPlayerModeForDevice();
    resetOnlineFailoverState();
    setActiveOnlineMovie(movie);
    setActiveDirectContext(movie, directUrls);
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
                        src.type === 'online' && isOnlineProviderFailed(src.providerId);
                    const isFailedDirect =
                        src.type === 'direct' && areAllDirectUrlsFailed(src.urls);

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
                        clearFailedDirectUrls();
                        pillBtn.classList.remove('is-failed');
                        loadDirectRemoteVideoSource(movie.movie_id, src.urls[0], {
                            movie,
                            directUrls: src.urls,
                            resumeSecondsOverride: handoffSec
                        });
                    } else {
                        resetOnlineProviderFailure(src.providerId);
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
    resetDirectState();
    hideServerSelect();
    setActiveOnlineMovie(null);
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
    playerState.serverSubtitles = [];
    playerState.onlineSubtitles = [];
    playerState.onlineSubtitleResults = [];
    playerState.onlineSubtitleStatus = '';
    playerState.onlineSubtitleSearching = false;
    playerState.subtitleOffsetSeconds = 0;
    playerState.manualSubtitles = [];
    resetVideoColorMode();
    closeVideoTracksMenu();
    renderVideoTracksMenu();
    renderMobileHeaderTrackSelectors();
    if (dom.srtFileInput) dom.srtFileInput.value = '';
    setPlayerError('');
    refreshCurrentPlayButton();
    closeModal(dom.videoPlayerModal);
}