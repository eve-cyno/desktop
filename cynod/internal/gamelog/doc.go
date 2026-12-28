// Package gamelog finds, tails and parses EVE Online game log files. It is the
// foundation for later desktop overlays (mining, Abyss).
//
// What it does: locate the log folders on the local machine (Locate), list and
// name log files per character (ListFiles, NewestPerCharacter, ReadHeader),
// follow the newest file per character by polling (Tailer), and turn Gamelog
// lines into typed events (Parser).
//
// What it deliberately does not do: it is display-only and read-only. It never
// writes, moves or deletes log files, never sends input to the game client,
// never reads game memory, and never uploads anything. It must stay in the desktop
// app and is never exposed over the network.
//
// Formats are undocumented by FC. The English-client wording lives in one
// place (wording.go); wordings that were not confirmed against real logs are
// marked "UNVERIFIED" there and the parser stays tolerant: anything it does not
// recognise becomes KindUnknown with the raw line preserved.
package gamelog
