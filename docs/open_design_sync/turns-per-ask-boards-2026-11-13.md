# Turns per ask: design boards (2026-11-13)

Design of 2026-11-13. This note only documents the boards.

## Decisions drawn

- Placement: one line inside the AI Chat row of "Plugins that use AI" (label, select, one-line hint). The seventh-column placement was dropped.
- Label "Turns per ask". The value applies on every provider. The select is disabled only when AI is off for AI Chat, never by provider.
- Values 6, 12, 16; 12 is the default and picking it again removes the stored field. No Reset link.
- Hints: 6 "Fewer turns: quick questions."; 12 "Default."; 16 "More turns: large selections."
- Note under the table: "Turns per ask caps the model turns one AI Chat ask may take before it must answer. Each turn may call data tools. It applies to every provider; with Claude Code, one turn is one Claude Code turn. A change applies to asks started after it."
- Result lines in the hint position: "Saved. New AI Chat asks take at most {n} turns." (12: "... at most 12 turns, the default."), role=status; "Could not save. Turns per ask stays at {old}.", role=alert.
- A11y: aria-disabled on the select itself, aria-describedby the hint, aria-expanded true or false.

## States

Default, menu open, disabled (AI off), changed to 16, changed back to 12, save failed; narrow: default, menu open, disabled, changed, failed. Each has a light (Latte) twin with the suffix -l.

## Source

Board `desktop-host-settings-ai-turns-html-2026-11-13.html` (existing host classes only, no new CSS).

## Known limit

Under Latte, `.sel` and `.inp` use a literal rgba(0,0,0,.35) background, so the select reads at about 2.5:1 on the Latte boards. This needs a design-system fix.
