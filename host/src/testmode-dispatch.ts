// The test modes main.ts can start, behind one lazy import (only in test builds: `TEST_BUILD && testMode`), so the product package
// neither contains nor resolves the modules that script the app, the scripted cynod or the name guard.
import type { Cynod } from './cynod';
import type { StartProduct } from './testmode-tray';
import { runEgressTest } from './egress-test';
import { runApiSurfaceTest, runClipboardTest, runLogsTest, runMemoryTest, runOzoneTest, runSandboxTest, runServicesTest } from './testmodes';
import { runTrayTest } from './testmode-tray';
import { runCharactersSeamTest } from './testmode-characters';
import { runUiPermwinTest } from './testmode-permwin';
import { runUiCharactersTest, runUiNotifyTest, runUiPinTest, runUiPopoutTest, runUiPromptTest, runUiShellTest, runUiShotsTest, runUiThemesTest, runUiViewsTest } from './testmode-ui';
import { runUiEsiWriteTest } from './testmode-esiwrite';
import { testHooks } from './plugins';
import { crashRenderer } from './testmode-helpers';
import { runUiOnboardingTest } from './testmode-onboarding';
import { runOwnerEyeTest } from './testmode-ownereye';
import { runUiSettingsTest } from './testmode-settings';
import { runUiHomeTest } from './testmode-home';
import { runUiRailTest } from './testmode-rail';
import { runIdleFramesTest } from './testmode-idle-frames';
import { runUiToastPosTest } from './testmode-toastpos';
import { runUiTextSizeTest } from './testmode-textsize';
import { runUiHotkeysTest } from './testmode-hotkeys';
import { runUiPrivacyTest } from './testmode-privacy';
import { runUiPluginsTest } from './testmode-plugins';
import { runMulticlientDemo, runMulticlientTest } from './testmode-multiclient';
import { runBadgesProbe } from './testmode-badges';
import { installSandboxWatch } from './testmode-sandboxwatch';
import { runOverlayRectTest } from './testmode-overlayrect';
import { runUpdaterTest } from './testmode-updater';
import { runMarketTest, runUiMarketTest } from './testmode-market';
import { runUiMarketSourcesTest } from './testmode-market-private';
import { runScoutM46EyeTest } from './testmode-scout-m46-eye';
import { runSourcesEyeTest } from './testmode-sources-eye';
import { runUiUpdatesTest } from './testmode-updates';
import { runE2eEsiTest } from './testmode-e2e';
import { runProcessModelTest } from './testmode-procmodel';
import { runStackMarginTest } from './testmode-stackmargin';
import { runFilesTest } from './testmode-files';
import { runStoreOrphanChild, runStoreTest } from './testmode-store';
import { runMcPluginTest } from './testmode-mcplugin';
import { runGamelogTest } from './testmode-gamelog';
import { runMapPluginTest, runMapDemo } from './testmode-mapplugin';
import { runHostGuardTest } from './testmode-hostguard';
import { runIndustryAiTest } from './testmode-industry-ai';
import { runIndustryBuildsTest } from './testmode-industry-builds';
import { runIndustryLayoutTest } from './testmode-industry-layout';
import { runIndustryTimeTest } from './testmode-industry-time';
import { runAiChatTest } from './testmode-aichat';
import { runIntelTest, runIntelMarketTest } from './testmode-intel';
import { runMiningLedgerTest } from './testmode-miningledger';
import { runMiningLedgerMarketTest } from './testmode-miningledger-market';
import { runMarketShotsTest } from './testmode-marketshots';
import { runAbyssDemo, runAbyssMarketTest, runAbyssTest } from './testmode-abyss';
import { runMiningOverlayDemo, runMiningOverlayMarketTest, runMiningOverlayTest } from './testmode-miningoverlay';
import { runAiTest, runAiVaultTest } from './testmode-ai';
import { runFitTest } from './testmode-fit';
import { runFitManagerTest } from './testmode-fitmanager';
import { runFitManagerEyeTest } from './testmode-fitmanager-eye';
import { runIndustryEyeTest } from './testmode-industry-eye';
import { runTheraEyeTest } from './testmode-thera-eye';
import { runOt3dEyeTest } from './testmode-ot3d-eye';
import { runAssetsShotsTest } from './testmode-assets-shots';
import { runAssetsHubsTest } from './testmode-assets-hubs';
import { runAssetsHostShotsTest } from './testmode-assets-hostui';
import { runIndustryConsentShotsTest } from './testmode-industry-consent';
import { runWasmCspTest } from './testmode-wasmcsp';
import { runTypeIconsTest } from './testmode-type-icons';
import { runBudgetWasmDemo } from './testmode-budgetwasm';
import { runBudgetIndustryDemo } from './testmode-budgetindustry';

