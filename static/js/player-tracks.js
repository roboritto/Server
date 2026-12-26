import { state } from './state.js';
import { dom } from './dom.js';
import { playerState } from './player-state.js';
import { loadPgsSubtitleUrl, clearPgsSubtitles } from './player-pgs.js';

const EXTERNAL_SUB_LANGUAGES = [
    { code: 'en', label: 'EN' },
    { code: 'ms', label: 'MS' },
    { code: 'id', label: 'ID' },
    { code: 'zh', label: 'ZH' },
    { code: 'ja', label: 'JA' },
    { code: 'ko', label: 'KO' },
    { code: 'es', label: 'ES' },
    { code: 'fr', label: 'FR' }
];

const VTT_TIMING_RE = /^((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{1,3})(.*)$/;

let activeSubtitleRequestId = 0;
let activeBlobUrls = [];
let onReloadStream = async () => {};
let onControlsActivity = () => {};

function getSubtitleAuthHeaders(extra = {}) {
    const headers = { 'x-api-token': state.serverApiToken, ...extra };
    if (state.isGuestPreview) headers['x-preview-guest'] = '1';
    return headers;
}

export function initTrackCallbacks(callbacks = {}) {
    if (typeof callbacks.onReloadStream === 'function') {
        onReloadStream = callbacks.onReloadStream;
    }
    if (typeof callbacks.onControlsActivity === 'function') {
        onControlsActivity = callbacks.onControlsActivity;
    }
}

function parseSubtitleTimestamp(tsStr) {
    const parts = tsStr.replace(',', '.').split(':');
    if (parts.length === 3) {
        return parseInt(parts[0], 10) * 3600 + parseInt(parts[1], 10) * 60 + parseFloat(parts[2]);
    }
    if (parts.length === 2) {
        return parseInt(parts[0], 10) * 60 + parseFloat(parts[1]);
    }
    return 0;
}

function formatVttTimestamp(seconds) {
    const msTotal = Math.max(0, Math.round(seconds * 1000));
    const h = Math.floor(msTotal / 3600000);
    const m = Math.floor((msTotal % 3600000) / 60000);
    const s = Math.floor((msTotal % 60000) / 1000);
    const ms = msTotal % 1000;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function convertSrtToVtt(rawText) {
    const blocks = String(rawText || '')
        .replace(/^\uFEFF/, '')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .trim()
        .split(/\n\s*\n/);

    const out = ['WEBVTT', ''];
    for (const block of blocks) {
        const lines = block.split('\n').filter((l) => l.trim().length > 0);
        if (lines.length === 0) continue;
        const firstUpper = lines[0].trim().toUpperCase();
        if (firstUpper.startsWith('WEBVTT') || firstUpper.startsWith('NOTE')) continue;

        const timingIdx = lines.findIndex((l) => VTT_TIMING_RE.test(l.trim()));
        if (timingIdx === -1) continue;

        const match = lines[timingIdx].trim().match(VTT_TIMING_RE);
        if (!match) continue;

        const start = parseSubtitleTimestamp(match[1]);
        const end = parseSubtitleTimestamp(match[2]);
        if (end <= 0) continue;

        const cueLines = lines.slice(timingIdx + 1);
        if (cueLines.length === 0) continue;

        out.push(`${formatVttTimestamp(Math.max(0, start))} --> ${formatVttTimestamp(end)}${match[3]}`);
        out.push(...cueLines);
        out.push('');
    }
    return out.join('\n');
}

function shiftVttTimestamps(vttText, offsetSeconds) {
    const shift = Number(offsetSeconds) || 0;
    if (!vttText || Math.abs(shift) < 0.001) return vttText;

    return vttText
        .split('\n')
        .map((line) => {
            const match = line.trim().match(VTT_TIMING_RE);
            if (!match) return line;
            const start = Math.max(0, parseSubtitleTimestamp(match[1]) + shift);
            const end = Math.max(start + 0.05, parseSubtitleTimestamp(match[2]) + shift);
            return `${formatVttTimestamp(start)} --> ${formatVttTimestamp(end)}${match[3]}`;
        })
        .join('\n');
}

export function clearVideoSubtitleTracks() {
    clearPgsSubtitles();
    activeBlobUrls.forEach((url) => URL.revokeObjectURL(url));
    activeBlobUrls = [];
    playerState.activeVttRawText = '';
    playerState.activeVttLabel = '';
    if (!dom.localVideoPlayer) return;
    dom.localVideoPlayer.querySelectorAll('track').forEach((t) => t.remove());
}

export function isTracksMenuOpen() {
    return Boolean(dom.videoTracksMenu && !dom.videoTracksMenu.classList.contains('hidden'));
}

export function closeVideoTracksMenu() {
    if (!dom.videoTracksMenu) return;
    dom.videoTracksMenu.classList.add('hidden');
    dom.videoTracksBtn?.setAttribute('aria-expanded', 'false');
    dom.videoMobileSubsBtn?.setAttribute('aria-expanded', 'false');
    onControlsActivity();
}

export function toggleVideoTracksMenu(event) {
    event?.stopPropagation();
    if (!dom.videoTracksMenu) return;
    const willOpen = dom.videoTracksMenu.classList.contains('hidden');
    dom.videoTracksMenu.classList.toggle('hidden', !willOpen);
    dom.videoTracksBtn?.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    dom.videoMobileSubsBtn?.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    dom.videoTracksBtn?.blur();
    onControlsActivity();
}

function createTrackOptionButton(label, isActive, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `video-track-item${isActive ? ' active' : ''}`;
    btn.setAttribute('role', 'menuitemradio');
    btn.setAttribute('aria-checked', isActive ? 'true' : 'false');
    btn.textContent = label;
    btn.title = label;
    btn.addEventListener('click', (event) => {
        event.stopPropagation();
        onClick();
    });
    return btn;
}

function upsertCachedExternalSubtitle(subEntry) {
    if (!subEntry?.id) return;
    playerState.externalSubtitles = [
        subEntry,
        ...playerState.externalSubtitles.filter((s) => s.id !== subEntry.id)
    ];
}

export async function fetchCachedExternalSubtitles(movieId) {
    await playerState.extensionsReadyPromise;
    if (!playerState.hasExternalSubtitles || !movieId || state.isDemoMode || !state.serverApiToken) {
        return [];
    }
    try {
        const res = await fetch(
            `/api/subtitles/cached/${encodeURIComponent(String(movieId))}`,
            { headers: getSubtitleAuthHeaders() }
        );
        if (!res.ok) return [];
        const data = await res.json();
        return Array.isArray(data.subtitles) ? data.subtitles : [];
    } catch {
        return [];
    }
}

/**
 * Resolves a burn-in bitmap subtitle by fetching (or reusing) an external WebVTT subtitle
 * so FFmpeg never has to burn subtitles into a duplicate MP4.
 */
export async function tryAutoResolveBurnSubtitle(movieId, filePath, lang = 'en') {
    await playerState.extensionsReadyPromise;
    if (!playerState.hasExternalSubtitles || !movieId || state.isDemoMode || !state.serverApiToken) {
        return null;
    }
    const shortLang = String(lang || 'en').trim().toLowerCase().slice(0, 2) || 'en';
    const filename = String(filePath || '').split(/[\\/]/).pop() || '';

    try {
        const res = await fetch('/api/subtitles/auto-resolve', {
            method: 'POST',
            headers: getSubtitleAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
                movie_id: String(movieId),
                lang: shortLang,
                filename
            })
        });
        if (!res.ok) return null;
        const data = await res.json();
        if (data?.resolved && data.subtitle) {
            upsertCachedExternalSubtitle(data.subtitle);
            return data.subtitle;
        }
    } catch (error) {
        console.warn('External burn-in subtitle auto-resolve failed:', error);
    }
    return null;
}

