# Motion

Motion with restraint: short, precise, ease-out, no springs or bounce. It explains a change (a panel opens, a job finishes), never decorates.

## Tokens (`src/styles/tokens.css`)

| Token        | Value                            | Use                                                                            |
| ------------ | -------------------------------- | ------------------------------------------------------------------------------ |
| `--dur-fast` | 120 ms                           | hover/press, menus, popovers, tooltips, small fades                            |
| `--dur-base` | 160 ms                           | page change, dialogs, toasts, list items, progress                             |
| `--dur-slow` | 200 ms                           | thumbnail fade after load; base for loop periods (`calc(var(--dur-slow) * n)`) |
| `--ease-out` | `cubic-bezier(0.2, 0.7, 0.2, 1)` | every transition and enter animation                                           |
| `--stagger`  | 24 ms                            | delay step for list items entering together, at most 8 steps                   |

No raw `ms` values outside `tokens.css`, except the one-time onboarding intro (`onboarding.css`, its own sequence, switched off under reduced motion).

**Reduced motion:** `prefers-reduced-motion: reduce` sets all four duration tokens to 0, so every transition, enter animation and loop built on them stops. Anything that does not use a token must have its own `animation: none` rule under that media query.

**Compositor only:** animate `opacity` and `transform` (`translate`/`scale`). Progress bars use `transform: scaleX()` with `transform-origin: left`, not `width`. A ring or glow animates the `opacity` of a pseudo element, not `box-shadow`. Elements that are centred with a transform use the `translate` property instead, so enter keyframes do not override the centring (`.dialog`, `.palette`).

## Keyframes (`src/components/components.css`)

| Keyframes                 | Effect                          | Used by                                                                                                                                                                                                 |
| ------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ecru-fade-in`            | opacity 0 → 1                   | dialog scrim, Inspector, selection bar, status icon swaps, thumbnail after load                                                                                                                         |
| `ecru-rise-in`            | fade + 4 px rise                | page change (`.app-main > *`), command palette, toasts, prompt AI result, list items                                                                                                                    |
| `ecru-scale-in`           | fade + scale 0.97 → 1           | dialogs; menus, context menus, selects, popovers (combobox, model picker, Enhance, jobs) and tooltips with `transform-origin: var(--radix-popper-transform-origin)`, so they grow from the trigger side |
| `ecru-flash`              | opacity 1 → 0 with a short hold | ring on a just-finished timeline card (600 ms, the only longer effect)                                                                                                                                  |
| `ecru-pulse`, `ecru-spin` | loops                           | skeletons, spinners                                                                                                                                                                                     |

Exit animations are skipped (only toasts have one): Radix would keep the content mounted until the animation ends.

## Lists

- **Non-virtualised lists** (jobs popover, provider list): class `stagger` on the container. The first 8 children fade-rise with `--stagger` steps (max ~170 ms delay), later ones appear at once.
- **Library grid (virtualised):** only the first 8 cells of the initial mount get `is-enter`; the flag is dropped after 400 ms, so cells recycled while scrolling never animate.
- **New items:** `useFresh(createdAt)` (`src/components/motion.ts`) is true once per mount when the item was created less than 2 s ago (`FRESH_MS`); timeline cards and library tiles then get `is-new`. Items mounted by scrolling or panning are older and stay still.
- **Finished jobs:** `useSettled(id, status)` reports a `running → done/failed` change seen while mounted, or an id marked with `markFinished` (live jobs finish as new library assets with new ids). Done: cream ring (`ecru-flash`) and the thumbnail waits for its image, then fades in. Failed: the thumbnail cross-fades and the border colour changes, no shake.

## Canvas rule

No transitions or animations on anything that updates per pan or zoom frame: the React Flow viewport, nodes' positions, threads' geometry, the minimap canvas, the cluster canvas, the axis track. Card animations run once on mount or on a status change; nodes do not re-render while panning (LOD changes only at thresholds, culling in screen-sized steps). The `transition`s that already exist on `.card` (opacity, border colour) and `.thread` (stroke-opacity on hover) only fire on state changes.
