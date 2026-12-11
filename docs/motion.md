# Motion

Motion is clearly visible but quick: ease-out, no springs, bounce or wobble. It explains a change (a page or panel arrives, a job finishes, the active tab moves) and gives every press a response.

**Why these values:** package F (120–200 ms, 4 px, scale 0.97) read as "almost no animation" in the dev.15 build. Fabian, 07.12.: motion must be visible. That decision overrides the handover's "restraint" rule, so the durations and distances below were roughly doubled.

## Tokens (`src/styles/tokens.css`)

| Token               | Value                            | Use                                                                                   |
| ------------------- | -------------------------------- | ------------------------------------------------------------------------------------- |
| `--dur-exit`        | 140 ms                           | exits: menus, popovers, tooltips, dialogs                                             |
| `--dur-fast`        | 180 ms                           | hover/press, menu/popover/tooltip enter, toast exit                                   |
| `--dur-base`        | 260 ms                           | dialogs, toasts, list items, tabs/section content, sliding indicators, composer       |
| `--dur-slow`        | 380 ms                           | page change, inspector panel, thumbnail fade, progress; ring = `× 2`                  |
| `--dur-loop`        | 200 ms                           | unit for loop periods only (spinner × 5, indeterminate × 8, shimmer × 7)              |
| `--ease-out`        | `cubic-bezier(0.2, 0.7, 0.2, 1)` | transitions (hover, press, colour, progress) and exits                                |
| `--ease-emphasized` | `cubic-bezier(0.2, 0, 0, 1)`     | enter animations and the sliding indicators: fast start, long soft landing            |
| `--stagger`         | 40 ms                            | delay step for list items entering together, at most 8 steps (280 ms)                 |
| `--rise-page`       | 20 px                            | page change                                                                           |
| `--rise-list`       | 12 px                            | list items, tabs/section content, new cards and tiles (default of `--rise`)           |
| `--rise-pop`        | 8 px                             | command palette                                                                       |
| `--scale-pop`       | 0.93                             | menus, popovers, tooltips, dialogs (enter and exit)                                   |
| `--slide-panel`     | 32 px                            | composer (from the left), inspector data panel (from the right); default of `--slide` |

`--rise` and `--slide` are registered with `@property` as **non-inherited** lengths: an element sets its own distance (e.g. `.app-main > * { --rise: var(--rise-page) }`), and it does not leak into the lists inside it.

No raw `ms` values outside `tokens.css`, except the one-time onboarding intro (`onboarding.css`, its own sequence, switched off under reduced motion).

**Reduced motion:** `prefers-reduced-motion: reduce` sets every duration token (including `--dur-loop` and `--stagger`) to 0, so every transition, enter animation and loop stops. Exit animations are additionally set to `animation: none`, so Radix unmounts at once. Anything that does not use a token needs its own `animation: none` rule under that media query.

**Compositor only:** animate `opacity` and `transform`. Progress bars use `transform: scaleX()`. A ring animates the `opacity` of a pseudo element. Centred elements (`.dialog`, `.palette`) centre with the `translate` property, so keyframes on `transform` do not override the centring. The sliding indicators move a 1 × 1 px pseudo element with `translate() scale()`.

## Keyframes (`src/components/components.css`)

| Keyframes                          | Effect                             | Used by                                                                                                                        |
| ---------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `ecru-fade-in` / `ecru-fade-out`   | opacity                            | dialog scrim (in/out), inspector overlay, status icon swaps, thumbnails after load                                             |
| `ecru-rise-in`                     | fade + rise by `--rise`            | page change, palette, list items (`.stagger`, library intro), new cards/tiles, tabs content, opened sections, prompt AI result |
| `ecru-scale-in` / `ecru-scale-out` | fade + scale from/to `--scale-pop` | menus, context menus, selects, popovers, tooltips (from `--radix-popper-transform-origin`), dialogs                            |
| `ecru-slide-in` / `ecru-slide-out` | fade + slide by `--slide`          | toasts (in and out on the right, `--slide: 100% + 16px`), composer (from the left), inspector data panel                       |
| `ecru-settle`                      | scale 0.96 → 1                     | a timeline card whose job just finished or failed                                                                              |
| `ecru-flash`                       | opacity hold, then out             | ring on a just-finished card (760 ms, the only longer effect)                                                                  |
| `ecru-shimmer`                     | a soft band sweeps across          | `.skeleton` (catalog/provider loading), a card or library tile whose thumbnail is still loading                                |
| `ecru-spin`                        | loop                               | spinners                                                                                                                       |

## Exits

Menus, popovers, tooltips, dialogs (scrim and panel) and toasts animate out. Radix keeps the content mounted until `animationend`; while closing it has `pointer-events: none`, so the exit never blocks the next click. Selects have no exit (Radix Select does not wait for one).

## Interaction feedback

- **Press:** `.btn` and `.icon-btn` dip to `scale(0.95)` on `:active` (a third of `--dur-fast`) and come back with ease-out. Library tiles dip to 0.98.
- **Hover lift:** library tiles rise 3 px, timeline cards 2 px. On the canvas this is a state change on one card, not per-frame work.
- **Sliding indicators** (`useIndicator` in `src/components/motion.ts`, CSS classes `ind` + `ind-line`/`ind-fill`): top bar navigation and `Tabs` (underline), `Segmented` and the Library sidebar facets (filled block). The hook measures the active child once per change (MutationObserver on `data-state`/`aria-current`/`aria-pressed`, ResizeObserver for size) and writes four CSS variables; the transform transition does the motion. The first placement does not animate.

## Lists

- **Non-virtualised lists** (jobs popover, provider list): class `stagger` on the container. The first 8 children fade-rise with `--stagger` steps; later ones appear at once.
- **Library grid (virtualised):** only the first 8 cells of the initial mount get `is-enter`; the flag is dropped after 1 s (`INTRO_MS`, longer than the cascade), so recycled cells never animate.
- **New items:** `useFresh(createdAt)` is true once per mount when the item was created less than 4 s ago (`FRESH_MS`; router timestamps are whole seconds plus the submit round trip). Timeline cards and library tiles then rise in.
- **Finished jobs:** `useSettled(id, status)` reports a `running → done/failed` change seen while mounted, or an id marked with `markFinished`. The card settles (`ecru-settle`), done cards get the cream ring and the thumbnail fades in after load; failed cards cross-fade and turn red, no shake.

## Chat start

A new chat centres logo, title, body, the enlarged composer and idea chips as one group; they rise in staggered (`--rise-page`, `--dur-slow`, `--stagger` steps). The first message docks the composer at the bottom with a FLIP (`translateY` from the centred position, `--dur-slow`, `--ease-emphasized`, WAAPI on `.chat-composer`); copies of the intro and chips animate out on top (`chat-hero-out`, `ecru-fade-out`). Opening an existing chat shows the docked layout without it. Under reduced motion the duration tokens are 0, so the FLIP and the copies are skipped.

## Canvas rule

No transitions or animations on anything that updates per pan or zoom frame: the React Flow viewport, node positions, thread geometry, the minimap canvas, the cluster canvas, the axis track. Card animations run once on mount, on a status change or on hover. The app background is a separate static layer and never animates.
