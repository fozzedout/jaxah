# Airis OS — Design Document

> Status (2026-11-14): Airis OS **is the whole site**, served by one
> Cloudflare Worker (`wrangler.jsonc`, `worker.js`) with the repo root as
> static assets. **The rules live in `/airis.contract.json`** — manifest
> schema, app conventions, sandbox, CSP, bridge, actions, install records,
> Worker routes, tests. Where this document disagrees with the contract, the
> contract wins; this file keeps the design reasoning and history.
>
> Principle: agent-friendly, not AI-first. The OS is a shared room — a human
> and an agent act on the same surface through one action registry, every
> action lands in one visible trail with its actor, and the whole state is
> plain JSON (`window.airis.state()`). Session (`apps/session.html`) is a
> blank, bring-your-own-key live agent. Its provider presets are data
> (`manifest.json` → session `settings.presets`) and each says how it is
> reached: **proxy** or **direct** (`contract → sessionPreset`). OpenCode Go
> is proxy: the Worker's `/api/go` route is a same-origin passthrough because
> opencode.ai answers a CORS preflight with HTTP 404 and no
> `access-control-*` headers (measured 2026-11-14, both
> `/zen/go/v1` and `/inference/go/openai/v1`), so no browser can call it.
> The strip shows provider names only — never `opencode.ai`, `/api/go` or any
> other URL; only the "Custom endpoint" preset has a Base URL box. OpenRouter is direct: its preflight answers HTTP 204 with
> `access-control-allow-origin: *`, so the browser calls
> `https://openrouter.ai/api/v1` itself (fixed, not shown). Apps install as records in localStorage (code included), export
> as one JSON bundle and import back — no accounts, no server storage.
>
> Sections 1–6 below describe the v1 shell; paths that said `/os/` now live
> at the root (`/os/*` 301-redirects).

## 1. Presence hierarchy: persona, terminal floor, prompt marker

**Persona is Airis's full presence. The terminal floor is her standalone
fallback. The orb is only a prompt marker, never her body.**

1. **Persona (full presence).** `/os/apps/persona.html` is the deliberate,
   named surface for meeting Airis. Its scripted answer is exactly
   `I'm scripted, not live.` The Ask and Speak controls play a matching
   canned recording from `/os/assets/airis-scripted.mp3`; Stop interrupts
   it. The recording was generated offline with eSpeak NG (`en-gb+f3`),
   then encoded as MP3. No speech service or browser speech synthesis runs
   alongside it. She is a resident persona, explicitly not a live AI.
2. **Terminal floor (standalone fallback).** A direct text input and Airis's
   typed replies share one pane. A small breathing dot marks the input
   prompt. This is a usable local conversation and command surface even
   when the shell script is missing, invalid, or throws, or the manifest
   cannot load. Its replies are a tiny scripted rule set, not live AI.
3. **Orb (summon widget only).** The single quiet breathing orb
   (`#presence-orb`) is the summon widget at every width, sitting low
   bottom-right on desktop and fixed bottom-right just above the rocker on
   phone (44px hit target); click or tap opens Summon. It identifies an
   invitation to type; it does not represent Airis's body or float over app
   work. The terminal has its own independent prompt dot. Reduced-motion
   settings stop breathing.

The **Whisper Strip** is a quiet, single-line contextual caption with a
visible reason. It fades after about eight seconds, never scrolls or stacks,
and stays behind app windows. The **Summon** (`⌘K` / `Ctrl+K`, or the orb) is an app and command palette.
It can launch apps, change the theme, and enter the terminal; it is not
Airis's full presence.

Nothing opens proactively over an app's work area. Persona and Summon open
on request. The current Lexfall whisper is explicitly labelled as a demo
triggered by closing the app, not a claim that the shell read a game score.

## 2. Architecture: independent floor / shell / manifest / app

```
index.html — terminal visible by default; OS chrome hidden until ready
├ terminal.css + terminal.js — independent input, replies, app links, guards
└ shell.css + shell.js — OS chrome, window manager, routing
  ├ manifest.json — app inventory
  └ sandboxed iframe per app — Persona, To Do, existing standalone pages
```

- **Floor.** `terminal.js` loads before `shell.js`, binds its own form and
  keyboard door, and installs failure guards. It does not call shell
  functions or fetch the manifest. Its CSS is separate from shell styling.
  It owns `window.AirisTerminal`; the shell only signals `ready(apps)`,
  `show(reason)`, or `fail(reason)` through that small interface.
- **Shell.** Owns OS chrome, focus, theming, the focus slope (desktop and the
  phone plane) and Program Manager, the phone rocker, app routing
  (`#app/<id>`), and sandbox creation. It reveals the OS only
  after the manifest and initial rendering succeed. It ships no app code.
