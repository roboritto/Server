import { state } from './state.js';
import { dom } from './dom.js';
import {
    getHeartSvgMarkup,
    getKualaLumpurTimestamp,
    parseLinkArray
} from './utils.js';
import { rebuildPeopleIndex } from './api.js';
import { openModal, closeModal, goBackPage } from './navigation.js';
import { renderHomeAllMovies, renderHomeRandomMovies } from './home.js';
import { renderRatedMoviesPage } from './rated.js';
import { openMoviePage } from './movie.js';

// =========================================================================
// 1. Rating & Review Modal
// =========================================================================
export function updateModalHeartsUI(ratingVal) {
    state.selectedModalRating = Math.max(0, Math.min(5, parseFloat(ratingVal) || 0));

    dom.interactiveHearts.forEach((heartEl, idx) => {
        const heartNumber = idx + 1;
        let fillState = 'empty';
        if (state.selectedModalRating >= heartNumber) {
            fillState = 'full';
        } else if (state.selectedModalRating >= heartNumber - 0.5) {
            fillState = 'half';
        }
        heartEl.innerHTML = getHeartSvgMarkup(fillState, `modal-${heartNumber}`);
    });

    if (dom.ratingValueDisplay) {
        dom.ratingValueDisplay.textContent = `${state.selectedModalRating.toFixed(1)} / 5.0`;
    }
}

export function openRatingModalForCurrentMovie() {
    const movie = state.moviesDatabase.find((m) => String(m.movie_id) === String(state.currentMovieId));
    if (!movie) return;

    updateModalHeartsUI(parseFloat(movie.rating) || 0.0);

    if (dom.reviewTextarea) {
        dom.reviewTextarea.value = movie.review || '';
    }

    openModal(dom.ratingModal);
}

export async function saveMovieRatingAndReview(event) {
    event.preventDefault();
    if (!state.currentMovieId) return;

    const movie = state.moviesDatabase.find((m) => String(m.movie_id) === String(state.currentMovieId));
    if (!movie) return;

    const floatRating = parseFloat(state.selectedModalRating.toFixed(1));
    const reviewText = dom.reviewTextarea ? dom.reviewTextarea.value.trim() : '';
    const klTimestamp = getKualaLumpurTimestamp();

    if (dom.saveRatingBtn) {
        dom.saveRatingBtn.disabled = true;
        dom.saveRatingBtn.textContent = 'Saving...';
    }

    try {
        if (!state.isDemoMode) {
            const response = await fetch(`/api/movies/${state.currentMovieId}`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    'x-api-token': state.serverApiToken
                },
                body: JSON.stringify({
                    rating: floatRating,
                    last_watch: klTimestamp,
                    review: reviewText
                })
            });

            if (!response.ok) {
                throw new Error('Failed to save rating and review to CSV');
            }
        }

        movie.rating = floatRating;
        movie.last_watch = klTimestamp;
        movie.review = reviewText;

        openMoviePage(state.currentMovieId, false);
        renderHomeAllMovies();
        renderRatedMoviesPage();
        closeModal(dom.ratingModal);
    } catch (error) {
        console.error('Error updating rating/review:', error);
        alert('Could not save rating/review. Please check your connection.');
    } finally {
        if (dom.saveRatingBtn) {
            dom.saveRatingBtn.disabled = false;
            dom.saveRatingBtn.textContent = 'Save Review';
        }
    }
}

// =========================================================================
// 2. Add Download Link Modal
// =========================================================================
export function openAddLinkModalForCurrentMovie() {
    if (!state.currentMovieId || !dom.addLinkModal) return;
    if (dom.addLinkInput) {
        dom.addLinkInput.value = '';
    }
    openModal(dom.addLinkModal);
}

