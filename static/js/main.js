import { state } from './state.js';
import { dom } from './dom.js';
import { initTheme, openThemeModal } from './theme.js';
import { triggerDiceRollAnimation } from './utils.js';
import { verifyAndLoadConfig, initAuth, setGuestPreviewMode } from './api.js';
import {
    updateMobileNavVisibility,
    goBackPage,
    navigateToPage,
    openModal,
    closeModal
} from './navigation.js';
import {
    performDatabaseSearch,
    renderSearchResults,
    handleSearchInputKeydown
} from './search.js';
import {
    initHomeCatalogFilters,
    renderHomeRandomMovies,
    toggleNewMoviesFilter,
    clearAllCatalogFilters,
    toggleHomeSortField,
    flipHomeSortDirection
} from './home.js';
import { togglePersonSortField, flipPersonSortDirection } from './person.js';
import {
    updateRatedFilterHeartsUI,
    renderRatedMoviesPage,
    toggleRatedSortField,
    flipRatedSortDirection
} from './rated.js';
import {
    openRandomMoviePage,
    handleToggleHideMovie,
    closeAllDownloadLinkMenus
} from './movie.js';
import {
    openVideoPlayerForCurrentMovie,
    closeVideoPlayerModal,
    handleAudioTrackChange,
    handleBurnSubChange,
    handleCancelPrepareClick,
    handleManualSrtUpload,
    handleVideoLoadedMetadata,
    handleVideoTimeUpdate,
    handleVideoPause,
    handleVideoSeeked,
    handleVideoEnded,
    handleStartOverClick,
    savePlaybackProgressOnExit,
    handleVideoSeekInput,
    handleVideoSeekCommit,
    handleVideoSurfaceClick,
    toggleVideoPlayPause,
    toggleVideoColorMode,
    toggleVideoMute,
    toggleVideoFullscreen,
    toggleVideoTracksMenu,
    closeVideoTracksMenu,
    isTracksMenuOpen,
    syncVideoControlIcons,
    handleVideoPlayerKeydown,
    showFullscreenControls,
    handleStageTouchStart,
    exitPseudoFullscreenIfActive,
    handleFullscreenChange,
    setControlsHoverState
} from './player.js';
import {
    performTmdbSearch,
    updateModalHeartsUI,
    openRatingModalForCurrentMovie,
    saveMovieRatingAndReview,
    renderCollectionModalList,
    openCollectionModalForCurrentMovie,
    handleAddNewCollection,
    openAddLinkModalForCurrentMovie,
    handleAddMovieLink,
    openDeleteMovieModal,
    handleDeleteCurrentMovie
} from './modals.js';
import {
    handlePrecacheCurrentMovie,
    openPrecacheQueueModal,
    closePrecacheQueueModal,
    handleQueueAllUncached,
    handleCancelPrecacheQueue,
    handleClearStreamCache
} from './precache.js';

// --- 1. Auth Listeners ---
dom.authForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    const inputToken = dom.tokenInput?.value.trim();
    if (inputToken) {
        verifyAndLoadConfig(inputToken, true);
    }
});

// --- 2. Global Navigation & Scroll Listeners ---
window.addEventListener('scroll', updateMobileNavVisibility);

dom.navHomeBtn?.addEventListener('click', () => navigateToPage('home-page', dom.navHomeBtn));
dom.navRatedBtn?.addEventListener('click', () => navigateToPage('rated-page', dom.navRatedBtn));
dom.navRandomBtn?.addEventListener('click', openRandomMoviePage);
dom.navSearchBtn?.addEventListener('click', () => openModal(dom.dbSearchModal));
dom.navAddBtn?.addEventListener('click', () => openModal(dom.tmdbAddModal));
dom.navCacheBtn?.addEventListener('click', openPrecacheQueueModal);
dom.navThemeBtn?.addEventListener('click', openThemeModal);

dom.pageBackBtn?.addEventListener('click', goBackPage);

dom.scrollTopBtn?.addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
});

// --- 3. Home Page Listeners ---
dom.guestPreviewToggle?.addEventListener('change', (event) => {
    setGuestPreviewMode(event.target.checked);
});

dom.homeRerollRandomBtn?.addEventListener('click', () => {
    triggerDiceRollAnimation(dom.homeRerollRandomBtn);
    renderHomeRandomMovies();
});

