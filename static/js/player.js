import { state } from './state.js';
import { dom } from './dom.js';
import { openModal, closeModal } from './navigation.js';
import {
    RESUME_MIN_SECONDS,
    playerState,
    formatVideoTime
} from './player-state.js';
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
    getAvailableExternalProviders,
    getProviderShortLabel,
    resetExternalProviderFailure,
    resetExternalFailoverState,
    setActiveExternalMovie,
    failoverToFirstExternalProvider,
    stopExternalIframePlayback,
    loadExternalProviderSource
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

const UP_NEXT_COUNTDOWN_SECONDS = 5;

const collectionQueue = {
    name: '',
    movies: [],
    index: -1
};

let queueBarEl = null;
let queueLabelEl = null;
let queueSelectEl = null;
let queuePrevBtn = null;
let queueNextBtn = null;

let upNextToastEl = null;
let upNextTextEl = null;
let upNextTimer = null;
let upNextRemainingSec = 0;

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
    onSeekRemoteHls: seekRemoteHlsTo,
    onVideoEnded: handleQueueMovieEnded
});

initLocalCallbacks({
    onStopExternal: stopExternalIframePlayback,
    onClearActiveDirect: clearActiveDirectUrl,
    onStopRemoteHls: stopRemoteHlsPlayback,
    onCloseModal: closeVideoPlayerModal
});

initDirectCallbacks({
    onStopExternal: stopExternalIframePlayback,
    onStopLocal: stopLocalVideoPlayback,
    onFailoverToExternal: failoverToFirstExternalProvider
});

initExternalCallbacks({
    onStopLocal: stopLocalVideoPlayback,
    onClearActiveDirect: clearActiveDirectUrl,
    onCloseModal: closeVideoPlayerModal,
    onVideoEnded: handleQueueMovieEnded
});

initPlayerExtensions();

// --- Collection Queue Helpers ---
export function hasPlayableSourceForMovie(movie) {
    if (!movie) return false;
    const { localPaths, directUrls } = getPlayableLinksForMovie(movie);
    if (localPaths.length > 0 || directUrls.length > 0) return true;
    return getAvailableExternalProviders(movie).length > 0;
}

function clearUpNextCountdown() {
    if (upNextTimer) {
        clearInterval(upNextTimer);
        upNextTimer = null;
    }
    upNextRemainingSec = 0;
    upNextToastEl?.classList.add('hidden');
}

function ensureQueueBarElements() {
    if (queueBarEl) return queueBarEl;
    const modalContent = dom.videoPlayerModal?.querySelector('#video-player-modal-content');
    const headerEl = modalContent?.querySelector('#video-player-header');
    if (!modalContent || !headerEl) return null;

    const bar = document.createElement('div');
    bar.id = 'video-queue-bar';
    bar.className = 'hidden';

    const label = document.createElement('span');
    label.id = 'video-queue-label';

    const controls = document.createElement('div');
    controls.className = 'video-queue-controls';

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'video-queue-nav-btn';
    prevBtn.title = 'Previous movie in queue';
    prevBtn.setAttribute('aria-label', 'Previous movie in queue');
    prevBtn.textContent = '‹ Prev';
    prevBtn.addEventListener('click', () => {
        if (collectionQueue.index > 0) {
            playQueueIndex(collectionQueue.index - 1);
        }
    });

    const select = document.createElement('select');
    select.id = 'video-queue-select';
    select.className = 'video-tool-select';
    select.setAttribute('aria-label', 'Collection queue');
    select.addEventListener('change', () => {
        const pickedIdx = parseInt(select.value, 10);
        if (Number.isInteger(pickedIdx) && pickedIdx !== collectionQueue.index) {
            playQueueIndex(pickedIdx);
        }
    });

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'video-queue-nav-btn';
    nextBtn.title = 'Next movie in queue';
    nextBtn.setAttribute('aria-label', 'Next movie in queue');
    nextBtn.textContent = 'Next ›';
    nextBtn.addEventListener('click', () => {
        if (collectionQueue.index >= 0 && collectionQueue.index < collectionQueue.movies.length - 1) {
            playQueueIndex(collectionQueue.index + 1);
        }
    });

    controls.appendChild(prevBtn);
    controls.appendChild(select);
    controls.appendChild(nextBtn);
    bar.appendChild(label);
    bar.appendChild(controls);

    headerEl.insertAdjacentElement('afterend', bar);

    queueBarEl = bar;
    queueLabelEl = label;
    queueSelectEl = select;
    queuePrevBtn = prevBtn;
    queueNextBtn = nextBtn;
    return bar;
}

