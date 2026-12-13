export function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export function getMovieIdFromUrlPath() {
    const pathMatch = window.location.pathname.match(/^\/(\d+)\/?$/);
    if (pathMatch) return pathMatch[1];

    const hashMatch = window.location.hash.match(/^#\/?(\d+)\/?$/);
    return hashMatch ? hashMatch[1] : null;
}

export function getKualaLumpurTimestamp() {
    const now = new Date();
    const formatter = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Kuala_Lumpur',
        day: '2-digit',
        month: '2-digit',
        year: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    });

    const parts = formatter.formatToParts(now);
    const partMap = {};
    parts.forEach((p) => {
        partMap[p.type] = p.value;
    });

    // Matches CSV format: DD-MM-YY HH:mm (e.g., 10-10-26 21:38)
    return `${partMap.day}-${partMap.month}-${partMap.year} ${partMap.hour}:${partMap.minute}`;
}

export function parseCollectionArray(collectionStr) {
    if (!collectionStr || !collectionStr.trim()) return [];
    return collectionStr
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean);
}

export function parseLinkArray(linkStr) {
    if (!linkStr || !linkStr.trim()) return [];
    return linkStr
        .split(',')
        .map((l) => l.trim())
        .filter(Boolean);
}

export function getMovieAlphaKey(title) {
    const cleanTitle = (title || '').trim();
    if (!cleanTitle) return '#';
    const firstChar = cleanTitle.charAt(0).toUpperCase();
    return (firstChar >= 'A' && firstChar <= 'Z') ? firstChar : '#';
}

export function getHeartSvgMarkup(fillState, uniqueIdSuffix) {
    // fillState: 'full' | 'half' | 'empty'
    const heartPath = 'M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z';

    if (fillState === 'full') {
        return `
            <svg class="rating-heart-icon" style="color: #ef4444;" viewBox="0 0 24 24">
                <path d="${heartPath}" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path>
            </svg>
        `;
    } else if (fillState === 'half') {
        const clipId = `half-heart-clip-${uniqueIdSuffix}`;
        return `
            <svg class="rating-heart-icon" style="color: #ef4444;" viewBox="0 0 24 24">
                <defs>
                    <clipPath id="${clipId}">
                        <rect x="0" y="0" width="12" height="24"></rect>
                    </clipPath>
                </defs>
                <path d="${heartPath}" fill="currentColor" stroke="none" clip-path="url(#${clipId})"></path>
                <path d="${heartPath}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path>
            </svg>
        `;
    } else {
        return `
            <svg class="rating-heart-icon" style="color: #64748b;" viewBox="0 0 24 24">
                <path d="${heartPath}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path>
            </svg>
        `;
    }
}

export function triggerDiceRollAnimation(buttonEl) {
    const svgEl = buttonEl?.querySelector('svg');
    if (!svgEl) return;

    svgEl.animate(
        [
            { transform: 'rotate(0deg) scale(1)' },
            { transform: 'rotate(140deg) scale(1.25)', offset: 0.35 },
            { transform: 'rotate(310deg) scale(0.92)', offset: 0.75 },
            { transform: 'rotate(360deg) scale(1)' }
        ],
        {
            duration: 450,
            easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)'
        }
    );
}

