// A real Abyssal run (three rooms, Drifter names written plain), reduced to its combat lines with NPC names: the date and the clock moved
// (the spacing kept), every damage amount above 0 set to 100, the weapon, module and drone names, every notify line and every other line
// dropped. Used by the regression test for the plain Drifter names.
// Seconds are counted from the first line (12:00:00): rooms open at 0, 222 (12:03:42) and 442 (12:07:22) by the NPCs that arrive.
export const REAL_PLAIN_LOG = `
[ 2026.01.01 12:00:00 ] (combat) 0 from Marker Enforcer Disparu Troop - Hits
[ 2026.01.01 12:00:00 ] (combat) 0 from Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:00 ] (combat) 0 from Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:00 ] (combat) 0 from Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:00 ] (combat) 0 from Assault Enforcer Disparu Troop - Hits
[ 2026.01.01 12:00:26 ] (combat) 100 from Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:26 ] (combat) 100 from Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:29 ] (combat) 100 from Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:29 ] (combat) 100 from Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:31 ] (combat) 100 from Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:32 ] (combat) 100 to Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:32 ] (combat) 100 to Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:36 ] (combat) Your weapon misses Marker Pacifier Disparu Troop completely
[ 2026.01.01 12:00:36 ] (combat) 100 to Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:37 ] (combat) 100 from Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:37 ] (combat) 100 from Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:38 ] (combat) 100 from Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:39 ] (combat) 100 from Assault Enforcer Disparu Troop - Hits
[ 2026.01.01 12:00:39 ] (combat) 100 to Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:40 ] (combat) 100 to Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:44 ] (combat) 100 to Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:44 ] (combat) 100 to Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:45 ] (combat) 100 from Assault Enforcer Disparu Troop - Hits
[ 2026.01.01 12:00:46 ] (combat) 100 from Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:47 ] (combat) 100 from Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:48 ] (combat) 100 from Marker Enforcer Disparu Troop - Hits
[ 2026.01.01 12:00:48 ] (combat) 100 to Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:49 ] (combat) 100 to Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:49 ] (combat) 100 to Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:52 ] (combat) 100 to Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:53 ] (combat) 100 to Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:55 ] (combat) 100 from Marker Enforcer Disparu Troop - Hits
[ 2026.01.01 12:00:57 ] (combat) 100 to Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:58 ] (combat) 100 from Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:58 ] (combat) 100 to Marker Pacifier Disparu Troop - Hits
[ 2026.01.01 12:00:59 ] (combat) 100 from Assault Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:03 ] (combat) 100 to Assault Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:04 ] (combat) 100 to Marker Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:04 ] (combat) 100 to Assault Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:07 ] (combat) 100 to Assault Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:08 ] (combat) 100 to Marker Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:08 ] (combat) 100 to Assault Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:10 ] (combat) 100 from Marker Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:11 ] (combat) 100 to Assault Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:12 ] (combat) 100 to Assault Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:14 ] (combat) 100 from Assault Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:14 ] (combat) 100 to Marker Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:15 ] (combat) 100 to Assault Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:16 ] (combat) 100 to Assault Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:19 ] (combat) 100 to Marker Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:19 ] (combat) 100 to Assault Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:20 ] (combat) 100 to Assault Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:23 ] (combat) 100 to Assault Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:24 ] (combat) 100 to Marker Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:24 ] (combat) 100 to Assault Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:26 ] (combat) 100 from Marker Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:27 ] (combat) 100 from Assault Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:27 ] (combat) 100 to Assault Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:28 ] (combat) 100 to Assault Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:29 ] (combat) 100 to Marker Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:31 ] (combat) 100 to Assault Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:34 ] (combat) 100 to Marker Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:38 ] (combat) 100 from Marker Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:39 ] (combat) 100 to Marker Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:40 ] (combat) 100 to Marker Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:43 ] (combat) 100 to Marker Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:44 ] (combat) 100 to Marker Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:47 ] (combat) 100 to Marker Enforcer Disparu Troop - Hits
[ 2026.01.01 12:01:48 ] (combat) 100 to Marker Enforcer Disparu Troop - Hits
[ 2026.01.01 12:03:31 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:03:31 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:03:35 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:03:35 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:03:35 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:03:39 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:03:39 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:03:40 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:03:42 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:03:42 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:03:42 ] (combat) 100 from Starving Vedmak - Hits
[ 2026.01.01 12:03:42 ] (combat) 100 from Starving Vedmak - Hits
[ 2026.01.01 12:03:42 ] (combat) 100 from Starving Damavik - Hits
[ 2026.01.01 12:03:43 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:03:43 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:03:45 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:03:45 ] (combat) 100 from Starving Damavik - Hits
[ 2026.01.01 12:03:45 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:03:45 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:03:47 ] (combat) Starving Vedmak misses you completely
[ 2026.01.01 12:03:47 ] (combat) 100 from Starving Vedmak - Hits
[ 2026.01.01 12:03:47 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:03:47 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:03:49 ] (combat) 100 from Starving Damavik - Hits
[ 2026.01.01 12:03:49 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:03:49 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:03:50 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:03:51 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:03:51 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:03:52 ] (combat) 100 from Starving Vedmak - Hits
[ 2026.01.01 12:03:52 ] (combat) 100 from Starving Vedmak - Hits
[ 2026.01.01 12:03:52 ] (combat) 100 from Starving Damavik - Hits
[ 2026.01.01 12:03:52 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:03:52 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:03:55 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:03:55 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:03:55 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:03:56 ] (combat) 100 from Starving Damavik - Hits
[ 2026.01.01 12:03:56 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:03:56 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:03:57 ] (combat) 100 from Starving Vedmak - Hits
[ 2026.01.01 12:03:57 ] (combat) 100 from Starving Vedmak - Hits
[ 2026.01.01 12:03:59 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:03:59 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:03:59 ] (combat) 100 from Starving Damavik - Hits
[ 2026.01.01 12:03:59 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:03:59 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:00 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:04:02 ] (combat) 100 from Starving Vedmak - Hits
[ 2026.01.01 12:04:02 ] (combat) 100 from Starving Vedmak - Hits
[ 2026.01.01 12:04:03 ] (combat) 100 from Starving Damavik - Hits
[ 2026.01.01 12:04:03 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:03 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:03 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:04:03 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:04:04 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:04:06 ] (combat) 100 from Starving Damavik - Hits
[ 2026.01.01 12:04:06 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:07 ] (combat) 100 from Starving Vedmak - Hits
[ 2026.01.01 12:04:07 ] (combat) 100 from Starving Vedmak - Hits
[ 2026.01.01 12:04:07 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:04:09 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:04:10 ] (combat) 100 from Starving Damavik - Hits
[ 2026.01.01 12:04:10 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:12 ] (combat) 100 from Starving Vedmak - Hits
[ 2026.01.01 12:04:12 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:13 ] (combat) 100 from Starving Damavik - Hits
[ 2026.01.01 12:04:13 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:14 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:04:16 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:04:17 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:04:17 ] (combat) 100 from Starving Damavik - Hits
[ 2026.01.01 12:04:17 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:17 ] (combat) 100 from Starving Vedmak - Hits
[ 2026.01.01 12:04:19 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:04:20 ] (combat) 100 from Starving Damavik - Hits
[ 2026.01.01 12:04:20 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:20 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:04:21 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:04:22 ] (combat) 100 from Starving Vedmak - Hits
[ 2026.01.01 12:04:24 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:04:24 ] (combat) 100 from Starving Damavik - Hits
[ 2026.01.01 12:04:24 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:24 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:04:25 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:04:27 ] (combat) 100 from Starving Vedmak - Hits
[ 2026.01.01 12:04:27 ] (combat) 100 from Starving Damavik - Hits
[ 2026.01.01 12:04:27 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:28 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:04:29 ] (combat) 100 to Starving Vedmak - Hits
[ 2026.01.01 12:04:30 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:31 ] (combat) 100 from Starving Damavik - Hits
[ 2026.01.01 12:04:31 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:33 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:34 ] (combat) 100 from Starving Damavik - Hits
[ 2026.01.01 12:04:34 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:35 ] (combat) 100 to Starving Damavik - Hits
[ 2026.01.01 12:04:35 ] (combat) 100 to Starving Damavik - Hits
[ 2026.01.01 12:04:38 ] (combat) 100 from Starving Damavik - Hits
[ 2026.01.01 12:04:38 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:39 ] (combat) 100 to Starving Damavik - Hits
[ 2026.01.01 12:04:40 ] (combat) 100 to Starving Damavik - Hits
[ 2026.01.01 12:04:41 ] (combat) 100 from Starving Damavik - Hits
[ 2026.01.01 12:04:41 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:43 ] (combat) 100 to Starving Damavik - Hits
[ 2026.01.01 12:04:45 ] (combat) 100 to Starving Damavik - Hits
[ 2026.01.01 12:04:45 ] (combat) 100 from Starving Damavik - Hits
[ 2026.01.01 12:04:45 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:46 ] (combat) 100 to Starving Damavik - Hits
[ 2026.01.01 12:04:47 ] (combat) 100 to Starving Damavik - Hits
[ 2026.01.01 12:04:48 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:48 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:50 ] (combat) 100 to Striking Damavik - Hits
[ 2026.01.01 12:04:52 ] (combat) 100 to Striking Damavik - Hits
[ 2026.01.01 12:04:52 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:54 ] (combat) 100 to Striking Damavik - Hits
[ 2026.01.01 12:04:54 ] (combat) 100 to Striking Damavik - Hits
[ 2026.01.01 12:04:54 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:55 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:56 ] (combat) 100 to Striking Damavik - Hits
[ 2026.01.01 12:04:57 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:04:58 ] (combat) 100 to Striking Damavik - Hits
[ 2026.01.01 12:04:59 ] (combat) 100 to Striking Damavik - Hits
[ 2026.01.01 12:04:59 ] (combat) Striking Damavik misses you completely
[ 2026.01.01 12:05:00 ] (combat) 100 to Striking Damavik - Hits
[ 2026.01.01 12:05:02 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:05:04 ] (combat) 100 to Striking Damavik - Hits
[ 2026.01.01 12:05:06 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:05:07 ] (combat) Your weapon misses Striking Damavik completely
[ 2026.01.01 12:05:08 ] (combat) 100 to Striking Damavik - Hits
[ 2026.01.01 12:05:09 ] (combat) 100 to Striking Damavik - Hits
[ 2026.01.01 12:05:09 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:05:11 ] (combat) 100 to Striking Damavik - Hits
[ 2026.01.01 12:05:12 ] (combat) 100 to Striking Damavik - Hits
[ 2026.01.01 12:05:13 ] (combat) 100 from Striking Damavik - Hits
[ 2026.01.01 12:05:14 ] (combat) 100 to Striking Damavik - Hits
[ 2026.01.01 12:07:22 ] (combat) Scylla Tyrannos misses you completely
[ 2026.01.01 12:07:22 ] (combat) Scylla Tyrannos misses you completely
[ 2026.01.01 12:07:23 ] (combat) Ephialtes Lancer misses you completely
[ 2026.01.01 12:07:23 ] (combat) 100 from Karybdis Tyrannos - Hits
[ 2026.01.01 12:07:23 ] (combat) Ephialtes Lancer misses you completely
[ 2026.01.01 12:07:27 ] (combat) Scylla Tyrannos misses you completely
[ 2026.01.01 12:07:27 ] (combat) Scylla Tyrannos misses you completely
[ 2026.01.01 12:07:27 ] (combat) Ephialtes Lancer misses you completely
[ 2026.01.01 12:07:27 ] (combat) Ephialtes Lancer misses you completely
[ 2026.01.01 12:07:28 ] (combat) 100 from Karybdis Tyrannos - Hits
[ 2026.01.01 12:07:31 ] (combat) Ephialtes Lancer misses you completely
[ 2026.01.01 12:07:31 ] (combat) Ephialtes Lancer misses you completely
[ 2026.01.01 12:07:32 ] (combat) Scylla Tyrannos misses you completely
[ 2026.01.01 12:07:32 ] (combat) Scylla Tyrannos misses you completely
[ 2026.01.01 12:07:33 ] (combat) 100 from Karybdis Tyrannos - Hits
[ 2026.01.01 12:07:34 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:07:35 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:07:35 ] (combat) 100 to Scylla Tyrannos - Hits
[ 2026.01.01 12:07:35 ] (combat) 100 to Scylla Tyrannos - Hits
[ 2026.01.01 12:07:35 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:07:35 ] (combat) Ephialtes Lancer misses you completely
[ 2026.01.01 12:07:37 ] (combat) Scylla Tyrannos misses you completely
[ 2026.01.01 12:07:37 ] (combat) Scylla Tyrannos misses you completely
[ 2026.01.01 12:07:38 ] (combat) Karybdis Tyrannos misses you completely
[ 2026.01.01 12:07:39 ] (combat) 100 to Scylla Tyrannos - Hits
[ 2026.01.01 12:07:39 ] (combat) 100 to Scylla Tyrannos - Hits
[ 2026.01.01 12:07:39 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:07:39 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:07:40 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:07:42 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:07:42 ] (combat) 100 to Scylla Tyrannos - Hits
[ 2026.01.01 12:07:42 ] (combat) Scylla Tyrannos misses you completely
[ 2026.01.01 12:07:42 ] (combat) Scylla Tyrannos misses you completely
[ 2026.01.01 12:07:43 ] (combat) 100 to Scylla Tyrannos - Hits
[ 2026.01.01 12:07:43 ] (combat) 100 to Scylla Tyrannos - Hits
[ 2026.01.01 12:07:43 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:07:43 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:07:43 ] (combat) Karybdis Tyrannos misses you completely
[ 2026.01.01 12:07:46 ] (combat) 100 to Scylla Tyrannos - Hits
[ 2026.01.01 12:07:46 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:07:47 ] (combat) Your weapon misses Scylla Tyrannos completely
[ 2026.01.01 12:07:47 ] (combat) 100 to Scylla Tyrannos - Hits
[ 2026.01.01 12:07:47 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:07:47 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:07:47 ] (combat) 100 from Scylla Tyrannos - Hits
[ 2026.01.01 12:07:47 ] (combat) 100 from Scylla Tyrannos - Hits
[ 2026.01.01 12:07:48 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:07:48 ] (combat) Karybdis Tyrannos misses you completely
[ 2026.01.01 12:07:49 ] (combat) 100 to Scylla Tyrannos - Hits
[ 2026.01.01 12:07:51 ] (combat) 100 to Scylla Tyrannos - Hits
[ 2026.01.01 12:07:51 ] (combat) 100 to Scylla Tyrannos - Hits
[ 2026.01.01 12:07:51 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:07:51 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:07:52 ] (combat) 100 from Scylla Tyrannos - Hits
[ 2026.01.01 12:07:53 ] (combat) Karybdis Tyrannos misses you completely
[ 2026.01.01 12:07:54 ] (combat) 100 to Scylla Tyrannos - Hits
[ 2026.01.01 12:07:55 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:07:56 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:07:56 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:07:57 ] (combat) 100 from Scylla Tyrannos - Hits
[ 2026.01.01 12:07:58 ] (combat) Karybdis Tyrannos misses you completely
[ 2026.01.01 12:07:59 ] (combat) 100 to Scylla Tyrannos - Hits
[ 2026.01.01 12:07:59 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:08:02 ] (combat) Scylla Tyrannos misses you completely
[ 2026.01.01 12:08:03 ] (combat) 100 to Scylla Tyrannos - Hits
[ 2026.01.01 12:08:03 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:08:03 ] (combat) Karybdis Tyrannos misses you completely
[ 2026.01.01 12:08:03 ] (combat) 100 to Ephialtes Lancer - Hits
[ 2026.01.01 12:08:06 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:08:07 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:08:07 ] (combat) 100 from Scylla Tyrannos - Hits
[ 2026.01.01 12:08:07 ] (combat) 100 to Ephialtes Lancer - Hits
[ 2026.01.01 12:08:08 ] (combat) 100 to Scylla Tyrannos - Hits
[ 2026.01.01 12:08:08 ] (combat) Karybdis Tyrannos misses you completely
[ 2026.01.01 12:08:11 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:08:11 ] (combat) 100 to Ephialtes Lancer - Hits
[ 2026.01.01 12:08:12 ] (combat) 100 to Ephialtes Lancer - Hits
[ 2026.01.01 12:08:12 ] (combat) 100 from Scylla Tyrannos - Hits
[ 2026.01.01 12:08:13 ] (combat) 100 to Scylla Tyrannos - Hits
[ 2026.01.01 12:08:13 ] (combat) Karybdis Tyrannos misses you completely
[ 2026.01.01 12:08:15 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:08:15 ] (combat) 100 to Ephialtes Lancer - Hits
[ 2026.01.01 12:08:16 ] (combat) Your weapon misses Ephialtes Lancer completely
[ 2026.01.01 12:08:17 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:08:18 ] (combat) Karybdis Tyrannos misses you completely
[ 2026.01.01 12:08:19 ] (combat) 100 from Ephialtes Lancer - Hits
[ 2026.01.01 12:08:19 ] (combat) 100 to Ephialtes Lancer - Hits
[ 2026.01.01 12:08:22 ] (combat) 100 to Ephialtes Lancer - Hits
[ 2026.01.01 12:08:23 ] (combat) Karybdis Tyrannos misses you completely
[ 2026.01.01 12:08:28 ] (combat) Karybdis Tyrannos misses you completely
[ 2026.01.01 12:08:29 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:08:31 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:08:31 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:08:33 ] (combat) Karybdis Tyrannos misses you completely
[ 2026.01.01 12:08:34 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:08:35 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:08:35 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:08:38 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:08:38 ] (combat) Karybdis Tyrannos misses you completely
[ 2026.01.01 12:08:39 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:08:39 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:08:43 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:08:43 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:08:43 ] (combat) Karybdis Tyrannos misses you completely
[ 2026.01.01 12:08:44 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:08:47 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:08:47 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:08:48 ] (combat) Karybdis Tyrannos misses you completely
[ 2026.01.01 12:08:49 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:08:51 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:08:51 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:08:53 ] (combat) Karybdis Tyrannos misses you completely
[ 2026.01.01 12:08:55 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:08:55 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:08:55 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:08:58 ] (combat) Karybdis Tyrannos misses you completely
[ 2026.01.01 12:08:59 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:08:59 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:01 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:03 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:03 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:03 ] (combat) Karybdis Tyrannos misses you completely
[ 2026.01.01 12:09:06 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:07 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:07 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:08 ] (combat) Karybdis Tyrannos misses you completely
[ 2026.01.01 12:09:11 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:11 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:11 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:13 ] (combat) 100 from Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:15 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:15 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:16 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:18 ] (combat) Karybdis Tyrannos misses you completely
[ 2026.01.01 12:09:19 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:19 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:21 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:23 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:23 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:23 ] (combat) 100 from Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:27 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:27 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:28 ] (combat) Karybdis Tyrannos misses you completely
[ 2026.01.01 12:09:31 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:31 ] (combat) 100 to Karybdis Tyrannos - Hits
[ 2026.01.01 12:09:39 ] (combat) 100 to Ephialtes Lancer - Hits
[ 2026.01.01 12:09:39 ] (combat) 100 to Ephialtes Lancer - Hits
[ 2026.01.01 12:09:43 ] (combat) 100 to Ephialtes Lancer - Hits
`;
