import hashlib
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import threading
import time
from typing import Dict, Optional
import urllib.parse

from backend.config import (
    FFPROBE_PATH,
    STREAM_CACHE_MAX_GB,
    STREAM_MAX_HEIGHT,
    STREAM_TICKET_TTL,
)
from backend.media_probe import get_ffmpeg_binary, get_stream_cache_dir
from backend.transcoder import (
    CPU_ENCODER_SPEC,
    get_best_h264_encoder,
    terminate_process,
)

SEG_DURATION = 4  # Fixed segment length (seconds) for deterministic VOD seeking
REMOTE_HLS_IDLE_TTL = 180  # Auto-stop abandoned seek/finished HLS sessions after 3 minutes
REMOTE_HLS_MAX_ENCODE_TTL = 7200  # Safety cap (2 hours) for detached background encodes
AHEAD_WAIT_SEGMENTS = 10  # Wait if requested segment is within ~40s ahead of active encode

BROWSER_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)

_TICKET_LOCK = threading.Lock()
_REMOTE_TICKETS: Dict[str, dict] = {}

_SESSION_LOCK = threading.Lock()
_HLS_SESSIONS: Dict[str, dict] = {}
_ACTIVE_CACHE_SESSIONS: Dict[str, str] = {}  # cache_key -> session_id

_EXTINF_RE = re.compile(r"#EXTINF:([0-9.]+)")
_SEG_FILE_RE = re.compile(r"^seg_(\d+)\.ts$")
_M3U8_SEG_RE = re.compile(r"seg_(\d+)\.ts")


def _get_remote_hls_root() -> Path:
    root = get_stream_cache_dir() / "_remote_hls"
    root.mkdir(parents=True, exist_ok=True)
    return root


def _cleanup_orphaned_hls_dirs_on_startup():
    """Removes leftover temporary HLS folders from previous server restarts."""
    root = get_stream_cache_dir() / "_remote_hls"
    if not root.is_dir():
        return
    for child in root.iterdir():
        if child.is_dir():
            shutil.rmtree(child, ignore_errors=True)


_cleanup_orphaned_hls_dirs_on_startup()


def build_remote_cache_key(movie_id: str, remote_url: str) -> str:
    """
    Builds a stable cache key for a remote movie URL that ignores rotating auth/expiry
    query tokens (e.g. st, e, token, sig) so rewatches hit cache even after tokens rotate.
    """
    mid = re.sub(r"[^a-zA-Z0-9_-]", "", str(movie_id or "").strip()) or "0"
    raw = str(remote_url or "").strip()

    try:
        parsed = urllib.parse.urlsplit(raw)
        host = (parsed.hostname or "").lower().removeprefix("www.")
        qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=False)

        stable_parts = [f"movie={mid}", f"host={host}"]
        for key in ("filename", "file", "name", "id", "res", "quality"):
            vals = qs.get(key)
            if vals and vals[0].strip():
                stable_parts.append(f"{key}={vals[0].strip().lower()}")

        if len(stable_parts) == 2:
            norm_path = urllib.parse.unquote(parsed.path or "").strip().lower()
            stable_parts.append(f"path={norm_path}")

        sig = "|".join(stable_parts)
    except Exception:
        sig = f"movie={mid}|raw={raw.lower()}"

    return hashlib.sha1(sig.encode("utf-8")).hexdigest()[:20]


def get_remote_cached_mp4_file(cache_key: str) -> Optional[Path]:
    """Returns the finalized cached MP4 path in .stream_cache/ if present and non-empty."""
    safe_key = re.sub(r"[^a-fA-F0-9]", "", str(cache_key or "").strip())
    if not safe_key:
        return None
    final_path = get_stream_cache_dir() / f"remote_{safe_key}.mp4"
    try:
        if final_path.is_file() and final_path.stat().st_size > 0:
            return final_path
    except OSError:
        pass
    return None