dom.toggleFiltersBtn?.addEventListener('click', () => {
    if (!dom.allMoviesFiltersDrawer) return;
    const isHidden = dom.allMoviesFiltersDrawer.classList.toggle('hidden');
    dom.toggleFiltersBtn.classList.toggle('active', !isHidden);
});

dom.clearAllFiltersBtn?.addEventListener('click', clearAllCatalogFilters);
dom.filterNewBtn?.addEventListener('click', toggleNewMoviesFilter);
dom.homeSortFieldBtn?.addEventListener('click', toggleHomeSortField);
dom.homeSortDirBtn?.addEventListener('click', flipHomeSortDirection);
dom.personSortFieldBtn?.addEventListener('click', togglePersonSortField);
dom.personSortDirBtn?.addEventListener('click', flipPersonSortDirection);

// --- 4. Rated Page Listeners ---
dom.ratedSortFieldBtn?.addEventListener('click', toggleRatedSortField);
dom.ratedSortDirBtn?.addEventListener('click', flipRatedSortDirection);
dom.ratedFilterHearts.forEach((heartEl) => {
    heartEl.addEventListener('click', (event) => {
        const heartIndex = parseInt(heartEl.getAttribute('data-heart-index'), 10);
        const rect = heartEl.getBoundingClientRect();
        const clickX = event.clientX - rect.left;
        const isFirstHalf = clickX < rect.width / 2;

        const clickedRating = isFirstHalf ? (heartIndex - 0.5) : heartIndex;
        const nextRating = Math.abs(state.activeRatedFilter - clickedRating) < 0.01 ? 0.0 : clickedRating;

        updateRatedFilterHeartsUI(nextRating);
        renderRatedMoviesPage();
    });
});

// --- 5. Movie Page & Modal Action Listeners ---
dom.openPlayModalBtn?.addEventListener('click', openVideoPlayerForCurrentMovie);
dom.openDownloadModalBtn?.addEventListener('click', () => openModal(dom.downloadModal));
dom.openRatingModalBtn?.addEventListener('click', openRatingModalForCurrentMovie);
dom.openCollectionModalBtn?.addEventListener('click', openCollectionModalForCurrentMovie);
dom.openAddLinkModalBtn?.addEventListener('click', openAddLinkModalForCurrentMovie);
dom.precacheMovieBtn?.addEventListener('click', handlePrecacheCurrentMovie);
dom.hideMovieBtn?.addEventListener('click', handleToggleHideMovie);
dom.deleteMovieBtn?.addEventListener('click', openDeleteMovieModal);

dom.interactiveHearts.forEach((heartEl) => {
    heartEl.addEventListener('click', (event) => {
        const heartIndex = parseInt(heartEl.getAttribute('data-heart-index'), 10);
        const rect = heartEl.getBoundingClientRect();
        const clickX = event.clientX - rect.left;
        const isFirstHalf = clickX < rect.width / 2;

        const newRating = isFirstHalf ? (heartIndex - 0.5) : heartIndex;
        updateModalHeartsUI(newRating);
    });
});

dom.clearRatingBtn?.addEventListener('click', () => updateModalHeartsUI(0.0));
dom.ratingForm?.addEventListener('submit', saveMovieRatingAndReview);

dom.collectionSearchInput?.addEventListener('input', () => {
    renderCollectionModalList(dom.collectionSearchInput.value);
});
dom.collectionSearchForm?.addEventListener('submit', handleAddNewCollection);

dom.addLinkForm?.addEventListener('submit', handleAddMovieLink);
dom.confirmDeleteMovieBtn?.addEventListener('click', handleDeleteCurrentMovie);

// --- 6. Modal Close & Backdrop Dismiss Wiring ---
const modalCloseBindings = [
    { modal: dom.dbSearchModal, closeBtns: [dom.closeDbSearchBtn] },
    { modal: dom.tmdbAddModal, closeBtns: [dom.closeTmdbAddBtn] },
    { modal: dom.ratingModal, closeBtns: [dom.closeRatingModalBtn] },
    { modal: dom.collectionModal, closeBtns: [dom.closeCollectionModalBtn] },
    { modal: dom.downloadModal, closeBtns: [dom.closeDownloadModalBtn] },
    { modal: dom.deleteMovieModal, closeBtns: [dom.closeDeleteModalBtn, dom.cancelDeleteMovieBtn] },
    { modal: dom.addLinkModal, closeBtns: [dom.closeAddLinkModalBtn] },
    { modal: dom.themeModal, closeBtns: [dom.closeThemeModalBtn] }
];