async function handleExternalSubtitleSearch() {
    if (!playerState.movieId || state.isDemoMode) return;
    playerState.externalSubtitleSearching = true;
    playerState.externalSubtitleStatus = 'Searching external subtitles...';
    renderVideoTracksMenu();

    const filename = String(playerState.filePath || '').split(/[\\/]/).pop() || '';
    const params = new URLSearchParams({
        movie_id: String(playerState.movieId),
        lang: playerState.externalSubtitleLang || 'en',
        filename
    });

    try {
        const res = await fetch(`/api/subtitles/search?${params.toString()}`, {
            headers: getSubtitleAuthHeaders()
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            throw new Error(data.detail || 'External subtitle search failed.');
        }

        playerState.externalSubtitleResults = Array.isArray(data.results) ? data.results : [];
        if (playerState.externalSubtitleResults.length === 0) {
            playerState.externalSubtitleStatus =
                (data.errors && data.errors[0]) || 'No external subtitles found for this language.';
        } else {
            playerState.externalSubtitleStatus = `${playerState.externalSubtitleResults.length} found (tap to load)`;
        }
    } catch (error) {
        console.error('External subtitle search error:', error);
        playerState.externalSubtitleResults = [];
        playerState.externalSubtitleStatus = error.message || 'Search failed.';
    } finally {
        playerState.externalSubtitleSearching = false;
        renderVideoTracksMenu();
    }
}

async function handleDownloadExternalSubtitle(item, btnEl) {
    if (!playerState.movieId || !item) return;

    if (btnEl) {
        btnEl.disabled = true;
        btnEl.classList.add('is-loading');
    }
    playerState.externalSubtitleStatus = `Downloading from ${item.provider_label}...`;

    try {
        const filename = String(playerState.filePath || '').split(/[\\/]/).pop() || '';
        const res = await fetch('/api/subtitles/download', {
            method: 'POST',
            headers: getSubtitleAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
                movie_id: String(playerState.movieId),
                provider: item.provider,
                sub_id: item.id,
                download_token: item.download_token,
                lang: item.lang || playerState.externalSubtitleLang || 'en',
                release: item.release || '',
                hi: Boolean(item.hi),
                filename
            })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.subtitle) {
            throw new Error(data.detail || 'Could not download subtitle.');
        }

        item.is_cached = true;
        upsertCachedExternalSubtitle(data.subtitle);
        playerState.subtitleOffsetSeconds = 0;
        playerState.selectedSubtitleValue = `external:${data.subtitle.id}`;
        playerState.externalSubtitleStatus = '';
        renderVideoTracksMenu();
        closeVideoTracksMenu();
        await applySelectedSubtitleTrack();
    } catch (error) {
        console.error('External subtitle download error:', error);
        playerState.externalSubtitleStatus = error.message || 'Download failed.';
        renderVideoTracksMenu();
    }
}

