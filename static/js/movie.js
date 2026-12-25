import { state } from './state.js';
import { dom } from './dom.js';
import {
    getHeartSvgMarkup,
    parseCollectionArray,
    parseLinkArray,
    triggerDiceRollAnimation,
    sortMoviesList,
    createSortControl
} from './utils.js';
import { pushCurrentStateToHistory, navigateToPage, closeModal } from './navigation.js';
import { openPersonPage } from './person.js';
import { playerState } from './player-state.js';
import {
    updatePlayButtonForMovie,
    hasPlayableSourceForMovie,
    openVideoPlayerForCollection
} from './player.js';
import { refreshMoviePrecacheButton } from './precache.js';

function renderRatingHearts(ratingValue) {
    if (!dom.movieHearts) return;
    dom.movieHearts.innerHTML = '';

    const fullCount = Math.floor(ratingValue);
    const hasHalf = (ratingValue - fullCount) >= 0.5;

    for (let i = 0; i < fullCount; i++) {
        dom.movieHearts.innerHTML += getHeartSvgMarkup('full', `page-full-${i}`);
    }
    if (hasHalf) {
        dom.movieHearts.innerHTML += getHeartSvgMarkup('half', 'page-half');
    }
}

async function handleDownloadCollection(colName, matchingMovies, downloadBtnEl) {
    if (state.isDemoMode) {
        alert('Collection ZIP downloads require the self-hosted Python backend.');
        return;
    }
    if (!colName || !downloadBtnEl) return;

    const btnTextEl = downloadBtnEl.querySelector('.collection-download-btn-text');
    const titlesMap = {};
    const movieOrder = [];

    matchingMovies.forEach((m) => {
        const idStr = String(m.movie_id);
        const yearSuffix = m.release_year ? ` (${m.release_year})` : '';
        titlesMap[idStr] = `${m.title || `Movie_${idStr}`}${yearSuffix}`;
        movieOrder.push(idStr);
    });

    downloadBtnEl.disabled = true;
    if (btnTextEl) btnTextEl.textContent = 'Preparing...';

    try {
        const response = await fetch('/api/collections/download-ticket', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-api-token': state.serverApiToken
            },
            body: JSON.stringify({
                collection: colName,
                titles: titlesMap,
                movie_order: movieOrder
            })
        });

        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(data.detail || 'Could not prepare collection download.');
        }

        const downloadUrl = `/api/collections/download?ticket=${encodeURIComponent(data.ticket)}`;
        const tempLink = document.createElement('a');
        tempLink.href = downloadUrl;
        tempLink.style.display = 'none';
        document.body.appendChild(tempLink);
        tempLink.click();
        tempLink.remove();

        if (data.skipped_count > 0) {
            alert(
                `Downloading ${data.downloadable_count} movie(s). ${data.skipped_count} movie(s) could not be direct-downloaded and are listed in _skipped_movies.txt inside the ZIP.`
            );
        }
    } catch (error) {
        console.error('Collection download error:', error);
        alert(error.message || 'Failed to download collection.');
    } finally {
        downloadBtnEl.disabled = false;
        if (btnTextEl) btnTextEl.textContent = 'Download All';
    }
}

