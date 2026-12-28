# Projects as Industry 0.7.9 stored them

Each file is the plugin storage after the 0.7.9 wizard (commit `367a971af`) created one project with the real engine (2.6.1). The pilots and
the structures are those of the build in `test/one-pilot.test.ts` with `priced: true`: every item has its hub estimate and no order book
was read, so each stored total is an estimate. 0.7.9 does not say so. `test/estimate-mark.test.ts` opens the files.

- `ishtar-1.json` (`ISHTAR_1`): one Ishtar for one pilot, 42 jobs, 680,367 s, 4,401,551,638.68 ISK.
- `revelation-3.json` (`REVELATION_3`): one Revelation for three pilots, 64 jobs, 3,154,825 s, 18,425,599,911.24 ISK.

Never edit the files: they stand for the projects users have.

## Store modules (downgrade fixture)

`store/*.js` and `facilities/label.js` (which `store/validate.js` imports) are the store modules of 0.7.9, copied byte for byte from
`build/src/` after `node plugins/industry/scripts/build.mjs` at that commit. The test opens a store of this build with them, to prove that a
user who goes back to 0.7.9 keeps their data: 0.7.9 refuses the store and changes no key. Nothing compiles or lints them.

| file | sha256 |
| --- | --- |
| facilities/label.js | cccee91da1610f278973b3c0ac1dc22d5aa4cd5291f3e3b9ebf7c7e829a71923 |
| store/budget.js | 4e78ea29c0f60856a9561b5ecfa1658ca4e981894acc0c7f3122dd770110e202 |
| store/isk.js | f98bc31102a0109a41321529523e39324beb974e99891bcd3f93d23d3c2e1811 |
| store/keys.js | d18d923125ec457f650963b3dd9357feb4a6a3d6e615778a8865e29e7d1e0301 |
| store/migrate.js | 2676b2bd0f2db430699ab9f97636a8eabfeadc7c5181153bf46f5e48819fcb55 |
| store/schema.js | e545544f1dad6bcf777c6e3ba360785bad3c64a7a0c71a727ea9efd155295701 |
| store/stages.js | 9f994de85fd8a8264a0b1ffc60f18c9c246e6c2ee3bc2326a98b45e1e291ba03 |
| store/store.js | aada7dd4335a0c1fe637f8a7adc9b1ef9ff72b729542b513c040967e1abba074 |
| store/uuid7.js | c5bd9c50fab4448fa2257fcc8636221268401c58f86fae350c88393135e88faa |
| store/validate.js | 117281163eb275b2f66fa57dfe2946044240688af5426104def4050b37a93c14 |