function adjustSubtitleOffset(deltaSeconds) {
    const next = Math.round((playerState.subtitleOffsetSeconds + deltaSeconds) * 10) / 10;
    playerState.subtitleOffsetSeconds = next;
    if (playerState.useNativePlayer) {
        mountAllNativeSubtitleTracks();
    } else if (playerState.activeVttRawText) {
        mountSingleDesktopVttBlob(playerState.activeVttRawText, playerState.activeVttLabel);
    }
    renderVideoTracksMenu();
}

function resetSubtitleOffset() {
    if (playerState.subtitleOffsetSeconds === 0) return;
    playerState.subtitleOffsetSeconds = 0;
    if (playerState.useNativePlayer) {
        mountAllNativeSubtitleTracks();
    } else if (playerState.activeVttRawText) {
        mountSingleDesktopVttBlob(playerState.activeVttRawText, playerState.activeVttLabel);
    }
    renderVideoTracksMenu();
}

function renderExternalSubtitlesTool(container) {
    if (state.isDemoMode || !playerState.hasExternalSubtitles) return;

    const wrap = document.createElement('div');
    wrap.className = 'video-external-subs-wrap';

    const bar = document.createElement('div');
    bar.className = 'video-external-subs-bar';

    const langSelect = document.createElement('select');
    langSelect.className = 'video-external-lang-select';
    langSelect.setAttribute('aria-label', 'External subtitle language');
    EXTERNAL_SUB_LANGUAGES.forEach((optItem) => {
        const opt = document.createElement('option');
        opt.value = optItem.code;
        opt.textContent = optItem.label;
        opt.selected = optItem.code === (playerState.externalSubtitleLang || 'en');
        langSelect.appendChild(opt);
    });
    langSelect.addEventListener('click', (e) => e.stopPropagation());
    langSelect.addEventListener('change', (e) => {
        e.stopPropagation();
        playerState.externalSubtitleLang = langSelect.value;
    });

    const searchBtn = document.createElement('button');
    searchBtn.type = 'button';
    searchBtn.className = 'video-external-search-btn';
    searchBtn.textContent = playerState.externalSubtitleSearching
        ? 'Searching...'
        : 'Search External Subs';
    searchBtn.disabled = playerState.externalSubtitleSearching;
    searchBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleExternalSubtitleSearch();
    });

    bar.appendChild(langSelect);
    bar.appendChild(searchBtn);
    wrap.appendChild(bar);

    if (playerState.externalSubtitleStatus) {
        const statusEl = document.createElement('div');
        statusEl.className = 'video-external-subs-status';
        statusEl.textContent = playerState.externalSubtitleStatus;
        wrap.appendChild(statusEl);
    }

    if (playerState.externalSubtitleResults.length > 0) {
        const listEl = document.createElement('div');
        listEl.className = 'video-external-subs-results';

        playerState.externalSubtitleResults.forEach((item) => {
            const rowBtn = document.createElement('button');
            rowBtn.type = 'button';
            rowBtn.className = 'video-external-sub-result';
            if (playerState.selectedSubtitleValue === `external:${item.id}`) {
                rowBtn.classList.add('active');
            }
            rowBtn.title = item.release;

            const badge = document.createElement('span');
            badge.className = `video-sub-provider-badge is-${item.badge_variant || item.provider}`;
            badge.textContent = item.provider_label;

            const textSpan = document.createElement('span');
            textSpan.className = 'video-external-sub-release';
            textSpan.textContent = `${item.hi ? '[HI] ' : ''}${item.release}`;

            rowBtn.appendChild(badge);
            rowBtn.appendChild(textSpan);

            if (item.is_cached) {
                const cachedTag = document.createElement('span');
                cachedTag.className = 'video-sub-cached-dot';
                cachedTag.title = 'Saved locally';
                rowBtn.appendChild(cachedTag);
            }

            rowBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                handleDownloadExternalSubtitle(item, rowBtn);
            });

            listEl.appendChild(rowBtn);
        });

        wrap.appendChild(listEl);
    }

    container.appendChild(wrap);
}

