<div align="center">

# muse-linux

**Unofficial native Linux desktop host for Meta Muse (Windows Embed port)**

[![Platform: Linux](https://img.shields.io/badge/Platform-Linux%20x86__64-FCC624?style=for-the-badge&logo=linux&logoColor=black)](#compatibility)
[![Display: Wayland | X11](https://img.shields.io/badge/Display-Wayland%20%7C%20X11-1793D1?style=for-the-badge&logo=wayland&logoColor=white)](#compatibility)
[![Electron](https://img.shields.io/badge/Electron-45-47848F?style=for-the-badge&logo=electron&logoColor=white)](https://www.electronjs.org/)
[![Muse Baseline](https://img.shields.io/badge/Muse%20Embed-6.27.0.0-0064D4?style=for-the-badge)](#prerequisites)
[![Local Tools](https://img.shields.io/badge/Local%20Tools-19%20Commands-2EA043?style=for-the-badge)](#local-device-capabilities)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=for-the-badge)](LICENSE)

<br/>

*Faithfully hosts the official Windows Embed application locally on Linux — complete with Quick Chat, Voice Call capsule, global shortcuts, Chrome extension bridge, local file/shell/clipboard tools, and an isolated Headless Wayland CUA sandbox.*

</div>

---

> [!IMPORTANT]
> **Disclaimer**: `muse-linux` is an independent, unofficial community port and is not affiliated with or endorsed by Meta. Proprietary Muse assets (`embed/hatch/`, fonts, and icons) are **not** distributed in this repository. You must extract them from your own copy of the official Windows MSIX package using [`scripts/extract-msix.sh`](scripts/extract-msix.sh).

---

## Highlights

- **True Embed Port (Not a Web Wrapper)** — Serves the local Embed bundle at `https://muse.ai` with a keep-alive HTTPS proxy, `ETag` + V8 bytecode caching, and full `window.endoHatch` native bridge.
- **In-App Authentication** — Native OIDC / OTP / 2FA / account selection login window with automatic VM lease refresh, token updates, and `vmWake`.
- **Quick Chat & Draggable Avatar Pill** — Instant floating Quick Chat (`Ctrl+Alt+Space`) with cached custom webp/MP4 avatars, clipboard image paste (`Ctrl+V`), drag-and-drop attachments, and native dictation; plus a draggable, always-on-top circular avatar launcher pill.
- **Voice Calls, Dictation & Local TTS** — Official-style floating voice call capsule and live caption bubble with theme sync, dictation audio cues, and offline Piper TTS.
- **Desktop & Headless Sandbox CUA** — Run Computer Use either on your live desktop or inside an **isolated headless `sway` compositor** (`1920×1080`, independent Wayland/XWayland/clipboard/pointer) with an optional live preview window — zero interference with your real mouse or keyboard.
- **19 Local Device Capabilities** — Native files, shell (with `background: true` for long jobs), clipboard (text + PNG images), desktop notifications, public web fetch/download, and hardware/system snapshots — all guarded by interactive approval modals, per-policy settings, and blocked folder/app denylists.
- **Wayland-First Desktop Integration** — `evdev` global hotkeys (with X11 `globalShortcut` fallback), localized system tray, FreeDesktop notifications, dynamic user presence, multi-monitor HDR/SDR sRGB lock, and silent `--hidden` autostart.

---

## Local Device Capabilities

| Category | Commands | Protection / Policy |
|---|---|---|
| **Computer Use** *(4)* | `computer.session`, `screen.snap`, `computer.observe`, `computer.control` | Approval modal (`Ask` / `Always allow` / `Always deny`), blocked apps, Desktop or Headless Sway sandbox |
| **File System** *(9)* | `files.list`, `files.search`, `files.read`, `files.write`, `files.edit`, `files.mkdir`, `files.trash`, `files.rename`, `files.copy` | File access toggle, `blockedFolders`, credential denylist (`~/.ssh`, `~/.gnupg`, `tokens.json`), read/write HITL policy |
| **Terminal** *(1)* | `shell.exec` *(up to 600s sync or detached `background: true`)* | Dedicated `Run commands` policy (`Ask` / `Always allow` / `Always deny`), `blockedFolders` check |
| **Clipboard & System** *(5)* | `clipboard.read`, `clipboard.write`, `system.notify`, `net.fetch`, `environment.describe` | SSRF private/loopback IP block on `net.fetch`, write-policy check on `save_to` |

---

## Prerequisites

- **OS**: Linux `x86_64` (kernel 6.1 LTS – 7.x, glibc ≥ 2.35)
- **Runtime**: Node.js 20+ & npm
- **Official Windows Package**: `Facebook.Muse_6.27.0.0_neutral_~_8xx8rvfyw5nnt.msixbundle` (Microsoft Store ProductId `9PPFK9B2FP5M`)
- **Optional Tools** *(for full feature parity)*:
  - Wayland global shortcuts: `python3` + `python-evdev` (add user to the `input` group)
  - Desktop / Headless CUA: `sway`, `grim`, `wtype`, `wl-clipboard`, `tesseract`
  - Local TTS: `piper-tts` with `.onnx` voice models

---

## Quick Start

### 1. Clone & Install Dependencies

```bash
git clone https://github.com/carrotciallo/muse-linux.git
cd muse-linux
npm install
```

### 2. Extract Official Embed Assets

Place your downloaded `Facebook.Muse_*.msixbundle` anywhere and run:

```bash
./scripts/extract-msix.sh /path/to/Facebook.Muse_6.27.0.0.msixbundle
```

### 3. Run or Package as AppImage

```bash
# Run directly in dev mode
npm start

# Build a portable AppImage (dist/Muse-0.1.1.AppImage)
npm run dist
```

Launch the AppImage on Wayland:

```bash
./dist/Muse-0.1.1.AppImage --no-sandbox --appimage-extract-and-run --ozone-platform=wayland
```

Start silently in the system tray (great for autostart):

```bash
./dist/Muse-0.1.1.AppImage --no-sandbox --appimage-extract-and-run --ozone-platform=wayland --hidden
```

---

## Compatibility

### Desktop Environments & Window Managers

| Environment | Session | Status | Notes |
|---|---|---|---|
| **Hyprland** (0.57+) | Wayland | Verified | Full support: multi-monitor placement, HDR/SDR sRGB color lock, desktop & headless CUA |
| **Sway / wlroots** | Wayland | Verified | Native Wayland + isolated headless CUA sandbox |
| **GNOME** | Wayland | Compatible | Native window frames, FreeDesktop notifications; install *AppIndicator* extension for tray |
| **KDE Plasma** | Wayland | Compatible | Native window frames, SNI tray & notifications out of the box |
| **X11** *(i3 / Openbox / Xfce)* | X11 | Verified | Native frames, Electron `setPosition` drag, built-in `globalShortcut` |

### Distributions & Kernels

| Target | Kernel / glibc | Status | Notes |
|---|---|---|---|
| **Arch Linux / CachyOS** | Linux 6.12 – 7.x / glibc 2.40+ | Verified | Primary development & daily-driver target |
| **Ubuntu 22.04 / 24.04 LTS** | Linux 6.1 – 6.8 / glibc 2.35 – 2.39 | Compatible | `--appimage-extract-and-run` avoids FUSE2 requirement; `--no-sandbox` avoids Ubuntu 24.04 AppArmor userns blocks |
| **Fedora 40 / 41+** | Linux 6.8 – 6.12+ / glibc 2.39+ | Compatible | Native Wayland + PipeWire WebRTC screen/audio capture |

---

## Configuration & Storage

All runtime state is stored under `~/.config/muse-embed-linux/` (`0700` / `0600` permissions):

| File / Folder | Purpose |
|---|---|
| `tokens.json` | Account session credentials *(strictly `0600`, never logged)* |
| `settings.json` | Atomic store for behavior, shortcuts, CUA backend, file HITL policies, blocked apps/folders |
| `preferences.json` / `durable-cache.json` | Debounced async per-account UI preferences and transcript cache |
| `cache/avatar-cache.json` | Local disk cache for custom assistant avatar image & idle video |
| `chrome-bridge/` | Unix socket & native messaging host for Chrome / Chromium / Edge |

---

## Architecture Overview

```text
┌────────────────────────────────────────────────────────────────┐
│                  Electron Host (host/main.js)                  │
├─────────────────┬───────────────────────┬──────────────────────┤
│ Protocol Proxy  │ Native Windows & UI   │ Local Device Bridge  │
│ • https://muse  │ • Main Embed Window   │ • CUA (Hyprland /    │
│   .ai static +  │ • Quick Chat          │   Headless Sway)     │
│   ETag/V8 cache │ • Floating Avatar Pill│ • files.* (9 cmds)   │
│ • Keep-alive +  │ • Voice Call Capsule  │ • shell.exec (bg)    │
│   64MB LRU      │ • Approval & Recorder │ • clipboard / notify │
│ • cookie inject │ • Localized Tray      │ • net.fetch / env    │
└────────┬────────┴───────────┬───────────┴──────────┬───────────┘
         │                    │                      │
         └────────────► window.endoHatch ◄───────────┘
                      Noise WebSocket → VM Gateway
```

---

## License

Host code is licensed under the [MIT License](LICENSE). Proprietary Meta Muse assets are excluded and remain the property of their respective owners.
