# Theme packages: `theme.json` v1

A theme package is a folder with a `theme.json` and, optionally, a licence file. Users add one in Settings > Appearance
("Add theme..."); the host validates it, keeps a copy and offers its themes. A theme changes **values only** (colours,
three font suggestions, four radii, the glow strength). It never changes layout, and a plugin cannot contribute one
(`contributes.themes` is reserved; see `packages/plugin-api/README.md`).

The schema is `host/src/schemas/theme-package.v1.json` (`additionalProperties: false` everywhere) plus the code checks in
`host/src/themes/package.ts`, `host/src/themes/contrast.ts` and `host/src/themes/roles.ts`. The code wins over this page.
v1 is frozen: the schema file is pinned by SHA-256 (`host/src/selftest-freeze.ts`, line endings normalised to LF before hashing). A change to the shape is a v2 at a new `$id`, never an edit of v1.

## Folder

- `theme.json` (at most 262144 bytes, checked before parsing; UTF-8 JSON).
- The first of `LICENSE`, `LICENSE.txt`, `LICENSE.md` that exists (at most 65536 bytes, UTF-8 only; control characters
  other than newline and tab are removed for display). The licence is shown in the package details. A licence name that
  exists but is a link, a directory or too large refuses the package when it is added (at start a licence that cannot be read just shows as missing).
- Both files must be regular files; a symbolic link is refused. When added from a file, the licence is read from the
  folder of the picked `theme.json`.
- Added copies live at `<userData>/themes/<id>/`. The folder name must equal the package `id`, or the folder is skipped at
  start. The host never logs a path of a picked file.

## Shape

```json
{ "schema": 1, "id": "dev.evecyno.theme.catppuccin", "name": "Catppuccin themes", "author": "Catppuccin", "version": "1.0.0",
  "license": "MIT",
  "themes": [ { "id": "mocha", "name": "Mocha", "scheme": "dark",
    "fonts":  { "display": "Figtree", "body": "Figtree", "mono": "JetBrains Mono" },
    "radius": { "base": 6, "sm": 4, "md": 6, "lg": 8 },
    "roles":  { "--c-void": "#1e1e2e", "--c-fg": "#cdd6f4", "--k-glow": 30 },
    "accents": { "default": "mauve", "variants": { "mauve": { "--c-ice": "#cba6f7", "--c-pal-violet": "#89dceb" } } } } ] }
```