export function renderVideoTracksMenu() {
    const hasActiveSub = Boolean(playerState.selectedSubtitleValue);
    dom.videoTracksBtn?.classList.toggle('active', hasActiveSub);
    dom.videoMobileSubsBtn?.classList.toggle('active', hasActiveSub);

    if (dom.videoSubtitleList) {
        dom.videoSubtitleList.innerHTML = '';

        dom.videoSubtitleList.appendChild(
            createTrackOptionButton('Off', playerState.selectedSubtitleValue === '', () => {
                selectSubtitleTrack('');
            })
        );

        // Cached external & uploaded subtitles
        playerState.externalSubtitles.forEach((sub) => {
            const val = `external:${sub.id}`;
            dom.videoSubtitleList.appendChild(
                createTrackOptionButton(
                    sub.label,
                    playerState.selectedSubtitleValue === val,
                    () => selectSubtitleTrack(val)
                )
            );
        });

        // Local sidecar & embedded MKV tracks
        playerState.serverSubtitles.forEach((sub) => {
            if (playerState.useNativePlayer && sub.render_mode === 'burn') return;
            const val = `server:${sub.index}`;
            let displayLabel = sub.label;
            if (sub.pgs_canvas) {
                displayLabel = `${sub.label} (PGS)`;
            } else if (sub.render_mode === 'burn') {
                displayLabel = `${sub.label} (Auto-External / Burn)`;
            }
            dom.videoSubtitleList.appendChild(
                createTrackOptionButton(
                    displayLabel,
                    playerState.selectedSubtitleValue === val,
                    () => selectSubtitleTrack(val)
                )
            );
        });

        // Manually uploaded .srt / .vtt tracks
        playerState.manualSubtitles.forEach((sub, idx) => {
            const val = `manual:${idx}`;
            dom.videoSubtitleList.appendChild(
                createTrackOptionButton(
                    sub.label,
                    playerState.selectedSubtitleValue === val,
                    () => selectSubtitleTrack(val)
                )
            );
        });

        // Live sync offset controls whenever a WebVTT text subtitle is mounted
        const canShiftActiveSub =
            Boolean(playerState.activeVttRawText) ||
            (playerState.useNativePlayer && Boolean(playerState.selectedSubtitleValue));
        if (canShiftActiveSub) {
            const syncRow = document.createElement('div');
            syncRow.className = 'video-sub-sync-row';
            syncRow.addEventListener('click', (e) => e.stopPropagation());

            const minusBtn = document.createElement('button');
            minusBtn.type = 'button';
            minusBtn.className = 'video-sub-sync-btn';
            minusBtn.textContent = '−0.5s';
            minusBtn.addEventListener('click', () => adjustSubtitleOffset(-0.5));

            const valBtn = document.createElement('button');
            valBtn.type = 'button';
            valBtn.className = 'video-sub-sync-val';
            const sign = playerState.subtitleOffsetSeconds > 0 ? '+' : '';
            valBtn.textContent = `Sync ${sign}${playerState.subtitleOffsetSeconds.toFixed(1)}s`;
            valBtn.title = 'Click to reset subtitle offset to 0.0s';
            valBtn.addEventListener('click', resetSubtitleOffset);

            const plusBtn = document.createElement('button');
            plusBtn.type = 'button';
            plusBtn.className = 'video-sub-sync-btn';
            plusBtn.textContent = '+0.5s';
            plusBtn.addEventListener('click', () => adjustSubtitleOffset(0.5));

            syncRow.appendChild(minusBtn);
            syncRow.appendChild(valBtn);
            syncRow.appendChild(plusBtn);
            dom.videoSubtitleList.appendChild(syncRow);
        }

        renderExternalSubtitlesTool(dom.videoSubtitleList);

        const uploadBtn = document.createElement('button');
        uploadBtn.type = 'button';
        uploadBtn.className = 'video-track-item video-track-upload-btn';
        uploadBtn.textContent = 'Choose subtitle file (.srt / .vtt)';
        uploadBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            closeVideoTracksMenu();
            dom.srtFileInput?.click();
        });
        dom.videoSubtitleList.appendChild(uploadBtn);
    }

    if (dom.videoAudioSection && dom.videoAudioList) {
        dom.videoAudioList.innerHTML = '';
        if (playerState.audioTracks.length > 0) {
            dom.videoAudioSection.classList.remove('hidden');
            playerState.audioTracks.forEach((track) => {
                dom.videoAudioList.appendChild(
                    createTrackOptionButton(
                        track.label,
                        playerState.selectedAudioTrackIndex === track.index,
                        () => selectAudioTrack(track.index)
                    )
                );
            });
        } else {
            dom.videoAudioSection.classList.add('hidden');
        }
    }
}

