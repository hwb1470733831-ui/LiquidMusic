<div align="center">

<img src="程序文件（勿动）/web_ui/icon.svg" width="84" height="84" alt="LiquidMusic Logo" />

# LiquidMusic

**A lightweight, refined, local-first lossless music player across desktop, tablet, and mobile.**

[![Version](https://img.shields.io/badge/release-v3.1.1-111827?style=flat-square)](CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-2563eb?style=flat-square)](LICENSE)
[![Windows Installer](https://img.shields.io/badge/Windows-Setup.exe%20%7C%20Portable.zip-0f766e?style=flat-square)](#download--install-recommended-for-users)
[![macOS Native App](https://img.shields.io/badge/macOS-Apple%20Silicon%20%7C%20Intel%20.dmg-1d4ed8?style=flat-square)](docs/MACOS_GUIDE.md)
[![Zero Framework](https://img.shields.io/badge/frontend-Vanilla%20HTML%2FCSS%2FJS-4f46e5?style=flat-square)](#architecture--testing)

[简体中文](README.md) · [English](README_EN.md) · [macOS Guide](docs/MACOS_GUIDE.md) · [User Guide (ZH)](使用说明.html) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

</div>

---

**LiquidMusic** is a local-first lossless music player across desktop, tablet, and mobile. No subscriptions, no cloud lock-in, and zero command-line setup for Windows users — run the one-click installer or portable package, browse your collection on a 3D transparent crystal CD shelf, enjoy real-time audio-reactive vinyl visuals and multi-version lyrics, control playback with a zero-key voice assistant (long-press Space), and share wirelessly via revocable QR codes.

## Download & Install (Recommended for Users)

- **macOS Native App — Apple Silicon (`LiquidMusic-macOS-arm64.dmg`) & Intel (`LiquidMusic-macOS-x86_64.dmg`)**: Drag `LiquidMusic.app` into `Applications`. Features a lightweight native Cocoa + WKWebView window with a transparent fused titlebar, bundled static FFmpeg/FFprobe, native macOS Trash & Finder integration, and safe library storage in `~/Music/LiquidMusic/我的音乐库`. See [macOS Guide](docs/MACOS_GUIDE.md) for first-launch Gatekeeper tips and local DMG build steps.
- **Windows Installer (`LiquidMusic-Setup.exe`)**: One-click graphical wizard bundling Python runtime & FFmpeg with zero console windows and Start Menu / Desktop shortcuts. Uninstalling preserves your personal music library by default.
- **Windows Portable (`LiquidMusic-Portable.zip`)**: Extract anywhere and double-click `LiquidMusic.exe`. Your music lives cleanly in `我的音乐库/` alongside the app.

<div align="center">
  <img src="docs/screenshots/01_crystal_shelf_light.png" alt="LiquidMusic Crystal CD Shelf" width="100%" />
  <p><sub>Transparent Crystal CD Jewel-Case Shelf (Light Theme · Real App Screenshot)</sub></p>
</div>

---

## Key Features (v3.1.1)

- **Native macOS Desktop Edition (Apple Silicon & Intel)**: Dedicated Cocoa + WKWebView shell with transparent full-size content titlebar, native macOS menu bar (`⌘K` search, `⌘V` screenshot OCR paste, `⌘,` settings, `⌘Q` clean shutdown), native Foundation Trash integration, Finder folder picker, bundled static FFmpeg, and automated GitHub Actions `.dmg` / `.zip` builds for both `arm64` and `x86_64`.

- **Crystal Turntable Prelude & 4-Stage Spatial Continuity**: Open into a minimalist transparent acrylic-lid vinyl turntable with real-time liquid glass ribbons and a mechanical tonearm synced to playback; click to smoothly unfold the symmetric **4+1+4 Mirrored CoverFlow Crystal Gallery**, browse per-artist Album Tracklists, and eject a spinning iridescent vinyl disc into a distraction-free, wave-free **Liquid Immersion** lyrics space.
- **Obsidian Dark & Pearl Light Optical Themes**: Deep obsidian midnight palette paired with translucent Pearl glacier-mist light surfaces across every space including immersive playback.
- **Verified Native Hi-Res Detection & Quality Picker Popover**: Tracks native stream codecs during extraction so genuine 24-bit/48kHz Hi-Res FLAC files automatically join the Hi-Res Lossless collection without mislabeling lossy repacks; dock quality pill displays refined English labels (`Hi-Res` / `Lossless` / `HQ 320k` / `192k`) with an interactive popover showing verified bit depth, sample rate, and bitrate before switching.
- **Multi-Version Lyrics & Real Audio Waveform Preview**: Ranked LRCLIB matching with plain-text fallback, manual candidate picker modal, accurate offset/rate calibration, smooth centered vinyl layout when no lyrics exist, and real audio waveform hover/scrub preview.
- **Lightweight Zero-Key Voice Assistant & Pro Playback Suite**: Long-press `Space` for bilingual CN/EN voice controls, ReplayGain / FFmpeg `ebur128` lossless loudness normalization, enhanced gapless playback, A-B loop, custom sleep timer, safe Recycle Bin deletion, and revocable QR sharing.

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

### Option 1: Prebuilt Installers (macOS & Windows)

- **macOS**: Download `LiquidMusic-macOS-arm64.dmg` (M1–M4) or `LiquidMusic-macOS-x86_64.dmg` (Intel) from [GitHub Releases](../../releases), drag `LiquidMusic.app` into `Applications`, and launch.
- **Windows**: Download `LiquidMusic-Setup.exe` or `LiquidMusic-Portable.zip` from [GitHub Releases](../../releases) and launch `LiquidMusic.exe`.

### Option 2: Run from Source (macOS / Windows / Linux)

Requires **Python 3.10+** (and optionally **FFmpeg** for lossless transcoding / tag write-back).

- **macOS**: Double-click **`双击启动音乐_macOS.command`** or run `bash "程序文件（勿动）/start.sh"`.
- **Windows / Linux**:

```bash
git clone https://github.com/hwb1470733831-ui/LiquidMusic.git
cd LiquidMusic

python -m venv "程序文件（勿动）/.venv"
# Windows:
"程序文件（勿动）/.venv/Scripts/python" -m pip install -r "程序文件（勿动）/requirements.txt"
"程序文件（勿动）/.venv/Scripts/python" "程序文件（勿动）/app.py"
# macOS / Linux:
# "程序文件（勿动）/.venv/bin/python" -m pip install -r "程序文件（勿动）/requirements.txt"
# "程序文件（勿动）/.venv/bin/python" "程序文件（勿动）/app.py"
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
