// The build flag of the claude-cli provider. One constant: a release switches the provider off, and removes it, by setting this to false.
// There is no remote switch. `clientFor` reads it as a parameter default, so a selftest can pass false without a rebuild.
export const CLAUDE_CLI_PROVIDER = true;

// EVE tools through MCP. Claude Code runs the tool loop itself against the hosted Product A endpoint (keyless tier, URL from https://data.eve-cyno.dev/docs/mcp).
export const CLAUDE_CLI_MCP_URL = 'https://data.eve-cyno.dev/v1/mcp';
export const CLAUDE_CLI_MCP_SERVER = 'eve-cyno';
/**
 * `--safe-mode` also disables MCP servers. Spike on Claude Code 2.1.317, 2026-11-03: with `--safe-mode` the init event lists no MCP server and no tool (the explicit `--mcp-config` is dropped), so the default is false. false: the argv drops `--safe-mode` and limits the settings sources to the empty project folder instead.
 * Both kinds of turn carry `--settings <file>`, the one settings file that turns Claude Code's built-in plugins off (ASK_OFF_BUILTINS): an ask turn, a
 * chat turn (with this constant false or true), and the init of either must list no plugin.
 * This constant is about chat turns only. An ask turn (API 1.23.0, paid by a gesture grant) always runs with `--safe-mode` and no MCP config, for exactly that effect: no tool and no server (measured 2026-11-12, Claude Code 2.1.322: init `tools: []`, `mcp_servers: []`; claudecli.ts buildArgv), and with `--setting-sources project` too (the user's settings and their hooks stay off whatever safe mode covers), and with `--settings <file>` that turns Claude Code's built-in plugins off, which safe mode leaves on (claudecli.ts ASK_OFF_BUILTINS).
 */
export const CLAUDE_CLI_SAFE_MODE = false;