export function renderMobileHeaderTrackSelectors() {
    if (!dom.videoMobileTools) return;
    dom.videoMobileTools.classList.toggle('hidden', !playerState.useNativePlayer);
    if (!playerState.useNativePlayer) return;

    dom.videoBurnSubSelect?.classList.add('hidden');

    if (dom.videoAudioSelect) {
        dom.videoAudioSelect.innerHTML = '';
        if (playerState.audioTracks.length > 1) {
            playerState.audioTracks.forEach((track) => {
                const opt = document.createElement('option');
                opt.value = String(track.index);
                opt.textContent = `Audio: ${track.label}`;
                dom.videoAudioSelect.appendChild(opt);
            });
            dom.videoAudioSelect.value = String(playerState.selectedAudioTrackIndex);
            dom.videoAudioSelect.classList.remove('hidden');
        } else {
            dom.videoAudioSelect.classList.add('hidden');
        }
    }
}

function mountSingleDesktopVttBlob(rawVttText, trackLabel) {
    clearVideoSubtitleTracks();
    if (!dom.localVideoPlayer || !rawVttText) return;

    playerState.activeVttRawText = rawVttText;
    playerState.activeVttLabel = trackLabel || 'Subtitles';

    const effectiveOffset =
        (Number(playerState.subtitleOffsetSeconds) || 0) -
        (Number(playerState.remoteHlsOffsetSec) || 0);
    const shiftedVtt = shiftVttTimestamps(rawVttText, effectiveOffset);
    const blobUrl = URL.createObjectURL(new Blob([shiftedVtt], { type: 'text/vtt;charset=utf-8' }));
    activeBlobUrls.push(blobUrl);

    const trackEl = document.createElement('track');
    trackEl.kind = 'subtitles';
    trackEl.label = playerState.activeVttLabel;
    trackEl.srclang = 'en';
    trackEl.src = blobUrl;
    trackEl.default = true;

    const enableTrack = () => {
        if (!dom.localVideoPlayer) return;
        const tracks = dom.localVideoPlayer.textTracks;
        for (let i = 0; i < tracks.length; i++) {
            tracks[i].mode = tracks[i] === trackEl.track ? 'showing' : 'disabled';
        }
        if (trackEl.track) {
            trackEl.track.mode = 'showing';
        }
    };

    trackEl.addEventListener('load', enableTrack);
    dom.localVideoPlayer.appendChild(trackEl);
    enableTrack();
    requestAnimationFrame(enableTrack);
}

