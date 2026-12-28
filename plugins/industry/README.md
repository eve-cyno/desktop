# Industry (`dev.evecyno.industry`)

The Industry plugin. It is an extended first-party plugin, installed and updated from the Marketplace. It has facility profiles and prices; the New project wizard, project creation and the Projects home; Track (the Build page, the job list, re-plan and notifications); the slot view, the Timeline, the Today panel and Assist, on engine 2.3.0; and the `evecyno.industry` service for AI Chat.

## What it does now

- **Facilities.** Create and edit facility profiles (a structure or an NPC station: type, system, services, rigs, security). The system, the NPC station and the structure type are picked by name (the bundled solar-systems list, public ESI and the engine catalog); a wormhole system takes its system ID. The security class set by picking a system shows the "Manual" chip, and a later Refresh from ESI may replace it. A profile can be prefilled from public ESI (an NPC station by system). The plugin asks the engine's `FacilityTerms` op for the bonuses and formats them exactly from the engine's integers (`bigint`); it never derives a bonus itself. Warnings (supercapital rule, rig overlap, sov upgrade, missing service) come from the engine.
- **New project wizard.** Seven steps: What, Where, Blueprints, Build or buy, Stock, Who, Review. The plugin builds the engine's plan input (engine `Plan`, ladder walk for prices, `FeeSource` for fees) and shows the result on Review. The draft is kept in the Store (`wizard:draft`) and restored on reopen. Create writes revision 1 and the project index in one step; the Projects home (first tab) lists the project as Planned. ISK is stored as decimal strings of hundredths, exact above 2^53.
- **Live skills, fees and slots.** With a signed-in character the wizard reads skills (ESI scope `esi-skills.read_skills.v1`) and the skill catalog, and counts skill bonuses, slots and job fees. With no character it says so on Review: no skill bonuses, 1 slot per pool, no running jobs, no fees. Sign-in and re-authorise states are shown, never faked.
- **Assets.** Stock, Blueprints and Who read the host's `assets.stock` and `assets.industry` services (first-party only). When the host refuses the caller, those steps say they are unavailable.
- **Track.** A Build page per project with a job list, a tree and a materials list. The runner (`src/track/runner.ts`) reads the jobs and the stock from Assets once per run for every active project, asks the engine's `Track`, links running ESI jobs to plan jobs (asking when a job matches several), and keeps the latest answer in memory only. Re-plan writes the next revision on the engine's re-plan base. Notifications (optional permission, asked only from the settings toggle) tell when a job is ready, a step unblocks or stock runs short.
- **Slots and Timeline.** The Jobs page has four tabs: Jobs, Slots, Timeline and Assist. Slots shows per pool and character the slots in use, the free ones and when the next job ends; a character whose skills were not read counts one slot per pool and says so. Timeline groups the plan's open jobs by stage with the critical path, the slack and the finish estimate from the live plan.
- **Today.** The Projects home has a Today panel: the next steps to start and the free slots per character, from the runner's latest answers.
- **Assist, off by default.** The Assist tab and the wizard's Who step can ask the engine's `Assist` for proposals (who builds what, and when). The setting `Settings.assist` is off by default and the off state computes nothing. Proposals carry one reason line each; nothing is applied until you press Accept or Accept all, which writes the pins into the next revision.
- **Facilities structure prefill.** A structure profile can be prefilled from ESI by structure id. This needs the optional scope `esi-universe.read_structures.v1` (`permissions.optional`). The host's install or update prompt offers it; when it is not granted, Refresh from ESI and Add structures you used ask again. Import from corporation asks for what is missing of `esi-corporations.read_structures.v1` (the structure list; Station Manager role) and `esi-assets.read_corporation_assets.v1` (rigs; Director role, and corporation data turned on for a character in Settings > Characters). Allowing may reload the plugin; the prompt warns of that. A declined scope is not asked again until Industry restarts. Rig picker, tax and cost-index fields, an age chip and ME/TE chips on the list are part of the screen.
- **Prices.** Search a product, then see its recipe materials priced: the hub estimate from `market.hubs` first, then the order books, with the age of each price. The books of the five trade hubs come from one public file, the host's data pack `market.depth` (`src/prices/depthpack.ts`): one read serves every item and costs no ESI call, and prices are never read from a file more than 30 minutes old. The file is rebuilt every 15 minutes. Prices already in a plan stay until they are read again, and the page says when they are old. What the file cannot say (another market, an item it leaves out, no file or an old one) is read from public ESI, item by item. All public ESI calls go through one gateway (three lanes, a token bucket of 20 burst and 1 per second; on plugin API 1.37.0 or later the region order books have their own bucket of 250 burst and 1 per second).
- **Engine.** The engine (eve-cyno-data, at the commit pinned in `packages/industry-wasm/scripts/build.mjs`) runs as WebAssembly in a Worker, through `packages/industry-wasm`. The engine package is built from a `git archive` of that pin, twice, and the build checks the two modules are equal.
- **Store.** One module is the only caller of the host's `storage`; it counts its own bytes against the 20,000,000 B basis and quarantines corrupt values.

