# Cinema

**Cinema** is a lightweight, self-hosted movie database and local video streaming portal built with Python (FastAPI) and vanilla HTML, CSS, and JavaScript. It pairs a portable CSV catalog (`movie_database.csv`) with server-side TMDB metadata caching, local video playback with subtitle support, customizable themes, and IP-based Admin/Guest access control. It is a port of [Movie Database](https://github.com/roboritto/MovieDatabase).



## Prerequisites

Before setting up the server, make sure you have:

1. **Python 3.10+** — [Download Python](https://www.python.org/downloads/) *(check **"Add Python to PATH"** during Windows installation)*.
2. **Git** — [Download Git](https://git-scm.com/downloads) *(recommended so you can pull future updates easily)*.
3. **TMDB API Key (Free)** — Create an account at [themoviedb.org](https://www.themoviedb.org/) and generate an API key under **Settings → API**.
4. **FFmpeg & FFprobe** *(recommended)* — Required for MKV-to-MP4 faststart caching, embedded subtitle extraction, and mobile subtitle burn-in. Make sure `ffmpeg` and `ffprobe` are available on your system `PATH`.
5. **Tailscale** *(optional)* — Recommended if you want to access your server securely from other devices outside your home network.



## Server Setup

### 1. Clone the Repository
```bash
git clone <YOUR_GITHUB_REPO_URL>
cd <YOUR_REPO_FOLDER>
```

### 2. Install Python Dependencies

```bash
pip install -r requirements.txt
```

### 3. Configure Environment Variables (`.env`)
**Copy** `.env.example` to `.env` *(do not rename or delete `.env.example` if you cloned with Git, so `git pull` continues to work cleanly)*:

Open `.env` and fill in your own values:
* `SERVER_API_TOKEN` — The password/token required to unlock the web app.
* `TMDB_API_KEY` — Your TMDB API key.
* `LOCAL_MOVIES_DIR` — Full path to the folder containing your local movie files.
* `ADMIN_IPS` — Comma-separated list of IP addresses (e.g., `127.0.0.1` and your Tailscale/LAN IP) that should receive Admin privileges.

### 4. Configure Optional Access & Permissions Files
* **Hidden Movies (`hidden_movies.json`):** Copy `hidden_movies.example.json` to `hidden_movies.json` if you want to hide specific movie IDs from guests or whitelist specific non-admin IPs (`allowed_ips`).

* **Guest Permissions (`permissions.json`):** Edit `permissions.json` to enable or disable actions (`delete`, `add_movie`, `add_link`, `edit_rating`, `edit_collection`, `download_collection`) for non-admin visitors.

* If you cloned via Git, leave `.env.example`, `hidden_movies.example.json`, `demo_movies.json`, and `.github/` untouched so future updates pull without merge conflicts. You can delete them if you downloaded the repository as a ZIP file.

### 5. Start the Server
Run Uvicorn from the project root folder:
```bash
uvicorn main:app --host 0.0.0.0 --port 8000
```

Open your browser and go to:
* **On the host machine:** `http://127.0.0.1:8000`
* **From another device on your LAN / Tailscale:** `http://<SERVER_IP>:8000`

Enter your `SERVER_API_TOKEN` on the login screen to unlock the database.


## Updating the Server

Whenever new updates are pushed to GitHub, run the following inside your project folder and restart Uvicorn:
```bash
git pull
pip install -r requirements.txt
```
Your local `.env`, `hidden_movies.json`, `movie_database.csv`, `default_theme.json`, `broken_links.json`, and `.stream_cache/` files are ignored by Git and will not be overwritten.