async function selectSubtitleTrack(value) {
    playerState.selectedSubtitleValue = value || '';
    playerState.subtitleOffsetSeconds = 0;
    renderVideoTracksMenu();
    closeVideoTracksMenu();
    await applySelectedSubtitleTrack();
}

async function selectAudioTrack(audioIndex) {
    if (audioIndex === playerState.selectedAudioTrackIndex) {
        closeVideoTracksMenu();
        return;
    }
    playerState.selectedAudioTrackIndex = audioIndex;
    renderVideoTracksMenu();
    closeVideoTracksMenu();
    await onReloadStream({ nextAudioIndex: audioIndex });
}

/**
 * Mounts all cached external and local text WebVTT tracks via stream-ticket HTTP URLs
 * so Apple's native AVPlayer CC menu displays them inline and in native fullscreen.
 */
export function mountAllNativeSubtitleTracks() {
    clearVideoSubtitleTracks();
    if (!dom.localVideoPlayer || !playerState.ticket) return;

    const selectedVal = playerState.selectedSubtitleValue || '';
    const userOffsetSec = Number(playerState.subtitleOffsetSeconds) || 0;
    const hlsBaseShift = -(Number(playerState.remoteHlsOffsetSec) || 0);
    const mountedTracks = [];

    // 1. All cached external & uploaded WebVTT subtitles
    playerState.externalSubtitles.forEach((sub) => {
        const val = `external:${sub.id}`;
        const isSelected = selectedVal === val;
        const trackOffset = (isSelected ? userOffsetSec : 0) + hlsBaseShift;
        const offsetParam = Math.abs(trackOffset) >= 0.001
            ? `&offset=${encodeURIComponent(trackOffset.toFixed(1))}`
            : '';

        const trackEl = document.createElement('track');
        trackEl.kind = 'subtitles';
        trackEl.label = sub.label || 'External Subtitles';
        trackEl.srclang = sub.lang || 'en';
        trackEl.src =
            `/api/local-files/external-subtitle?ticket=${encodeURIComponent(playerState.ticket)}` +
            `&movie_id=${encodeURIComponent(playerState.movieId)}` +
            `&sub_id=${encodeURIComponent(sub.id)}${offsetParam}`;
        if (isSelected) trackEl.default = true;
        dom.localVideoPlayer.appendChild(trackEl);
        mountedTracks.push({ trackEl, isSelected });
    });

    // 2. All local sidecar & embedded MKV text tracks (cached locally by server)
    const textSubs = playerState.serverSubtitles.filter((sub) => sub.render_mode !== 'burn');
    textSubs.forEach((sub) => {
        const val = `server:${sub.index}`;
        const isSelected = selectedVal === val;
        const trackOffset = (isSelected ? userOffsetSec : 0) + hlsBaseShift;
        const offsetParam = Math.abs(trackOffset) >= 0.001
            ? `&offset=${encodeURIComponent(trackOffset.toFixed(1))}`
            : '';

        const trackEl = document.createElement('track');
        trackEl.kind = 'subtitles';
        trackEl.label = sub.label || 'Subtitles';
        trackEl.srclang = sub.language || 'en';
        trackEl.src =
            `/api/local-files/subtitles?ticket=${encodeURIComponent(playerState.ticket)}` +
            `&track=${sub.index}${offsetParam}`;
        if (isSelected) trackEl.default = true;
        dom.localVideoPlayer.appendChild(trackEl);
        mountedTracks.push({ trackEl, isSelected });
    });

    // 3. Activate only the currently selected track
    const syncNativeModes = () => {
        if (!dom.localVideoPlayer) return;
        const activeEntry = mountedTracks.find((m) => m.isSelected);
        const list = dom.localVideoPlayer.textTracks;
        for (let i = 0; i < list.length; i++) {
            list[i].mode =
                activeEntry && list[i] === activeEntry.trackEl.track
                    ? 'showing'
                    : 'disabled';
        }
    };

    mountedTracks.forEach(({ trackEl, isSelected }) => {
        if (isSelected) trackEl.addEventListener('load', syncNativeModes);
    });
    syncNativeModes();
    requestAnimationFrame(syncNativeModes);
}