def _enforce_stream_cache_limit(protect_path: Optional[Path] = None):
    """Evicts oldest finished .mp4 files in .stream_cache/ when total size exceeds STREAM_CACHE_MAX_GB."""
    max_gb = float(STREAM_CACHE_MAX_GB or 0)
    if max_gb <= 0:
        return

    max_bytes = int(max_gb * (1024 ** 3))
    cache_dir = get_stream_cache_dir()
    protect_resolved = protect_path.resolve() if protect_path else None

    entries = []
    total_bytes = 0
    for mp4_file in cache_dir.glob("*.mp4"):
        if mp4_file.name.endswith(".part.mp4"):
            continue
        try:
            st = mp4_file.stat()
            total_bytes += st.st_size
            entries.append((st.st_mtime, st.st_size, mp4_file))
        except OSError:
            continue

    if total_bytes <= max_bytes:
        return

    entries.sort(key=lambda item: item[0])
    for _, fsize, fpath in entries:
        if total_bytes <= max_bytes:
            break
        try:
            if protect_resolved and fpath.resolve() == protect_resolved:
                continue
            fpath.unlink(missing_ok=True)
            total_bytes -= fsize
        except OSError:
            continue


def create_remote_stream_ticket(movie_id: str, url: str, client_ip: str) -> dict:
    """Issues a reusable ticket for a validated remote media URL and reports if already cached."""
    now = time.time()
    ticket = secrets.token_urlsafe(24)
    cache_key = build_remote_cache_key(movie_id, url)
    cached_path = get_remote_cached_mp4_file(cache_key)

    if cached_path:
        try:
            os.utime(cached_path, None)
        except OSError:
            pass

    with _TICKET_LOCK:
        expired = [
            k for k, v in _REMOTE_TICKETS.items()
            if now - v["created_at"] > STREAM_TICKET_TTL
        ]
        for k in expired:
            _REMOTE_TICKETS.pop(k, None)

        _REMOTE_TICKETS[ticket] = {
            "movie_id": str(movie_id).strip(),
            "url": url,
            "cache_key": cache_key,
            "client_ip": client_ip,
            "created_at": now,
        }

    return {
        "ticket": ticket,
        "movie_id": str(movie_id).strip(),
        "cache_key": cache_key,
        "cached": bool(cached_path),
        "cached_stream_url": (
            f"/api/remote-stream/cached/{ticket}/{cache_key}" if cached_path else ""
        ),
    }


def get_remote_stream_ticket(ticket: str, client_ip: str) -> Optional[dict]:
    now = time.time()
    with _TICKET_LOCK:
        data = _REMOTE_TICKETS.get(ticket)
        if not data:
            return None
        if now - data["created_at"] > STREAM_TICKET_TTL:
            _REMOTE_TICKETS.pop(ticket, None)
            return None
        if data["client_ip"] != client_ip:
            return None
        return data


def get_remote_cached_mp4_path(ticket: str, cache_key: str, client_ip: str) -> Optional[Path]:
    """Validates a remote stream ticket and returns its finalized cached MP4 path."""
    ticket_data = get_remote_stream_ticket(ticket, client_ip)
    if not ticket_data or ticket_data.get("cache_key") != cache_key:
        return None
    cached_path = get_remote_cached_mp4_file(cache_key)
    if cached_path:
        try:
            os.utime(cached_path, None)
        except OSError:
            pass
    return cached_path


def _cleanup_session_resources(session: dict):
    proc = session.get("process")
    if proc:
        terminate_process(proc)
        try:
            proc.wait(timeout=3)
        except Exception:
            pass
        session["process"] = None
    sess_dir = session.get("dir")
    if sess_dir:
        shutil.rmtree(sess_dir, ignore_errors=True)


