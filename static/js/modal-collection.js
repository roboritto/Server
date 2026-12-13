import { state } from './state.js';
import { dom } from './dom.js';
import { parseCollectionArray, sortMoviesList } from './utils.js';
import { getAuthHeaders } from './api.js';
import { openModal } from './navigation.js';
import { getFuzzyScore } from './search.js';
import { renderMovieCollections } from './movie.js';

// =========================================================================
// Add to Collection Modal (+ Custom Watch Order Editor)
// =========================================================================
function getAllUniqueCollections() {
    const colMap = new Map();
    state.moviesDatabase.forEach((movie) => {
        parseCollectionArray(movie.collection).forEach((colName) => {
            const lower = colName.toLowerCase();
            if (!colMap.has(lower)) {
                colMap.set(lower, colName);
            }
        });
    });

    return Array.from(colMap.values()).sort((a, b) => a.localeCompare(b));
}

function getMoviesInCollection(colName) {
    const colKey = colName.toLowerCase();
    return state.moviesDatabase.filter((m) =>
        parseCollectionArray(m.collection)
            .map((c) => c.toLowerCase())
            .includes(colKey)
    );
}

function setCollectionSearchFormVisible(visible) {
    const formEl = dom.collectionSearchInput?.closest('form');
    formEl?.classList.toggle('hidden', !visible);
}

async function updateMovieCollectionsInCsv(movie, updatedCollectionsArray) {
    const newCollectionString = updatedCollectionsArray.join(', ');

    try {
        if (!state.isDemoMode) {
            const response = await fetch(`/api/movies/${movie.movie_id}`, {
                method: 'PUT',
                headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                body: JSON.stringify({
                    collection: newCollectionString
                })
            });

            if (!response.ok) {
                throw new Error('Failed to update collections in CSV');
            }
        }

        movie.collection = newCollectionString;
        renderMovieCollections(movie);
    } catch (error) {
        console.error('Error saving collection update:', error);
        alert('Could not update collection. Please check your connection.');
    }
}

async function persistCollectionOrder(colName, movieIds) {
    const colKey = colName.toLowerCase();
    const cleanIds = (movieIds || []).map((id) => String(id));

    if (!state.isDemoMode) {
        const response = await fetch('/api/collection-orders', {
            method: 'PUT',
            headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
                collection: colName,
                movie_ids: cleanIds
            })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(data.detail || 'Could not save custom collection order.');
        }
    }

    if (cleanIds.length > 0) {
        state.collectionOrders[colKey] = cleanIds;
        state.collectionSorts[colKey] = { field: 'custom', dir: 'asc' };
    } else {
        delete state.collectionOrders[colKey];
        state.collectionSorts[colKey] = { field: 'year', dir: 'asc' };
    }

    const activeMovie = state.moviesDatabase.find(
        (m) => String(m.movie_id) === String(state.currentMovieId)
    );
    if (activeMovie) {
        renderMovieCollections(activeMovie);
    }
}

