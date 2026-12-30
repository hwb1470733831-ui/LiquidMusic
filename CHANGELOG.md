# Changelog

All notable changes to **LiquidMusic** are documented in this file.

## [v3.1.1] — 2026-12-31 (macOS Native Desktop Edition)

### macOS Native Desktop App (Apple Silicon & Intel)
- **Native Cocoa + WKWebView Shell (`core/macos_desktop.py`, `app.py`)**: Lightweight native macOS desktop window using system WebKit with zero Chromium bloat, full-size content transparent fused titlebar (`NSWindowStyleMaskFullSizeContentView`), native menu bar (Library / View / Edit), macOS keyboard shortcuts (`⌘K`, `⌘V`, `⌘,`, `⌘Q`), seamless single-process embedded lossless server lifecycle, and graceful browser fallback when running minimal source installs without `pywebview`.
- **Deep macOS System Integration (`core/paths.py`, `core/devices.py`, `core/library_ops.py`, `core/share_auth.py`, `core/extractor.py`, `core/server.py`)**:
  - Proper `.app` Bundle frozen layout isolating personal music safely in `~/Music/LiquidMusic/我的音乐库`, hiding internal `_web_cache` via native `UF_HIDDEN` (`os.chflags`), storing runtime tools in writable `~/Library/Application Support/LiquidMusic/bin`, and probing Homebrew/MacPorts binary paths (`/opt/homebrew/bin`, `/usr/local/bin`) when launched from Finder/Launchpad.
  - Native macOS Trash support via Foundation `NSFileManager.trashItemAtURL` (supports Finder "Put Back") while blocking silent permanent deletion on `/Volumes/` external drives.
  - Thread-safe native Finder folder picker (`osascript`), improved `/Volumes` root-volume filtering, `scutil --proxy` system proxy detection, `cloudflared-darwin-arm64/amd64.tgz` auto-extraction for cross-network QR sharing, frozen `-m yt_dlp` dispatch, and safe raw FLAC fallback on macOS WKWebView when FFmpeg is absent.
- **macOS UI & WebKit Polish (`web_ui/index.html`, `app.css`, `prelude.css`, `app.js`)**: Dedicated traffic-light titlebar safe insets for `platform-macos-native`, complete `-webkit-backdrop-filter` coverage, and `⌘V` shortcut hints on macOS.
- **Packaging, One-Click Launcher & CI/CD (`build_macos.py`, `installer/macos/`, `双击启动音乐_macOS.command`, `.github/workflows/build-macos.yml`, `.github/workflows/ci.yml`)**:
  - Lossless `.icns` generation directly from original `web_ui/icon.svg`, static macOS FFmpeg/FFprobe verification via `otool -L`, ad-hoc codesigning, frozen `.app` smoke tests, `.dmg` & `.zip` + `.sha256` packaging.
  - Expanded GitHub Actions CI to Ubuntu + Windows + `macos-15`, added dual-architecture macOS release workflow (`macos-15` arm64 & `macos-15-intel` x86_64), and added cross-platform unit test suite `tests/test_macos_platform.py`.

## [v3.1.0] — 2026-12-31

### Spatial Visual Experience & 4-Stage Continuity
- **Crystal Turntable Prelude (`web_ui/prelude.css`, `web_ui/prelude.js`)**: New minimalist crystal acrylic dust-cover turntable entry space featuring dual transparent hinges, 3D obsidian/pearl plinth, spinning vinyl platter with dynamic album center label (or official `liquid.webp` brand record on empty library), precision tonearm auto-tracking play/pause state, and audio-reactive liquid glass ribbons. Clicking the turntable triggers a smooth 3-step transition (tonearm lift -> turntable recede -> crystal gallery bloom) without interrupting playback.
- **Locked 4+1+4 Mirrored CoverFlow Crystal Gallery**: Upgraded to symmetric 4+1+4 horizontal horizon CoverFlow with real-time 3D perspective color reflections (`.j-reflection`), ice-blue stage spotlight pool (`.vfs-glow`), floating wing arrows, and preserved multi-track artist grouping into the Album Tracklist showcase.
- **Clean Lyric-First Liquid Immersion & Pearl Light Mode**: Removed distracting wave/particle overlays from the immersive lyrics view in favor of pure ambient breathing; upgraded the immersive sleeve to the matching 3D transparent `.crystal-case` ejecting a spinning iridescent vinyl disc; added a translucent Pearl light theme alongside Obsidian dark mode.
- **Minimal UI & Theme Refinements**: Restored full sidebar hide/expand on logo click, streamlined topbars, 6-item context menu, and 4-category settings center, and upgraded default dark + Glacier Mist / Pearl light themes.