export function renderMovieCollections(movie) {
    if (!dom.movieCollectionsContainer) return;
    dom.movieCollectionsContainer.innerHTML = '';

    const collectionNames = parseCollectionArray(movie.collection);
    if (collectionNames.length === 0) return;

    collectionNames.forEach((colName) => {
        const colKey = colName.toLowerCase();
        const matchingMovies = state.moviesDatabase.filter((m) => {
            const mCols = parseCollectionArray(m.collection).map((c) => c.toLowerCase());
            return mCols.includes(colKey);
        });

        const hasSavedCustomOrder =
            Array.isArray(state.collectionOrders?.[colKey]) &&
            state.collectionOrders[colKey].length > 0;

        if (!state.collectionSorts[colKey]) {
            state.collectionSorts[colKey] = {
                field: hasSavedCustomOrder ? 'custom' : 'year',
                dir: 'asc'
            };
        }
        let currentSortedMovies = [];

        const sectionEl = document.createElement('div');
        sectionEl.className = 'movie-collection-block';

        const headerRowEl = document.createElement('div');
        headerRowEl.className = 'collection-header-row';

        const headingEl = document.createElement('h2');
        headingEl.className = 'movie-section-heading';
        headingEl.textContent = colName;
        headerRowEl.appendChild(headingEl);

        const actionsEl = document.createElement('div');
        actionsEl.className = 'collection-header-actions';

        const listEl = document.createElement('div');
        listEl.className = 'collection-list';

        const renderCollectionCards = () => {
            const colSort = state.collectionSorts[colKey];
            const customOrderIds = state.collectionOrders?.[colKey] || null;
            currentSortedMovies = sortMoviesList(
                matchingMovies,
                colSort.field,
                colSort.dir,
                customOrderIds
            );
            listEl.innerHTML = '';

            currentSortedMovies.forEach((colMovie) => {
                const cardEl = document.createElement('div');
                cardEl.className = 'collection-card';
                cardEl.dataset.movieId = String(colMovie.movie_id);
                if (colMovie.is_hidden) {
                    cardEl.classList.add('is-hidden-movie');
                }
                if (String(colMovie.movie_id) === String(movie.movie_id)) {
                    cardEl.classList.add('current-collection-movie');
                }

                const bgImg = colMovie.backdrop_path || colMovie.poster_path;
                if (bgImg) {
                    cardEl.style.backgroundImage = `url('${bgImg}')`;
                }

                cardEl.innerHTML = `
                    <div class="collection-card-overlay">
                        <div class="collection-card-title">${colMovie.title}</div>
                    </div>
                `;

                cardEl.addEventListener('click', () => {
                    if (String(colMovie.movie_id) !== String(movie.movie_id)) {
                        openMoviePage(colMovie.movie_id);
                    }
                });

                listEl.appendChild(cardEl);
            });
        };

        const sortControlEl = createSortControl({
            field: state.collectionSorts[colKey].field,
            dir: state.collectionSorts[colKey].dir,
            defaultYearDir: 'asc',
            allowCustom: true,
            onChange: (nextSort) => {
                state.collectionSorts[colKey] = nextSort;
                renderCollectionCards();
            }
        });
        actionsEl.appendChild(sortControlEl);

        const playAllBtn = document.createElement('button');
        playAllBtn.type = 'button';
        playAllBtn.className = 'collection-play-btn hidden';
        playAllBtn.setAttribute('aria-label', `Play all movies in ${colName}`);
        playAllBtn.innerHTML = `
            <svg viewBox="0 0 24 24" fill="currentColor" stroke="none">
                <polygon points="6 4 20 12 6 20 6 4"></polygon>
            </svg>
            <span class="collection-play-btn-text">Play All</span>
        `;
        playAllBtn.addEventListener('click', () => {
            openVideoPlayerForCollection(colName, currentSortedMovies);
        });
        actionsEl.appendChild(playAllBtn);

        const syncPlayAllVisibility = () => {
            const hasPlayable = matchingMovies.some((m) => hasPlayableSourceForMovie(m));
            playAllBtn.classList.toggle('hidden', !hasPlayable);
        };
        syncPlayAllVisibility();
        playerState.extensionsReadyPromise?.then(syncPlayAllVisibility);

        const hasAnyLink = matchingMovies.some((m) => (m.link || '').trim().length > 0);
        if (hasAnyLink && state.permissions.download_collection) {
            const downloadAllBtn = document.createElement('button');
            downloadAllBtn.type = 'button';
            downloadAllBtn.className = 'collection-download-btn';
            downloadAllBtn.title = `Download all movies in ${colName}`;
            downloadAllBtn.setAttribute('aria-label', `Download all movies in ${colName}`);
            downloadAllBtn.innerHTML = `
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                    <polyline points="7 10 12 15 17 10"></polyline>
                    <line x1="12" y1="15" x2="12" y2="3"></line>
                </svg>
                <span class="collection-download-btn-text">Download All</span>
            `;
            downloadAllBtn.addEventListener('click', () => {
                handleDownloadCollection(colName, currentSortedMovies, downloadAllBtn);
            });
            actionsEl.appendChild(downloadAllBtn);
        }

        headerRowEl.appendChild(actionsEl);
        sectionEl.appendChild(headerRowEl);

        renderCollectionCards();

        sectionEl.appendChild(listEl);
        dom.movieCollectionsContainer.appendChild(sectionEl);
    });
}