def _prune_idle_sessions():
    now = time.time()
    stale: list[dict] = []
    with _SESSION_LOCK:
        for sid in list(_HLS_SESSIONS.keys()):
            sess = _HLS_SESSIONS[sid]
            proc = sess.get("process")
            is_encoding = proc is not None and proc.poll() is None

            if sess.get("is_full_cache") and is_encoding:
                if now - sess.get("started_at", now) > REMOTE_HLS_MAX_ENCODE_TTL:
                    stale.append(_HLS_SESSIONS.pop(sid))
                    if _ACTIVE_CACHE_SESSIONS.get(sess.get("cache_key", "")) == sid:
                        _ACTIVE_CACHE_SESSIONS.pop(sess.get("cache_key", ""), None)
                continue

            if now - sess.get("last_access", now) > REMOTE_HLS_IDLE_TTL:
                stale.append(_HLS_SESSIONS.pop(sid))
                if _ACTIVE_CACHE_SESSIONS.get(sess.get("cache_key", "")) == sid:
                    _ACTIVE_CACHE_SESSIONS.pop(sess.get("cache_key", ""), None)

    for sess in stale:
        sess["cancelled"] = True
        _cleanup_session_resources(sess)


def _get_ffprobe_binary(ffmpeg_bin: str) -> str:
    if FFPROBE_PATH and Path(FFPROBE_PATH).is_file():
        return FFPROBE_PATH
    if ffmpeg_bin:
        ff_path = Path(ffmpeg_bin)
        sibling = ff_path.with_name(
            "ffprobe.exe" if ff_path.name.lower().endswith(".exe") else "ffprobe"
        )
        if sibling.is_file():
            return str(sibling)
    return shutil.which("ffprobe") or ""


def _probe_remote_duration(remote_url: str, ffmpeg_bin: str) -> float:
    ffprobe_bin = _get_ffprobe_binary(ffmpeg_bin)
    if not ffprobe_bin:
        return 0.0
    cmd = [
        ffprobe_bin,
        "-v", "error",
        "-user_agent", BROWSER_USER_AGENT,
        "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1",
        remote_url,
    ]
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=12)
        if res.returncode == 0 and res.stdout.strip():
            dur = float(res.stdout.strip())
            if 0 < dur < 86400:
                return dur
    except Exception:
        pass
    return 0.0


def _build_vod_playlist(total_duration: float, seg_duration: int = SEG_DURATION) -> tuple[str, int]:
    """
    Generates a complete VOD HLS playlist (.m3u8) up to total_duration so native players
    (including iOS Safari AVPlayer) immediately show the full movie length and allow seeking anywhere.
    """
    dur = max(float(seg_duration), float(total_duration))
    full_count = int(dur // seg_duration)
    remainder = dur - (full_count * seg_duration)

    durations: list[float] = [float(seg_duration)] * full_count
    if remainder >= 0.5 or not durations:
        durations.append(max(0.5, remainder))

    lines = [
        "#EXTM3U",
        "#EXT-X-VERSION:3",
        f"#EXT-X-TARGETDURATION:{seg_duration + 3}",
        "#EXT-X-MEDIA-SEQUENCE:0",
        "#EXT-X-PLAYLIST-TYPE:VOD",
    ]
    for idx, seg_len in enumerate(durations):
        lines.append(f"#EXTINF:{seg_len:.6f},")
        lines.append(f"seg_{idx:05d}.ts")
    lines.append("#EXT-X-ENDLIST")
    return "\n".join(lines) + "\n", len(durations)


def _sync_completed_segments_locked(sess: dict):
    """Reads FFmpeg's live tracking playlist (ffmpeg.m3u8) and records all fully written segments."""
    ff_m3u8 = sess["dir"] / "ffmpeg.m3u8"
    if not ff_m3u8.is_file():
        return
    try:
        text = ff_m3u8.read_text(encoding="utf-8", errors="ignore")
    except OSError:
        return

    highest = sess.get("active_head_seg", -1)
    completed: set[int] = sess["completed_segments"]
    for match in _M3U8_SEG_RE.finditer(text):
        idx = int(match.group(1))
        completed.add(idx)
        if idx > highest:
            highest = idx
    sess["active_head_seg"] = highest
    if "#EXT-X-ENDLIST" in text:
        sess["reached_eof"] = True


def _measure_hls_playlist_duration(playlist_path: Path) -> float:
    if not playlist_path.is_file():
        return 0.0
    try:
        text = playlist_path.read_text(encoding="utf-8", errors="ignore")
        return sum(float(m.group(1)) for m in _EXTINF_RE.finditer(text))
    except Exception:
        return 0.0


def _read_ffmpeg_error_tail(log_path: Path, max_chars: int = 320) -> str:
    if not log_path.is_file():
        return ""
    try:
        lines = [
            ln.strip()
            for ln in log_path.read_text(encoding="utf-8", errors="replace").splitlines()
            if ln.strip()
        ]
        if not lines:
            return ""
        tail = " | ".join(lines[-3:])
        return tail[-max_chars:]
    except OSError:
        return ""


def _build_remote_hls_cmd(
    ffmpeg_bin: str,
    remote_url: str,
    ffmpeg_playlist_path: Path,
    segment_pattern: Path,
    video_args: list[str],
    start_seg: int = 0,
) -> list[str]:
    seek_sec = max(0, int(start_seg)) * SEG_DURATION
    cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-loglevel", "error",
        "-user_agent", BROWSER_USER_AGENT,
        "-reconnect", "1",
        "-reconnect_streamed", "1",
        "-reconnect_delay_max", "5",
    ]
    if seek_sec > 0:
        cmd.extend(["-ss", f"{seek_sec:.3f}"])

    cmd.extend([
        "-i", remote_url,
        "-map", "0:v:0",
        "-map", "0:a:0?",
        "-sn",
        "-vf", f"scale=-2:'min({STREAM_MAX_HEIGHT},ih)',format=yuv420p",
        *video_args,
        "-force_key_frames", f"expr:gte(t,n_forced*{SEG_DURATION})",
        "-sc_threshold", "0",
        "-c:a", "aac",
        "-ac", "2",
        "-b:a", "160k",
        "-f", "hls",
        "-hls_playlist_type", "event",
        "-hls_time", str(SEG_DURATION),
        "-hls_list_size", "0",
        "-start_number", str(max(0, int(start_seg))),
        "-hls_flags", "independent_segments+temp_file",
        "-hls_segment_filename", str(segment_pattern),
    ])
    if seek_sec > 0:
        cmd.extend(["-output_ts_offset", f"{seek_sec:.3f}"])
    cmd.append(str(ffmpeg_playlist_path))
    return cmd


