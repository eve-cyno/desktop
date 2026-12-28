# EVE-Cyno Desktop

A desktop hub for EVE Online players, for Windows and Linux. Your characters are in one place, and there is a plugin for each job.

It is a free beta. Anyone can download it at https://desktop.eve-cyno.dev. AI Chat is optional and uses your own AI provider.

![The Map plugin with intel reports on it, test data](plugins/intel/market-shots/02-map.webp)

## Plugins

Five ship with the app:

- **Multi-client**: live thumbnails of your EVE clients, cycle groups and hotkeys.
- **Map**: New Eden, region and distance maps with gate routes.
- **Fit manager**: fits of your characters, corporation and alliance, checked with a fitting engine.
- **Assets**: everything your characters own, where it is and what it is worth.
- **AI Chat**: ask EVE questions; answers come from EVE data tools.

More install from the Marketplace in the app:

- **Intel**: reads intel reports and warns you when hostiles come close.
- **Industry**: plans industry jobs with facilities, bonuses and prices.
- **Mining Ledger**: ore, volume and ISK per session and per hour.
- **Mining Overlay**: an always-on-top list of your mining characters.
- **Abyss Overlay**: the NPCs in your Abyssal room, read from your game log.
- **Thera and Turnur connections**: the open wormhole connections that EvE-Scout keeps.

## What it never does

- It sends no keyboard or mouse input to a game client.
- It does not modify the game client.
- It does not read the game client's memory.

It can focus, minimize and move your EVE windows. Thumbnails only show them. Some plugins act in the game through ESI, the official
API, after you allow it and press a button, for example to set an autopilot waypoint. The [user guide](docs/user-guide.md) has the details.

## Layout

`host/` is the desktop app (Electron, TypeScript), `cynod/` its local daemon (Go), `plugins/` the first-party plugins, `packages/` the
plugin SDK and shared packages, `scripts/` and `tools/` the developer tooling, `docs/` the documentation.

## Build from source

The licence below limits what you may do with the source. You need Node.js 24, Go 1.27.1 or newer, git and network access. You need
no other repository and no game data. These steps are checked on Linux x64.

```
npm ci --prefix host
go -C cynod build -o bin/product/cynod ./cmd/cynod
npm --prefix host run dist:linux
```

This writes `host/release/EVE-Cyno.AppImage`. On Windows, name the Go output `bin/product/cynod.exe` and run `dist:win`.

Unit selftests:

```
go -C cynod test ./...
go -C cynod build -tags testhooks -o bin/test/cynod ./cmd/cynod
npm --prefix host run test:selftests
```

`npm run build` alone does not build the plugins. The Industry plugin and `packages/industry-wasm` also need a checkout of
[eve-cyno-data](https://github.com/eve-cyno/eve-cyno-data) and its game data; the app build above does not.

## Write a plugin

Start at https://docs.eve-cyno.dev/plugins/. The SDK is the npm package `@eve-cyno/plugin-api`; its source is in
[`packages/plugin-api`](packages/plugin-api/README.md).

## Documents

- [User guide](docs/user-guide.md): install, update, use and uninstall.
- [Platform notes](docs/platform-notes.md): facts about Windows, Linux and the app's parts.
- [Development notes](docs/development.md): tests, packages, updates and releases.

## Licence

The app is source-available, not open source, under the [PolyForm Strict License 1.0.0](LICENSE): you may use it for noncommercial
purposes, but you may not distribute it, change it or make new works from it. The plugin SDK in `packages/plugin-api/` is under the
[MIT License](packages/plugin-api/LICENSE). Names and marks are not licensed: see [TRADEMARKS.md](TRADEMARKS.md). Notices: [NOTICE](NOTICE).

We do not take code contributions for now. Bugs and ideas are welcome on Discord.

## Security

Report a vulnerability in private, not in public: see [SECURITY.md](SECURITY.md).

## Disclaimer

EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.

## Contact

Discord: https://discord.gg/XZzkH38dt9 - or in-game `eve:Bythlak`.