function isHttpLink(entry) {
    return /^https?:\/\//i.test((entry || '').trim());
}

const COPY_ONLY_DOWNLOAD_HOSTS = [
    'pixeldrain.com',
    'pixeldrain.net',
    'pixeldrain.dev',
    'pixeld.in'
];

function isCopyOnlyDownloadUrl(entry) {
    if (!isHttpLink(entry)) return false;
    try {
        const host = new URL(entry.trim()).hostname.toLowerCase();
        return COPY_ONLY_DOWNLOAD_HOSTS.some(
            (domain) => host === domain || host.endsWith(`.${domain}`)
        );
    } catch {
        return false;
    }
}

async function copyTextToClipboard(text) {
    if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return;
    }

    // Fallback for plain HTTP (e.g., local LAN / Tailscale IP)
    const tempTextarea = document.createElement('textarea');
    tempTextarea.value = text;
    tempTextarea.setAttribute('readonly', '');
    tempTextarea.style.position = 'fixed';
    tempTextarea.style.top = '-9999px';
    tempTextarea.style.opacity = '0';
    document.body.appendChild(tempTextarea);
    tempTextarea.focus();
    tempTextarea.select();
    tempTextarea.setSelectionRange(0, text.length);

    const copied = document.execCommand('copy');
    tempTextarea.remove();
    if (!copied) {
        throw new Error('Clipboard copy failed');
    }
}

async function handleDownloadLocalFile(movieId, filePath, btnEl) {
    if (state.isDemoMode) {
        alert('Local file downloads require the self-hosted Python backend.');
        return;
    }

    const labelEl = btnEl?.querySelector('span');
    const originalLabel = labelEl ? labelEl.textContent : '';

    if (btnEl) btnEl.disabled = true;
    if (labelEl) labelEl.textContent = 'Preparing...';

    try {
        const response = await fetch('/api/local-files/download-ticket', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-api-token': state.serverApiToken
            },
            body: JSON.stringify({
                movie_id: String(movieId),
                path: filePath
            })
        });

        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(data.detail || 'Could not download local file.');
        }

        const downloadUrl = `/api/local-files/download?ticket=${encodeURIComponent(data.ticket)}`;
        const tempLink = document.createElement('a');
        tempLink.href = downloadUrl;
        tempLink.style.display = 'none';
        document.body.appendChild(tempLink);
        tempLink.click();
        tempLink.remove();
    } catch (error) {
        console.error('Local file download error:', error);
        alert(error.message || 'Failed to download local file.');
    } finally {
        if (btnEl) btnEl.disabled = false;
        if (labelEl) labelEl.textContent = originalLabel;
    }
}

function getLinkRequestHeaders(jsonBody = true) {
    const headers = { 'x-api-token': state.serverApiToken };
    if (jsonBody) headers['Content-Type'] = 'application/json';
    if (state.isGuestPreview) headers['x-preview-guest'] = '1';
    return headers;
}

