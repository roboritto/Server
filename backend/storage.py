import csv
import json
import os
import threading
import re
from pathlib import Path
from datetime import datetime, timedelta
from typing import List, Optional
from fastapi import HTTPException, Request

from backend.config import (
    ADMIN_IPS,
    CSV_FIELDNAMES,
    CSV_FILE,
    CUSTOM_MOVIES_FILE,
    HIDDEN_MOVIES_FILE,
    KNOWN_MOVIES_FILE,
    LOCAL_TZ,
    NEW_BADGE_DAYS,
    PERMISSIONS_FILE,
    TMDB_CACHE_FILE,
)

_tmdb_cache_lock = threading.Lock()
_csv_lock = threading.Lock()
_custom_movies_lock = threading.Lock()
_hidden_movies_lock = threading.Lock()
_broken_links_lock = threading.Lock()
BROKEN_LINKS_FILE = "broken_links.json"
_collection_orders_lock = threading.Lock()
COLLECTION_ORDERS_FILE = "collection_orders.json"

def read_csv() -> List[dict]:
    with _csv_lock:
        if not os.path.exists(CSV_FILE):
            return []
        with open(CSV_FILE, mode="r", encoding="utf-8") as file:
            return list(csv.DictReader(file))


def write_csv(data: List[dict]):
    tmp_path = f"{CSV_FILE}.tmp"
    with _csv_lock:
        with open(tmp_path, mode="w", newline="", encoding="utf-8") as file:
            writer = csv.DictWriter(file, fieldnames=CSV_FIELDNAMES, quoting=csv.QUOTE_ALL)
            writer.writeheader()
            writer.writerows(data)
        os.replace(tmp_path, CSV_FILE)


def load_custom_movies() -> dict:
    """Loads local metadata for non-TMDB movies from custom_movies.json."""
    if not os.path.exists(CUSTOM_MOVIES_FILE):
        return {}
    try:
        with open(CUSTOM_MOVIES_FILE, mode="r", encoding="utf-8") as f:
            data = json.load(f)
            return data if isinstance(data, dict) else {}
    except Exception as e:
        print(f"Warning: Could not read {CUSTOM_MOVIES_FILE}: {e}")
        return {}


def save_custom_movie(movie_id: str, metadata: dict):
    """Thread-safely saves or updates a custom movie entry in custom_movies.json."""
    key = str(movie_id).strip()
    if not key:
        raise ValueError("movie_id is required")

    with _custom_movies_lock:
        custom_data = load_custom_movies()
        custom_data[key] = metadata
        _write_json_atomic(CUSTOM_MOVIES_FILE, custom_data, indent=2)


