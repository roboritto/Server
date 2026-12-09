import { state } from './state.js';
import { dom } from './dom.js';
import { createMovieCard, sortMoviesList, syncSortControlUI } from './utils.js';
import { pushCurrentStateToHistory, navigateToPage } from './navigation.js';
import { openMoviePage } from './movie.js';

function findPersonByIdentifier(personIdentifier) {
    return state.peopleDatabase.find(
        (p) =>
            (p.id && String(p.id) === String(personIdentifier)) ||
            p.name.toLowerCase() === String(personIdentifier).toLowerCase()
    );
}

export function renderPersonFilmography(personObj = null) {
    if (!dom.personMoviesGrid) return;

    const person = personObj || findPersonByIdentifier(state.currentPersonId);
    if (!person) return;

    syncSortControlUI(dom.personSortFieldBtn, dom.personSortDirBtn, state.personSort);

    const personMovies = state.moviesDatabase.filter((movie) => {
        const directed = (movie.directors || []).some(
            (d) =>
                (d.id && person.id && String(d.id) === String(person.id)) ||
                d.name.toLowerCase() === person.name.toLowerCase()
        );
        const acted = (movie.cast || []).some(
            (a) =>
                (a.id && person.id && String(a.id) === String(person.id)) ||
                a.name.toLowerCase() === person.name.toLowerCase()
        );
        return directed || acted;
    });

    const sortedMovies = sortMoviesList(
        personMovies,
        state.personSort.field,
        state.personSort.dir
    );

    dom.personMoviesGrid.innerHTML = '';
    sortedMovies.forEach((movie) => {
        dom.personMoviesGrid.appendChild(createMovieCard(movie, openMoviePage));
    });
}

export function togglePersonSortField() {
    if (state.personSort.field === 'alpha') {
        state.personSort = { field: 'year', dir: 'desc' };
    } else {
        state.personSort = { field: 'alpha', dir: 'asc' };
    }
    renderPersonFilmography();
}

export function flipPersonSortDirection() {
    state.personSort.dir = state.personSort.dir === 'asc' ? 'desc' : 'asc';
    renderPersonFilmography();
}

export function openPersonPage(personIdentifier, recordHistory = true) {
    if (!dom.personPage) return;

    const person = findPersonByIdentifier(personIdentifier);
    if (!person) return;

    const personKey = person.id ? String(person.id) : person.name;

    if (recordHistory && (state.currentPage !== 'person-page' || String(state.currentPersonId) !== String(personKey))) {
        pushCurrentStateToHistory();
    }

    state.currentPersonId = personKey;

    if (dom.personAvatarContainer) {
        dom.personAvatarContainer.innerHTML = person.profile_path
            ? `<img src="${person.profile_path}" alt="${person.name}" class="person-avatar-img">`
            : `<div class="person-avatar-placeholder">No Photo</div>`;
    }

    if (dom.personRoleLabel) dom.personRoleLabel.textContent = person.role || '';
    if (dom.personName) dom.personName.textContent = person.name;

    renderPersonFilmography(person);

    navigateToPage('person-page', null, false);
}