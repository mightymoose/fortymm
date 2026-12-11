# FortyMM design system: reference

The reference the app's screenshot tests (Playwright) are checked against. These are the boards of the "FortyMM component showcase" canvas (https://claude.ai/artifact/PBhAjZkms9C8S1FQ6YbM1H), pulled 2026-11-26: every component of the v2.1 library in its documented states. Overlays, open menus and forced hover, focus and pressed states are drawn in place, so each can be captured without interaction. `data-testid` values name each target.

| File | Board |
| --- | --- |
| `Main.dc.html` | 01 Foundations |
| `Roles.dc.html` | 02 Roles and buttons |
| `Forms.dc.html` | 03 Fields, choices and selection |
| `Containers.dc.html` | 04 Containers and feedback |
| `Overlays.dc.html` | 05 Overlays |
| `Match.dc.html` | 06 Match components |
| `More.dc.html` | 07 More components |
| `States.dc.html` | 08 State matrix |
| `canvas.json` | The canvas layout index (board order, sizes and titles) |
| `ds/fortymm/` | The design system copy the boards are built from: tokens, fonts, `kit.css` (the `fm-*` component classes) |
| `support.js` | The canvas editor's runtime (`artifact-type/dc-runtime.js` of the canvas artifact) |

A `.dc.html` is a canvas-editor artboard: markup under `<x-dc>`, `{{...}}` holes filled from the `renderVals()` data in its `<script type="text/x-dc">`, by `support.js`. Open them through the server, not as files: `./bin/mise run requirements:design-system:reference:serve`.

## Local changes

Where the boards disagree with a standard the app follows, our copy is changed to the standard:

- `Forms.dc.html`, date picker: the field reads "Saturday, 11 April 2026", the browser's own British English long date (`Intl.DateTimeFormat('en-GB', { dateStyle: 'full' })`), not the canvas's "Saturday 11 April 2026". The app writes dates in the user's locale; the showcase pins British English.
- The app's `kit.css`, busy ring: it turns (`fm-spin`, 0.8s a turn) on busy buttons and the list count line, and stays still under `prefers-reduced-motion: reduce`. v2.1 draws it static, which read as stuck. The boards keep the static ring; screenshots freeze animations, so both match.
- `kit.css`, turning icon (both copies): `fm-ic--spin` turns an icon (`fm-spin`, 0.8s a turn, as the busy ring does), and leaves it still under `prefers-reduced-motion: reduce`. The top bar's sync indicator uses it. v2.1 has no turning icon. The reference copy gets the `fm-spin` keyframes for it too; no board uses either, so the screenshots are unchanged.
- `kit.css`, combobox: `fm-combo__clear`, a small ghost icon button (×) at the field's right edge while it holds text, to empty it in one tap; the input makes room for it. v2.1 has no way to clear a combobox but deleting the text. No board shows it, so the screenshots are unchanged.
- `kit.css`, button hover (both copies): each variant's `:hover` also sets its text colour. v2.1 sets only the background, so on a link drawn as a button (`<a class="fm-btn">`, as the Containers board's "Open scoring" is) `a:hover` from `colors_and_type.css` won and turned the text orange. Boards draw hover forced with `.is-hover` on buttons, which already had the right colour, so no screenshot changes.
