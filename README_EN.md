<div align="center">

<img src="程序文件（勿动）/web_ui/icon.svg" width="84" height="84" alt="LiquidMusic Logo" />

# LiquidMusic

**A lightweight, refined, local-first lossless music player across desktop, tablet, and mobile.**

[![Version](https://img.shields.io/badge/release-v3.0.1-111827?style=flat-square)](docs/RELEASE_NOTES_v3.0.1.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-2563eb?style=flat-square)](LICENSE)
[![Python](https://img.shields.io/badge/python-3.10%2B-0f766e?style=flat-square)](#run-from-source)
[![Zero Framework](https://img.shields.io/badge/frontend-Vanilla%20HTML%2FCSS%2FJS-4f46e5?style=flat-square)](#architecture)

[简体中文](README.md) · [English](README_EN.md) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

</div>

---

**LiquidMusic** is an open-source, local-first lossless audio player built with Python standard library + SQLite on the backend and pure vanilla HTML/CSS/JavaScript (PWA) on the frontend. No heavy desktop runtimes, no cloud lock-in, no complex setup — double-click to start on Windows and browse your music collection as a 3D transparent CD shelf across your computer, tablet, and phone.

<div align="center">
  <img src="docs/screenshots/01_crystal_shelf_light.png" alt="LiquidMusic Crystal CD Shelf" width="100%" />
  <p><sub>Transparent Crystal CD Jewel-Case Shelf (Light Theme · Real App Screenshot)</sub></p>
</div>

---

## Key Features

- **Transparent Physical CD Shelf**: Angled 3D jewel-case browsing with wheel, drag, touch swipe, and long-press preview; Crystal Light & Obsidian Dark themes powered by circular-reveal View Transitions.
- **Immersive Vinyl & Large Sleeve Player**: Smoothly expands from the floating dock, pairing a large album sleeve with a physics-accelerated spinning vinyl record and 60fps synced lyrics (LRC offset tuning, manual editor, square-cover toggle, and tablet StandBy clock).
- **Local Lossless Library**: Supports `FLAC`, `WAV`, `ALAC`, `M4A`, `MP3`, `OGG`, `OPUS`, and `APE` across local folders and removable USB drives, with native lossless streaming (automatic lossless ALAC remux for iOS Safari) and batch format export.
- **Batch Management & Safe Recycle-Bin Deletion**: Multi-select across all 9 views (`long-press` / `Ctrl` / `Shift` / `Ctrl+A`) with 13 batch actions. Deleting songs moves underlying local files to the OS Recycle Bin by default, smoothly advances playback when deleting the active track, protects shared folder covers and sibling audio files, and refuses silent permanent deletion on non-recyclable drives without explicit confirmation. "Remove from library only (keep local file)" remains available as a secondary action with one-click restore.
- **Strict QR / LAN / Cross-Network Permission Isolation**: Built-in LAN QR sharing and optional encrypted HTTPS tunnel sharing use trusted backend loopback checks + expiring, rotatable, revocable `HttpOnly` sessions. **Guests are strictly read-only** (browse, search, play, lyrics, personal queue, optional download toggle) and cannot delete files, modify playlists/favorites/tags, scan drives, or alter host settings (`403 PERMISSION_DENIED`).
- **Runtime i18n, Custom Typography & 10,000+ Track Performance**: Switch between **English, 简体中文, 日本語, 繁體中文** at runtime without interrupting playback; customizable UI and lyrics font stacks using local system fonts (zero external font CDNs); zero-dependency virtual scrolling renders 10,000 tracks in under 30ms.
- **Zero-Friction Windows Startup**: Double-click `双击启动音乐.bat` to launch directly into a clean standalone app window.

---

## Real Screenshots

> Captured directly from LiquidMusic v3.0.0 using privacy-free synthetic demo tracks.

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/02_crystal_shelf_dark.png" alt="Obsidian Dark CD Shelf" />
      <p align="center"><sub>Obsidian Dark Crystal CD Shelf</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/03_immersive_vinyl_lyrics.png" alt="Immersive Vinyl Player" />
      <p align="center"><sub>Vinyl &amp; Large Cover Immersive Player</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/06_qr_share_isolation.png" alt="QR Sharing and Permission Isolation" />
      <p align="center"><sub>Revocable QR Sharing &amp; Guest Permission Isolation</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/08_english_interface.png" alt="English UI" />
      <p align="center"><sub>Runtime Multi-Language UI (English / 中文 / 日本語)</sub></p>
    </td>
  </tr>
  <tr>
    <td width="64%">
      <img src="docs/screenshots/09_tablet_landscape.png" alt="Tablet Landscape" />
      <p align="center"><sub>Tablet Landscape Layout (Flicker-Free Touch Rendering)</sub></p>
    </td>
    <td width="36%">
      <img src="docs/screenshots/10_mobile_portrait.png" alt="Mobile Portrait" />
      <p align="center"><sub>Mobile Portrait Shelf &amp; Mini Player</sub></p>
    </td>
  </tr>
</table>

---

## Quick Start

### Option 1: Windows Portable Package

1. Download `LiquidMusic-v3.0.1-win.zip` from [GitHub Releases](../../releases) and extract it to any folder.
2. Drop your audio files into `我的音乐库/` (or link existing music folders inside the app).
3. Double-click **`双击启动音乐.bat`**. On first run it automatically initializes a local Python `.venv` and opens LiquidMusic in a dedicated window.

### Option 2: Run from Source (Windows / macOS / Linux)

Requires **Python 3.10+** (and optionally **FFmpeg** for lossless transcoding / tag write-back).

```bash
git clone https://github.com/hwb1470733831-ui/LiquidMusic.git
cd LiquidMusic

python -m venv "程序文件（勿动）/.venv"
"程序文件（勿动）/.venv/Scripts/python" -m pip install -r "程序文件（勿动）/requirements.txt"
"程序文件（勿动）/.venv/Scripts/python" "程序文件（勿动）/app.py"
```

Environment variables:
- `LIQUIDMUSIC_DATA`: Custom library & hidden cache directory.
- `LIQUIDMUSIC_PORT`: Custom HTTP port (default `8765`).

---

## Security & Sharing Notice

> **Please Share Carefully**: By default, devices that authenticate with your QR code / share token receive full library collaboration features (including search, favorites, playlists, lyrics editing, and recycle-bin deletion) so you and trusted family/friends can use LiquidMusic seamlessly on phones and tablets. **Never post your share link or QR code publicly.** If sharing with untrusted guests, enable **"Read-Only Protection Mode"** in the Share modal or revoke/rotate your token at any time.

- **Token-Gated Access**: Unauthenticated external requests are blocked (`403`). Share links support expiration (`1h` / `24h` / `7d` / persistent), one-click token rotation, and instant revocation.
- **Optional Read-Only Mode**: Enabling Read-Only Protection restricts guests to browse/search/play/lyrics/local queue and blocks all write/delete/host-settings APIs (`403 PERMISSION_DENIED`).
- **No Credential Scraping**: Browser cookie extraction is disabled by default (`BROWSERS_FOR_COOKIES = []`) and TLS verification is enforced (`ALLOW_INSECURE_TLS = False`).
- **Sanitized Config Export**: Exporting user preferences strips share tokens, secrets, and local host paths.

---

## Architecture & Testing

- **Backend (`程序文件（勿动）/core/`)**: Modular Python standard library server (`storage.py`, `devices.py`, `share_auth.py`, `library_ops.py`, `media.py`, `extractor.py`, `paths.py`, `server.py`).
- **Frontend (`程序文件（勿动）/web_ui/`)**: Zero-framework modular Vanilla JS + CSS design tokens (`tokens.css`, `app.css`, `modules.css`, `app.js`, `selection.js`, `share.js`, `motion.js`, `settings.js`, `i18n.js`, `locales/`).
- **Automated Tests** (isolated temporary directory, never touches real user files):

```bash
python -m unittest discover -s "程序文件（勿动）/tests" -p "test_*.py" -v
```

---

## Uninstall

LiquidMusic writes nothing to the Windows Registry and installs no background system daemon. Stop the background server from the Share modal (or close the app), back up your music inside `我的音乐库/`, and delete the folder.

---

## License

Released under the [MIT License](LICENSE). Intended strictly for personal legal local audio library management and playback.