## Build and test

Build the engine package first (it needs the local eve-cyno-data checkout and the SDE; see `packages/industry-wasm/README.md`), then the plugin:

```
node packages/industry-wasm/scripts/build.mjs
node plugins/industry/scripts/build.mjs           # tsc, then dist/dev.evecyno.industry/ and build/
node --test plugins/industry/build/test/*.js
```

`build.mjs --release` also makes the archive and refuses an engine that is dirty, unverified or stale, and uncommitted changes in `plugins/industry` or `host/data/sde.universe`. The build refuses a universe pack whose sha256 is not the one in its `manifest.json`. Run every step through `cap <seconds> <command>` (a memory limit, no CPU limit). `test.sh` has the steps `plugin-industry-build` and `plugin-industry`; the fake-DOM GUI mode tests (`facilities-gui-modes` in `test/facilities.test.ts`) run inside `plugin-industry`.

Tests use a fake DOM (`test/fakedom.ts`) and fakes for the host's storage, ESI broker, data namespace and engine (`test/fakes/`). They assert on strings and attribute values only, never `deepEqual` on DOM nodes: cyclic fake-DOM nodes cause an out-of-memory kill.

## Known limits

Noted on 2026-12-05, not built yet:

- **Track counts every character's stock.** The Track runner (`src/track/runner.ts`, `readStock`) reads the stock with Assets' default holders, every signed-in character, while the wizard (`src/ui/wizard-plan.ts`, `liveOf`) excludes characters set to Out. A project planned without an Out character's stock is tracked with it, so Track can see more stock than the plan did. There is no stored character pool per project, for privacy and persistence cost; the difference stays documented here.
- **One re-baseline per Store, not per project.** `rebaseline` (`src/track/rebaseline.ts`) keeps its in-flight runs in a `WeakMap` keyed by the `Store` instance. Two `Store` objects over the same storage would not share a run, so two opens at once could append the same `job_linked` facts twice. Suspected, not reproduced: check whether the plugin ever builds two Stores, and key the map by storage or project if it does.

## Using it (user section)

What it does. Industry plans builds with the EVE-Cyno engine and then follows them: facility profiles and prices, the New project wizard, a Build view per project with a job list, a slot view, a timeline and a materials list, and notifications. It reads your skills, your jobs and your stock and shows what to start next and when a slot frees.

Operations. The engine runs on this computer as WebAssembly in a Worker. The plugin asks it for plans, facility bonuses, tracking answers and (when you turn it on) assist proposals.