testHooks.crashRenderer = crashRenderer; // PluginHost.crash/crashOverlay get the helper from here, never by import
installSandboxWatch(); // every session reports its renderers' sandbox state; done() fails a run with an unsandboxed one (SB-all-sandboxed)

/** A started mode: what its runner returned (a promise for most, nothing for the synchronous ones). */
export type Hit = { run: unknown };
const hit = (run: unknown): Hit => ({ run });

export const runOzone = runOzoneTest;

/** The modes that need only the sidecar; undefined when `mode` is not one of them. */
export function dispatchCynodMode(mode: string, cynod: Cynod): Hit | undefined {
  switch (mode) {
    case 'sandbox': return hit(runSandboxTest(cynod));
    case 'egress': return hit(runEgressTest(cynod));
    case 'memory': return hit(runMemoryTest(cynod));
    case 'logs': return hit(runLogsTest(cynod));
    case 'api-surface': return hit(runApiSurfaceTest(cynod));
    case 'services': return hit(runServicesTest(cynod));
    case 'clipboard': return hit(runClipboardTest(cynod));
    case 'multiclient': return hit(runMulticlientTest(cynod));
    case 'badges-probe': return hit(runBadgesProbe(cynod));
    case 'multiclient-demo': return hit(runMulticlientDemo(cynod));
    case 'overlay-rect': return hit(runOverlayRectTest());
    case 'updater': return hit(runUpdaterTest());
    case 'stack-margin': return hit(runStackMarginTest());
    case 'market': return hit(runMarketTest(cynod));
    case 'files': return hit(runFilesTest(cynod));
    case 'store': return hit(runStoreTest(cynod));
    case 'store-orphan': return hit(runStoreOrphanChild(cynod));
    case 'multiclient-plugin': return hit(runMcPluginTest(cynod));
    case 'gamelog': return hit(runGamelogTest(cynod));
    case 'map-plugin': return hit(runMapPluginTest(cynod));
    case 'hostguard': return hit(runHostGuardTest(cynod));
    case 'map-packaged': return hit(runMapPluginTest(cynod, true));
    case 'map-demo': return hit(runMapDemo(cynod));
    case 'ai': return hit(runAiTest(cynod));
    case 'ai-vault': return hit(runAiVaultTest(cynod));
    case 'aichat-plugin': return hit(runAiChatTest(cynod));
    case 'industry-ai': return hit(runIndustryAiTest(cynod));
    case 'industry-builds': return hit(runIndustryBuildsTest(cynod));
    case 'industry-layout-wide': return hit(runIndustryLayoutTest(cynod, 'industry-layout-wide'));
    case 'industry-layout-560': return hit(runIndustryLayoutTest(cynod, 'industry-layout-560'));
    case 'industry-layout-420': return hit(runIndustryLayoutTest(cynod, 'industry-layout-420'));
    case 'industry-layout-light': return hit(runIndustryLayoutTest(cynod, 'industry-layout-light'));
    case 'industry-time': return hit(runIndustryTimeTest(cynod));
    case 'intel-plugin': return hit(runIntelTest(cynod));
    case 'miningledger-plugin': return hit(runMiningLedgerTest(cynod));
    case 'abyss-plugin': return hit(runAbyssTest(cynod));
    case 'market-shots': return hit(runMarketShotsTest(cynod)); // opt-in Marketplace screenshot generator (scripts/market-shots.sh); not a test.sh step
    case 'abyss-demo': return hit(runAbyssDemo(cynod)); // the perf step budget-abyss only (test.sh)
    case 'miningoverlay-plugin': return hit(runMiningOverlayTest(cynod));
    case 'miningoverlay-demo': return hit(runMiningOverlayDemo(cynod)); // the perf step budget-mining-overlay only (test.sh)
    case 'fit': return hit(runFitTest(cynod));
    case 'fitmanager': return hit(runFitManagerTest(cynod));
    case 'owner-eye-fit': return hit(runFitManagerEyeTest(cynod)); // opt-in screenshot walk of the shipped Fit manager (scripts/owner-eye.sh fit); not a test.sh step
    case 'owner-eye-thera': return hit(runTheraEyeTest(cynod)); // opt-in (scripts/owner-eye.sh thera); not a test.sh step
    case 'owner-eye-industry': return hit(runIndustryEyeTest(cynod)); // opt-in (scripts/owner-eye.sh industry); not a test.sh step
    case 'owner-eye-ot3d': return hit(runOt3dEyeTest(cynod)); // opt-in screenshot walk of the shipped Multi-client Statuses and Map route menu (scripts/owner-eye.sh ot3d); not a test.sh step
    case 'assets-shots': return hit(runAssetsShotsTest(cynod));
    case 'assets-hubs': return hit(runAssetsHubsTest(cynod));
    case 'wasm-csp': return hit(runWasmCspTest(cynod)); // the `wasm: true` CSP token in pages, Workers and overlays of two fixtures in one host
    case 'type-icons': return hit(runTypeIconsTest(cynod)); // images.typeIcon through a loopback image fake: no request leaves the plugin's origin
    case 'budget-industry': return hit(runBudgetIndustryDemo(cynod)); // the perf step budget-industry only
    case 'budget-wasm': return hit(runBudgetWasmDemo(cynod)); // the perf step budget-wasm only
    default: return undefined;
  }
}

