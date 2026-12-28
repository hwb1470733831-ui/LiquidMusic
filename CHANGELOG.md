# Changelog

All notable changes to **LiquidMusic** are documented in this file.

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