Data kept. Everything the plugin keeps is in its own storage (20 MB): facility profiles (a profile read from ESI keeps the structure's ESI name as its label, its rig type ids and its service type ids; nothing else of an authenticated answer), the wizard draft, projects, their revisions and fact log (job links, deliveries, answers to its questions), settings, and my market (key `market`: a trade hub, a station, or a structure with the character that reads it and its ESI name). A project keeps what its stored total misses (`summary.costLacks`: how many order books were not read and how many formulas have no price; absent when nothing is missing) and, when its jobs are spread over your pilots, the pilot of each unit by name and character id (`input.assignmentUnit[].member` and `characterId`). The store is at schema 5; Industry 0.7.9 and older refuse a schema-5 store untouched (`schema_newer`) rather than reading or resetting it. Skills, stock rows, job rows and prices are never stored; the latest tracking answer is kept in memory only.

Permissions. All characters (to read skills and jobs), the skills scope `esi-skills.read_skills.v1`, storage 20 MB, the `market.hubs` data set and the services `assets.stock` and `assets.industry` (`^1`). Optional (`permissions.optional`): the scopes `esi-universe.read_structures.v1`, `esi-corporations.read_structures.v1`, `esi-assets.read_corporation_assets.v1` and the structure markets scope `esi-markets.structure_markets.v1`, and notifications. The install or update dialog shows each optional item not asked before as a switch, on by default (host `grants.ts`). An update whose only new items are optional (as the update from 0.1.0, which adds the two corporation scopes and the structure markets scope) is an optional-only ask: "Not now" keeps the plugin running with what it had, and the new items join its declined list. A declined item is asked again only when you use it: Refresh from ESI on a structure profile (structure scope), Add structures you used and Import from corporation (their scopes), turning notifications on, and picking a structure market (structure markets scope).

No network. The manifest asks for no `network` permission and declares one `contributes.services` entry, `evecyno.industry` (below). The only outside reads are public ESI calls (the market: `/markets/prices` and the order book; the cost indices `/industry/systems`; a system `/universe/systems/{id}` and an NPC station `/universe/stations/{id}` for fees and the facility prefill; a character `/characters/{id}` and a corporation `/corporations/{id}` for the corporation import, to find the character's corporation and show its name) and the reads under the scopes the page names (`esi-skills.read_skills.v1`; optional `esi-universe.read_structures.v1`, `esi-corporations.read_structures.v1`, `esi-assets.read_corporation_assets.v1`, `esi-markets.structure_markets.v1`), all through the host's brokers. Import from corporation and Add structures you used share one window of failed answers (at most 15 in 65 seconds, well under the host's limit of 30 non-2xx answers a minute), in which a failed structure read of the editor counts too; when it is full, the import stops before its next request, keeps what it read and says how long to wait.

Assets dependency. Stock, Blueprints, Who, the job list, Slots and Today read the host's Assets services (`assets.stock`, `assets.industry`). The manifest asks for `^1`; The plugin is built against Assets 1.1.0, which adds each owner's stock time (`asOfByOwner`) and the installer of a corporation job (`installerId`). With a 1.0.0 provider those fields are absent: stock ages show the oldest read only, and corporation jobs hold no character's slot. Assets accepts first-party callers only: from a developer folder those views say they need the official install, and the plan counts no stock, blueprints or running jobs.

Assist is opt-in. The Assist tab and the Who step's proposals are off until you turn Assist on (`Settings.assist`, default off); while off, nothing is computed. It only proposes: nothing is applied until you accept a proposal, and an accepted proposal becomes a pin you can see.

Privacy. The plugin sends nothing out of this computer by itself: no account data, no character names, no stock or job lists leave it. The one way out is the `evecyno.industry` service below, which answers AI Chat only, with the fields in the table; AI Chat passes them on to the AI provider you chose in Settings > AI. It writes to the console only when it cannot start (`src/main.ts`: the host API or the page root is missing, or boot failed), one `console.error` line with the error.

EVE Online and its data are the property of Fenris Creations. EVE-Cyno is non-commercial and not affiliated with Fenris Creations. Every view of the plugin shows that disclaimer once, in the page footer: the shell and Projects home with Today, every wizard step, the project's Build, Tree, Materials and Prices pages, its Jobs page with the Jobs, Slots, Timeline and Assist tabs, and Facilities and Prices beside Projects (`test/legal.test.ts` draws each, also while it reads and after a failure, and checks it).

## The `evecyno.industry` service and AI Chat

Industry provides the service interface `evecyno.industry` 1.0.0 (`contributes.services`; the schemas are closed, library class only). It has two methods, the wire of the Fit manager's service: `packGet` (the tool pack) and `toolsCall` (one tool call). AI Chat offers the tools to its model in the same turn as its data and Fit tools. The service is on only when you have granted it: the host asks once, in the consent prompt of the pair AI Chat and Industry, and a Deny keeps Industry running with the service off.

**Who may call.** Only the built-in AI Chat. The host attests the caller (`builtIn` and the consumer id, `src/service/accept.ts`); any other caller, a first-party plugin too, gets one refusal text, "Industry answers AI Chat only." Industry logs the caller's attested egress paths (plugin API 1.33.0, `canSendOut` and `egress`) to the console and does not act on them; a call writes one host log line, `service: industry tool=<name> status=<s> class=library ms=<n>`, with no payload.

**Tools** (`src/service/tools.ts`, `pack.ts`):

| Tool | Does | Returns |
| --- | --- | --- |
| `industry_plan_summary` | Without a ref, lists the projects (at most 20). With one, summarises it. | Targets, gross totals, stages with progress counts, up to 40 steps with build or supply, `finishHours`. |
| `industry_explain_job` | Explains one step. | Per-run material and time factors, structure and rig terms, the ME and TE the plan uses (labelled plan input). |
| `industry_propose` | Posts a build-or-buy flip with a reason of at most 200 characters. | Posted, duplicate, limit or stale. At most 20 flips per project. |
| `industry_run_assist` | Asks the session's Assist for proposals. | How many steps Assist places and how many whole hours sooner or later it finishes. |

Refs are opaque (`n_...` for a project or step, `p_...`) and come only from tool results.

**What is shared and what never is.** The consent texts in Assets (Data dialog: Stock, Blueprints and jobs, Corporation data) say the same, and a recording test walks every tool output against an allowlist of fields.

| Shared with AI Chat | Never shared |
| --- | --- |
| Project names and revisions, step names, plan targets | Items or quantities you hold |
| Plan totals worked out as if nothing were in stock and without the system cost index (gross run) | Which blueprints you own (no `owned` or `assumed` source) |
| Build or supply for each step and who decided (you, the default or Assist); a stock or buy choice both read as supply | Job rows, characters, locations |
| The ME and TE the plan uses, the per-run factors with structure and rig terms (a rig term tells a coarse security band), the facility kind | Skills and slots |
| Stage and job progress counts (they may count corporation jobs, as numbers only), `finishHours`, how many proposals are pending | The system cost index and any structure tax |
| How many steps an Assist run places and its finish change in whole hours | Corporation data beyond those counts |

**AI flips.** A flip AI Chat posts lives only in the page's memory, on the head revision it was made on; a new head drops it, and nothing is stored. It shows in the Assist pane with the source "AI Chat" and its reason. Posting needs Assist on; with Assist off the tool answers `assist_off` and the pane says that AI Chat asked and nothing was computed. A model never proposes an assignment of a character: assignments come only through `industry_run_assist`, and the model gets back a count and a finish change.

**Accepting.** Nothing changes until you click Accept on a flip or a proposal in the Assist pane. Accept writes one new revision, as for an Assist proposal; a flip whose step moved on is greyed out as stale and cannot be accepted. No tool starts a job, buys or edits a plan.

The service works only with AI Chat and the Assets consent given; under the Claude Code provider AI Chat offers no Industry tools (see its README).

## Distribution

The app does not ship this plugin: it is an extended first-party plugin (author `EVE-Cyno`), installed and updated from the Marketplace. `node plugins/industry/scripts/build.mjs --release` builds the installable folder and the archive `dist/<id>-<version>.zip` (stored entries in name order, a fixed time: the same files give the same archive; it refuses an engine that is dirty, unverified or stale, and uncommitted changes in `plugins/industry` or `host/data/sde.universe`). `node plugins/industry/scripts/entry.mjs` prints the archive's sha256 and size and, with `--entry <file> --url-prefix <https prefix> --released <day> --changes <text>` (add `--shots plugins/industry/market-shots/manifest.json` for the `screenshots` field), writes the version block of a Marketplace entry file. Uploading the archive and the entry change are separate steps, not done by these scripts.

## Licence

`dist/<id>/engine/LICENSE` is the PolyForm Strict License 1.0.0 and covers the Worker and client files. The engine code compiled into `industry.wasm` is MIT (eve-cyno-data); its text is in `engine/NOTICE`, with the Go licence in `engine/GO-LICENSE`. The embedded data, and the solar-systems list `dist/<id>/facilities/systems.data.js` (system ids, names and security classes), are Fenris Creations SDE data under the EVE Developer License Agreement. The page carries the Fenris Creations disclaimer once (`test/legal.test.ts` checks it).

## Loading it from a developer folder

Install `plugins/industry/dist/dev.evecyno.industry` as a developer folder in the host. Three limits:

- **Reserved author.** The manifest author is `EVE-Cyno`, a reserved author, so the host refuses the folder (`DEV_PLUGIN_NOT_LOADED`). For a developer-folder run, use a scratch copy of the folder with another `author` in `plugin.json`; never change the committed manifest.
- **Depth only.** A developer-folder install has no `data` namespace, so there is no hub estimate: prices show market depth only, and the panel says that hub estimates need the official install.
- **No Assets.** The Assets services accept only built-in and first-party callers, so a developer folder is refused (`not_permitted`). Stock, Blueprints and Who show "needs the official install" and the plan counts no stock, blueprints or running jobs. The wizard's path to the end is covered by the GUI tests with fake Assets, not by a developer-folder run.

## Layout

- `plugin.json`: manifest (`wasm: true`, `storage` 20 MB, `market.hubs`, the skills scope, the services `assets.stock` and `assets.industry`, the four optional scopes and notifications).
- `src/main.ts`, `boot.ts`, `fatal.ts`: entry, composition root, startup error page. `src/engine.ts`: the engine loader. `src/store/`: keys, validators, UUIDv7, migration, budget. `src/facilities/`: model, terms, formatting, editor rules, prefill. `src/prices/`: gateway and bucket, hub estimate, depth, cache, fees and `PriceEntry`. `src/assets/`: the Assets consumer. `src/plan/`: plan input, skills, slots, fees, node labels and stages. `src/project/create.ts`: project creation. `src/track/`: the Track runner, facts, links, re-plan, Assist proposals and accept, reservations, notifications. `src/ui/`: shell, Projects home and Today, wizard (`wizard*.ts`), Build page, Jobs page with Slots, Timeline and Assist, facilities and price views, theme bridge, legal footer.
- `static/`: `main.html` and `main.css`, ported from the boards. `design/`: the pulled board snapshots (`design.test.ts` pins their sha256).
- `scripts/`: `build.mjs`, `engine-copy.mjs`, `release-guard.mjs`, `systems-data.mjs` (the bundled solar-systems list `facilities/systems.data.js`, written into the build output from `host/data/sde.universe`), `archive.mjs`, `zip.mjs`, `entry.mjs` (archive sha256 and size, the Marketplace entry version block), `make-facilityterms-fixtures.mjs` and `make-plan-fixtures.mjs` (`--check` compares the native fixtures).
- `test/`: the tests, `fakes/`, `fixtures/facilityterms` (native engine answers, the oracle), `fixtures/recipe`.
- `dist/` and `build/`: output, git-ignored.