modalCloseBindings.forEach(({ modal, closeBtns }) => {
    if (!modal) return;
    closeBtns.forEach((btn) => {
        btn?.addEventListener('click', () => closeModal(modal));
    });
    modal.addEventListener('click', (event) => {
        if (event.target === modal) closeModal(modal);
    });
});

dom.closeVideoPlayerBtn?.addEventListener('click', closeVideoPlayerModal);
dom.closeCacheQueueBtn?.addEventListener('click', closePrecacheQueueModal);
dom.cacheQueueModal?.addEventListener('click', (event) => {
    if (event.target === dom.cacheQueueModal) closePrecacheQueueModal();
});
dom.queueAllUncachedBtn?.addEventListener('click', handleQueueAllUncached);
dom.cancelPrecacheQueueBtn?.addEventListener('click', handleCancelPrecacheQueue);
dom.clearStreamCacheBtn?.addEventListener('click', handleClearStreamCache);
dom.videoPlayerModal?.addEventListener('click', (event) => {
    if (event.target === dom.videoPlayerModal) {
        closeVideoPlayerModal();
        return;
    }
    if (
        isTracksMenuOpen() &&
        !dom.videoTracksMenu?.contains(event.target) &&
        !dom.videoTracksBtn?.contains(event.target) &&
        !dom.videoMobileSubsBtn?.contains(event.target)
    ) {
        closeVideoTracksMenu();
    }
});
dom.videoAudioSelect?.addEventListener('change', handleAudioTrackChange);
dom.videoBurnSubSelect?.addEventListener('change', handleBurnSubChange);
dom.videoPrepareCancelBtn?.addEventListener('click', handleCancelPrepareClick);
dom.loadSrtBtn?.addEventListener('click', () => dom.srtFileInput?.click());
dom.srtFileInput?.addEventListener('change', handleManualSrtUpload);
dom.localVideoPlayer?.addEventListener('click', handleVideoSurfaceClick);
dom.localVideoPlayer?.addEventListener('loadedmetadata', handleVideoLoadedMetadata);
dom.localVideoPlayer?.addEventListener('timeupdate', handleVideoTimeUpdate);
dom.localVideoPlayer?.addEventListener('play', syncVideoControlIcons);
dom.localVideoPlayer?.addEventListener('pause', handleVideoPause);
dom.localVideoPlayer?.addEventListener('seeked', handleVideoSeeked);
dom.localVideoPlayer?.addEventListener('ended', handleVideoEnded);
dom.localVideoPlayer?.addEventListener('volumechange', syncVideoControlIcons);
dom.videoStartOverBtn?.addEventListener('click', handleStartOverClick);
window.addEventListener('pagehide', savePlaybackProgressOnExit);
dom.videoPlayPauseBtn?.addEventListener('click', toggleVideoPlayPause);
dom.videoSeekSlider?.addEventListener('input', handleVideoSeekInput);
dom.videoSeekSlider?.addEventListener('change', handleVideoSeekCommit);
dom.videoTracksBtn?.addEventListener('click', toggleVideoTracksMenu);
dom.videoMobileSubsBtn?.addEventListener('click', toggleVideoTracksMenu);
dom.videoColorBtn?.addEventListener('click', toggleVideoColorMode);
dom.videoMuteBtn?.addEventListener('click', toggleVideoMute);
dom.videoFullscreenBtn?.addEventListener('click', toggleVideoFullscreen);
dom.videoPlayerStage?.addEventListener('mousemove', showFullscreenControls);
dom.videoPlayerStage?.addEventListener('touchstart', handleStageTouchStart, { passive: true });
dom.videoCustomControls?.addEventListener('mouseenter', () => setControlsHoverState(true));
dom.videoCustomControls?.addEventListener('mouseleave', () => setControlsHoverState(false));
dom.videoTracksMenu?.addEventListener('mouseenter', () => setControlsHoverState(true));
dom.videoTracksMenu?.addEventListener('mouseleave', () => setControlsHoverState(false));
document.addEventListener('fullscreenchange', handleFullscreenChange);
document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
document.addEventListener('keydown', (event) => {
    if (!dom.videoPlayerModal || dom.videoPlayerModal.classList.contains('hidden')) return;

    if (event.key === 'Escape') {
        if (isTracksMenuOpen()) {
            closeVideoTracksMenu();
            return;
        }
        if (exitPseudoFullscreenIfActive()) {
            return;
        }
        closeVideoPlayerModal();
        return;
    }

    handleVideoPlayerKeydown(event);
});

