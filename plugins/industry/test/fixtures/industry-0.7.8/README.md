# Projects as Industry 0.7.8 stored them

Each file is the plugin storage after the 0.7.8 wizard (commit `44d770c2f`) created one project with the real engine (2.6.1). The pilots and
the structures are those of the build in `test/one-pilot.test.ts` with `priced: true`: every item has its hub estimate and no order book
was read, so each stored total is an estimate. 0.7.8 does not say so. `test/estimate-mark.test.ts` opens the files.

- `ishtar-1.json` (`ISHTAR_1`): one Ishtar for one pilot, 42 jobs, 680,367 s, 4,401,551,638.68 ISK.
- `revelation-3.json` (`REVELATION_3`): one Revelation for three pilots, 64 jobs, 3,154,825 s, 18,425,599,911.24 ISK.

Never edit the files: they stand for the projects users have.
