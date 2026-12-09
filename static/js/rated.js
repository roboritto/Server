import { state } from './state.js';
import { dom } from './dom.js';
import {
    getHeartSvgMarkup,
    createMovieCard,
    sortMoviesList,
    syncSortControlUI
} from './utils.js';
import { openMoviePage } from './movie.js';

export function updateRatedFilterHeartsUI(ratingVal) {
    state.activeRatedFilter = Math.max(0, Math.min(5, parseFloat(ratingVal) || 0));

    dom.ratedFilterHearts.forEach((heartEl, idx) => {
        const heartNumber = idx + 1;
        let fillState = 'empty';
        if (state.activeRatedFilter >= heartNumber) {
            fillState = 'full';
        } else if (state.activeRatedFilter >= heartNumber - 0.5) {
            fillState = 'half';
        }
        heartEl.innerHTML = getHeartSvgMarkup(fillState, `rated-filter-${heartNumber}`);
    });
}

export function toggleRatedSortField() {
    if (state.ratedSort.field === 'rating') {
        state.ratedSort = { field: 'year', dir: 'desc' };
    } else if (state.ratedSort.field === 'year') {
        state.ratedSort = { field: 'alpha', dir: 'asc' };
    } else {
        state.ratedSort = { field: 'rating', dir: 'desc' };
    }
    renderRatedMoviesPage();
}

export function flipRatedSortDirection() {
    state.ratedSort.dir = state.ratedSort.dir === 'asc' ? 'desc' : 'asc';
    renderRatedMoviesPage();
}

export function renderRatedMoviesPage() {
    if (!dom.ratedMoviesGrid) return;

    syncSortControlUI(dom.ratedSortFieldBtn, dom.ratedSortDirBtn, state.ratedSort, {
        allowRating: true
    });

    let ratedMovies = state.moviesDatabase.filter((movie) => (parseFloat(movie.rating) || 0) > 0);

    if (state.activeRatedFilter > 0) {
        ratedMovies = ratedMovies.filter((movie) => {
            const movieRating = parseFloat(movie.rating) || 0;
            return Math.abs(movieRating - state.activeRatedFilter) < 0.01;
        });
    }

    const sortedMovies = sortMoviesList(
        ratedMovies,
        state.ratedSort.field,
        state.ratedSort.dir
    );

    if (dom.ratedMoviesCountBadge) {
        dom.ratedMoviesCountBadge.textContent = `${sortedMovies.length}`;
    }

    dom.ratedMoviesGrid.innerHTML = '';

    if (sortedMovies.length === 0) {
        const emptyText = state.activeRatedFilter > 0
            ? `No movies found with a ${state.activeRatedFilter.toFixed(1)} rating.`
            : 'No rated movies yet.';
        dom.ratedMoviesGrid.innerHTML = `<div class="search-empty-msg" style="grid-column: 1 / -1;">${emptyText}</div>`;
        return;
    }

    sortedMovies.forEach((movie) => {
        dom.ratedMoviesGrid.appendChild(createMovieCard(movie, openMoviePage));
    });
}