def _wait_for_segment_in_playlist(
    proc: subprocess.Popen,
    ffmpeg_playlist_path: Path,
    target_seg_name: str,
    timeout_sec: float = 30.0,
) -> bool:
    deadline = time.time() + timeout_sec
    while time.time() < deadline:
        if ffmpeg_playlist_path.is_file():
            try:
                text = ffmpeg_playlist_path.read_text(encoding="utf-8", errors="ignore")
                if target_seg_name in text:
                    return True
            except OSError:
                pass
        if proc.poll() is not None:
            # Final check in case FFmpeg wrote the segment right before exiting
            if ffmpeg_playlist_path.is_file():
                try:
                    if target_seg_name in ffmpeg_playlist_path.read_text(encoding="utf-8", errors="ignore"):
                        return True
                except OSError:
                    pass
            return False
        time.sleep(0.2)
    return False


def _spawn_ffmpeg_with_log(cmd: list[str], log_path: Path) -> subprocess.Popen:
    log_fh = open(log_path, "wb")
    try:
        return subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=log_fh)
    finally:
        log_fh.close()


def _watch_and_finalize_hls_session(session_id: str, ffmpeg_bin: str, my_generation: int):
    """
    Waits for a full-movie (start_seg == 0, never jumped) HLS transcode to finish cleanly,
    then remuxes ffmpeg.m3u8 into a faststart .mp4 in .stream_cache/ with -c copy.
    """
    with _SESSION_LOCK:
        sess = _HLS_SESSIONS.get(session_id)
        if not sess or sess.get("generation") != my_generation:
            return
        proc = sess.get("process")
        sess_dir: Path = sess["dir"]
        cache_key: str = sess["cache_key"]

    if not proc:
        return

    try:
        returncode = proc.wait()
    except Exception:
        return

    with _SESSION_LOCK:
        sess = _HLS_SESSIONS.get(session_id)
        if (
            not sess
            or sess.get("cancelled")
            or sess.get("generation") != my_generation
            or not sess.get("is_full_cache")
        ):
            return
        _sync_completed_segments_locked(sess)

    ffmpeg_playlist_path = sess_dir / "ffmpeg.m3u8"
    completed_cleanly = False
    if returncode == 0 and ffmpeg_playlist_path.is_file():
        try:
            text = ffmpeg_playlist_path.read_text(encoding="utf-8", errors="ignore")
            completed_cleanly = "#EXT-X-ENDLIST" in text
        except OSError:
            completed_cleanly = False

    if completed_cleanly:
        cache_dir = get_stream_cache_dir()
        final_path = cache_dir / f"remote_{cache_key}.mp4"
        part_path = cache_dir / f"remote_{cache_key}_{session_id}.part.mp4"

        if not (final_path.is_file() and final_path.stat().st_size > 0):
            remux_cmd = [
                ffmpeg_bin,
                "-hide_banner",
                "-loglevel", "error",
                "-y",
                "-i", str(ffmpeg_playlist_path),
                "-c", "copy",
                "-bsf:a", "aac_adtstoasc",
                "-movflags", "+faststart",
                str(part_path),
            ]
            try:
                res = subprocess.run(
                    remux_cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=300
                )
                if res.returncode == 0 and part_path.is_file() and part_path.stat().st_size > 0:
                    os.replace(part_path, final_path)
                    _enforce_stream_cache_limit(protect_path=final_path)
                    print(f"[Remote Cache] Saved faststart MP4: {final_path.name}")
                else:
                    err_txt = (res.stderr or b"").decode("utf-8", errors="replace").strip()
                    if err_txt:
                        print(f"[Remote Cache] Remux failed: {err_txt[:300]}")
                    part_path.unlink(missing_ok=True)
            except Exception as exc:
                print(f"[Remote Cache] Remux error: {exc}")
                part_path.unlink(missing_ok=True)

    to_cleanup = None
    with _SESSION_LOCK:
        sess = _HLS_SESSIONS.get(session_id)
        if sess and sess.get("generation") == my_generation:
            sess["finalized"] = True
            if _ACTIVE_CACHE_SESSIONS.get(cache_key) == session_id:
                _ACTIVE_CACHE_SESSIONS.pop(cache_key, None)
            if sess.get("detached"):
                to_cleanup = _HLS_SESSIONS.pop(session_id, None)

    if to_cleanup:
        _cleanup_session_resources(to_cleanup)