### True Hi-Res Detection & Quality Picker Popover
- **Accurate Native Hi-Res FLAC Recognition (`core/extractor.py`, `core/server.py`)**: Records original stream codec (`OrigCodec`) during extraction so genuine 24-bit/48kHz native Hi-Res FLAC streams (such as Bilibili native Hi-Res direct-copy tracks) are truthfully verified and collected into the **Hi-Res Lossless** section, while lossy AAC/Opus repacks continue to be transparently labeled as streaming repacks.
- **English Quality Badge & Popover Selector**: Replaced blind one-click cycling on the dock quality pill with refined English badges (`Hi-Res` / `Lossless` / `HQ 320k` / `192k`) that open an upward liquid-glass popover showing verified source specs (codec, bit depth, sample rate, bitrate) before switching.

## [v3.0.2] — 2026-12-30

### Lyrics, Waveform & Audio Intelligence
- **Ranked Multi-Version Lyrics & Candidate Picker**: Replaced hard variant exclusion with multi-factor scored LRCLIB matching (`search_lrclib_candidates` / `fetch_lrclib_lyrics`), graceful plain-text fallback for variants without reliable sync, gentle timeline speed scaling (`rate`), network-error cache protection, manual search-and-pick candidate modal (`POST /api/lyrics/search` & `/apply`), fixed lyric offset direction (`cur = (currentTime - offset) / rate`), collapsed calibration tools drawer, and smooth centered vinyl layout for instrumental/lyric-less tracks.
- **Real Audio Waveform Hover Preview**: Added on-demand cached FFmpeg waveform extraction (`GET /api/waveform/<tid>`) powering a real-audio mini waveform canvas when hovering or scrubbing playback sliders.
- **Personalized Art Cover & Recognition Refinements**: Expanded procedural liquid glass covers to 16 palettes × 4 compositions with word-safe wrapping; deduplicated bilingual artist name stacking and ranked Smart Search results to demote noisy multi-hour compilations.

### Playback, Voice Assistant, Real-Time Visualizer & Tactile Motion
- **8 Pro Playback Refinements**: Upgraded loudness normalization to true lossless ReplayGain / FFmpeg `ebur128` LUFS linear gain (`GET /api/loudness/<tid>`, off by default, zero dynamic compression); fixed zero-volume crossfade lift & mid-playback disable volume restore; strengthened gapless preloading across sequential/loop/shuffle queues; removed 300-track session truncation and persisted repeat/shuffle modes; added custom-minute sleep timer and player `···` menu priority grouping.
- **Lightweight Zero-Key Voice Assistant (`voice_assistant.js`)**: Short-press `Space` for play/pause, long-press `Space` (~500ms) or mobile play button to summon blue-purple liquid waves with automatic audio ducking, bilingual CN/EN intent parsing, context follow-ups, text input fallback, and strict destructive-action safety guards.
- **Real-Time Audio Visualizer (`visualizer.js`)**: Shared Web Audio `AnalyserNode` driving liquid aurora, vinyl bass pulse, circular vinyl rim spectrum, restrained shimmer particles, and flowing progress shimmer with 4 modes (`quiet` / `soft` / `adaptive` / `immersive`), pause decay, background suspension, and automatic low-FPS downgrade.
- **Crystal Shelf Material & Signature Animations**: Dual-axis acrylic specular reflections, dynamic lift shadows, critically-damped physical scrolling, 3D showcase unfold, and batch-coalesced shelf-arrival flight animation for newly added tracks.

### Packaging & Documentation
- Added Windows standalone distribution build pipeline (`build_release.py` + Inno Setup `LiquidMusic.iss`) producing `release/LiquidMusic-Setup.exe` and `release/LiquidMusic-Portable.zip` with bundled Python & FFmpeg, zero console window, and safe uninstall preserving user music; added illustrated `使用说明.html`.

## [v3.0.1] — 2026-12-29

### Performance & UX Improvements
- **Zero-Reflow Desktop Sidebar & 3D Shelf Optimization**: Rebuilt desktop sidebar collapse/expand and floating dock/batch bar alignment using pure GPU `translate3d` transforms (constant sidebar width with zero text squeezing and constant shelf container width with zero 3D jewel-case recalculation). Removed expensive fullscreen `mask-image` on the 3D stage, tuned desktop `backdrop-filter` blur radius to `14px`, hid far off-screen cards with `display: none`, and upgraded shelf scrolling to framerate-independent exponential damping with DOM dirty checks.
- **Smart Search OCR & Extraction UX**:
  - Added a top-right `✕` clear button on the pasted-screenshot OCR card (`#smart-ocr-bar`) to dismiss screenshots and reset file input cleanly.
  - Replaced the single shared extraction timer with per-task polling so concurrent `+ 获取` requests never overwrite each other, with timeout and disconnect fallbacks.
  - Candidate buttons now reliably transition to green `✓ 获取完毕` (click again to play immediately) or red `获取失败 · 重试` with inline failure reasons instead of getting stuck in `获取中...`.
  - Newly fetched tracks automatically add to the active playlist (or auto-create/add to the `最近获取` playlist when triggered outside a playlist view).