export async function applySelectedSubtitleTrack() {
    if (playerState.useNativePlayer) {
        mountAllNativeSubtitleTracks();
        renderVideoTracksMenu();
        return;
    }

    const subReqId = ++activeSubtitleRequestId;
    clearVideoSubtitleTracks();
    if (!dom.localVideoPlayer) return;

    const value = playerState.selectedSubtitleValue;

    if (!value) {
        if (playerState.burnSubTrackIndex >= 0) {
            await onReloadStream({ nextBurnIndex: -1 });
        }
        renderVideoTracksMenu();
        return;
    }

    if (value.startsWith('external:')) {
        if (playerState.burnSubTrackIndex >= 0) {
            await onReloadStream({ nextBurnIndex: -1 });
            return;
        }
        const subId = value.slice('external:'.length);
        const sub = playerState.externalSubtitles.find((s) => s.id === subId);
        if (!sub || !playerState.movieId) return;

        try {
            const url = `/api/subtitles/file/${encodeURIComponent(playerState.movieId)}/${encodeURIComponent(subId)}`;
            const res = await fetch(url, { headers: getSubtitleAuthHeaders() });
            if (!res.ok) throw new Error('Could not load cached external subtitle.');
            const vttText = await res.text();
            if (subReqId !== activeSubtitleRequestId) return;
            mountSingleDesktopVttBlob(vttText, sub.label);
            renderVideoTracksMenu();
        } catch (error) {
            if (subReqId !== activeSubtitleRequestId) return;
            console.error('External subtitle mount error:', error);
            if (dom.videoPlayerError) {
                dom.videoPlayerError.textContent = error.message || 'Could not load external subtitle.';
                dom.videoPlayerError.classList.remove('hidden');
            }
        }
        return;
    }

    if (value.startsWith('server:')) {
        const idx = parseInt(value.slice('server:'.length), 10);
        const sub = playerState.serverSubtitles.find((s) => s.index === idx);
        if (!sub || !playerState.ticket) return;

        // Client-side PGS (<canvas>) — instant, zero video re-encoding
        if (sub.pgs_canvas) {
            if (playerState.burnSubTrackIndex >= 0) {
                await onReloadStream({ nextBurnIndex: -1 });
                return;
            }
            const pgsUrl = `/api/local-files/pgs?ticket=${encodeURIComponent(playerState.ticket)}&track=${idx}`;
            try {
                await loadPgsSubtitleUrl(pgsUrl);
                renderVideoTracksMenu();
            } catch (error) {
                if (subReqId !== activeSubtitleRequestId) return;
                console.error('PGS subtitle load error:', error);
                if (dom.videoPlayerError) {
                    dom.videoPlayerError.textContent = error.message || 'Could not load PGS subtitle track.';
                    dom.videoPlayerError.classList.remove('hidden');
                }
            }
            return;
        }

        // Burn-in bitmap track (e.g., DVD VobSub): try external text subtitle first to avoid re-encoding
        if (sub.render_mode === 'burn') {
            const resolvedExternal = await tryAutoResolveBurnSubtitle(
                playerState.movieId,
                playerState.filePath,
                sub.language || 'en'
            );
            if (subReqId !== activeSubtitleRequestId) return;

            if (resolvedExternal) {
                playerState.selectedSubtitleValue = `external:${resolvedExternal.id}`;
                if (playerState.burnSubTrackIndex >= 0) {
                    await onReloadStream({ nextBurnIndex: -1 });
                    return;
                }
                renderVideoTracksMenu();
                await applySelectedSubtitleTrack();
                return;
            }

            if (playerState.burnSubTrackIndex !== idx) {
                await onReloadStream({ nextBurnIndex: idx });
            }
            return;
        }

        if (playerState.burnSubTrackIndex >= 0) {
            await onReloadStream({ nextBurnIndex: -1 });
            return;
        }

        const url = `/api/local-files/subtitles?ticket=${encodeURIComponent(playerState.ticket)}&track=${idx}`;
        try {
            const res = await fetch(url);
            if (!res.ok) throw new Error('Could not extract embedded subtitle track.');
            const vttText = await res.text();
            if (subReqId !== activeSubtitleRequestId) return;
            mountSingleDesktopVttBlob(vttText, sub.label);
            renderVideoTracksMenu();
        } catch (error) {
            if (subReqId !== activeSubtitleRequestId) return;
            console.error('Embedded subtitle load error:', error);
            if (dom.videoPlayerError) {
                dom.videoPlayerError.textContent = error.message || 'Could not load subtitle track.';
                dom.videoPlayerError.classList.remove('hidden');
            }
        }
        return;
    }

    if (value.startsWith('manual:')) {
        if (playerState.burnSubTrackIndex >= 0) {
            await onReloadStream({ nextBurnIndex: -1 });
            return;
        }
        const idx = parseInt(value.slice('manual:'.length), 10);
        const sub = playerState.manualSubtitles[idx];
        if (!sub) return;
        const vtt = convertSrtToVtt(sub.rawText);
        mountSingleDesktopVttBlob(vtt, sub.label);
        renderVideoTracksMenu();
    }
}