function ensureUpNextToast() {
    if (upNextToastEl) return upNextToastEl;
    if (!dom.videoPlayerStage) return null;

    const toast = document.createElement('div');
    toast.id = 'video-upnext-toast';
    toast.className = 'hidden';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');

    const text = document.createElement('span');
    text.id = 'video-upnext-text';

    const actions = document.createElement('div');
    actions.className = 'video-upnext-actions';

    const playNowBtn = document.createElement('button');
    playNowBtn.type = 'button';
    playNowBtn.className = 'video-upnext-play-btn';
    playNowBtn.textContent = 'Play Now';
    playNowBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        const nextIdx = collectionQueue.index + 1;
        clearUpNextCountdown();
        if (nextIdx < collectionQueue.movies.length) {
            playQueueIndex(nextIdx, { skipSavePrevious: true });
        }
    });

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'video-upnext-cancel-btn';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        clearUpNextCountdown();
    });

    actions.appendChild(playNowBtn);
    actions.appendChild(cancelBtn);
    toast.appendChild(text);
    toast.appendChild(actions);

    dom.videoPlayerStage.appendChild(toast);
    upNextToastEl = toast;
    upNextTextEl = text;
    return toast;
}

function renderQueueBar() {
    const bar = ensureQueueBarElements();
    if (!bar) return;

    const total = collectionQueue.movies.length;
    if (total === 0 || collectionQueue.index < 0) {
        bar.classList.add('hidden');
        return;
    }

    bar.classList.remove('hidden');
    if (queueLabelEl) {
        const prefix = collectionQueue.name ? `${collectionQueue.name} • ` : 'Queue • ';
        queueLabelEl.textContent = `${prefix}${collectionQueue.index + 1} / ${total}`;
        queueLabelEl.title = queueLabelEl.textContent;
    }

    if (queueSelectEl) {
        queueSelectEl.innerHTML = '';
        collectionQueue.movies.forEach((m, idx) => {
            const opt = document.createElement('option');
            opt.value = String(idx);
            const yr = m.release_year ? ` (${m.release_year})` : '';
            opt.textContent = `${idx + 1}. ${m.title || `Movie #${m.movie_id}`}${yr}`;
            opt.selected = idx === collectionQueue.index;
            queueSelectEl.appendChild(opt);
        });
    }

    if (queuePrevBtn) queuePrevBtn.disabled = collectionQueue.index <= 0;
    if (queueNextBtn) queueNextBtn.disabled = collectionQueue.index >= total - 1;
}

function resetCollectionQueue() {
    clearUpNextCountdown();
    collectionQueue.name = '';
    collectionQueue.movies = [];
    collectionQueue.index = -1;
    queueBarEl?.classList.add('hidden');
}