### Sharing & Stability Fixes
- **Open Trusted Sharing + Optional Read-Only Protection**: Devices authenticated via QR code / share token now default to full collaboration features (search, favorites, playlists, lyrics editing, recycle-bin deletion; remote `/api/shutdown` remains host-only), paired with clear "share carefully" warnings and a one-click **"Read-Only Protection Mode"** toggle in the Share modal.
- **Automatic Stale Background Server Upgrade**: `app.py` now checks the running background server version on launch and gracefully shuts down older versions before starting the new server, preventing frontend/backend mismatch (`404 未知接口`) during upgrades.
- **Deletion & HTTP Polish**: Expanded safe exclusive-archive directory cleanup whitelist (including sibling cover images and OS thumbnail metadata), drained rejected POST request bodies before closing sockets on Windows, and added multi-resolution `web_ui/app.ico` for Windows desktop shortcuts.

## [v3.0.0] — 2026-12-28 (Open-Source Release)

### Highlights
- **Unified Safe Deletion Linked to Local Files**: Deleting tracks (single, multi-select, or select-all across all views) moves the underlying local audio file to the OS Recycle Bin by default, smoothly transitions playback when deleting the currently playing track, strictly protects shared covers/lyrics/sibling files, never silently downgrades to permanent deletion on non-recyclable removable/network drives, and keeps deleted songs from reappearing on rescan. "Remove from library only (keep local file)" remains available as a secondary action with restore support.
- **Strict QR / LAN / Cross-Network Permission Isolation**: Unified backend and frontend RBAC powered by `core/share_auth.py`. Only trusted loopback requests without proxy headers or share cookies receive `admin` privileges. LAN QR and cross-network tunnel guests authenticate via revocable, expiring share tokens + `HttpOnly` cookies and are strictly read-only (browse, search, play, lyrics, local queue, optional download toggle). All destructive, write, scan, folder, cache, and host-settings APIs return `403 PERMISSION_DENIED`.
- **Modular Backend & Frontend Architecture**: Split monolithic server/UI responsibilities into dedicated modules (`core/storage.py`, `core/devices.py`, `core/share_auth.py`, `core/media.py`, `core/library_ops.py`, `web_ui/share.js`) while preserving zero-framework lightweight startup and double-click Windows launch.
- **Open-Source Privacy & Security Hardening**: Disabled automatic browser cookie extraction, enforced TLS verification by default, audited repository for personal paths/credentials, added `unittest` suite, GitHub Actions CI, and English/Chinese documentation.

## [v2.8.0] — 2026-12-28
- **Crystal CD Jewel-Case Shelf (Design A)** & **Vinyl + Large Cover Immersive Player (Design B)**: Refined transparent physical CD cases with angled 3D browsing, combined vinyl & sleeve immersive playback, and local fallback sleeve artwork (`web_ui/sleeves.webp`) without modifying user audio files.

## [v2.7.0] — 2026-12-28
- **Settings Center & Runtime i18n**: Added fixed sidebar Settings entry with 8 categories (Appearance & Motion, Language, Typography, Playback, Lyrics, Library & Safe Cache Cleanup, Data & Preferences, About), 4 runtime languages (`zh-CN`, `en`, `ja`, `zh-TW` + Follow System), independent UI/lyrics font customization, and sanitized preference import/export.

## [v2.6.0] — 2026-12-28
- **Unified Motion System & Rendering Performance**: Added CSS motion tokens and `motion.js`, View Transitions circular reveal theme switching, physics-based vinyl acceleration/deceleration preserving pause angle, hover seek preview, DOM incremental row updates, and zero-dependency virtual scrolling for 10,000+ tracks.

## [v2.5.0] — 2026-12-28
- **Multi-Selection & Batch Library Management**: Long-press/Ctrl/Shift/Ctrl+A selection across all 9 track views, floating batch toolbar (13 actions), track sorting, responsive Up Next queue drawer/bottom sheet, and searchable playlist picker.

## [v2.0.0 – v2.4.0] — 2026-12
- Original LiquidMusic branding, light/dark glass themes, collapsible sidebar, zero-flicker GPU rendering for touch devices, lossless FLAC/ALAC streaming, LRCLIB synced lyrics, USB drive import/export, and tablet StandBy mode.