- **Manifest (`manifest.json`).** The install database includes
  `{ id, name, title, icon, url, category, description }` plus size,
  desktop layout and visibility hints (`phone` and `pinned` are legacy fields
  the shell ignores). Empty, invalid, or
  unavailable manifests leave the terminal usable. Hidden dev apps remain
  discoverable through the terminal's app list.
- **Apps.** Standalone pages loaded in
  `<iframe sandbox="allow-scripts">`. Without `allow-same-origin`, apps have
  opaque origins and cannot access shell DOM or storage. Privileges go
  through the postMessage bridge defined in the contract. Local app URLs are relative to `/`. Lexfall opens standalone
  in its own browser tab at `https://lexfall.com` because the site sends
  `frame-ancestors 'none'`, which forbids embedding.

The sandbox bounds each app to its own rectangle. The shell CSP limits
scripts, assets, media, and connections to the static site. Its frame policy
still allows Lexfall, but the manifest launches it standalone rather than in
an external frame. The shell adds no auth or backend.

## 3. Terminal fallback: the floor everything stands on

**What it is.** A dependency-free local terminal with direct text entry,
scripted Airis replies typed in the same pane, and a small breathing prompt
dot. It supports `hello`, `who are you`, `help`, `ls`, `open <id>`, `about`,
`theme dark|light`, `clear`, and `exit`. Reply text is inserted as text, not
interpreted as HTML. Reduced motion shows each reply without typing animation.

**What survives.** The terminal markup is visible before shell startup.
Its independent runtime handles a failed script load, parse error, early or
later uncaught shell error, and unhandled rejection. The shell reports
manifest/initial-render failures directly to it. If `shell.js` cannot run,
the terminal still accepts input and replies. A baked-in app list means
`ls` still supplies real links and `open <id>` navigates directly to the
standalone page without the shell or hash router. A successful shell boot
updates that list from the manifest; unavailable storage is harmless.

**How to reach it.** Summon command `terminal`, a bare backtick when not
editing text, Control or Command plus backtick when typing, `?terminal=1`,
or `#terminal`.
`exit` or the shortcut returns to a successfully booted shell; if the shell
has failed, Airis explains that the terminal is still available and stays
put. The form also has a Send button for touch use. With JavaScript disabled,
a separate static app-link list remains available; interactive replies
require the independent terminal runtime.

## 4. Desktop vs phone: one page, stable layers

CSS switches at **768px**, with roomier desktop defaults at **1024px**.
No separate builds or user-agent sniffing. Both widths use the same pet
focus-slope plane and Program Manager; phone portrait adds the rocker and
the top corner row.

| | Desktop (≥768px) | Phone (<768px) |
|---|---|---|
| Metaphor | The pet focus-slope plane: a flat middle half, windows drawn smaller on the outer slopes, edge icons; Program Manager is the launcher | The same pet focus-slope plane seen through a screen-wide window: `lib/slope.js` `phonePlane(screenW, height)` makes the flat the screen width and each slope 3/4 screen, with `PEEK` px of each slope showing at rest |
| App area | The whole viewport; the orb summon sits low bottom-right, Program Manager is the launcher and only edge icons go in the top-right | The stage between the reserved (now empty) 44px top band and the bottom rocker; `phoneFocus` keeps one window on the flat filling it, the others go down the slopes and are reached by rolling the rocker and tapping them |
| Summon widget | Orb low bottom-right | Orb fixed bottom-right just above the rocker, 44px hit target; there is no dock |
| Summon | `⌘K` / `Ctrl+K`, centred palette, 8 app results | Same orb or shortcut, bottom-sheet palette, 5 app results |
| Terminal | Independent full-pane text input and replies | Same terminal, touch Send control |