function handleQueueMovieEnded() {
    if (
        collectionQueue.movies.length === 0 ||
        collectionQueue.index < 0 ||
        collectionQueue.index >= collectionQueue.movies.length - 1
    ) {
        return;
    }

    const nextIdx = collectionQueue.index + 1;
    const nextMovie = collectionQueue.movies[nextIdx];
    if (!nextMovie) return;

    clearUpNextCountdown();
    const toast = ensureUpNextToast();
    if (!toast || !upNextTextEl) {
        playQueueIndex(nextIdx, { skipSavePrevious: true });
        return;
    }

    upNextRemainingSec = UP_NEXT_COUNTDOWN_SECONDS;
    const nextTitle = nextMovie.title || `Movie #${nextMovie.movie_id}`;
    const updateLabel = () => {
        upNextTextEl.textContent = `Up next: ${nextTitle} in ${upNextRemainingSec}s`;
    };
    updateLabel();
    toast.classList.remove('hidden');

    // Cancel countdown if the viewer replays or seeks back on the finished movie
    const cancelIfResumed = () => {
        if (upNextTimer) clearUpNextCountdown();
    };
    dom.localVideoPlayer?.addEventListener('play', cancelIfResumed, { once: true });
    dom.localVideoPlayer?.addEventListener('seeking', cancelIfResumed, { once: true });

    upNextTimer = setInterval(() => {
        upNextRemainingSec -= 1;
        if (upNextRemainingSec <= 0) {
            clearUpNextCountdown();
            playQueueIndex(nextIdx, { skipSavePrevious: true });
            return;
        }
        updateLabel();
    }, 1000);
}

function playQueueIndex(index, { skipSavePrevious = false } = {}) {
    if (index < 0 || index >= collectionQueue.movies.length) return;
    clearUpNextCountdown();

    if (!skipSavePrevious && playerState.movieId) {
        saveActivePlaybackProgress({ force: true });
    }

    collectionQueue.index = index;
    renderQueueBar();
    mountMovieInPlayer(collectionQueue.movies[index], { isQueueSwitch: true });
}

// --- Play Button & Modal Lifecycle ---
export function updatePlayButtonForMovie(movie) {
    if (!dom.openPlayModalBtn || !movie) return;

    const { localPaths, directUrls } = getPlayableLinksForMovie(movie);
    const externalProviders = getAvailableExternalProviders(movie);

    if (localPaths.length > 0) {
        const resumeSec = getBestResumeSeconds(movie.movie_id, localPaths[0], 0);
        const labelSpan = dom.openPlayModalBtn.querySelector('span');
        if (labelSpan) {
            labelSpan.textContent = resumeSec >= RESUME_MIN_SECONDS ? 'Resume' : 'Play';
        }
        dom.openPlayModalBtn.title =
            resumeSec >= RESUME_MIN_SECONDS
                ? `Resume local video (${formatVideoTime(resumeSec)})`
                : 'Play local video';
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
                : 'Play direct stream';
        dom.openPlayModalBtn.classList.remove('hidden');
        return;
    }

    if (externalProviders.length > 0) {
        const primary = externalProviders[0];
        const resumeSec = getBestResumeSeconds(
            movie.movie_id,
            `external:${primary.id}`,
            0
        );
        const labelSpan = dom.openPlayModalBtn.querySelector('span');
        if (labelSpan) {
            labelSpan.textContent = resumeSec >= RESUME_MIN_SECONDS ? 'Resume' : 'Play';
        }
        dom.openPlayModalBtn.title =
            resumeSec >= RESUME_MIN_SECONDS
                ? `Resume external (${formatVideoTime(resumeSec)})`
                : `Stream via ${getProviderShortLabel(primary)}`;
        dom.openPlayModalBtn.classList.remove('hidden');
    } else {
        dom.openPlayModalBtn.classList.add('hidden');
    }
}