def load_hidden_movies_config() -> dict:
    """Loads hidden_movies and allowed_ips lists from hidden_movies.json."""
    default_cfg = {"hidden_movies": [], "allowed_ips": []}
    if not os.path.exists(HIDDEN_MOVIES_FILE):
        return default_cfg
    try:
        with open(HIDDEN_MOVIES_FILE, mode="r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            return default_cfg

        raw_hidden = data.get("hidden_movies", [])
        raw_allowed = data.get("allowed_ips", [])

        hidden_movies = (
            [str(m).strip() for m in raw_hidden if str(m).strip()]
            if isinstance(raw_hidden, list)
            else []
        )
        allowed_ips = (
            [str(ip).strip() for ip in raw_allowed if str(ip).strip()]
            if isinstance(raw_allowed, list)
            else []
        )
        return {"hidden_movies": hidden_movies, "allowed_ips": allowed_ips}
    except Exception as e:
        print(f"Warning: Could not read {HIDDEN_MOVIES_FILE}: {e}")
        return default_cfg


def get_client_ip(request: Request) -> str:
    """Returns the connecting client's IP address (normalizing IPv4-mapped IPv6)."""
    host = request.client.host if request.client else ""
    if host.startswith("::ffff:"):
        return host[7:]
    return host


def get_hidden_ids_for_request(request: Request) -> set[str]:
    """
    Returns hidden movie IDs for the requesting IP.
    ADMIN_IPS and IPs listed in allowed_ips bypass the hidden list,
    unless an admin explicitly enables Guest Preview mode.
    """
    if is_guest_preview_request(request):
        return set(load_hidden_movies_config()["hidden_movies"])
    if is_admin_request(request):
        return set()

    config = load_hidden_movies_config()
    client_ip = get_client_ip(request)
    if client_ip in set(config["allowed_ips"]):
        return set()

    return set(config["hidden_movies"])


def toggle_hidden_movie(movie_id: str) -> bool:
    """
    Adds or removes a movie_id from hidden_movies.json atomically.
    Returns True if the movie is now hidden, False if visible to the public.
    """
    key = str(movie_id).strip()
    with _hidden_movies_lock:
        config = load_hidden_movies_config()
        hidden_list = config["hidden_movies"]

        if key in hidden_list:
            config["hidden_movies"] = [m for m in hidden_list if m != key]
            is_now_hidden = False
        else:
            hidden_list.append(key)
            config["hidden_movies"] = hidden_list
            is_now_hidden = True

        _write_json_atomic(HIDDEN_MOVIES_FILE, config, indent=2)
        return is_now_hidden


def remove_from_hidden_movies(movie_id: str):
    """Removes a deleted movie_id from hidden_movies.json if present."""
    key = str(movie_id).strip()
    if not key or not os.path.exists(HIDDEN_MOVIES_FILE):
        return

    with _hidden_movies_lock:
        config = load_hidden_movies_config()
        if key in config["hidden_movies"]:
            config["hidden_movies"] = [m for m in config["hidden_movies"] if m != key]
            try:
                _write_json_atomic(HIDDEN_MOVIES_FILE, config, indent=2)
            except Exception as e:
                print(f"Warning: Could not update {HIDDEN_MOVIES_FILE} on delete: {e}")


ALL_PERMISSION_ACTIONS = (
    "delete",
    "add_movie",
    "add_link",
    "edit_rating",
    "edit_collection",
    "download_collection",
)


def is_real_admin_request(request: Request) -> bool:
    """Returns True if the connecting client's IP is listed in ADMIN_IPS (ignores guest preview)."""
    return get_client_ip(request) in ADMIN_IPS


def is_guest_preview_request(request: Request) -> bool:
    """Returns True when an admin IP explicitly enables Guest Preview via header."""
    return (
        is_real_admin_request(request)
        and request.headers.get("x-preview-guest", "").strip() == "1"
    )


def is_admin_request(request: Request) -> bool:
    """Returns True if the connecting client is an active admin (not previewing as guest)."""
    return is_real_admin_request(request) and not is_guest_preview_request(request)


def load_public_permissions() -> dict[str, bool]:
    """Loads public action permissions from permissions.json (defaults all to True if missing)."""
    defaults = {action: True for action in ALL_PERMISSION_ACTIONS}
    if not os.path.exists(PERMISSIONS_FILE):
        return defaults

    try:
        with open(PERMISSIONS_FILE, mode="r", encoding="utf-8") as f:
            raw = json.load(f)
        public_map = raw.get("public_permissions", raw) if isinstance(raw, dict) else {}
        if not isinstance(public_map, dict):
            return defaults

        return {
            action: bool(public_map.get(action, True))
            for action in ALL_PERMISSION_ACTIONS
        }
    except Exception as e:
        print(f"Warning: Could not read {PERMISSIONS_FILE}: {e}")
        return defaults


def get_permissions_for_request(request: Request) -> dict[str, bool]:
    """Admins get all permissions; non-admin IPs follow permissions.json."""
    if is_admin_request(request):
        return {action: True for action in ALL_PERMISSION_ACTIONS}
    return load_public_permissions()


def require_permission(request: Request, action: str):
    """Raises 403 Forbidden if the requesting IP is not allowed to perform the action."""
    perms = get_permissions_for_request(request)
    if not perms.get(action, True):
        raise HTTPException(
            status_code=403,
            detail=f"Permission denied: '{action}' is restricted for your IP.",
        )


def attach_is_new_flags(movies: List[dict]) -> List[dict]:
    """
    Tracks when each movie_id was first seen using known_movies.json
    and sets is_new = True if first seen within NEW_BADGE_DAYS.
    """
    now_local = datetime.now(LOCAL_TZ)
    is_first_init = not os.path.exists(KNOWN_MOVIES_FILE)

    known_map = {}
    if not is_first_init:
        try:
            with open(KNOWN_MOVIES_FILE, mode="r", encoding="utf-8") as f:
                known_map = json.load(f)
        except Exception:
            known_map = {}
            is_first_init = True

    updated = False
    for movie in movies:
        m_id = str(movie.get("movie_id", "")).strip()
        if not m_id:
            movie["is_new"] = False
            continue

        if m_id not in known_map:
            if is_first_init:
                # Baseline existing movies on first run so the whole library isn't marked NEW
                known_map[m_id] = "2000-01-01T00:00:00+00:00"
            else:
                known_map[m_id] = now_local.isoformat()
            updated = True

        try:
            added_dt = datetime.fromisoformat(known_map[m_id])
            movie["is_new"] = (now_local - added_dt) <= timedelta(days=NEW_BADGE_DAYS)
        except Exception:
            movie["is_new"] = False

    if updated or is_first_init:
        try:
            with open(KNOWN_MOVIES_FILE, mode="w", encoding="utf-8") as f:
                json.dump(known_map, f, indent=2)
        except Exception as e:
            print(f"Warning: Could not save {KNOWN_MOVIES_FILE}: {e}")

    return movies


def remove_from_known_movies(movie_id: str):
    """Removes a deleted movie_id from known_movies.json if present."""
    if not os.path.exists(KNOWN_MOVIES_FILE):
        return
    try:
        with open(KNOWN_MOVIES_FILE, mode="r", encoding="utf-8") as f:
            known_map = json.load(f)
        if movie_id in known_map:
            del known_map[movie_id]
            with open(KNOWN_MOVIES_FILE, mode="w", encoding="utf-8") as f:
                json.dump(known_map, f, indent=2)
    except Exception as e:
        print(f"Warning: Could not update {KNOWN_MOVIES_FILE} on delete: {e}")


def _write_json_atomic(filepath: str, data: dict, indent: Optional[int] = None):
    """Writes JSON to a temp file first, then atomically swaps it into place."""
    tmp_path = f"{filepath}.tmp"
    with open(tmp_path, mode="w", encoding="utf-8") as f:
        json.dump(data, f, indent=indent, ensure_ascii=False)
    os.replace(tmp_path, filepath)


def load_tmdb_cache() -> dict:
    """Loads cached TMDB movie metadata from tmdb_cache.json."""
    if not os.path.exists(TMDB_CACHE_FILE):
        return {}
    try:
        with open(TMDB_CACHE_FILE, mode="r", encoding="utf-8") as f:
            data = json.load(f)
            return data if isinstance(data, dict) else {}
    except Exception as e:
        print(f"Warning: Could not read {TMDB_CACHE_FILE}: {e}")
        return {}


def merge_tmdb_cache(entries: dict) -> int:
    """Thread-safely merges newly fetched TMDB movie entries into tmdb_cache.json."""
    if not isinstance(entries, dict) or not entries:
        return 0

    with _tmdb_cache_lock:
        cache = load_tmdb_cache()
        saved_count = 0

        for movie_id, metadata in entries.items():
            key = str(movie_id).strip()
            if key and isinstance(metadata, dict):
                cache[key] = metadata
                saved_count += 1

        if saved_count > 0:
            try:
                _write_json_atomic(TMDB_CACHE_FILE, cache)
            except Exception as e:
                print(f"Warning: Could not save {TMDB_CACHE_FILE}: {e}")
                raise

        return saved_count


def remove_from_tmdb_cache(movie_id: str):
    """Removes a deleted movie_id from tmdb_cache.json if present."""
    key = str(movie_id).strip()
    if not key or not os.path.exists(TMDB_CACHE_FILE):
        return

    with _tmdb_cache_lock:
        cache = load_tmdb_cache()
        if key in cache:
            del cache[key]
            try:
                _write_json_atomic(TMDB_CACHE_FILE, cache)
            except Exception as e:
                print(f"Warning: Could not update {TMDB_CACHE_FILE} on delete: {e}")


DEFAULT_THEME_FILE = Path("default_theme.json")
_THEME_ID_RE = re.compile(r"^[a-z0-9-]{1,32}$")
_CSS_VAR_NAME_RE = re.compile(r"^--[a-z0-9-]{1,40}$")
_CSS_COLOR_VAL_RE = re.compile(r"^[#a-zA-Z0-9(),.\s%-]{1,64}$")
_CUSTOM_PALETTE_ROLES = ("bg", "surface", "accent", "highlight", "text")


def _sanitize_default_theme_payload(raw: dict) -> dict:
    theme_id = str((raw or {}).get("theme_id") or "normal").strip().lower()
    if not _THEME_ID_RE.fullmatch(theme_id):
        theme_id = "normal"

    result = {
        "theme_id": theme_id,
        "custom_palette": None,
        "custom_vars": None,
    }

    if theme_id != "custom":
        return result

    raw_palette = raw.get("custom_palette")
    if isinstance(raw_palette, dict):
        clean_palette = {}
        for role in _CUSTOM_PALETTE_ROLES:
            entry = raw_palette.get(role)
            if not isinstance(entry, dict):
                continue
            try:
                clean_palette[role] = {
                    "r": max(0, min(255, int(round(float(entry.get("r", 0)))))),
                    "g": max(0, min(255, int(round(float(entry.get("g", 0)))))),
                    "b": max(0, min(255, int(round(float(entry.get("b", 0)))))),
                    "a": round(max(0.0, min(1.0, float(entry.get("a", 1.0)))), 3),
                }
            except (TypeError, ValueError):
                continue
        if len(clean_palette) == len(_CUSTOM_PALETTE_ROLES):
            result["custom_palette"] = clean_palette

    raw_vars = raw.get("custom_vars")
    if isinstance(raw_vars, dict):
        clean_vars = {}
        for key, val in raw_vars.items():
            k = str(key).strip()
            v = str(val).strip()
            if _CSS_VAR_NAME_RE.fullmatch(k) and _CSS_COLOR_VAL_RE.fullmatch(v):
                clean_vars[k] = v
        if clean_vars:
            result["custom_vars"] = clean_vars

    if not result["custom_palette"] or not result["custom_vars"]:
        result["theme_id"] = "normal"
        result["custom_palette"] = None
        result["custom_vars"] = None

    return result


def load_default_theme_config() -> dict:
    """Reads default_theme.json from disk, returning the Normal theme if missing or invalid."""
    if not DEFAULT_THEME_FILE.is_file():
        return {"theme_id": "normal", "custom_palette": None, "custom_vars": None}
    try:
        data = json.loads(DEFAULT_THEME_FILE.read_text(encoding="utf-8"))
        return _sanitize_default_theme_payload(data)
    except Exception:
        return {"theme_id": "normal", "custom_palette": None, "custom_vars": None}


def save_default_theme_config(payload: dict) -> dict:
    """Sanitizes and atomically persists the server-wide default theme to default_theme.json."""
    clean = _sanitize_default_theme_payload(payload)
    tmp_path = DEFAULT_THEME_FILE.with_suffix(".json.tmp")
    tmp_path.write_text(json.dumps(clean, indent=2), encoding="utf-8")
    os.replace(tmp_path, DEFAULT_THEME_FILE)
    return clean


def load_broken_links() -> dict[str, list[str]]:
    """Loads { movie_id: [flagged_link, ...] } from broken_links.json."""
    if not os.path.exists(BROKEN_LINKS_FILE):
        return {}
    try:
        with open(BROKEN_LINKS_FILE, mode="r", encoding="utf-8") as f:
            raw = json.load(f)
        if not isinstance(raw, dict):
            return {}

        cleaned: dict[str, list[str]] = {}
        for movie_id, links in raw.items():
            key = str(movie_id).strip()
            if not key or not isinstance(links, list):
                continue
            unique_links: list[str] = []
            for entry in links:
                val = str(entry).strip()
                if val and val not in unique_links:
                    unique_links.append(val)
            if unique_links:
                cleaned[key] = unique_links
        return cleaned
    except Exception as e:
        print(f"Warning: Could not read {BROKEN_LINKS_FILE}: {e}")
        return {}


def flag_broken_link(movie_id: str, link: str) -> list[str]:
    """Adds a flagged link under movie_id in broken_links.json atomically."""
    key = str(movie_id).strip()
    clean_link = str(link).strip()
    if not key or not clean_link:
        raise ValueError("movie_id and link are required")

    with _broken_links_lock:
        data = load_broken_links()
        movie_links = data.get(key, [])
        if clean_link not in movie_links:
            movie_links.append(clean_link)
            data[key] = movie_links
            _write_json_atomic(BROKEN_LINKS_FILE, data, indent=2)
        return list(movie_links)


def resolve_broken_link(movie_id: str, link: str) -> list[str]:
    """Removes a flagged link from broken_links.json and prunes empty movie entries."""
    key = str(movie_id).strip()
    clean_link = str(link).strip()
    if not key or not clean_link:
        return []

    with _broken_links_lock:
        data = load_broken_links()
        existing = data.get(key, [])
        if not existing:
            return []

        remaining = [l for l in existing if l != clean_link]
        if len(remaining) != len(existing):
            if remaining:
                data[key] = remaining
            else:
                data.pop(key, None)
            _write_json_atomic(BROKEN_LINKS_FILE, data, indent=2)
        return remaining


def remove_movie_broken_links(movie_id: str):
    """Removes all broken link entries for a deleted movie."""
    key = str(movie_id).strip()
    if not key or not os.path.exists(BROKEN_LINKS_FILE):
        return

    with _broken_links_lock:
        data = load_broken_links()
        if key in data:
            del data[key]
            try:
                _write_json_atomic(BROKEN_LINKS_FILE, data, indent=2)
            except Exception as e:
                print(f"Warning: Could not update {BROKEN_LINKS_FILE} on delete: {e}")


def load_collection_orders() -> dict[str, list[str]]:
    """Loads { collection_name_lower: [movie_id, ...] } from collection_orders.json."""
    if not os.path.exists(COLLECTION_ORDERS_FILE):
        return {}
    try:
        with open(COLLECTION_ORDERS_FILE, mode="r", encoding="utf-8") as f:
            raw = json.load(f)
        if not isinstance(raw, dict):
            return {}

        cleaned: dict[str, list[str]] = {}
        for col_name, ids in raw.items():
            key = str(col_name).strip().lower()
            if not key or not isinstance(ids, list):
                continue
            unique_ids: list[str] = []
            for m_id in ids:
                val = str(m_id).strip()
                if val and val not in unique_ids:
                    unique_ids.append(val)
            if unique_ids:
                cleaned[key] = unique_ids
        return cleaned
    except Exception as e:
        print(f"Warning: Could not read {COLLECTION_ORDERS_FILE}: {e}")
        return {}


def save_collection_order(collection_name: str, movie_ids: list[str]) -> list[str]:
    """Saves a custom movie_id order for a collection (clears it if movie_ids is empty)."""
    key = str(collection_name or "").strip().lower()
    if not key:
        raise ValueError("Collection name is required")

    unique_ids: list[str] = []
    for m_id in movie_ids or []:
        val = str(m_id).strip()
        if val and val not in unique_ids:
            unique_ids.append(val)

    with _collection_orders_lock:
        data = load_collection_orders()
        if unique_ids:
            data[key] = unique_ids
        else:
            data.pop(key, None)
        _write_json_atomic(COLLECTION_ORDERS_FILE, data, indent=2)
        return unique_ids


def remove_movie_from_collection_orders(movie_id: str):
    """Removes a deleted movie_id from any saved custom collection orders."""
    target = str(movie_id).strip()
    if not target or not os.path.exists(COLLECTION_ORDERS_FILE):
        return

    with _collection_orders_lock:
        data = load_collection_orders()
        changed = False
        updated: dict[str, list[str]] = {}

        for key, ids in data.items():
            remaining = [m for m in ids if m != target]
            if len(remaining) != len(ids):
                changed = True
            if remaining:
                updated[key] = remaining

        if changed:
            try:
                _write_json_atomic(COLLECTION_ORDERS_FILE, updated, indent=2)
            except Exception as e:
                print(f"Warning: Could not update {COLLECTION_ORDERS_FILE} on delete: {e}")