export function createMovieCard(movie, onSelectMovie) {
    const card = document.createElement('div');
    card.className = 'movie-card';
    card.dataset.movieId = String(movie.movie_id);
    if (movie.is_hidden) {
        card.classList.add('is-hidden-movie');
    }

    const posterHtml = movie.poster_path
        ? `<img src="${movie.poster_path}" alt="${movie.title}" class="movie-card-poster" loading="lazy">`
        : `<div class="movie-card-poster-placeholder">No Poster</div>`;

    const numericRating = parseFloat(movie.rating) || 0;
    const formattedRating = Number.isInteger(numericRating)
        ? numericRating.toString()
        : numericRating.toFixed(1);

    const ratingBadgeHtml = numericRating > 0
        ? `
            <div class="movie-card-rating-badge" title="Rated ${formattedRating} / 5">
                <svg viewBox="0 0 24 24">
                    <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path>
                </svg>
                <span>${formattedRating}</span>
            </div>
        `
        : '';

    const newBadgeHtml = movie.is_new
        ? `<div class="movie-card-new-badge">NEW</div>`
        : '';

    card.innerHTML = `
        <div class="movie-card-poster-wrapper">
            ${posterHtml}
            ${ratingBadgeHtml}
            ${newBadgeHtml}
        </div>
        <div class="movie-card-info">
            <div class="movie-card-title" title="${movie.title}">${movie.title}</div>
            <div class="movie-card-year">${movie.release_year || 'Unknown Year'}</div>
        </div>
    `;

    card.addEventListener('click', () => {
        if (typeof onSelectMovie === 'function') {
            onSelectMovie(movie.movie_id);
        }
    });

    return card;
}

function getMovieDateSortKey(movie) {
    const dateStr = (movie?.release_date || '').trim();
    if (dateStr) return dateStr;
    const yearStr = String(movie?.release_year || '').trim();
    return /^\d{4}$/.test(yearStr) ? `${yearStr}-00-00` : '';
}

export function sortMoviesList(movies, field = 'alpha', dir = 'asc', customOrderIds = null) {
    const multiplier = dir === 'desc' ? -1 : 1;
    const customRankMap = new Map();

    if (field === 'custom' && Array.isArray(customOrderIds)) {
        customOrderIds.forEach((id, idx) => {
            const key = String(id).trim();
            if (key && !customRankMap.has(key)) {
                customRankMap.set(key, idx);
            }
        });
    }

    return [...movies].sort((a, b) => {
        const titleCmp = (a.title || '').localeCompare(b.title || '', undefined, {
            numeric: true,
            sensitivity: 'base'
        });

        if (field === 'custom') {
            const idA = String(a.movie_id);
            const idB = String(b.movie_id);
            const hasA = customRankMap.has(idA);
            const hasB = customRankMap.has(idB);

            if (hasA && hasB) {
                return (customRankMap.get(idA) - customRankMap.get(idB)) * multiplier;
            }
            if (hasA !== hasB) {
                return (hasA ? -1 : 1) * multiplier;
            }

            // Unordered additions fall back to release date order
            const dateA = getMovieDateSortKey(a);
            const dateB = getMovieDateSortKey(b);
            if (!dateA && !dateB) return titleCmp * multiplier;
            if (!dateA) return 1;
            if (!dateB) return -1;
            const dateCmp = dateA.localeCompare(dateB);
            return dateCmp !== 0 ? dateCmp * multiplier : titleCmp * multiplier;
        }

        if (field === 'rating') {
            const ratingA = parseFloat(a.rating) || 0;
            const ratingB = parseFloat(b.rating) || 0;
            const ratingDiff = ratingA - ratingB;
            if (Math.abs(ratingDiff) > 0.001) return ratingDiff * multiplier;
            return titleCmp;
        }

        if (field === 'year') {
            const dateA = getMovieDateSortKey(a);
            const dateB = getMovieDateSortKey(b);
            if (!dateA && !dateB) return titleCmp;
            if (!dateA) return 1;
            if (!dateB) return -1;

            const dateCmp = dateA.localeCompare(dateB);
            if (dateCmp !== 0) return dateCmp * multiplier;
            return titleCmp;
        }

        return titleCmp * multiplier;
    });
}