function openCollectionReorderView(colName) {
    if (!dom.collectionListContainer) return;

    const colKey = colName.toLowerCase();
    const matchingMovies = getMoviesInCollection(colName);
    const savedIds = state.collectionOrders?.[colKey] || null;
    let hasCustomOrder = Array.isArray(savedIds) && savedIds.length > 0;

    let draftMovies = sortMoviesList(
        matchingMovies,
        hasCustomOrder ? 'custom' : 'year',
        'asc',
        savedIds
    );
    let draggedIndex = null;

    setCollectionSearchFormVisible(false);
    dom.collectionListContainer.innerHTML = '';

    const viewEl = document.createElement('div');
    viewEl.className = 'collection-reorder-view';

    const headerEl = document.createElement('div');
    headerEl.className = 'collection-reorder-header';

    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'collection-reorder-back-btn';
    backBtn.title = 'Back to collections';
    backBtn.setAttribute('aria-label', 'Back to collections');
    backBtn.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="15 18 9 12 15 6"></polyline>
        </svg>
    `;
    backBtn.addEventListener('click', () => {
        setCollectionSearchFormVisible(true);
        renderCollectionModalList(dom.collectionSearchInput ? dom.collectionSearchInput.value : '');
    });

    const titleWrap = document.createElement('div');
    titleWrap.className = 'collection-reorder-title-wrap';
    const titleEl = document.createElement('div');
    titleEl.className = 'collection-reorder-title';
    titleEl.textContent = colName;
    const subEl = document.createElement('div');
    subEl.className = 'collection-reorder-sub';
    subEl.textContent = 'Drag or use arrows to set custom order';
    titleWrap.appendChild(titleEl);
    titleWrap.appendChild(subEl);

    headerEl.appendChild(backBtn);
    headerEl.appendChild(titleWrap);
    viewEl.appendChild(headerEl);

    const listEl = document.createElement('div');
    listEl.className = 'collection-reorder-list';
    viewEl.appendChild(listEl);

    const actionsEl = document.createElement('div');
    actionsEl.className = 'collection-reorder-actions';

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'collection-reorder-reset-btn';
    resetBtn.textContent = 'Reset to Year';
    resetBtn.disabled = !hasCustomOrder;

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'collection-reorder-save-btn';
    saveBtn.textContent = 'Save Order';

    actionsEl.appendChild(resetBtn);
    actionsEl.appendChild(saveBtn);
    viewEl.appendChild(actionsEl);
    dom.collectionListContainer.appendChild(viewEl);

    const moveItem = (fromIdx, toIdx) => {
        if (
            fromIdx === toIdx ||
            fromIdx < 0 ||
            toIdx < 0 ||
            fromIdx >= draftMovies.length ||
            toIdx >= draftMovies.length
        ) {
            return;
        }
        const [moved] = draftMovies.splice(fromIdx, 1);
        draftMovies.splice(toIdx, 0, moved);
        renderReorderRows();
    };

    const renderReorderRows = () => {
        listEl.innerHTML = '';

        draftMovies.forEach((m, idx) => {
            const rowEl = document.createElement('div');
            rowEl.className = 'collection-reorder-item';
            if (String(m.movie_id) === String(state.currentMovieId)) {
                rowEl.classList.add('is-current-movie');
            }
            rowEl.draggable = true;
            rowEl.dataset.index = String(idx);

            const handleEl = document.createElement('span');
            handleEl.className = 'collection-reorder-handle';
            handleEl.setAttribute('aria-hidden', 'true');
            handleEl.innerHTML = `
                <svg viewBox="0 0 24 24" fill="currentColor" stroke="none">
                    <circle cx="9" cy="6" r="1.6"></circle>
                    <circle cx="15" cy="6" r="1.6"></circle>
                    <circle cx="9" cy="12" r="1.6"></circle>
                    <circle cx="15" cy="12" r="1.6"></circle>
                    <circle cx="9" cy="18" r="1.6"></circle>
                    <circle cx="15" cy="18" r="1.6"></circle>
                </svg>
            `;

            const rankEl = document.createElement('span');
            rankEl.className = 'collection-reorder-rank';
            rankEl.textContent = `${idx + 1}`;

            let thumbEl;
            if (m.poster_path) {
                thumbEl = document.createElement('img');
                thumbEl.src = m.poster_path;
                thumbEl.alt = m.title || '';
                thumbEl.className = 'collection-reorder-thumb';
            } else {
                thumbEl = document.createElement('div');
                thumbEl.className = 'collection-reorder-thumb collection-reorder-thumb-placeholder';
            }

            const infoEl = document.createElement('div');
            infoEl.className = 'collection-reorder-info';
            const nameEl = document.createElement('div');
            nameEl.className = 'collection-reorder-name';
            nameEl.textContent = m.title || `Movie #${m.movie_id}`;
            nameEl.title = nameEl.textContent;
            const yearEl = document.createElement('div');
            yearEl.className = 'collection-reorder-year';
            yearEl.textContent = m.release_year || 'Unknown Year';
            infoEl.appendChild(nameEl);
            infoEl.appendChild(yearEl);

            const moveBtnsEl = document.createElement('div');
            moveBtnsEl.className = 'collection-reorder-move-btns';

            const upBtn = document.createElement('button');
            upBtn.type = 'button';
            upBtn.className = 'collection-reorder-move-btn';
            upBtn.title = 'Move up';
            upBtn.setAttribute('aria-label', `Move ${nameEl.textContent} up`);
            upBtn.disabled = idx === 0;
            upBtn.innerHTML = `
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                    <polyline points="18 15 12 9 6 15"></polyline>
                </svg>
            `;
            upBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                moveItem(idx, idx - 1);
            });

            const downBtn = document.createElement('button');
            downBtn.type = 'button';
            downBtn.className = 'collection-reorder-move-btn';
            downBtn.title = 'Move down';
            downBtn.setAttribute('aria-label', `Move ${nameEl.textContent} down`);
            downBtn.disabled = idx === draftMovies.length - 1;
            downBtn.innerHTML = `
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                    <polyline points="6 9 12 15 18 9"></polyline>
                </svg>
            `;
            downBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                moveItem(idx, idx + 1);
            });

            moveBtnsEl.appendChild(upBtn);
            moveBtnsEl.appendChild(downBtn);

            rowEl.addEventListener('dragstart', (e) => {
                draggedIndex = idx;
                rowEl.classList.add('is-dragging');
                if (e.dataTransfer) {
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', String(idx));
                }
            });

            rowEl.addEventListener('dragover', (e) => {
                e.preventDefault();
                if (draggedIndex !== null && draggedIndex !== idx) {
                    rowEl.classList.add('drag-over');
                }
            });

            rowEl.addEventListener('dragleave', () => {
                rowEl.classList.remove('drag-over');
            });

            rowEl.addEventListener('drop', (e) => {
                e.preventDefault();
                rowEl.classList.remove('drag-over');
                if (draggedIndex !== null && draggedIndex !== idx) {
                    moveItem(draggedIndex, idx);
                }
                draggedIndex = null;
            });

            rowEl.addEventListener('dragend', () => {
                draggedIndex = null;
                rowEl.classList.remove('is-dragging');
                listEl.querySelectorAll('.drag-over').forEach((el) => el.classList.remove('drag-over'));
            });

            rowEl.appendChild(handleEl);
            rowEl.appendChild(rankEl);
            rowEl.appendChild(thumbEl);
            rowEl.appendChild(infoEl);
            rowEl.appendChild(moveBtnsEl);
            listEl.appendChild(rowEl);
        });
    };

    renderReorderRows();

    saveBtn.addEventListener('click', async () => {
        saveBtn.disabled = true;
        resetBtn.disabled = true;
        saveBtn.textContent = 'Saving...';

        try {
            await persistCollectionOrder(
                colName,
                draftMovies.map((m) => String(m.movie_id))
            );
            setCollectionSearchFormVisible(true);
            renderCollectionModalList(dom.collectionSearchInput ? dom.collectionSearchInput.value : '');
        } catch (error) {
            console.error('Save collection order error:', error);
            alert(error.message || 'Could not save custom order.');
            saveBtn.disabled = false;
            resetBtn.disabled = !hasCustomOrder;
            saveBtn.textContent = 'Save Order';
        }
    });

    resetBtn.addEventListener('click', async () => {
        saveBtn.disabled = true;
        resetBtn.disabled = true;
        resetBtn.textContent = 'Resetting...';

        try {
            await persistCollectionOrder(colName, []);
            hasCustomOrder = false;
            draftMovies = sortMoviesList(matchingMovies, 'year', 'asc');
            renderReorderRows();
            resetBtn.textContent = 'Reset to Year';
            saveBtn.disabled = false;
        } catch (error) {
            console.error('Reset collection order error:', error);
            alert(error.message || 'Could not reset custom order.');
            saveBtn.disabled = false;
            resetBtn.disabled = !hasCustomOrder;
            resetBtn.textContent = 'Reset to Year';
        }
    });
}