function normalizeLinkValue(raw) {
    let val = String(raw || '').trim();
    if (!val) return '';
    if (!/^https?:\/\//i.test(val)) {
        val = val
            .replace(/^["']|["']$/g, '')
            .replace(/\\/g, '/')
            .replace(/^(\.\/)+/, '')
            .replace(/^\/+/, '');
    }
    return val;
}

function isLinkFlaggedBroken(movieId, link) {
    const flagged = state.brokenLinks[String(movieId)];
    return Array.isArray(flagged) && flagged.includes(link);
}

function setMovieBrokenLinks(movieId, linksArray) {
    const key = String(movieId);
    if (Array.isArray(linksArray) && linksArray.length > 0) {
        state.brokenLinks[key] = linksArray;
    } else {
        delete state.brokenLinks[key];
    }
}

export function closeAllDownloadLinkMenus() {
    if (!dom.downloadModalLinks) return;
    dom.downloadModalLinks.querySelectorAll('.download-link-dropdown').forEach((menu) => {
        menu.classList.add('hidden');
    });
    dom.downloadModalLinks.querySelectorAll('.download-link-menu-btn').forEach((btn) => {
        btn.setAttribute('aria-expanded', 'false');
    });
    dom.downloadModalLinks.querySelectorAll('.download-link-row.menu-open').forEach((row) => {
        row.classList.remove('menu-open');
    });
}

async function handleFlagBrokenLink(movie, link) {
    if (state.isDemoMode) {
        alert('Flagging broken links requires the self-hosted Python backend.');
        return;
    }
    try {
        const res = await fetch('/api/broken-links/flag', {
            method: 'POST',
            headers: getLinkRequestHeaders(true),
            body: JSON.stringify({ movie_id: String(movie.movie_id), link })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.detail || 'Could not flag broken link.');

        setMovieBrokenLinks(movie.movie_id, data.broken_links);
        updatePlayButtonForMovie(movie);
        renderDownloadModalLinks(movie);
    } catch (error) {
        console.error('Flag broken link error:', error);
        alert(error.message || 'Failed to flag broken link.');
    }
}

async function handleResolveBrokenLink(movie, link) {
    if (!state.isAdmin || state.isDemoMode) return;
    try {
        const res = await fetch('/api/broken-links/resolve', {
            method: 'POST',
            headers: getLinkRequestHeaders(true),
            body: JSON.stringify({ movie_id: String(movie.movie_id), link })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.detail || 'Could not resolve broken link flag.');

        setMovieBrokenLinks(movie.movie_id, data.broken_links);
        updatePlayButtonForMovie(movie);
        renderDownloadModalLinks(movie);
    } catch (error) {
        console.error('Resolve broken link error:', error);
        alert(error.message || 'Failed to resolve broken link flag.');
    }
}

async function handleSaveEditedLink(movie, oldLink, rawNewLink, saveBtnEl) {
    if (!state.isAdmin || state.isDemoMode) return;

    const newLink = normalizeLinkValue(rawNewLink);
    if (!newLink) return;
    if (newLink.includes(',')) {
        alert('Links and local file paths cannot contain commas.');
        return;
    }

    if (saveBtnEl) {
        saveBtnEl.disabled = true;
        saveBtnEl.textContent = 'Saving...';
    }

    try {
        const res = await fetch(`/api/admin/movies/${encodeURIComponent(movie.movie_id)}/link`, {
            method: 'PUT',
            headers: getLinkRequestHeaders(true),
            body: JSON.stringify({ old_link: oldLink, new_link: newLink })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.detail || 'Could not update download link.');

        movie.link = data.link ?? '';
        const rawRow = state.rawCsvMovies.find((r) => String(r.movie_id) === String(movie.movie_id));
        if (rawRow) rawRow.link = movie.link;

        setMovieBrokenLinks(movie.movie_id, data.broken_links);
        updatePlayButtonForMovie(movie);
        refreshMoviePrecacheButton(movie);
        renderDownloadModalLinks(movie);
    } catch (error) {
        console.error('Edit movie link error:', error);
        alert(error.message || 'Failed to update download link.');
        if (saveBtnEl) {
            saveBtnEl.disabled = false;
            saveBtnEl.textContent = 'Save';
        }
    }
}

async function handleDeleteMovieLink(movie, link) {
    if (!state.isAdmin || state.isDemoMode) return;
    if (!confirm('Remove this download link from the movie?')) return;

    try {
        const res = await fetch(`/api/admin/movies/${encodeURIComponent(movie.movie_id)}/link`, {
            method: 'DELETE',
            headers: getLinkRequestHeaders(true),
            body: JSON.stringify({ link })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.detail || 'Could not delete download link.');

        movie.link = data.link ?? '';
        const rawRow = state.rawCsvMovies.find((r) => String(r.movie_id) === String(movie.movie_id));
        if (rawRow) rawRow.link = movie.link;

        setMovieBrokenLinks(movie.movie_id, data.broken_links);
        updatePlayButtonForMovie(movie);
        refreshMoviePrecacheButton(movie);
        renderDownloadModalLinks(movie);

        if (parseLinkArray(movie.link).length === 0 && dom.downloadModal) {
            closeModal(dom.downloadModal);
        }
    } catch (error) {
        console.error('Delete movie link error:', error);
        alert(error.message || 'Failed to delete download link.');
    }
}

function openInlineLinkEditor(rowEl, movie, currentLink) {
    closeAllDownloadLinkMenus();
    rowEl.innerHTML = '';
    rowEl.classList.add('is-editing');

    const form = document.createElement('form');
    form.className = 'download-link-edit-form';
    form.innerHTML = `
        <input type="text" class="download-link-edit-input" placeholder="Paste URL or relative path..." required autocomplete="off">
        <div class="download-link-edit-actions">
            <button type="button" class="download-link-edit-cancel">Cancel</button>
            <button type="submit" class="download-link-edit-save">Save</button>
        </div>
    `;

    const inputEl = form.querySelector('.download-link-edit-input');
    const cancelBtn = form.querySelector('.download-link-edit-cancel');
    const saveBtn = form.querySelector('.download-link-edit-save');

    inputEl.value = currentLink;

    cancelBtn.addEventListener('click', () => {
        renderDownloadModalLinks(movie);
    });

    form.addEventListener('submit', (event) => {
        event.preventDefault();
        handleSaveEditedLink(movie, currentLink, inputEl.value, saveBtn);
    });

    rowEl.appendChild(form);
    inputEl.focus();
    inputEl.select();
}

export function renderDownloadModalLinks(movie) {
    if (!dom.downloadModalLinks || !dom.openDownloadModalBtn || !movie) return;

    const links = parseLinkArray(movie.link);
    dom.downloadModalLinks.innerHTML = '';

    if (links.length === 0) {
        dom.openDownloadModalBtn.classList.add('hidden');
        return;
    }

    dom.openDownloadModalBtn.classList.remove('hidden');

    links.forEach((entry, idx) => {
        const isUrl = isHttpLink(entry);
        const isCopyOnly = isCopyOnlyDownloadUrl(entry);
        const baseLabel = isCopyOnly
            ? (links.length > 1 ? `Copy Link ${idx + 1}` : 'Copy Link')
            : (links.length > 1 ? `Download ${idx + 1}` : 'Download');
        const isBroken = isLinkFlaggedBroken(movie.movie_id, entry);

        const rowEl = document.createElement('div');
        rowEl.className = `download-link-row${isBroken ? ' is-broken' : ''}`;

        const brokenBadgeHtml = isBroken
            ? `<span class="download-broken-badge" title="This link has been reported as broken">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
                        <line x1="12" y1="9" x2="12" y2="13"></line>
                        <line x1="12" y1="17" x2="12.01" y2="17"></line>
                    </svg>
                    Broken
               </span>`
            : '';

        const actionIconSvg = isCopyOnly
            ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
               </svg>`
            : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                    <polyline points="7 10 12 15 17 10"></polyline>
                    <line x1="12" y1="15" x2="12" y2="3"></line>
               </svg>`;

        const mainBtnContent = `
            ${actionIconSvg}
            <span class="download-link-btn-label">${baseLabel}</span>
            ${brokenBadgeHtml}
        `;

        let actionEl;
        let copyResetTimer = null;

        const triggerCopyLink = async () => {
            const labelEl = actionEl?.querySelector('.download-link-btn-label');
            try {
                await copyTextToClipboard(entry);
                actionEl?.classList.add('is-copied');
                if (labelEl && !actionEl.disabled) {
                    labelEl.textContent = 'Copied!';
                }
                clearTimeout(copyResetTimer);
                copyResetTimer = setTimeout(() => {
                    actionEl?.classList.remove('is-copied');
                    if (labelEl && !actionEl.disabled) {
                        labelEl.textContent = baseLabel;
                    }
                }, 1800);
            } catch (error) {
                console.error('Copy link error:', error);
                window.prompt('Copy this link:', entry);
            }
        };

        if (isCopyOnly) {
            actionEl = document.createElement('button');
            actionEl.type = 'button';
            actionEl.className = 'download-link-btn is-copy-link';
            actionEl.title = `Copy link: ${entry}`;
            actionEl.innerHTML = mainBtnContent;
            actionEl.addEventListener('click', triggerCopyLink);
        } else if (isUrl) {
            actionEl = document.createElement('a');
            actionEl.href = entry;
            actionEl.target = '_blank';
            actionEl.rel = 'noopener noreferrer';
            actionEl.className = 'download-link-btn';
            actionEl.innerHTML = mainBtnContent;
        } else {
            actionEl = document.createElement('button');
            actionEl.type = 'button';
            actionEl.className = 'download-link-btn';
            actionEl.title = entry;
            actionEl.innerHTML = mainBtnContent;
            actionEl.addEventListener('click', () => {
                handleDownloadLocalFile(movie.movie_id, entry, actionEl);
            });
        }
        rowEl.appendChild(actionEl);

        // Right-side 3-vertical-dot menu
        const menuWrap = document.createElement('div');
        menuWrap.className = 'download-link-menu-wrap';

        const menuBtn = document.createElement('button');
        menuBtn.type = 'button';
        menuBtn.className = 'download-link-menu-btn';
        menuBtn.title = 'Link options';
        menuBtn.setAttribute('aria-label', `${baseLabel} options`);
        menuBtn.setAttribute('aria-expanded', 'false');
        menuBtn.innerHTML = `
            <svg viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true">
                <circle cx="12" cy="5" r="2"></circle>
                <circle cx="12" cy="12" r="2"></circle>
                <circle cx="12" cy="19" r="2"></circle>
            </svg>
        `;

        const dropdown = document.createElement('div');
        dropdown.className = 'download-link-dropdown hidden';
        dropdown.setAttribute('role', 'menu');

        const addMenuItem = (label, onClick, { className = '', disabled = false } = {}) => {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = `download-dropdown-item${className ? ` ${className}` : ''}`;
            item.setAttribute('role', 'menuitem');
            item.textContent = label;
            item.disabled = disabled;
            if (!disabled && typeof onClick === 'function') {
                item.addEventListener('click', (event) => {
                    event.stopPropagation();
                    closeAllDownloadLinkMenus();
                    onClick();
                });
            }
            dropdown.appendChild(item);
        };

        addMenuItem('Copy Link', triggerCopyLink);

        if (state.isAdmin) {
            addMenuItem('Edit Link', () => openInlineLinkEditor(rowEl, movie, entry));
            if (isBroken) {
                addMenuItem('Resolve Flag', () => handleResolveBrokenLink(movie, entry), {
                    className: 'is-resolve'
                });
            } else {
                addMenuItem('Flag Broken Link', () => handleFlagBrokenLink(movie, entry), {
                    className: 'is-flag'
                });
            }
            addMenuItem('Delete Link', () => handleDeleteMovieLink(movie, entry), {
                className: 'is-danger'
            });
        } else {
            if (isBroken) {
                addMenuItem('Flagged as Broken', null, { disabled: true });
            } else {
                addMenuItem('Flag Broken Link', () => handleFlagBrokenLink(movie, entry), {
                    className: 'is-flag'
                });
            }
        }

        menuBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            const wasOpen = !dropdown.classList.contains('hidden');
            closeAllDownloadLinkMenus();
            if (!wasOpen) {
                dropdown.classList.remove('hidden');
                menuBtn.setAttribute('aria-expanded', 'true');
                rowEl.classList.add('menu-open');
            }
        });

        menuWrap.appendChild(menuBtn);
        menuWrap.appendChild(dropdown);
        rowEl.appendChild(menuWrap);
        dom.downloadModalLinks.appendChild(rowEl);
    });
}

export function openMoviePage(movieId, recordHistory = true, historyMeta = {}) {
    const movie = state.moviesDatabase.find((m) => String(m.movie_id) === String(movieId));
    if (!movie || !dom.moviePage) return;

    updateHideMovieButtonState(Boolean(movie.is_hidden));

    if (recordHistory && (state.currentPage !== 'movie-page' || String(state.currentMovieId) !== String(movieId))) {
        pushCurrentStateToHistory(historyMeta);
    }

    state.currentMovieId = String(movie.movie_id);

    // 1. Standardized Backdrop Image
    const backdropUrl = movie.backdrop_path || movie.poster_path || '';
    if (dom.movieBackdropImage) {
        dom.movieBackdropImage.style.backgroundImage = backdropUrl ? `url('${backdropUrl}')` : 'none';
    }

    // 2. Release Year & Title
    if (dom.movieReleaseYear) {
        dom.movieReleaseYear.textContent = movie.release_year || '';
        dom.movieReleaseYear.classList.toggle('hidden', !movie.release_year);
    }
    if (dom.movieTitle) dom.movieTitle.textContent = movie.title;

    // 3. Clickable Director(s)
    if (dom.movieDirectors) {
        dom.movieDirectors.innerHTML = '';
        if (movie.directors && movie.directors.length > 0) {
            const prefix = document.createElement('span');
            prefix.textContent = 'Directed by ';
            dom.movieDirectors.appendChild(prefix);

            movie.directors.forEach((dir, index) => {
                const dirSpan = document.createElement('span');
                dirSpan.className = 'director-link';
                dirSpan.textContent = dir.name;
                dirSpan.addEventListener('click', () => {
                    openPersonPage(dir.id || dir.name);
                });
                dom.movieDirectors.appendChild(dirSpan);

                if (index < movie.directors.length - 1) {
                    const comma = document.createElement('span');
                    comma.textContent = ', ';
                    dom.movieDirectors.appendChild(comma);
                }
            });
        }
    }

    // 4. Rating Hearts & Last Watch
    const numericRating = parseFloat(movie.rating) || 0;
    if (dom.movieRatingRow && dom.movieHearts && dom.movieLastWatch) {
        if (numericRating > 0) {
            renderRatingHearts(numericRating);
            dom.movieLastWatch.textContent = movie.last_watch || '';
            dom.movieRatingRow.classList.remove('hidden');
        } else {
            dom.movieRatingRow.classList.add('hidden');
            dom.movieHearts.innerHTML = '';
            dom.movieLastWatch.textContent = '';
        }
    }

    // 5. Synopsis
    if (dom.movieSynopsis) {
        dom.movieSynopsis.textContent = movie.overview || 'No synopsis available.';
    }

    // 6. Download Links & Play Button (Populated inside #download-modal-links)
    updatePlayButtonForMovie(movie);
    refreshMoviePrecacheButton(movie);
    renderDownloadModalLinks(movie);

    // 7. Cast List
    if (dom.movieCastList) {
        dom.movieCastList.innerHTML = '';
        (movie.cast || []).forEach((actor) => {
            const card = document.createElement('div');
            card.className = 'cast-card';

            const imgHtml = actor.profile_path
                ? `<img src="${actor.profile_path}" alt="${actor.name}" class="cast-card-img">`
                : `<div class="cast-card-placeholder">No Photo</div>`;

            card.innerHTML = `
                ${imgHtml}
                <div class="cast-card-info">
                    <div class="cast-card-name" title="${actor.name}">${actor.name}</div>
                    <div class="cast-card-character" title="${actor.character || ''}">${actor.character || ''}</div>
                </div>
            `;

            card.addEventListener('click', () => {
                openPersonPage(actor.id || actor.name);
            });

            dom.movieCastList.appendChild(card);
        });
    }

    // 8. Collections
    renderMovieCollections(movie);

    // 9. Switch View
    navigateToPage('movie-page', null, false);
}

export function openRandomMoviePage() {
    if (state.moviesDatabase.length === 0) return;
    triggerDiceRollAnimation(dom.navRandomBtn);

    let pool = state.moviesDatabase;
    if (state.currentPage === 'movie-page' && state.currentMovieId && state.moviesDatabase.length > 1) {
        pool = state.moviesDatabase.filter((m) => String(m.movie_id) !== String(state.currentMovieId));
    }

    const randomIndex = Math.floor(Math.random() * pool.length);
    openMoviePage(pool[randomIndex].movie_id);
}

const EYE_VISIBLE_SVG = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
        <circle cx="12" cy="12" r="3"></circle>
    </svg>
`;

const EYE_HIDDEN_SVG = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path>
        <line x1="1" y1="1" x2="23" y2="23"></line>
    </svg>
`;

function updateHideMovieButtonState(isHidden) {
    if (!dom.hideMovieBtn) return;
    dom.hideMovieBtn.classList.toggle('is-hidden-movie', Boolean(isHidden));
    dom.hideMovieBtn.innerHTML = isHidden ? EYE_HIDDEN_SVG : EYE_VISIBLE_SVG;
    const label = isHidden
        ? 'Hidden from public (click to unhide)'
        : 'Hide movie from public';
    dom.hideMovieBtn.title = label;
    dom.hideMovieBtn.setAttribute('aria-label', label);
}

export async function handleToggleHideMovie() {
    if (!state.isAdmin || state.isDemoMode || !state.currentMovieId) return;

    const targetId = String(state.currentMovieId);
    if (dom.hideMovieBtn) dom.hideMovieBtn.disabled = true;

    try {
        const response = await fetch(`/api/movies/${targetId}/toggle-hide`, {
            method: 'POST',
            headers: { 'x-api-token': state.serverApiToken }
        });

        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(data.detail || 'Could not update movie visibility');
        }

        const isNowHidden = Boolean(data.is_hidden);
        const movie = state.moviesDatabase.find((m) => String(m.movie_id) === targetId);
        if (movie) movie.is_hidden = isNowHidden;

        const rawRow = state.rawCsvMovies.find((r) => String(r.movie_id) === targetId);
        if (rawRow) rawRow.is_hidden = isNowHidden;

        updateHideMovieButtonState(isNowHidden);
        document
            .querySelectorAll(
                `.movie-card[data-movie-id="${targetId}"], .collection-card[data-movie-id="${targetId}"]`
            )
            .forEach((el) => el.classList.toggle('is-hidden-movie', isNowHidden));
    } catch (error) {
        console.error('Error toggling movie visibility:', error);
        alert(error.message || 'Failed to update movie visibility.');
    } finally {
        if (dom.hideMovieBtn) dom.hideMovieBtn.disabled = false;
    }
}