// --- 7. Shared Search & TMDB Search Listeners ---
dom.homeSearchForm?.addEventListener('submit', (event) => event.preventDefault());
dom.modalSearchForm?.addEventListener('submit', (event) => event.preventDefault());

dom.tmdbSearchForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    const query = dom.tmdbSearchInput ? dom.tmdbSearchInput.value : '';
    clearTimeout(state.tmdbSearchTimeout);
    if (query.trim()) {
        performTmdbSearch(query);
    }
});

dom.homeSearchInput?.addEventListener('input', () => {
    const query = dom.homeSearchInput.value;
    if (!query.trim()) {
        dom.homeSearchResults?.classList.add('hidden');
        if (dom.homeSearchResults) dom.homeSearchResults.innerHTML = '';
        return;
    }
    const matches = performDatabaseSearch(query);
    renderSearchResults(matches, dom.homeSearchResults);
});

dom.homeSearchInput?.addEventListener('focus', () => {
    if (dom.homeSearchInput.value.trim()) {
        const matches = performDatabaseSearch(dom.homeSearchInput.value);
        renderSearchResults(matches, dom.homeSearchResults);
    }
});

dom.homeSearchInput?.addEventListener('keydown', (event) => {
    handleSearchInputKeydown(event, dom.homeSearchResults, {
        onEscape: () => {
            dom.homeSearchResults?.classList.add('hidden');
            dom.homeSearchInput?.blur();
        }
    });
});

dom.modalSearchInput?.addEventListener('input', () => {
    const query = dom.modalSearchInput.value;
    if (!query.trim()) {
        if (dom.modalSearchResults) dom.modalSearchResults.innerHTML = '';
        return;
    }
    const matches = performDatabaseSearch(query);
    renderSearchResults(matches, dom.modalSearchResults);
});

dom.modalSearchInput?.addEventListener('keydown', (event) => {
    handleSearchInputKeydown(event, dom.modalSearchResults, {
        onEscape: () => {
            dom.modalSearchInput?.blur();
            closeModal(dom.dbSearchModal);
        }
    });
});

dom.tmdbSearchInput?.addEventListener('input', () => {
    const query = dom.tmdbSearchInput.value;
    clearTimeout(state.tmdbSearchTimeout);

    if (!query.trim()) {
        state.latestTmdbSearchQuery = '';
        if (dom.tmdbSearchResults) dom.tmdbSearchResults.innerHTML = '';
        return;
    }

    state.tmdbSearchTimeout = setTimeout(() => {
        performTmdbSearch(query);
    }, 300);
});

document.addEventListener('click', (event) => {
    if (dom.homeSearchForm && !dom.homeSearchForm.contains(event.target)) {
        dom.homeSearchResults?.classList.add('hidden');
    }
    if (!event.target.closest('.download-link-menu-wrap')) {
        closeAllDownloadLinkMenus();
    }
});

// --- 8. Global Keyboard Shortcut ('/' to Search) ---
document.addEventListener('keydown', (event) => {
    if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
    if (!dom.appContainer || dom.appContainer.classList.contains('hidden')) return;

    const activeEl = document.activeElement;
    if (
        activeEl &&
        (activeEl.tagName === 'INPUT' ||
            activeEl.tagName === 'TEXTAREA' ||
            activeEl.isContentEditable)
    ) {
        return;
    }

    if (document.querySelector('.modal-overlay:not(.hidden)')) return;

    event.preventDefault();

    if (state.currentPage === 'home-page' && window.scrollY <= 100 && dom.homeSearchInput) {
        dom.homeSearchInput.focus();
    } else if (dom.dbSearchModal) {
        openModal(dom.dbSearchModal);
    }
});

// --- 9. Initialize App ---
initTheme();
initHomeCatalogFilters();
updateRatedFilterHeartsUI(0.0);
initAuth();
if (dom.authScreen && !dom.authScreen.classList.contains('hidden')) {
    dom.tokenInput?.focus();
}