export function renderCollectionModalList(filterQuery = '') {
    if (!dom.collectionListContainer || !state.currentMovieId) return;

    setCollectionSearchFormVisible(true);

    const movie = state.moviesDatabase.find((m) => String(m.movie_id) === String(state.currentMovieId));
    if (!movie) return;

    const currentMovieColsLower = parseCollectionArray(movie.collection).map((c) => c.toLowerCase());
    const allCollections = getAllUniqueCollections();
    const cleanQuery = filterQuery.trim();

    const filteredCollections = cleanQuery
        ? allCollections.filter((colName) => getFuzzyScore(cleanQuery, colName) > 0)
        : allCollections;

    dom.collectionListContainer.innerHTML = '';

    if (filteredCollections.length === 0) {
        const emptyMsg = cleanQuery
            ? `No existing collection matches "${cleanQuery}". Tap "Add" to create it!`
            : 'No collections exist yet. Type a name above and tap "Add"!';
        dom.collectionListContainer.innerHTML = `<div class="search-empty-msg">${emptyMsg}</div>`;
        return;
    }

    filteredCollections.forEach((colName) => {
        const colKey = colName.toLowerCase();
        const isSelected = currentMovieColsLower.includes(colKey);
        const movieCount = getMoviesInCollection(colName).length;
        const hasCustomOrder =
            Array.isArray(state.collectionOrders?.[colKey]) &&
            state.collectionOrders[colKey].length > 0;

        const itemEl = document.createElement('div');
        itemEl.className = `collection-option-item${isSelected ? ' selected' : ''}`;

        itemEl.innerHTML = `
            <div class="collection-checkmark-box">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                    <polyline points="20 6 9 17 4 12"></polyline>
                </svg>
            </div>
            <span class="collection-option-name"></span>
        `;
        itemEl.querySelector('.collection-option-name').textContent = colName;

        if (movieCount >= 2) {
            const reorderBtn = document.createElement('button');
            reorderBtn.type = 'button';
            reorderBtn.className = `collection-reorder-trigger${hasCustomOrder ? ' has-custom-order' : ''}`;
            reorderBtn.title = hasCustomOrder ? 'Edit custom order' : 'Set custom order';
            reorderBtn.setAttribute('aria-label', `Set custom order for ${colName}`);
            reorderBtn.innerHTML = `
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <line x1="3" y1="6" x2="13" y2="6"></line>
                    <line x1="3" y1="12" x2="11" y2="12"></line>
                    <line x1="3" y1="18" x2="9" y2="18"></line>
                    <polyline points="15 8 18 5 21 8"></polyline>
                    <polyline points="15 16 18 19 21 16"></polyline>
                    <line x1="18" y1="5" x2="18" y2="19"></line>
                </svg>
            `;
            reorderBtn.addEventListener('click', (event) => {
                event.stopPropagation();
                openCollectionReorderView(colName);
            });
            itemEl.appendChild(reorderBtn);
        }

        itemEl.addEventListener('click', async () => {
            const latestCols = parseCollectionArray(movie.collection);
            const existsIdx = latestCols.findIndex((c) => c.toLowerCase() === colKey);

            if (existsIdx > -1) {
                latestCols.splice(existsIdx, 1);
            } else {
                latestCols.push(colName);
            }

            await updateMovieCollectionsInCsv(movie, latestCols);
            renderCollectionModalList(dom.collectionSearchInput ? dom.collectionSearchInput.value : '');
        });

        dom.collectionListContainer.appendChild(itemEl);
    });
}

