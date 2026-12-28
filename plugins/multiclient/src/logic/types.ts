// The plugin's data model. Plain data only: everything here survives JSON and structured clone.
export type Rect = { x: number; y: number; width: number; height: number };
export type Size = { width: number; height: number };
export type CharKey = string; // /^[0-9a-f]{32}$/
export type OverlayKey = CharKey | `login:${number}` | `other:${string}:${number}`;
export type Anchor9 = 'tl' | 't' | 'tr' | 'l' | 'c' | 'r' | 'bl' | 'b' | 'br';
export type WindowLite = { id: number; kind: 'client' | 'login' | 'other'; key: string | null; character?: string; characterId?: number; windowClass?: string; active: boolean; minimized: boolean; bounds: Rect };
export type DisplayLite = { id: number; bounds: Rect; scaleFactor: number };
export type GlobalSettings = { snap: boolean; zoomOnHover: boolean; zoomFactor: number; hideDelayMs: number };
export type StatusLook = 'chip' | 'strip' | 'badges';
export interface CycleGroup { id: string; name: string; members: CharKey[]; forward: string[]; backward: string[]; includeLogin: boolean }
/** The plugin's part of a host character group ("linked group"), kept per profile by host group id: the user's cycle order and the hotkeys. Members and name come from the host. */
export interface LinkedOverride { host: string; name: string; order: CharKey[]; forward: string[]; backward: string[] }
/** A screen region the user draws on the settings page; docked overlays are tiled inside `rect` (DIP). Which display it sits on is the UI/host check, not part of the shape. */
export interface Region { id: string; name: string; rect: Rect }
export interface Profile {
  v: 1; id: string; name: string; accent: string; // accent #rrggbb
  size: Size; sizes: Record<string, Size>; // per CharKey and 'login'
  label: { show: boolean; anchor: Anchor9; color: string; font: string; px: number; bg: string; bgOpacity: number;
    outlineColor?: string; outlineWidth?: number }; // outline: integer px 0..4; absent or 0 = none, then neither field is written
  highlight: { on: boolean; width: number; color: string; perChar: Record<CharKey, string> };
  hide: { activeClient: boolean; onlyWhenEveActive: boolean; login: boolean; chars: CharKey[] };
  opacity: number; locked: boolean; zoomAnchor: Anchor9; layoutMode: 'flat' | 'perActive';
  groups: CycleGroup[];
  zoomAnchors?: Record<CharKey, Anchor9>; // per character; absent = the profile's zoomAnchor; CharKeys only, written only when not empty
  placeholder?: { all: boolean; color: string; chars: Record<CharKey, string> }; // colour box instead of the live preview; written only when it differs from all false, default colour, no chars
  linked?: LinkedOverride[]; // absent = none; written only when not empty, so a profile of the 0.1.0 shape reads and saves unchanged
  regions?: Region[]; // absent = none; written only when not empty, so a profile of the 0.1.0 shape reads and saves unchanged
  regionOf?: Record<OverlayKey, string>; // overlay key -> region id (the overlay's dock); absent = none; written only when not empty
  look: StatusLook; // how a thumbnail shows its client's log status; old stored profiles read as chip
  bindings: { activate: Record<CharKey, string[]>; loginCycle: string[]; minimizeAll: string[]; toggleHide: string[]; focusUrgent: string[]; undo?: string[]; restorePositions?: string[] }; // undo, restorePositions: absent = none; written only when not empty
  other?: { show: boolean }; // row 2: thumbnails of the windows of the user's extra window classes; absent = off (the 0.1.0 shape), written only when on
  hotkeyTrigger?: 'release'; // row 73: every hotkey fires when its key goes up; absent = on press (the 0.1.0 shape), never written as 'press'
}