function mountMovieInPlayer(movie, { isQueueSwitch = false } = {}) {
    if (!movie || !dom.videoPlayerModal) return false;

    const { localPaths, directUrls } = getPlayableLinksForMovie(movie);
    const externalProviders = getAvailableExternalProviders(movie);

    if (localPaths.length === 0 && directUrls.length === 0 && externalProviders.length === 0) {
        return false;
    }

    clearUpNextCountdown();

    // Clear previous movie identity so switching movies never carries over the old timestamp
    if (isQueueSwitch) {
        playerState.movieId = '';
        playerState.filePath = '';
        playerState.activeSourceKey = '';
        playerState.lastKnownPlaybackSec = 0;
        playerState.duration = 0;
    }

    playerState.manualSubtitles = [];
    if (!isQueueSwitch) {
        resetVideoColorMode();
    }
    applyPlayerModeForDevice();
    resetExternalFailoverState();
    setActiveExternalMovie(movie);
    setActiveDirectContext(movie, directUrls);
    hideServerSelect();

    if (dom.videoPlayerTitle) {
        dom.videoPlayerTitle.textContent = movie.title || `Movie #${movie.movie_id}`;
    }

    const primarySources = [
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
                              ? `${directUrls.length} direct streams (switch via dropdown)`
                              : 'Direct stream',
                      urls: directUrls
                  }
              ]
            : [])
    ];

    const hasPrimarySources = primarySources.length > 0;
    const showSourcesBar = primarySources.length > 1 || externalProviders.length > 0;

    if (dom.videoPlayerSources) {
        dom.videoPlayerSources.innerHTML = '';

        if (showSourcesBar) {
            dom.videoPlayerSources.classList.remove('hidden');

            // 1. Local & Direct pills
            primarySources.forEach((src, idx) => {
                const pillBtn = document.createElement('button');
                pillBtn.type = 'button';
                pillBtn.className = `video-source-pill${idx === 0 ? ' active' : ''}`;
                pillBtn.title = src.title;
                pillBtn.dataset.sourceType = src.type;

                const labelSpan = document.createElement('span');
                labelSpan.textContent = src.label;
                pillBtn.appendChild(labelSpan);

                pillBtn.addEventListener('click', () => {
                    clearUpNextCountdown();
                    const isFailedDirect =
                        src.type === 'direct' && areAllDirectUrlsFailed(src.urls);

                    if (pillBtn.classList.contains('active') && !isFailedDirect) {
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
                    } else {
                        clearFailedDirectUrls();
                        pillBtn.classList.remove('is-failed');
                        loadDirectRemoteVideoSource(movie.movie_id, src.urls[0], {
                            movie,
                            directUrls: src.urls,
                            resumeSecondsOverride: handoffSec
                        });
                    }
                });

                dom.videoPlayerSources.appendChild(pillBtn);
            });

            // 2. Single grouped dropdown for all external providers
            if (externalProviders.length > 0) {
                const providerSelect = document.createElement('select');
                providerSelect.className = `video-tool-select video-provider-select${!hasPrimarySources ? ' active' : ''}`;
                providerSelect.setAttribute('aria-label', 'External provider');
                providerSelect.title = `${externalProviders.length} external provider(s)`;

                if (hasPrimarySources) {
                    const placeholderOpt = document.createElement('option');
                    placeholderOpt.value = '';
                    placeholderOpt.textContent = `External (${externalProviders.length})`;
                    placeholderOpt.disabled = true;
                    placeholderOpt.hidden = true;
                    placeholderOpt.selected = true;
                    providerSelect.appendChild(placeholderOpt);
                }

                const standardProviders = externalProviders.filter((p) => !p.hasAds);
                const alternateProviders = externalProviders.filter((p) => p.hasAds);
                const useOptGroups = standardProviders.length > 0 && alternateProviders.length > 0;

                const appendProviderOptions = (parentEl, list, showAdSuffix = false) => {
                    list.forEach((provider) => {
                        const opt = document.createElement('option');
                        const shortLabel = getProviderShortLabel(provider);
                        const baseLabel =
                            showAdSuffix && provider.hasAds ? `${shortLabel} (Ads)` : shortLabel;
                        opt.value = provider.id;
                        opt.dataset.providerId = provider.id;
                        opt.dataset.baseLabel = baseLabel;
                        opt.textContent = baseLabel;
                        parentEl.appendChild(opt);
                    });
                };

                if (useOptGroups) {
                    const primaryGroup = document.createElement('optgroup');
                    primaryGroup.label = 'Ad-Free';
                    appendProviderOptions(primaryGroup, standardProviders, false);
                    providerSelect.appendChild(primaryGroup);

                    const secondaryGroup = document.createElement('optgroup');
                    secondaryGroup.label = 'With Ads';
                    appendProviderOptions(secondaryGroup, alternateProviders, false);
                    providerSelect.appendChild(secondaryGroup);
                } else {
                    appendProviderOptions(providerSelect, externalProviders, true);
                }

                if (!hasPrimarySources) {
                    providerSelect.value = externalProviders[0].id;
                }

                providerSelect.addEventListener('change', () => {
                    clearUpNextCountdown();
                    const chosenId = providerSelect.value;
                    if (!chosenId) return;
                    const chosenProvider = externalProviders.find((p) => p.id === chosenId);
                    if (!chosenProvider) return;

                    dom.videoPlayerSources
                        .querySelectorAll('.video-source-pill')
                        .forEach((btn) => btn.classList.remove('active'));
                    providerSelect.classList.add('active');
                    providerSelect.classList.remove('is-failed');

                    const handoffSec = getActivePlaybackSecondsForHandoff();
                    resetExternalProviderFailure(chosenProvider.id);
                    loadExternalProviderSource(movie, chosenProvider, '', {
                        resumeSecondsOverride: handoffSec
                    });
                });

                dom.videoPlayerSources.appendChild(providerSelect);
            }
        } else {
            dom.videoPlayerSources.classList.add('hidden');
        }
    }

    if (!isQueueSwitch) {
        openModal(dom.videoPlayerModal);
    }

    if (hasPrimarySources) {
        const initialSource = primarySources[0];
        if (initialSource.type === 'local') {
            loadLocalVideoSource(movie.movie_id, initialSource.relPath);
        } else {
            loadDirectRemoteVideoSource(movie.movie_id, initialSource.urls[0], {
                movie,
                directUrls: initialSource.urls
            });
        }
    } else {
        if (dom.localVideoPlayer?.webkitDisplayingFullscreen) {
            try {
                dom.localVideoPlayer.webkitExitFullscreen?.();
            } catch {}
        }
        loadExternalProviderSource(movie, externalProviders[0]);
    }

    return true;
}