The windows container has one fixed stacking context above the slope plane
(and, on phone, above the corner row and rocker). Individual window focus
changes only the order inside that container. Summon is above it in its own
fixed layer, so repeated window focus cannot cover the palette. Both widths
use the pet's focus-slope geometry (`lib/slope.js`, a port of the pet
desktop's `lib/slope.ts`); its look and chrome are the pet's PetSlope.css and
SlopeChrome, and Program Manager is its PetPrograms. On the phone the same
plane is panned by `--pan` on `#stage`; `#rocker` along the bottom is the
view control (drag the track, tap an end, arrow keys move half a step, Enter
or Escape centres) and springs back to centre after `SNAP_HOLD_MS` (reduced
motion jumps). Carrying a window into `EDGE_ZONE` of a screen edge rolls the
view at `ROLL_SPEED`, with a detent at centre; snap-back never runs while a
carry/resize or rocker drag is in progress (`snapBackDue`). Program Manager
is the launcher and always in the plane. The phone refuses half, tile,
maximise, full (their head buttons are hidden) and edge resizing. There is
no status bar, home tiles, dock or app sheets. There is no corner row: the
44px top band below the top inset stays reserved in the stage geometry but is
empty. The orb is the only presence and summon widget, fixed bottom-right just
above the rocker and its safe-area inset on phone (low bottom-right on
desktop). Program Manager has a fixed shell-owned Control Panel folder at the
top level holding settings — Trail (toggles the trail panel) and Theme.
When a carry ends off centre the view springs back after the hold.
Desktop (≥768px) is unchanged; in phone touch landscape the stage top uses the
`max(20px, env(safe-area-inset-top))` floor plus the 44px top band. In touch
landscape at ≥768px (an iPhone on its side) `#stage` keeps that top floor but
is full-bleed left, right and bottom; `#windows` and the
`.slope-ground` box are inset by the left, right and bottom safe areas so no
window sits under the notch or home indicator, and the ground overflows its
box with a solid deep foot (`.slope-foot`) and lines run on to the bottom, so
the plane is drawn to the screen edges. Sandboxed app code cannot alter
these layers.

Theme and last-app hints use best-effort `localStorage`. Reduced motion
stops prompt breathing and Whisper transitions, focus-slope transitions and
the rocker spring. Persona, terminal replies, manifest, and iframe isolation
keep the same meaning in both layouts.

> **2026-12-20:** The old webOS phone UI — status bar, home tiles, dock and
> app sheets — was removed. Paul: the rocker controls the landscape plane in
> portrait, and the old webOS design should be gone. The phone now uses the
> same focus-slope plane as desktop. Contract wins: `airis.contract.json`
> (`phone`, `pwa.insets`, `appEntry`, `actions`) is the source of truth for
> this behaviour; this note records why the design changed.

## 5. Candidate app inventory (existing pages → Airis OS entries)

| Manifest id | Source page | Title / category | Notes |
|---|---|---|---|
| `lexfall` | `lexfall.html` | Lexfall · Games | Flagship; drives the Whisper Strip demo ("new best") |
| `lexfall-settings` | `settings.html` | Lexfall Settings · System | Candidate for folding into a Settings app, not a tile |
| `fuel-calc` | `fuel-calc-uk.html` | Fuel Calculator · Utilities | Clean single-file fit |
| `lsb-coding` | `lsb-coding.html` | LSB Lab · Tools | Merge `lsb-coding.css/js`, `lsb-png.js` stay as-is alongside |
| `trie-test` | `trie-test.html` | Trie Test · Dev | Two existing links (`en-words` / `words.txt`) → one tile, dataset as in-app option |
| `idb-test` | `idb-test.html` | IndexedDB Test · Dev | Dev-folder candidate; maybe hidden by default |
| `rusty` | `rustys-commands.html` | Rusty's Commands · Fun | Niche single-purpose page, fine as tile |
| `jeb-gallery` | `art/jeb/index.html` | JEB Gallery · Art | Only subfolder app; needs relative-asset check in iframe |
| `reveal` | `reveal.html` | Secure Reveal · Tools | Needs blurb clarifying static-only limits |
| `breaking-firefox` | `breaking-firefox.html` | Breaking Firefox · Dev | Joke/demo page; include or hide behind `hidden: true` flag |

`lsb-pwman.html` is listed as a standalone app; the OS does not modify it.

Non-apps (stay out of manifest): `en-words*`, `words*` data files, `pink.png`,
`lsb-*.js/css` includes. Proposed manifest field `hidden: true` covers dev
pages without deleting them.

## 6. Open questions for Paul

1. Future persona behaviours beyond the fixed, visibly scripted line and
   matching canned recording? Live AI would require a separate design.
2. Which apps are pinned vs buried — is Lexfall the hero, or a neutral grid?
3. Should dev/test pages (`trie-test`, `idb-test`, `breaking-firefox`) ship
   visible, `hidden`, or split into a second "Dev" manifest?
4. Window manager ambition: real dragging/resizing, or fake it with
   cascade/tile presets for v1?
5. Theming: one Airis look, or light/dark/system toggle as a shell setting?
6. Deep links: do `#app/<id>` URLs matter for sharing individual apps?
7. Sound/motion budget beyond the explicit Persona playback? The prompt
   marker is silent and reduced motion stops its breathing.
8. `settings.html` today is Lexfall-only — grow it into OS Settings, or keep
   per-app settings inside apps?