- Package, required: `schema` (the number `1`), `id`, `name`, `author`, `version`, `themes` (1 to 8 entries). Optional: `license`.
- Theme, required: `id`, `name`, `scheme` (`dark` or `light`). Optional: `fonts`, `radius`, `roles`, `accents`.
- Unknown keys are refused anywhere, and so are `__proto__`, `constructor` and `prototype` as theme or variant ids.
- Anything a theme leaves out takes Cyno's value, so a package can be as short as a handful of roles. Two exceptions, for
  roles added after the first role table (`ROLE_FALLBACKS` in `roles.ts`): left out, `--c-focus` takes the theme's own
  `--c-ice` and `--c-scrim-soft` its own `--c-scrim` (each variant's, when a variant sets them); only a theme that sets neither
  gets Cyno's value. A package written before these roles still loads unchanged: its focus ring is its accent, as the tile ring
  was, and its palette scrim is its dialog scrim. The other way round does not hold: a host older than these roles (before
  2026-10-22) refuses a package that sets `--c-focus` or `--c-scrim-soft`, as an unknown key (the whole package), so a
  package that must also load there leaves both out.

### Ids and text

| Field | Rule |
|---|---|
| package `id` | the plugin id rule: three or more dot-separated lowercase parts, at most 100 characters; the prefix `eve-cyno.host.` is reserved and refused |
| theme `id` | `^[a-z][a-z0-9-]{0,31}$`, unique in the package |
| variant id | `^[a-z][a-z0-9-]{0,23}$`; its display name is the id with the first letter in upper case |
| `name` | 1-40 characters (package), 1-32 (theme), shown as plain text |
| `author` | 1-80 characters |
| `version` | semver |
| `license` | an SPDX-style id, `^[A-Za-z0-9.+-]{1,40}$` |

A theme is selected by the key `pkg:<package id>/<theme id>`; Cyno is `cyno`.

### Limits

- 8 themes per package; 16 accent variants per theme.
- 16 theme packages active at once, the bundled ones turned on included; one more answers `too_large`.
- The user's accent choices are kept for at most 64 themes (the oldest is dropped first).

## Values

### Colour roles (47)

Defined in `host/src/themes/roles.ts` (`ROLE_KEYS`):

- window and surfaces: `--c-window`, `--c-void`, `--c-void-2`, `--c-nebula`, `--c-nebula-2`, `--c-line`, `--c-line-soft`,
  `--c-frame`, `--c-map`, `--c-stripe-a`, `--c-stripe-b`;
- text: `--c-fg`, `--c-fg-muted`, `--c-fg-dim`, `--c-white-hot`;
- accent and status: `--c-ice`, `--c-ok`, `--c-warn`, `--c-bad`, `--c-focus` (the keyboard focus ring of buttons, selects and
  tiles; the host checks nothing, so choose 3:1 or more against `--c-void`, `--c-void-2`, the glass and the nebula);
- glass and wells: `--c-glass`, `--c-glass-head`, `--c-glass-panel`, `--c-glass-chip`, `--c-well`, `--c-well-soft`,
  `--c-scrim`, `--c-scrim-strong`, `--c-scrim-soft` (behind the command palette), `--c-shadow`;
- the eight plugin colours: `--c-pal-blue`, `-orange`, `-green`, `-magenta`, `-lime`, `-violet`, `-rose`, `-gold`;
- the spectrum: `--c-ice-2`, `--c-red`, `--c-red-2`, `--c-red-glow`, `--c-blue`, `--c-blue-2`, `--c-blue-glow`,
  `--c-green`, `--c-green-glow`.

Syntax: `#rrggbb`, case-insensitive (stored in lower case). `#rrggbbaa` is allowed only for the 14 translucent roles
(`ALPHA_KEYS`): `--c-line-soft`, `--c-glass`, `--c-glass-head`, `--c-glass-panel`, `--c-glass-chip`, `--c-well`,
`--c-well-soft`, `--c-scrim`, `--c-scrim-strong`, `--c-scrim-soft`, `--c-shadow` and the three glows `--c-red-glow`, `--c-blue-glow`,
`--c-green-glow`. No `rgb()`, names, `var()` or any other CSS.

Every other role (the window colour included) must be opaque `#rrggbb`.

### Other values

- `--k-glow` (in `roles` or a variant): an integer 0-100, written as a percentage.
- `radius.base|sm|md|lg`: integers 0-12, written in px.
- `fonts.display|body|mono`: exactly `Space Grotesk`, `Figtree`, `JetBrains Mono` or `System default`. A font is a
  suggestion: the user can override each role, and no font file is ever loaded from a package.

### Accents

- `accents.variants` holds 1-16 variants and `accents.default` names one of them.
- Every variant sets `--c-ice` and may set any other role key, plus `--k-glow`. A variant never changes `scheme`, fonts
  or radius.

## Rules that decide what loads

The checks run again at every start (`host/src/themes/contrast.ts`, `package.ts`).

- **Schema and syntax errors** refuse the whole package. Adding it answers `bad_params` with a path message such as
  `theme.json: themes[0].roles.--c-fg: must be #rrggbb`. An added package that fails at start is skipped, with
  one log line `THEME_PACKAGE_REFUSED <id> <reason>` that never holds a path.
- **Contrast and request-state failures** refuse only that variant, or that theme (when the base, or the default
  variant, fails). The package still loads and its details list each refusal. A package with no usable theme is refused when added; one already on disk that fails at start stays listed with its refusals, so it can be removed.

Contrast uses WCAG 2 luminance. Grounds are composited in sRGB: glass is `--c-glass` over `--c-void`; nebula is
`--c-nebula` over `--c-void`; chip is `--c-glass-chip` over `--c-void-2`; the request bar is 16 % `--c-ice` mixed into
`--c-void-2`.

Hard checks (any failure refuses the variant, or the theme when its base fails):

| Check | Ink on ground | Minimum |
|---|---|---|
| text on the window | `--c-fg` on void | 4.5:1 |
| text on bars and dialogs | `--c-fg` on void-2 | 4.5:1 |
| text on tiles | `--c-fg` on glass | 4.5:1 |
| muted text | `--c-fg-muted` on void, glass, nebula | 3:1 |
| dim text | `--c-fg-dim` on void, glass, chip, nebula | 3:1 |

Accent checks (the default variant must pass them, or the base when a theme has no variants; otherwise the theme is
refused):

| Check | Ink on ground | Minimum |
|---|---|---|
| accent text on the window | `--c-ice` on void | 3:1 |
| request label on the request bar | `--c-ice` on the request bar | 3:1 |
| request bar edge | `--c-ice` against void-2 | 3:1 |
| primary button text | void on `--c-ice` | 4.5:1 |

The other variants are advisory: a variant whose `--c-ice` is under 3:1 on void is marked low (its swatch is drawn
dashed) and stays selectable.

**Text roles (2026-11-09).** The host draws the accent and the status colours as text through four roles the scope rule of
`tokens.css` derives: `--c-ice-text`, `--c-ok-text`, `--c-warn-text`, `--c-bad-text`. A theme does not set them (they are not
role keys). Under `color-scheme: dark` each is the role itself; under `light` it is the role in OKLCH at lightness .45 (accent),
.44 (ok), .49 (warn) or .50 (bad) at most, hue kept, chroma scaled with the lightness, so a light theme's accent or status colour
(a fill) still reads at 4.5:1 as a word. `--c-line-ctl` is the edge of a switch that is off (`--c-line` in a dark scheme, `--c-fg-dim`
mixed 85% into `--c-void` in a light one, 3:1 or more). The checks above stay the floor for a package (3:1 for muted and dim
text); the bundled Latte is held to 4.5:1 for every text pair of the host (`host/src/testmode-contrast.ts`, `TEXT_PAIRS`).

Known limits: the host does not measure the keyboard focus ring or the alert colour of a package. A light package that
leaves `--c-focus` out rings focus in its accent, and most light accents are under 3:1 on a light window (WCAG 2.2 asks 3:1
for a focus indicator); such a package loads with no refusal, no low mark and no advisory. Set `--c-focus` to a colour 3:1
or more on `--c-window`, void, void-2, glass, a slab (`--c-glass-panel` over void) and nebula, as the bundled package does
(`CAT-focus-contrast` in `selftest-themes.ts`). No rule keeps `--c-bad` apart from the accent or the plugin colours either;
the bundled package keeps it CIEDE2000 10 or more from both in every variant (`ALERT-*`).

**Request-state rule** (the base of every theme and every variant). The plugin permission request is drawn in
the accent, so `--c-ice` must stay distinguishable from the eight `--c-pal-*` slots and from `--c-ok`, `--c-warn` and
`--c-bad` of the same effective map. A variant is refused when its `--c-ice` equals one of them, or when the OKLab
distance is under 0.02 (`REQUEST_MIN_DISTANCE`), which also catches near-copies such as `#4ad6f4` for `#4ad6f5`. A
variant that takes a palette slot's colour therefore moves that slot too, as the bundled Catppuccin package does.

## Add, update, remove

- **Add from a file** (`appearance.addFile`) needs a user gesture and shows one native file picker at a time. The host
  validates the bytes it read and writes those same bytes to `<userData>/themes/.incoming-<random>/`, then renames that
  folder into place. Leftover `.incoming-*` and `.old-*` folders are removed at start.
- **Same id:** a higher semver replaces the old copy (`updated`); an equal or lower one answers `already`.
- **Remove** deletes the folder. If the stored theme was in the package it goes back to `cyno`, and the package's accent
  choices are dropped. Added packages shadow a bundled one with the same id.
- **Bundled:** `dev.evecyno.theme.catppuccin` (Latte, Frappé, Macchiato, Mocha; 14 accents each) ships read-only in
  `app-resources/themes/` and is off until the user adds it. Adding it records the id in `appearance.json`; nothing is
  copied. `npm --prefix host run build:themes` regenerates its `theme.json` from the Catppuccin palette in `host/scripts/build-catppuccin.mjs`.
- **Fallback:** when the stored theme's package is missing or the theme was refused, Cyno applies, the stored value is
  kept (the theme returns with its package), and only Settings > Appearance shows a note.

## What the host does with a theme

The facts behind the code: `docs/platform-notes.md` ("Themes facts"). In short: the host generates one stylesheet
(`eve-host://app/themes.css`) from validated values only, selects a theme with `data-theme` on `<html>`, colours every
host window with `--c-window` and follows the scheme with `nativeTheme.themeSource`. Plugins read the theme through the
read-only `eveCyno.theme` namespace; the host injects no CSS into plugin pages.

## For the marketplace

A marketplace item of type "theme package" installs through `ThemePackages.addBytes(json, license)`
(`host/src/themes/packages.ts`), the same path as Add from a file. Catalogue ids follow the package id rule above.

Marketplace client (facts in `docs/platform-notes.md`, "Marketplace, plugin updates and Updates page facts"): the listing's archive is a `.zip` holding exactly `theme.json` and
optionally `LICENSE` at its root, nothing else; a theme install has no permission prompt (values only), checks `hasRoomFor(id)` first
(`theme_full` when the package cap is reached) and a listing of a bundled package id is `built_in`. The catalog carries no theme count:
the Marketplace shows "Theme package" until the package is added, then "Theme package · N themes". A revoked package that was added is
removed (a bundled one is not revocable). Known gap: a catalog update of an added package replaces it through `addBytes` without an
author or name check against the installed one (values only, no code, so low risk).
