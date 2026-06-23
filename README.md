<table width="100%">
  <tr>
    <td align="center" width="120">
      <img src="apps/desktop/app-icon.png" alt="Logo" width="100" style="border-radius: 20%;"/>
    </td>
    <td align="right">
      <h1>🎭 Slideck</h1>
      <h3 style="margin-top: -10px;">The open-source YouTube thumbnail studio</h3>
    </td>
  </tr>
</table>

**Slideck** is a free, open-source desktop app for making YouTube thumbnails that actually get clicks. Everything runs on your machine.

[![Stars](https://shieldcn.dev/github/stars/amajorai/slideck.svg)](https://github.com/amajorai/slideck)
[![Forks](https://shieldcn.dev/github/forks/amajorai/slideck.svg)](https://github.com/amajorai/slideck)
[![License](https://shieldcn.dev/github/license/amajorai/slideck.svg)](https://github.com/amajorai/slideck)
[![Issues](https://shieldcn.dev/github/issues/amajorai/slideck.svg)](https://github.com/amajorai/slideck/issues)
[![Release](https://shieldcn.dev/github/release/amajorai/slideck.svg)](https://github.com/amajorai/slideck/releases)

[![CI](https://shieldcn.dev/github/ci/amajorai/slideck.svg?mode=light)](https://github.com/amajorai/slideck/actions)
[![Windows](https://shieldcn.dev/badge/Windows-Download-blue.svg?logo=ri:FaWindows)](https://github.com/amajorai/slideck/releases/latest)
[![macOS](https://shieldcn.dev/badge/macOS-Download-black.svg?logo=apple)](https://github.com/amajorai/slideck/releases/latest)
[![Linux](https://shieldcn.dev/badge/Linux-Download-orange.svg?logo=linux)](https://github.com/amajorai/slideck/releases/latest)

![Home](.github/home.png)

![Editor](.github/editor.png)

## Features

- **Layer-based editor** with drag, resize, rotate, undo/redo, and auto-save
- **Video frame extraction** - scrub any video and pull a frame as a full-res image
- **Background removal** via WebAssembly (all builds) or BRIA RMBG-1.4 (open-source build)
- **AI image generation** with Gemini (bring your own API key)
- **Carousel generator** for multi-page thumbnail layouts
- **Gallery** with search, sort, bulk operations, and 30-day trash
- Export to PNG, JPEG, WebP, APNG, and GIF

## Getting Started

### Prerequisites

- [Bun](https://bun.sh/)
- [Rust](https://rustup.rs/)

### Run

```bash
bun install
bun run desktop:dev
```

### Build

```bash
bun run desktop:build
```

The open-source build includes BRIA RMBG-1.4 (non-commercial license). See the [model page](https://huggingface.co/briaai/RMBG-1.4) for details.

```bash
cd apps/desktop
bunx tauri build -- --features bria
```

## License

Source code is open source. The BRIA model is restricted to non-commercial use.

## Star History

<a href="https://www.star-history.com/#amajorai/slideck&Date">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=amajorai/slideck&type=Date&theme=dark" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=amajorai/slideck&type=Date" />
   <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=amajorai/slideck&type=Date" />
 </picture>
</a>