export function openCollectionModalForCurrentMovie() {
    if (!state.currentMovieId) return;
    if (dom.collectionSearchInput) {
        dom.collectionSearchInput.value = '';
    }
    setCollectionSearchFormVisible(true);
    renderCollectionModalList('');
    openModal(dom.collectionModal);
    dom.collectionSearchInput?.focus();
}

export async function handleAddNewCollection(event) {
    event.preventDefault();
    if (!state.currentMovieId || !dom.collectionSearchInput) return;

    const cleanNewName = dom.collectionSearchInput.value.trim().replace(/,/g, '').trim();
    if (!cleanNewName) return;

    const movie = state.moviesDatabase.find((m) => String(m.movie_id) === String(state.currentMovieId));
    if (!movie) return;

    const allCollections = getAllUniqueCollections();
    const existingMatch = allCollections.find((c) => c.toLowerCase() === cleanNewName.toLowerCase());
    const finalCollectionName = existingMatch || cleanNewName;

    const currentMovieCols = parseCollectionArray(movie.collection);
    const alreadyInMovie = currentMovieCols.some(
        (c) => c.toLowerCase() === finalCollectionName.toLowerCase()
    );

    if (!alreadyInMovie) {
        currentMovieCols.push(finalCollectionName);
        if (dom.addNewCollectionBtn) dom.addNewCollectionBtn.disabled = true;
        await updateMovieCollectionsInCsv(movie, currentMovieCols);
        if (dom.addNewCollectionBtn) dom.addNewCollectionBtn.disabled = false;
    }

    dom.collectionSearchInput.value = '';
    renderCollectionModalList('');
}