export async function handleAddMovieLink(event) {
    event.preventDefault();
    if (!state.currentMovieId || !dom.addLinkInput) return;

    let newLink = dom.addLinkInput.value.trim();
    if (!newLink) return;

    if (!/^https?:\/\//i.test(newLink)) {
        newLink = newLink
            .replace(/^["']|["']$/g, '')
            .replace(/\\/g, '/')
            .replace(/^(\.\/)+/, '')
            .replace(/^\/+/, '');
    }

    if (!newLink) return;

    if (newLink.includes(',')) {
        alert('Links and local file paths cannot contain commas.');
        return;
    }

    const movie = state.moviesDatabase.find((m) => String(m.movie_id) === String(state.currentMovieId));
    if (!movie) return;

    const existingLinks = parseLinkArray(movie.link);
    if (existingLinks.some((l) => l.toLowerCase() === newLink.toLowerCase())) {
        alert('This link or file path is already saved for this movie.');
        return;
    }

    const updatedLinkString = existingLinks.length > 0
        ? `${existingLinks.join(', ')}, ${newLink}`
        : newLink;

    if (dom.saveAddLinkBtn) {
        dom.saveAddLinkBtn.disabled = true;
        dom.saveAddLinkBtn.textContent = 'Saving...';
    }

    try {
        if (!state.isDemoMode) {
            const response = await fetch(`/api/movies/${state.currentMovieId}`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    'x-api-token': state.serverApiToken
                },
                body: JSON.stringify({
                    link: updatedLinkString
                })
            });

            if (!response.ok) {
                throw new Error('Failed to save link to CSV');
            }
        }

        movie.link = updatedLinkString;
        const rawRow = state.rawCsvMovies.find((row) => String(row.movie_id) === String(state.currentMovieId));
        if (rawRow) rawRow.link = updatedLinkString;

        openMoviePage(state.currentMovieId, false);
        dom.addLinkInput.value = '';
        closeModal(dom.addLinkModal);
    } catch (error) {
        console.error('Error adding movie link:', error);
        alert('Could not save link. Please check your connection.');
    } finally {
        if (dom.saveAddLinkBtn) {
            dom.saveAddLinkBtn.disabled = false;
            dom.saveAddLinkBtn.textContent = 'Add Link';
        }
    }
}

// =========================================================================
// 3. Confirm Remove Movie Modal
// =========================================================================
export function openDeleteMovieModal() {
    if (!state.currentMovieId || !dom.deleteMovieModal) return;

    const movie = state.moviesDatabase.find((m) => String(m.movie_id) === String(state.currentMovieId));
    const movieTitleText = movie ? movie.title : `Movie #${state.currentMovieId}`;

    if (dom.deleteMovieTargetTitle) {
        dom.deleteMovieTargetTitle.textContent = `"${movieTitleText}"`;
    }

    openModal(dom.deleteMovieModal);
}

export async function handleDeleteCurrentMovie() {
    if (!state.currentMovieId) return;

    const idToDelete = String(state.currentMovieId);
    if (dom.deleteMovieBtn) dom.deleteMovieBtn.disabled = true;
    if (dom.cancelDeleteMovieBtn) dom.cancelDeleteMovieBtn.disabled = true;
    if (dom.confirmDeleteMovieBtn) {
        dom.confirmDeleteMovieBtn.disabled = true;
        dom.confirmDeleteMovieBtn.textContent = 'Removing...';
    }

    try {
        if (!state.isDemoMode) {
            const response = await fetch(`/api/movies/${idToDelete}`, {
                method: 'DELETE',
                headers: { 'x-api-token': state.serverApiToken }
            });

            if (!response.ok) {
                throw new Error('Failed to delete movie from server');
            }
        }

        state.rawCsvMovies = state.rawCsvMovies.filter((row) => String(row.movie_id) !== idToDelete);
        state.moviesDatabase = state.moviesDatabase.filter((m) => String(m.movie_id) !== idToDelete);
        delete state.brokenLinks[idToDelete];
        Object.keys(state.collectionOrders).forEach((colKey) => {
            const next = state.collectionOrders[colKey].filter((id) => String(id) !== idToDelete);
            if (next.length > 0) {
                state.collectionOrders[colKey] = next;
            } else {
                delete state.collectionOrders[colKey];
            }
        });
        rebuildPeopleIndex();

        renderHomeAllMovies();
        if (state.hasInitializedHomeRandom) {
            renderHomeRandomMovies();
        }
        renderRatedMoviesPage();

        state.navigationHistory = state.navigationHistory.filter((entry) => {
            if (entry.pageId === 'movie-page' && String(entry.movieId) === idToDelete) {
                return false;
            }
            if (entry.pageId === 'person-page' && entry.personId) {
                return state.peopleDatabase.some(
                    (p) =>
                        (p.id && String(p.id) === String(entry.personId)) ||
                        p.name.toLowerCase() === String(entry.personId).toLowerCase()
                );
            }
            return true;
        });

        state.currentMovieId = null;

        closeModal(dom.deleteMovieModal);
        goBackPage();
    } catch (error) {
        console.error('Error deleting movie:', error);
        alert('Could not remove movie. Please check your connection.');
    } finally {
        if (dom.deleteMovieBtn) dom.deleteMovieBtn.disabled = false;
        if (dom.cancelDeleteMovieBtn) dom.cancelDeleteMovieBtn.disabled = false;
        if (dom.confirmDeleteMovieBtn) {
            dom.confirmDeleteMovieBtn.disabled = false;
            dom.confirmDeleteMovieBtn.textContent = 'Remove';
        }
    }
}