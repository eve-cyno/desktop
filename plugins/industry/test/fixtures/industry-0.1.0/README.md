# Industry 0.1.0 store modules (downgrade fixture)

`store/*.js` are the compiled store modules of the released Industry 0.1.0, copied byte for byte from
`dev.evecyno.industry-0.1.0.zip` (where they sit at `store/`), the archive whose sha256
`9a0cc3c425ecae67e91995529560fdcb30ee4bc6dfff81df724b613aae714284` the plugin registry entry
`dev.evecyno.industry.json` (version 0.1.0, released 2026-12-07) pins.

`test/store.test.ts` opens a store written by the current code with these modules, to prove that a user who goes back to 0.1.0
keeps their data: 0.1.0 leaves a key it does not own (for example `market`) alone and quarantines nothing.

Never edit these files. They import only each other; nothing compiles or lints them (the tsconfig has no `allowJs`).

| file | sha256 |
| --- | --- |
| budget.js | 4e78ea29c0f60856a9561b5ecfa1658ca4e981894acc0c7f3122dd770110e202 |
| isk.js | f98bc31102a0109a41321529523e39324beb974e99891bcd3f93d23d3c2e1811 |
| keys.js | c3fae6849fd6976832fe08d01c38e13fe751f10fd92097ae1ad8be80232ebead |
| migrate.js | 982fae123ac356db16d81cd32cba38e4b439700b03cc645c86cc6fdd961314b5 |
| schema.js | 71c3b53f15ca373dbcdcab75767ef6318cf580058ace11ce159778062aa4e340 |
| stages.js | 9f994de85fd8a8264a0b1ffc60f18c9c246e6c2ee3bc2326a98b45e1e291ba03 |
| store.js | 23aa74233c497d7b97c47879243be9d8e629e27d62a4080411d86d6252267549 |
| uuid7.js | c5bd9c50fab4448fa2257fcc8636221268401c58f86fae350c88393135e88faa |
| validate.js | 09b2553d9b6c2ce6e18e70ed8d11af586ff4b1641a20f43995ea6189255bab78 |