export async function handleManualSrtUpload(event) {
    const file = event.target?.files?.[0];
    if (!file) return;

    try {
        const rawText = await file.text();

        if (
            !state.isDemoMode &&
            playerState.hasExternalSubtitles &&
            playerState.movieId &&
            state.serverApiToken
        ) {
            const res = await fetch('/api/subtitles/upload', {
                method: 'POST',
                headers: getSubtitleAuthHeaders({ 'Content-Type': 'application/json' }),
                body: JSON.stringify({
                    movie_id: String(playerState.movieId),
                    filename: file.name,
                    content: rawText
                })
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.subtitle) {
                upsertCachedExternalSubtitle(data.subtitle);
                playerState.selectedSubtitleValue = `external:${data.subtitle.id}`;
                playerState.subtitleOffsetSeconds = 0;
                renderVideoTracksMenu();
                await applySelectedSubtitleTrack();
                return;
            }
        }

        const label = file.name.replace(/\.(srt|vtt)$/i, '');
        const newIdx = playerState.manualSubtitles.push({ label, rawText }) - 1;
        playerState.selectedSubtitleValue = `manual:${newIdx}`;
        playerState.subtitleOffsetSeconds = 0;
        renderVideoTracksMenu();
        await applySelectedSubtitleTrack();
    } catch (error) {
        console.error('Could not read subtitle file:', error);
        alert('Could not read the selected subtitle file.');
    } finally {
        if (dom.srtFileInput) dom.srtFileInput.value = '';
    }
}