def start_remote_hls_session(
    ticket: str,
    ticket_data: dict,
    start_seconds: float = 0.0,
    duration_hint: float = 0.0,
) -> dict:
    """
    Returns an instant cached MP4 if available, re-attaches to an active full-cache HLS
    session if compatible, or starts a VOD-playlist FFmpeg HLS session with on-demand seeking.
    """
    _prune_idle_sessions()

    cache_key = ticket_data.get("cache_key") or build_remote_cache_key(
        ticket_data.get("movie_id", ""), ticket_data["url"]
    )
    effective_start = float(start_seconds) if start_seconds > 1.0 else 0.0

    # 1. Instant cache hit: finalized faststart MP4 already exists in .stream_cache/
    cached_mp4 = get_remote_cached_mp4_file(cache_key)
    if cached_mp4:
        try:
            os.utime(cached_mp4, None)
        except OSError:
            pass
        return {
            "cached": True,
            "cache_key": cache_key,
            "stream_url": f"/api/remote-stream/cached/{ticket}/{cache_key}",
        }

    # 2. Re-attach to an already-running background full-cache HLS session if present
    with _SESSION_LOCK:
        existing_sid = _ACTIVE_CACHE_SESSIONS.get(cache_key)
        existing_sess = _HLS_SESSIONS.get(existing_sid) if existing_sid else None
        if existing_sess and not existing_sess.get("cancelled"):
            existing_sess["ticket"] = ticket
            existing_sess["client_ip"] = ticket_data["client_ip"]
            existing_sess["detached"] = False
            existing_sess["last_access"] = time.time()
            _sync_completed_segments_locked(existing_sess)
            return {
                "cached": False,
                "reused": True,
                "is_vod": bool(existing_sess.get("is_vod")),
                "session_id": existing_sid,
                "encoder": existing_sess.get("encoder", ""),
                "duration": existing_sess.get("duration", 0.0),
                "start_offset": 0.0,
                "playlist_url": f"/api/remote-stream/hls/{ticket}/{existing_sid}/index.m3u8",
            }

    # 3. Start a new FFmpeg H.264/AAC HLS transcode
    ffmpeg_bin = get_ffmpeg_binary()
    if not ffmpeg_bin:
        raise RuntimeError(
            "FFmpeg is not available on the server (add ffmpeg to PATH or set FFMPEG_PATH in .env)."
        )

    session_id = secrets.token_urlsafe(12)
    sess_dir = _get_remote_hls_root() / session_id
    sess_dir.mkdir(parents=True, exist_ok=True)
    ffmpeg_playlist_path = sess_dir / "ffmpeg.m3u8"
    vod_playlist_path = sess_dir / "index.m3u8"
    segment_pattern = sess_dir / "seg_%05d.ts"
    log_path = sess_dir / "ffmpeg.log"

    probed = {"duration": 0.0}

    def _probe_worker():
        probed["duration"] = _probe_remote_duration(ticket_data["url"], ffmpeg_bin)

    probe_thread = threading.Thread(target=_probe_worker, daemon=True)
    probe_thread.start()

    # Always start at seg_00000 for VOD playlists so AVPlayer loads immediately and seeks cleanly on demand
    start_seg = 0 if (effective_start == 0.0 or duration_hint > 0.0) else int(effective_start // SEG_DURATION)
    target_first_seg = f"seg_{start_seg:05d}.ts"

    enc_key, enc_label, active_video_args = get_best_h264_encoder(ffmpeg_bin)
    cmd = _build_remote_hls_cmd(
        ffmpeg_bin,
        ticket_data["url"],
        ffmpeg_playlist_path,
        segment_pattern,
        active_video_args,
        start_seg=start_seg,
    )

    proc = _spawn_ffmpeg_with_log(cmd, log_path)
    ready = _wait_for_segment_in_playlist(proc, ffmpeg_playlist_path, target_first_seg, timeout_sec=30.0)

    # Automatic CPU fallback if hardware encoder failed immediately
    if not ready and enc_key != "cpu":
        terminate_process(proc)
        try:
            proc.wait(timeout=3)
        except Exception:
            pass
        primary_err = _read_ffmpeg_error_tail(log_path)
        if primary_err:
            print(f"[Remote HLS] Primary encoder ({enc_label}) failed: {primary_err}")

        for p in sess_dir.glob("*"):
            p.unlink(missing_ok=True)

        active_video_args = CPU_ENCODER_SPEC[2]
        enc_label = CPU_ENCODER_SPEC[1]
        cpu_cmd = _build_remote_hls_cmd(
            ffmpeg_bin,
            ticket_data["url"],
            ffmpeg_playlist_path,
            segment_pattern,
            active_video_args,
            start_seg=start_seg,
        )
        proc = _spawn_ffmpeg_with_log(cpu_cmd, log_path)
        ready = _wait_for_segment_in_playlist(proc, ffmpeg_playlist_path, target_first_seg, timeout_sec=30.0)

    if not ready:
        timed_out = proc.poll() is None
        terminate_process(proc)
        try:
            proc.wait(timeout=3)
        except Exception:
            pass
        last_error = _read_ffmpeg_error_tail(log_path)
        if last_error:
            print(f"[Remote HLS] FFmpeg failed: {last_error}")
        shutil.rmtree(sess_dir, ignore_errors=True)

        if last_error:
            raise RuntimeError(f"FFmpeg error: {last_error}")
        if timed_out:
            raise RuntimeError(
                "FFmpeg timed out waiting for the first video segment (remote host may be slow or blocked)."
            )
        raise RuntimeError("FFmpeg exited without producing video segments.")

    # Wait briefly for ffprobe so we can publish an exact full-duration VOD playlist
    probe_thread.join(timeout=5.0)
    total_duration = probed["duration"] if probed["duration"] > 0 else float(duration_hint or 0.0)

    is_vod = False
    total_segments = 0
    if total_duration >= SEG_DURATION:
        vod_text, total_segments = _build_vod_playlist(total_duration, SEG_DURATION)
        vod_playlist_path.write_text(vod_text, encoding="utf-8")
        is_vod = True

    is_full_cache = start_seg == 0
    now = time.time()
    sess = {
        "ticket": ticket,
        "client_ip": ticket_data["client_ip"],
        "url": ticket_data["url"],
        "cache_key": cache_key,
        "dir": sess_dir,
        "ffmpeg_bin": ffmpeg_bin,
        "video_args": list(active_video_args),
        "process": proc,
        "encoder": enc_label,
        "duration": total_duration,
        "is_vod": is_vod,
        "total_segments": total_segments,
        "active_start_seg": start_seg,
        "active_head_seg": start_seg,
        "completed_segments": {start_seg},
        "reached_eof": False,
        "generation": 1,
        "is_full_cache": is_full_cache,
        "detached": False,
        "cancelled": False,
        "finalized": False,
        "started_at": now,
        "last_access": now,
    }
    _sync_completed_segments_locked(sess)

    with _SESSION_LOCK:
        _HLS_SESSIONS[session_id] = sess
        if is_full_cache:
            _ACTIVE_CACHE_SESSIONS[cache_key] = session_id

    if is_full_cache:
        threading.Thread(
            target=_watch_and_finalize_hls_session,
            args=(session_id, ffmpeg_bin, 1),
            daemon=True,
        ).start()

    return {
        "cached": False,
        "reused": False,
        "is_vod": is_vod,
        "session_id": session_id,
        "encoder": enc_label,
        "duration": total_duration,
        "start_offset": 0.0 if is_vod else float(start_seg * SEG_DURATION),
        "playlist_url": f"/api/remote-stream/hls/{ticket}/{session_id}/index.m3u8",
    }


def get_or_wait_remote_hls_file(
    session_id: str,
    filename: str,
    ticket: str,
    client_ip: str,
) -> Optional[Path]:
    """
    Serves the VOD playlist (index.m3u8) or a .ts segment.
    For VOD playlists, waits smoothly for upcoming segments and automatically restarts FFmpeg
    at the requested timestamp if the viewer scrubbed ahead or behind in iOS native fullscreen.
    """
    safe_name = Path(filename).name
    if safe_name != filename:
        return None

    # 1. Playlist request (index.m3u8)
    if safe_name == "index.m3u8":
        with _SESSION_LOCK:
            sess = _HLS_SESSIONS.get(session_id)
            if not sess or sess["ticket"] != ticket or sess["client_ip"] != client_ip:
                return None
            sess["last_access"] = time.time()
            target = (
                sess["dir"] / "index.m3u8"
                if sess.get("is_vod")
                else sess["dir"] / "ffmpeg.m3u8"
            )
        return target if target.is_file() else None

    # 2. Segment request (seg_XXXXX.ts)
    seg_match = _SEG_FILE_RE.match(safe_name)
    if not seg_match:
        return None
    seg_idx = int(seg_match.group(1))

    deadline = time.time() + 32.0
    observed_gen: Optional[int] = None

    while time.time() < deadline:
        old_proc = None
        spawn_info = None

        with _SESSION_LOCK:
            sess = _HLS_SESSIONS.get(session_id)
            if (
                not sess
                or sess.get("cancelled")
                or sess["ticket"] != ticket
                or sess["client_ip"] != client_ip
            ):
                return None

            sess["last_access"] = time.time()
            _sync_completed_segments_locked(sess)

            seg_path = sess["dir"] / safe_name
            if seg_idx in sess["completed_segments"] and seg_path.is_file():
                return seg_path

            # Non-VOD fallback: just serve if present
            if not sess.get("is_vod"):
                return seg_path if seg_path.is_file() else None

            total_segs = sess.get("total_segments", 0)
            if total_segs > 0 and seg_idx >= total_segs:
                return None

            current_gen = sess["generation"]
            if observed_gen is not None and current_gen != observed_gen:
                # Another newer scrub superseded this segment request
                return None

            proc = sess.get("process")
            proc_running = proc is not None and proc.poll() is None
            active_start = sess["active_start_seg"]
            active_head = max(active_start, sess["active_head_seg"])

            # If FFmpeg already reached natural EOF right before our estimated final segment, stop waiting
            if (
                not proc_running
                and sess.get("reached_eof")
                and seg_idx > active_head
                and total_segs > 0
                and active_head >= total_segs - 4
            ):
                return None

            in_window = (
                proc_running
                and active_start <= seg_idx <= (active_head + AHEAD_WAIT_SEGMENTS)
            )

            if in_window:
                observed_gen = current_gen
            else:
                # User scrubbed outside the active encode window -> restart FFmpeg on demand
                sess["generation"] = current_gen + 1
                observed_gen = sess["generation"]
                sess["is_full_cache"] = False
                cache_key = sess.get("cache_key", "")
                if _ACTIVE_CACHE_SESSIONS.get(cache_key) == session_id:
                    _ACTIVE_CACHE_SESSIONS.pop(cache_key, None)

                old_proc = sess.get("process")
                sess["process"] = None
                sess["active_start_seg"] = seg_idx
                sess["active_head_seg"] = seg_idx - 1
                sess["reached_eof"] = False

                spawn_info = {
                    "ffmpeg_bin": sess["ffmpeg_bin"],
                    "url": sess["url"],
                    "dir": sess["dir"],
                    "video_args": list(sess["video_args"]),
                    "generation": observed_gen,
                }

        if spawn_info is not None:
            if old_proc:
                terminate_process(old_proc)
                try:
                    old_proc.wait(timeout=3)
                except Exception:
                    pass

            sess_dir = spawn_info["dir"]
            ff_m3u8 = sess_dir / "ffmpeg.m3u8"
            ff_m3u8.unlink(missing_ok=True)
            (sess_dir / "ffmpeg.m3u8.tmp").unlink(missing_ok=True)

            cmd = _build_remote_hls_cmd(
                spawn_info["ffmpeg_bin"],
                spawn_info["url"],
                ff_m3u8,
                sess_dir / "seg_%05d.ts",
                spawn_info["video_args"],
                start_seg=seg_idx,
            )
            new_proc = _spawn_ffmpeg_with_log(cmd, sess_dir / "ffmpeg.log")

            with _SESSION_LOCK:
                sess = _HLS_SESSIONS.get(session_id)
                if not sess or sess.get("cancelled") or sess.get("generation") != spawn_info["generation"]:
                    terminate_process(new_proc)
                    return None
                sess["process"] = new_proc

        time.sleep(0.15)

    return None


def stop_remote_hls_session(
    session_id: str,
    ticket: str,
    client_ip: str,
    keep_caching: bool = False,
):
    """
    Stops an active HLS session. If keep_caching=True on a full-movie (start_seg == 0,
    un-jumped) session that is still encoding, detaches the viewer so FFmpeg finishes
    caching the MP4 in the background and cleans up automatically once finalized.
    """
    to_cleanup = None
    with _SESSION_LOCK:
        existing = _HLS_SESSIONS.get(session_id)
        if not existing or existing["ticket"] != ticket or existing["client_ip"] != client_ip:
            return

        proc = existing.get("process")
        still_encoding = proc is not None and proc.poll() is None

        if (
            keep_caching
            and existing.get("is_full_cache")
            and not existing.get("finalized")
            and still_encoding
        ):
            existing["detached"] = True
            return

        to_cleanup = _HLS_SESSIONS.pop(session_id, None)
        cache_key = existing.get("cache_key", "")
        if _ACTIVE_CACHE_SESSIONS.get(cache_key) == session_id:
            _ACTIVE_CACHE_SESSIONS.pop(cache_key, None)

    if to_cleanup:
        to_cleanup["cancelled"] = True
        _cleanup_session_resources(to_cleanup)