export async function openVideoPlayerForCurrentMovie() {
    if (!state.currentMovieId || !dom.videoPlayerModal) return;
    await playerState.extensionsReadyPromise;
    const movie = state.moviesDatabase.find((m) => String(m.movie_id) === String(state.currentMovieId));
    if (!movie) return;

    resetCollectionQueue();
    mountMovieInPlayer(movie, { isQueueSwitch: false });
}

export async function openVideoPlayerForCollection(collectionName, orderedMovies) {
    if (!dom.videoPlayerModal || !Array.isArray(orderedMovies)) return;
    await playerState.extensionsReadyPromise;

    const playableMovies = orderedMovies.filter((m) => hasPlayableSourceForMovie(m));
    if (playableMovies.length === 0) {
        alert('No playable movies were found in this collection.');
        return;
    }

    clearUpNextCountdown();
    collectionQueue.name = String(collectionName || '').trim();
    collectionQueue.movies = playableMovies;
    collectionQueue.index = 0;

    renderQueueBar();
    mountMovieInPlayer(playableMovies[0], { isQueueSwitch: false });
}

export function closeVideoPlayerModal() {
    saveActivePlaybackProgress({ force: true });
    resetCollectionQueue();
    playerState.streamRequestId++;
    playerState.playbackMode = 'local';
    playerState.isLoadingSource = false;
    if (document.fullscreenElement || document.webkitFullscreenElement) {
        (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
    }
    setPseudoFullscreen(false);
    resetExternalFailoverState();
    resetDirectState();
    hideServerSelect();
    setActiveExternalMovie(null);
    stopExternalIframePlayback();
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
    playerState.externalSubtitles = [];
    playerState.externalSubtitleResults = [];
    playerState.externalSubtitleStatus = '';
    playerState.externalSubtitleSearching = false;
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