/** The modes that start the product on the test seams; undefined when `mode` is not one of them. */
export function dispatchProductMode(mode: string, start: StartProduct, cynod: Cynod): Hit | undefined {
  switch (mode) {
    case 'tray': return hit(runTrayTest(start));
    case 'ui-shell': return hit(runUiShellTest(start));
    case 'ui-views': return hit(runUiViewsTest(start));
    case 'ui-popout': return hit(runUiPopoutTest(start));
    case 'ui-notify': return hit(runUiNotifyTest(start, cynod));
    case 'ui-pin': return hit(runUiPinTest(start, cynod));
    case 'ui-prompt': return hit(runUiPromptTest(start));
    case 'ui-permwin': return hit(runUiPermwinTest(start));
    case 'ui-esiwrite': return hit(runUiEsiWriteTest(start, cynod));
    case 'ui-shots': return hit(runUiShotsTest(start));
    case 'characters-seam': return hit(runCharactersSeamTest(start));
    case 'ui-characters': return hit(runUiCharactersTest(start));
    case 'ui-onboarding': return hit(runUiOnboardingTest(start));
    case 'owner-eye': return hit(runOwnerEyeTest(start)); // opt-in screenshot walk (scripts/owner-eye.sh); not a test.sh step
    case 'ui-home': return hit(runUiHomeTest(start));
    case 'ui-rail': return hit(runUiRailTest(start));
    case 'idle-frames': return hit(runIdleFramesTest(start)); // a `--perf` step (30 s windows), not a headless gate step
    case 'ui-toastpos': return hit(runUiToastPosTest(start));
    case 'ui-hotkeys': return hit(runUiHotkeysTest(start));
    case 'ui-privacy': return hit(runUiPrivacyTest(start));
    case 'ui-plugins': return hit(runUiPluginsTest(start));
    case 'ui-settings': return hit(runUiSettingsTest(start));
    case 'ui-themes': return hit(runUiThemesTest(start));
    case 'ui-text-size': return hit(runUiTextSizeTest(start));
    case 'ui-market': return hit(runUiMarketTest(start));
    case 'ui-market-sources': return hit(runUiMarketSourcesTest(start));
    case 'intel-market': return hit(runIntelMarketTest(start)); // Intel installed, updated and uninstalled through the Marketplace pages
    case 'miningledger-market': return hit(runMiningLedgerMarketTest(start)); // the Mining Ledger installed, updated and uninstalled through the Marketplace pages
    case 'abyss-market': return hit(runAbyssMarketTest(start)); // the Abyss Overlay installed and uninstalled through the Marketplace pages
    case 'miningoverlay-market': return hit(runMiningOverlayMarketTest(start)); // the Mining Overlay installed and uninstalled through the Marketplace pages
    case 'owner-eye-scout-m46': return hit(runScoutM46EyeTest(start)); // opt-in walk of Map 1.3 with Thera 0.2 (scripts/owner-eye.sh scout-m46); not a test.sh step
    case 'owner-eye-sources': return hit(runSourcesEyeTest(start)); // opt-in screenshot walk of the private plugin sources (scripts/owner-eye.sh sources); not a test.sh step
    case 'ui-updates': return hit(runUiUpdatesTest(start));
    case 'e2e-esi': return hit(runE2eEsiTest(start, cynod));
    case 'assets-host-shots': return hit(runAssetsHostShotsTest(start));
    case 'industry-consent-shots': return hit(runIndustryConsentShotsTest(start)); // the structure markets optional-only update dialog; not a test.sh step
    case 'process-model': return hit(runProcessModelTest(start));
    default: return undefined;
  }
}