export function syncSortControlUI(
    fieldBtn,
    dirBtn,
    sortState,
    { allowRating = false, allowCustom = false } = {}
) {
    if (!sortState) return;
    const isCustom = sortState.field === 'custom';
    const isRating = sortState.field === 'rating';
    const isYear = sortState.field === 'year';
    const isDesc = sortState.dir === 'desc';

    if (fieldBtn) {
        const labelEl = fieldBtn.querySelector('.sort-field-label');
        const labelText = isCustom
            ? 'Custom'
            : isRating
                ? 'Rating'
                : isYear
                    ? 'Year'
                    : (isDesc ? 'Z–A' : 'A–Z');
        if (labelEl) {
            labelEl.textContent = labelText;
        } else {
            fieldBtn.textContent = labelText;
        }

        let nextLabel = 'Year';
        if (allowCustom) {
            nextLabel = isCustom ? 'Year' : isYear ? 'Alphabet' : 'Custom Order';
        } else if (allowRating) {
            nextLabel = isRating ? 'Year' : isYear ? 'Alphabet' : 'Rating';
        } else {
            nextLabel = isYear ? 'Alphabet' : 'Year';
        }
        fieldBtn.title = `Switch sort to ${nextLabel}`;
        fieldBtn.setAttribute('aria-label', fieldBtn.title);
    }

    if (dirBtn) {
        dirBtn.classList.toggle('is-desc', isDesc);
        const dirTooltip = isCustom
            ? (isDesc ? 'Reversed custom order (click to flip)' : 'Custom order (click to flip)')
            : isRating
                ? (isDesc ? 'Highest to lowest (click to flip)' : 'Lowest to highest (click to flip)')
                : isYear
                    ? (isDesc ? 'Newest to oldest (click to flip)' : 'Oldest to newest (click to flip)')
                    : (isDesc ? 'Z to A (click to flip)' : 'A to Z (click to flip)');
        dirBtn.title = dirTooltip;
        dirBtn.setAttribute('aria-label', dirTooltip);
    }
}

export function createSortControl({
    field = 'year',
    dir = 'asc',
    defaultYearDir = 'asc',
    allowCustom = false,
    onChange
}) {
    const current = { field, dir };

    const groupEl = document.createElement('div');
    groupEl.className = 'sort-control-group';

    const fieldBtn = document.createElement('button');
    fieldBtn.type = 'button';
    fieldBtn.className = 'sort-field-btn';
    fieldBtn.innerHTML = `
        <svg class="sort-field-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <line x1="4" y1="6" x2="14" y2="6"></line>
            <line x1="4" y1="12" x2="11" y2="12"></line>
            <line x1="4" y1="18" x2="8" y2="18"></line>
            <polyline points="15 15 18 18 21 15"></polyline>
            <line x1="18" y1="6" x2="18" y2="18"></line>
        </svg>
        <span class="sort-field-label"></span>
    `;

    const dirBtn = document.createElement('button');
    dirBtn.type = 'button';
    dirBtn.className = 'sort-dir-btn';
    dirBtn.innerHTML = `
        <svg class="sort-dir-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <line x1="12" y1="19" x2="12" y2="5"></line>
            <polyline points="5 12 12 5 19 12"></polyline>
        </svg>
    `;

    syncSortControlUI(fieldBtn, dirBtn, current, { allowCustom });

    fieldBtn.addEventListener('click', () => {
        if (allowCustom) {
            if (current.field === 'custom') {
                current.field = 'year';
                current.dir = defaultYearDir;
            } else if (current.field === 'year') {
                current.field = 'alpha';
                current.dir = 'asc';
            } else {
                current.field = 'custom';
                current.dir = 'asc';
            }
        } else if (current.field === 'alpha') {
            current.field = 'year';
            current.dir = defaultYearDir;
        } else {
            current.field = 'alpha';
            current.dir = 'asc';
        }
        syncSortControlUI(fieldBtn, dirBtn, current, { allowCustom });
        onChange?.({ ...current });
    });

    dirBtn.addEventListener('click', () => {
        current.dir = current.dir === 'asc' ? 'desc' : 'asc';
        syncSortControlUI(fieldBtn, dirBtn, current, { allowCustom });
        onChange?.({ ...current });
    });

    groupEl.appendChild(fieldBtn);
    groupEl.appendChild(dirBtn);

    return groupEl;
}