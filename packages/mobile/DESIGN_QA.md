# Omnia Mobile design QA

Pass 1: contract audit only. No screen or shared-file edits.
Snapshot: 2026-11-15 21:00. `theme.css`, `ui.tsx`, `icons.tsx` reviewed. `setup.tsx` and `settings.tsx` were still being written; `chat.tsx`, `voice.tsx`, `model-picker.tsx` were stubs.

Reference set: `/tmp/chatgpt-screens/00-16.png`, `/tmp/chatgpt-contact.png`, `/tmp/opencode-hero-frames/frame-03/05/06.jpg`.

Rule for later passes: preserve each owner's structure. Fix only classes, tokens, and inline styles. No rewrites, no new layout systems.

## 1. Reference deltas to lock

| Area | Reference | Contract | QA position |
| --- | --- | --- | --- |
| Message layout | Speaker-labeled full-width document rows | User bubble right, assistant document text | Follow contract. Do not add "You"/"ChatGPT" labels. |
| Header | 44pt, solid, centered title plus model chevron | 52px plus safe area, 92% blurred backdrop | Follow reference: 48px solid, no blur. |
| Composer | Plus outside left, mic inside field right, send outside right | "plus/mic on the left, send on the right" | Ambiguous. Recommend reference layout. Parent decision needed. |
| Settings | Inset grouped cards on gray page, separators inset | Row metrics only | Recommend grouped cards. Full-bleed rows read as Android. |
| Tool activity | Plain "Used 4 tools" line, no border | One bordered list on expand | Follow contract. |
| Voice | Full-screen animated blob | Compact 240x56 bar | Follow contract. No blob, no panel growth. |
| Suggestions | Two-line cards | Chips | Follow contract, but chips must be 44px tall. |
| Accent | Blue primary CTA in voice onboarding | Black/white primary, blue links only | Follow contract. |

## 2. QA checklist

### Typography

- [ ] Sizes only from 11/12/13/14/15/16/17/18/19/22. No 10px, no fractional px.
- [ ] 11px only for badges or tabular micro-meta. Help and footer copy is 12px minimum, 13px preferred.
- [ ] Header 17/600/-0.2. Body 16/400/1.45-1.58. Secondary 15/400. Section 12/600 uppercase 0.04em. Code 13 mono/1.5.
- [ ] Body copy never synthetic-bold. UI labels 500-600 max.
- [ ] Assistant line length capped by `--m-content-max` 680px. Paragraph gap 12px.
- [ ] No all-caps outside section headers.
- [ ] Timers, durations, counts use `font-variant-numeric: tabular-nums`.
- [ ] Assistant paragraphs use `text-wrap: pretty`; empty titles use `text-wrap: balance`.
- [ ] `html { -webkit-text-size-adjust: 100% }` so landscape does not inflate text.
- [ ] Inputs and textareas are 16px to prevent iOS focus zoom.

### Spacing

- [ ] 4px base. Allowed steps: 2/4/6/8/10/12/14/16/18/20/24/28/32.
- [ ] Screen horizontal margin 16px for chat, settings cards, sheets, empty states.
- [ ] Header 48px plus safe top. First content starts 12-16px below it.
- [ ] Message gap 20px. Paragraph gap 12px. Tool group gap 8px.
- [ ] Settings: section top 32px, header bottom 8px, card radius 12px, row 52px.
- [ ] Composer: 52px field, 6px top, 6px plus safe bottom.
- [ ] No double spacing from section padding plus list margin.

### Color

- [ ] Only theme tokens. No raw hex outside `theme.css`.
- [ ] One accent per screen. Primary is black/white. Blue only links and iOS cancel text. Red only destructive and error.
- [ ] No gradients except `.m-composer-wrap` bottom fade.
- [ ] No shadows except the sheet and the toggle knob.
- [ ] No colored status fills. Status is a glyph only.
- [ ] Text below 18px meets 4.5:1. `--m-muted` 3.2:1 and `--m-faint` 2.1:1 fail on white; use them for glyphs, not small text.
- [ ] Dark mode overrides every token. No hardcoded colors that stay light-only.
- [ ] Hairlines are 1px `--m-border`. No doubled borders around cards or rows.

### Tap targets

- [ ] Every interactive element has a 44x44 minimum hit area. Visual size may be smaller.
- [ ] 40px icon buttons expand to 44px via `::after { inset: -2px }`.
- [ ] 34px send expands to 44px via `::after { inset: -5px }`.
- [ ] 36px message actions expand to 44px via `::after { inset: -4px }`, gap 8px.
- [ ] Chips, tool lines, sheet close, title button, search field are at least 44px tall.
- [ ] Adjacent hit areas do not overlap.
- [ ] No nested buttons. `Row` plus `Toggle` currently nests them.
- [ ] Custom div rows expose `role="button"`, `tabIndex=0`, and Enter/Space handling. The settings `ToggleRow` is already a div.
- [ ] Disabled controls keep the 44px hit area and use the `disabled` attribute, not opacity alone.

### Safe areas

- [ ] `viewport-fit=cover` is present. It is.
- [ ] Header uses `--m-safe-top`. Composer and sheet use `--m-safe-bottom`.
- [ ] Scroll content ends at least 24px plus safe bottom; the last settings row is not under the home indicator.
- [ ] Voice panel respects safe bottom when docked.
- [ ] Keyboard: composer stays above the keyboard; verify with `visualViewport`, not only `100dvh`.
- [ ] Landscape: header and content clear the notch; content still caps at 680px.

### No-emoji rule

- [ ] No emoji in copy, labels, empty states, buttons, sample data, aria-labels, or diagnostics.
- [ ] No text glyphs used as icons: no `->`, `x`, `...`, `check`, `+` characters in buttons.
- [ ] Status uses `Icon` check, close, or `Spinner`, never a character.
- [ ] Icons come only from `icons.tsx`, stroke 1.8, 24px default.

### Tool expansion rhythm

- [ ] Collapsed: one line, "Used N tools", 15px muted, optional spinner, chevron right 14-16px.
- [ ] Collapsed line is 44px tall, padding 11px 0.
- [ ] Expanded: one bordered list, radius 12px, 1px `--m-border`, no stack, no shadow.
- [ ] Row: 48px min, 26px tile radius 6px, 14px title, 12px detail, 16px status.
- [ ] Separators inset 48px (12 padding + 26 tile + 10 gap). Last row none.
- [ ] Status: spinner, check, or x. No colored background. Check is monochrome; x is danger.
- [ ] Row detail is inline, 12px mono/1.5, max 260px, elevated surface, 12px padding, top border.
- [ ] No raw JSON until a specific row is expanded.
- [ ] Expand 180ms ease-out, no bounce, no height animation. Chevron rotates 90deg.
- [ ] Count updates without layout shift. Singular "1 tool".
- [ ] Long titles and details truncate with ellipsis, never wrap.
- [ ] Running state has no pulsing dots.

### Settings row rhythm

- [ ] Page background elevated; cards background base; radius 12px; 16px side margin.
- [ ] Row 52px, padding 0 16px, gap 14px, icon 29px radius 7px, label 16px, value 15px muted max 45%, chevron 18px faint.
- [ ] Separators inset left 59px (16 + 29 + 14), right 0. Last row none.
- [ ] Section header 12/600 uppercase 0.04em, 16px left, 8px bottom, 32px top. First section 16px top.
- [ ] No sublabels inside rows; explanatory notes sit below the card, 13-15px, 16px margins, 8px top.
- [ ] Destructive row label and icon are red; no red fill. Confirmation uses a sheet.
- [ ] Toggle 51x31 inside the row; the whole row toggles; no nested button.
- [ ] Values truncate, never wrap. Chevrons align on one x-position.
- [ ] No card borders or shadows. No full-bleed hairlines.

### Voice surface

- [ ] Panel 240x56, radius 28px, centered. Width and height are fixed.
- [ ] Grid 8 columns x 5 rows, cell 4px, gap 6px, total 74x44, centered.
- [ ] Center columns lead the amplitude. No random per-cell animation.
- [ ] Tokens only. No gradient, glow, or accent color.
- [ ] Cancel is a plain X, 44px hit, 24px glyph, muted. No red fill.
- [ ] Transcribing loops the progress sound. No pulsing dots, no resize.
- [ ] Labels 15/13. No 11px.
- [ ] Reduced motion freezes bars at mid amplitude.

### Motion

- [ ] Expansion, chevron, header border: 180ms `--m-ease`.
- [ ] Press feedback: 120ms, scale 0.985 or background change.
- [ ] Sheet in 260ms. Exit 180ms or none; no bounce.
- [ ] Spinner 700ms linear.
- [ ] Tool height is not animated. Voice width is not animated.
- [ ] Message actions fade 150ms, visible on touch.
- [ ] Reduced motion block stays global.
- [ ] No parallax, scroll-linked effects, or pulsing.

## 3. Shared primitives audit

Severity: P0 breaks interaction or native feel; P1 visible cheapness; P2 polish.

Line refs in this table reflect the pass-1 snapshot. Current refs are in section 9.

| ID | Sev | Location | Issue | Fix |
| --- | --- | --- | --- | --- |
| S1 | P0 | `ui.tsx:66`, `ui.tsx:97` | `Row` is a button; `Toggle` is a button passed as `trailing`, producing nested buttons. | Render `Row` as a div with `role="button"` when `trailing` is interactive; stop propagation on toggle. |
| S2 | P0 | `ui.tsx:66` | `Row` is always a button even with no `onClick`, creating dead focus stops. | Render a div when `onClick` is absent. |
| S3 | P1 | `theme.css:204` | Icon buttons are 40px, below the 44px rule. | Add `::after { inset: -2px }`. |
| S4 | P1 | `theme.css:544` | Send is 34px with no expanded hit area. | Add `::after { inset: -5px }`. |
| S5 | P1 | `theme.css:348` | Message actions have no size or gap contract; 28px visuals would be 28px targets. | Define 36px visual, 20px glyph, 44px hit, 8px gap. |
| S6 | P1 | `theme.css:168` | Header title sits 2-6px lower than the icon centers depending on markup. | `bottom: 4px; height: 40px` with 48px header; center align. |
| S7 | P1 | `theme.css:149` | Header is 92% opaque with `backdrop-filter` and no `-webkit-` prefix. iOS below 18 shows content ghosting; saturate reads as glassmorphism. | Solid `var(--m-bg)`, no blur. If blur stays: 96%, `-webkit-backdrop-filter: blur(12px)`, no saturate. |
| S8 | P1 | `theme.css:508` | Composer is 50px, not 52px; send sits 3-4px low. | Input `min-height: 42px; padding: 10px 2px`; send `margin-bottom: 4px`. |
| S9 | P1 | `theme.css:674` | Settings list is full-bleed white with full-width hairlines and 20px row padding. | `margin: 0 16px`, radius 12px, row padding 0 16px, separator inset 59px. |
| S10 | P1 | `theme.css:748` | Toggle uses hardcoded `#34c759`, conflicting with `--m-success` `#1f9d55`/`#4ade80`. | Add `--m-switch-on` per theme. |
| S11 | P1 | `theme.css:826` | `.m-tiny` is 11px and is used 6 times for help text in setup/settings. | Raise help text to 12-13px. Keep 11px for badges only. |
| S12 | P1 | `theme.css:20` | `--m-muted` is 3.2:1 on white and is used for 12-15px values, tool meta, and section labels. `--m-faint` is 2.1:1. | Add `--m-text-tertiary: #6f6f6f` light / `#a0a0a0` dark for small text. Keep muted for glyphs. |
| S13 | P1 | `icons.tsx:154` | No trash, alert, volume, qr, lock, arrowDown, play, or pause icons. Owners will improvise glyphs. | Add the missing set before screen review. |
| S14 | P1 | `theme.css` (gap) | No voice surface CSS exists. Voice owner must invent dimensions. | Add `.m-voice` primitives per section 4F. |
| S15 | P2 | `theme.css:604` | Sheet radius 22px is too round for iOS; no width cap on tablet. | Radius 16px; `max-width: 640px; margin: 0 auto`. |
| S16 | P2 | `theme.css:624` | Sheet title is not truly centered: Cancel is wider than the 48px action slot. | Grid `1fr auto 1fr`; center the title. |
| S17 | P2 | `theme.css:638` | Sheet close is about 36px tall. | `min-height: 44px; padding: 0 4px`. |
| S18 | P2 | `theme.css:744` | Danger row only reddens the label; the icon stays black. | `[data-danger="true"] .m-row-icon { color: var(--m-danger) }`. |
| S19 | P2 | `ui.tsx:166` | `Icon` spreads `name` and `size` onto the SVG as invalid attributes and can override `aria-hidden`. | Destructure `name`, `size`, `...rest`; spread only rest. |
| S20 | P2 | `ui.tsx:155` | `Spinner` is fixed 18px inline, too large for 16px tool status. | Add `size?: 14 | 16 | 18`; keep 700ms linear. |
| S21 | P2 | `theme.css:579` | Chips are about 36px tall and 14px text. | `min-height: 44px; padding: 0 16px; font-size: 15px`. |
| S22 | P2 | `theme.css:810` | `.m-code` is 12px; contract says code 13px. | 13px. Also set `.m-assistant code` to 13px, not 0.88em (14.1px). |
| S23 | P2 | `theme.css:780` | Primary and secondary buttons have no pressed state. | Add `:active { transform: scale(0.985) }` or background shift at 120ms. |
| S24 | P2 | `theme.css:691` | Rows with `sublabel` become about 67px, breaking the 52px rhythm. | Move notes below the group; do not add sublabels inside rows. |
| S25 | P2 | `theme.css:678` | First section top is 10px; group gap is 20px. Reference is about 32px. | First 16px, subsequent 32px. |
| S26 | P2 | `theme.css:854` | Empty title 18px, description 13px. | Title 20/600, description 15px. |
| S27 | P2 | `theme.css:189` | Title button is about 33px tall. | `min-height: 44px`. |
| S28 | P2 | `theme.css:653` | Search field is about 41px tall. | `min-height: 44px`. |
| S29 | P2 | `theme.css` (gap) | No safe-bottom padding utility for scroll content. | Add `.m-safe-bottom-pad { padding-bottom: calc(24px + var(--m-safe-bottom)) }`. |
| S30 | P2 | `theme.css:36` | `--m-radius` is defined once and never used. | Remove or use it for the bubble. |
| S31 | P2 | `theme.css:911` | Reduced motion is global, but no reduced-transparency fallback for the header. | If the header keeps blur, disable it under `prefers-reduced-transparency`. |
| S32 | P2 | `theme.css` | No `color-scheme` per theme; native controls can stay light in dark mode. | `color-scheme: light` / `dark` on `:root[data-theme]`. |
| S33 | P2 | `theme.css` (global) | No `:focus-visible` styles anywhere except composer and message actions. | Global `:focus-visible { outline: 2px solid var(--m-link); outline-offset: 2px }`. |
| S34 | P2 | `theme.css:28` | `--m-link` `#0b57d0` is Google blue, not iOS blue; Cancel uses it. | Decide: keep brand blue or switch to `#007aff`/`#0a84ff`. |
| S35 | P2 | `theme.css:427` | Tool list radius 14px vs settings card 12px vs sheet 22px. No radius scale. | Lock scale: 6 tile, 10 code, 12 grouped list, 14 button, 16 card/sheet, 22 bubble, 26 composer, 999 pill. |
| S36 | P2 | `theme.css:501` | Composer gradient starts at 78%; with a 52px field the fade is only about 14px tall. | Keep 78%; do not extend over the last message. Verify no hard edge. |
| S37 | P2 | `theme.css` | No `user-select: none` on buttons; long-press selects labels. | Add to buttons, rows, chips, tabs. |
| S38 | P2 | `ui.tsx:109` | Sheet has no exit animation, no focus trap, no Escape handling. | Add focus trap and Escape; exit 180ms or none. |
| S39 | P2 | `ui.tsx:172` | `IconList` nests `m-inline` spans without wrapping; overflows on narrow screens. | `flex-wrap: wrap` and `row-gap: 6px`. |
| S40 | P2 | `theme.css:544` | Send at `opacity: 0.32` is still tappable unless the screen sets `disabled`. | Require `disabled` when `data-ready="false"`. |
| S41 | P2 | `theme.css:472` | 16px status glyph with 1.8 stroke renders about 1.2px; checks look faint. | Use 18px status glyphs or `stroke-width: 2` for check, close, spinner. |

Passes: no emoji found in `src`; no missing `m-*` class references; no font sizes below 11px; only one gradient; `viewport-fit=cover` is present; safe-area variables are wired to header, composer, and sheet.

## 4. Highest-risk details and exact values

### A. Header height and backdrop

- `--m-header-h: calc(48px + var(--m-safe-top))`.
- `padding: var(--m-safe-top) 8px 4px`.
- Background solid `var(--m-bg)`. No blur, no saturate.
- Border bottom 1px transparent; `var(--m-border)` when `data-scrolled="true"`.
- `.m-header-center { bottom: 4px; height: 40px; align-items: center }`.
- Title 17/600/-0.2. Model chevron 14px, muted, 2px gap.
- Icon centers land 28px from each edge, matching the 16px content margin.

### B. Message bubble width

- Max width 84% of the content column, not the viewport. At 393px: 303px. At 360px: 275px.
- Padding 10px 16px. Radius 22px. Font 16/1.45. `white-space: pre-wrap`.
- Short messages hug content; no min-width.
- Turn gap 20px. Assistant paragraph gap 12px. Assistant max width 680px, 16/1.58.
- No tail, no shadow, no border.

### C. Composer radius and alignment

- Field height 52px, radius 26px, background `var(--m-composer)`.
- Padding 5px 5px 5px 6px. Input `min-height: 42px; padding: 10px 2px`.
- Send 34px circle, `margin-bottom: 4px`, 20px glyph. Disabled opacity 0.32 plus `disabled`.
- Plus and mic 34px visual, 24px glyph, 44px hit, 4px gap.
- Focus ring 1px `--m-border-strong`; no blue glow.
- If reference layout is chosen: plus outside the field left, mic inside the field right, send outside right.

### D. Tool list borders

- Outer 1px `--m-border`, radius 12px, background `var(--m-bg)`, no shadow.
- Row min-height 48px, padding 11px 12px, gap 10px.
- Separator 1px `--m-border`, inset left 48px, last row none.
- Icon tile 26px radius 6px, background elevated, glyph 15px.
- Title 14/1.35, detail 12/1.35 muted, status 16px right.
- Collapsed line 44px, 15px muted, chevron 14-16px, 8px gap to list.
- Detail 12px mono/1.5, max 260px, padding 12px, elevated, top border.

### E. Settings section spacing

- Page `var(--m-bg-elevated)`; cards `var(--m-bg)`; no card borders.
- Section header: 32px top, 8px bottom, 16px left, 12/600/0.04em.
- Card: 16px side margin, radius 12px, overflow hidden.
- Row: 52px, padding 0 16px, gap 14px. Icon 29px radius 7px. Label 16px. Value 15px, max 45%. Chevron 18px.
- Separator inset left 59px, right 0.
- Notes below card: 13-15px, 16px margins, 8px top.
- First section 16px top.

### F. Voice bar sizing

- Panel 240x56, radius 28px, centered, background `var(--m-bg-elevated)`, 1px `--m-border`, no shadow.
- Grid 8x5: cell 4x4, gap 6px, total 74x44, centered.
- Active cells `var(--m-text)` at 0.9; inactive `var(--m-border-strong)` at 0.5. No accent color.
- Center columns lead amplitude: 4/5, then 3/6, then 2/7, then 1/8.
- Cancel X: 44px hit, 24px glyph, muted, no fill.
- Fixed dimensions in every state. No growth when bars are added.

## 5. Screen review protocol

1. Check at 393x852 and 360x800, light and dark.
2. Check header, first message, composer, last row, open sheet, keyboard open.
3. Reject on sight: emoji, gradients, raw hex, 10px text, sub-44px hit areas, nested buttons, full-bleed settings hairlines, 22px sheet radius, header blur without prefix.
4. Fix only classes, tokens, and inline styles. One file per fix. Preserve structure and state logic.
5. Record every deviation in the handoff note; do not silently restyle a screen.

## 6. Open questions for parent

1. Composer layout: plus/mic inside the gray field, or plus/send outside as in the reference?
2. Success check: monochrome (one accent) or green (semantic)?
3. Settings page: white background with hairlines, or elevated page with grouped cards?
4. Link blue: keep `#0b57d0` or switch to iOS `#007aff`/`#0a84ff`?
5. Voice panel: border only, or allow the sheet shadow for separation?
6. Model picker: anchored menu under the title (reference) or bottom sheet (more room)?

## 7. Pass 1 applied (shared primitives)

Resolved in `theme.css`, `ui.tsx`, `icons.tsx`: S1-S23, S25-S30, S32-S35, S39-S41. Still open: S24 (sublabels remain in rows, but 52px rhythm is preserved), S36 (composer fade needs a visual check), S37 (user-select), S38 (sheet exit animation only; focus trap and Escape are now in place).

Compatibility notes for screen owners:

- `.m-tiny` is now 12px. Use `.m-badge` for 11px.
- `.m-muted` now resolves to `--m-text-tertiary`. `--m-muted` remains for glyphs.
- `Row` renders a div. Clickable rows get `role="button"`, `tabIndex=0`, Enter/Space. `Toggle` stops propagation.
- `.m-list` gets 16px side margins outside `.m-content`; inside `.m-content` margins are 0.
- `.m-section` is 32px top / 16px left / 8px bottom; inside `.m-content` left and right are 0. First section is 16px top.
- `.m-row` is 52px with 0 16px padding. Separators are inset 59px when an icon is present.
- `.m-sheet-header` is a `1fr auto 1fr` grid. Sheet radius is 16px, max width 640px.
- `.m-composer` is 52px with a 10px gap. Send is 34px: 9px bottom margin outside `.m-composer`, 4px inside. Prefer `.m-composer-row` with `.m-send` as a sibling of `.m-composer`.
- `.m-icon-button` inside `.m-composer` is 34px visual / 44px hit.
- `.m-voice-panel` is 240x56, radius 28, border only. `voice.tsx` local CSS currently overrides radius to 18 and background to `#1a1a1a`; align or remove the local rule during screen review.
- New icons: trash, alert, volume, qr, lock, arrowDown, play, pause, keyboard.
- `Icon` clones its path per instance and is reactive through `splitProps`; repeated icons no longer steal nodes.

## 8. Pass 2 shared fixes

Applied only in `theme.css`, `ui.tsx`, and `DESIGN_QA.md`. No screen files edited.

- Header token: `--m-header-h` remains `calc(48px + var(--m-safe-top))` with a no-override comment. `.m-header` is solid `var(--m-page-bg)`, 4px bottom padding, title band 40px at `bottom: 4px`.
- Help text: added `.m-help` (13px / 1.45 / tertiary) and `.m-help-sm` (12px / 1.4 / tertiary) at `theme.css:1266-1277`. `.m-tiny` audit: the only remaining use is `screens/setup.tsx:707` (step index, 12px), not help copy. Settings help copy at `screens/settings.tsx:499,503,531,558,565,580,606` should adopt `.m-help`; the setup index can stay `.m-tiny` or move to `.m-badge`.
- Horizontal scroll: added `.m-scroll-x` at `theme.css:899-917` with 4px/16px/10px padding, hidden scrollbar, `scroll-padding-inline: 16px`, `overscroll-behavior-x: contain`, and non-shrinking children.
- Focus: global `:focus-visible` ring is in place; `.m-row` uses an inset ring. Hit overlays remain: icon button 40+2, send 34+5, message action 36+4, title button 40+2, sheet close 44 visual, search 44 visual, chips 44 visual, tool line 44 visual, toggle 31+7.
- Sheet: `ui.tsx:141-221` now has a focus trap, initial focus, Tab/Shift+Tab wrap, Escape close, and focus restore. The sheet is `tabIndex={-1}` with a non-visible focus outline. Initial focus prefers `[autofocus]`, then the first focusable element.
- Reduced transparency: `theme.css:1454-1468` disables backdrop filters and forces opaque header/sheet backgrounds under `prefers-reduced-transparency: reduce`.
- Tool runtime CSS: added the supplied `.m-tool-group .m-tool-*` rules at `theme.css:659-738`, after the base tool rules and before `.m-composer-wrap`. Existing base rules remain; the scoped rules win where intended. `screens/chat/tool-group.tsx` still injects `TOOL_GROUP_STYLES` at lines 161-230; it can be deleted after a visual check.
- Icon clone: `icons.tsx` unchanged this pass. Static compile check confirms `insert(el, () => cloneIcon(paths[local.name]))`; 46 icon names, no duplicates.
- Shared hygiene: raw hex only in token declarations; one gradient (composer); shadows only sheet, toggle, and focus rings; 11px only `.m-badge`; no emoji in shared files.

Verification: `bunx tsc --noEmit` exits 0. An earlier run hit a transient `src/state.ts:512` error while `state.ts` was being edited; it is resolved. Owned files are clean.

## 9. Pass 2 defects

Severity: P0 breaks interaction or native feel; P1 visible cheapness; P2 polish. File lines are current at audit time.

### Chat

| Sev | File:line | Issue | Recommended fix |
| --- | --- | --- | --- |
| P1 | `screens/chat.tsx:445-458` | `.chat-copy-text` is 12px with 5px vertical padding, about 22px tall. Used by the code-block copy at `screens/chat/markdown.tsx:133`. | Add a 44px hit overlay or `min-height: 44px`; use `.m-help` for the label. |
| P1 | `screens/chat.tsx:595-602` | `.chat-code-head` is `min-height: 34px`; the copy control inside is about 22px. | Make the header 44px and give the copy control a 44px hit. |
| P1 | `screens/chat.tsx:835-844` | `.chat-search-clear` is 28x28. | 44px hit overlay or 44px visual. |
| P1 | `screens/model-picker.tsx:183-192` | `.chat-model-clear` is 28x28. | 44px hit overlay or 44px visual. |
| P1 | `screens/chat.tsx:651-657` | Suggestion edge fade uses `linear-gradient(to right, ...)`; the contract allows only the composer fade. | Remove the gradient; use `.m-scroll-x` with 16px end padding. |
| P1 | `screens/chat/composer.tsx:86-151` | Send sits inside `.m-composer`; the decision is send outside the gray field. | Wrap in `.m-composer-row`, move `.m-send` beside `.m-composer`; keep plus and mic inside. |
| P2 | `screens/chat.tsx:605-613` | `.chat-code-lang` is 11px. | 12px `.m-help-sm`, or `.m-badge` if uppercase. |
| P2 | `screens/chat.tsx:397-414` | `.chat-loading` and `.chat-thinking` use 15px `--m-muted` (3.2:1 on white). | Use `--m-text-tertiary`. |
| P2 | `screens/chat.tsx:418-423` | Custom 12px `.chat-thinking-spinner`. | Use `Spinner size={14}` for one spinner rhythm. |
| P2 | `screens/chat.tsx:445-458` | Copy label color is `--m-muted` at 12px. | Use `--m-text-tertiary`. |
| P2 | `screens/chat/header.tsx:11` | Watch item: the previous 52px header override is gone; the shared 48px token is used now. | Do not reintroduce a screen-level height; keep `m-header` and the token. |
| P2 | `screens/chat.tsx:635-660` | Custom horizontal scroller duplicates scroll behavior and adds the gradient fade. | Use `.m-scroll-x`; keep `scroll-snap-type` only if desired. |
| P2 | `screens/chat/drawer.tsx:59` | Backdrop is a `div` with `role="presentation"` and `onClick`; keyboard close is only via the close button. | Accept as a backdrop; keep the close button first in tab order. |

### Settings

| Sev | File:line | Issue | Recommended fix |
| --- | --- | --- | --- |
| P2 | `screens/settings.tsx:499,503,531,558,565,580,606` | Help copy uses `.m-small m-muted` instead of the new help utility. 13px is correct, but the class is semantic drift. | Switch to `.m-help`; keep the existing inline margins. |
| P2 | `screens/settings.tsx:594,606` | Diagnostics uses `padding: 16px 20px 0` and `margin: 8px 20px 0`; 20px horizontal does not match the 16px card margin. | Use 16px horizontal. |
| P2 | `screens/settings.tsx:654-673` | `ToggleRow` keeps sublabels inside the row. The 12px/1.3 style preserves 52px, but the decision says move notes below the group. | Move to `.m-row-note` below the card; allow 13px/1.45. |
| P2 | `screens/settings.tsx:654-673` | The row label is not clickable; only the 51x31 toggle is. | If whole-row toggling is wanted, make the row a switch with `role`, `tabIndex`, and `aria-checked`; otherwise keep the current toggle-only behavior and document it. |
| P2 | `screens/settings.tsx:38-44` | `ROW_SUBLABEL` is 12px/1.3 nowrap to protect the 52px row. | If sublabels move to `.m-row-note`, use 13px/1.45 and allow wrapping. |
| P2 | `screens/settings.tsx:565-580` | Licenses sheet help copy uses `.m-small m-muted`. | Use `.m-help-sm` or `.m-help`; keep the card spacing. |
| P2 | `screens/settings.tsx:334` | Status dot ring uses inline `box-shadow: 0 0 0 2px var(--m-bg)`. | Acceptable exception; optionally tokenize as `--m-status-ring`. |
| P2 | `screens/settings.tsx:293` | Header uses the shared 48px token; no override. | No change. |

### Setup

| Sev | File:line | Issue | Recommended fix |
| --- | --- | --- | --- |
| P2 | `screens/setup.tsx:293` | Custom header is `min-height: 44px`, not the 48px token. | Use `--m-header-h` or document setup as a 44px exception. |
| P2 | `screens/setup.tsx:551,569` | Connect and Cancel are 46px tall; the shared button height is 50px. | Use 50px or document the 46px exception. |
| P2 | `screens/setup.tsx:707` | `.m-tiny` is used for the step index, not help text. It is 12px now. | Keep it, or use `.m-badge` if the index should be uppercase micro-type. |
| P3 | `screens/setup.tsx:381,404` | Camera chrome uses raw `black` and `rgba(255,255,255,0.92)`. | Accept as a camera-only exception; add a comment so it is not copied elsewhere. |
| P2 | `screens/setup.tsx:301,658` | `.m-section` labels override shared padding/color inline. | Accept setup-specific labels, or use `.m-help` for the secondary label. |

### Tool

| Sev | File:line | Issue | Recommended fix |
| --- | --- | --- | --- |
| P2 | `screens/chat/tool-group.tsx:161-230` | `TOOL_GROUP_STYLES` runtime injection duplicates `theme.css:659-738`. | After a visual check, delete the injection and `ensureToolStyles()`; the shared rules are authoritative. |
| P2 | `screens/chat/tool-group.tsx:64` | Chevron is `Icon size={18}`, but `.m-tool-chevron svg` forces 16px. | Remove the `size` prop or set 16 for one source of truth. |
| P2 | `screens/chat/tool-group.tsx:128` | `.m-tool-detail-empty` uses `--m-muted` (3.2:1) at 12px; CSS at 226-228. | Use `--m-text-tertiary`. |
| P2 | `screens/chat/tool-group.tsx:206-214` | Detail label is 12px uppercase; now tertiary via shared CSS. | No change; keep the new contrast. |
| P2 | `screens/chat/tool-group.tsx:51-76` | Tool line is 44px; item rows are 48px. | No change. |
| P2 | `screens/chat/tool-group.tsx:173-176` | Local focus outline is `--m-text`, global ring is link blue. | Keep monochrome focus in tool activity; document the exception. |

### Voice

| Sev | File:line | Issue | Recommended fix |
| --- | --- | --- | --- |
| P1 | `screens/voice.tsx:438-457` | `.m-voice-surface` is a full-screen fixed dark surface; DESIGN says the voice surface stays compact at 240x56. | Decide: compact overlay, or document a full-screen voice mode exception. If compact, use the shared `.m-voice-panel` primitives. |
| P1 | `screens/voice.tsx:551-561` | `.m-voice-panel` radius is 18px; shared primitive is 28px. | Use 28px or remove the local radius so the shared token wins. |
| P1 | `screens/voice.tsx:731-740` | End-call is a red filled 68px button (`#e5484d` / `#d83c42`); DESIGN says one accent and a plain X cancel. | Use a plain X, or get a parent decision and tokenize the red as `--m-voice-danger`. |
| P2 | `screens/voice.tsx:448-449,560,694,714-715,734-739` | Raw hex/rgba colors for the dark surface, panel, text, and end-call. | Add `--m-voice-*` tokens or document the dark-surface exception in one place. |
| P2 | `screens/voice.tsx:458-466` | Content entrance is 220ms; DESIGN motion is 180ms ease-out. | Use 180ms. |
| P2 | `screens/voice.tsx:418-456` | Local `KeyboardIcon` duplicates the new shared `keyboard` icon. | Replace with `<Icon name="keyboard" size={24} />`. |
| P2 | `screens/voice.tsx:651-672` | Inline/note text is 12px; the note uses `rgba(255,255,255,0.46)`. | Use `.m-help-sm` with a voice color token; keep the note at 12-13px. |
| P2 | `screens/voice.tsx:320` | Lowercase `tabindex` attribute. | Use `tabIndex={-1}`. |
| P2 | `screens/voice.tsx:479-486` | White local focus ring differs from the global link ring. | Accept on the dark surface; tokenize as `--m-voice-focus` if desired. |

### Platform

| Sev | File:line | Issue | Recommended fix |
| --- | --- | --- | --- |
| P1 | `index.html:7` | `maximum-scale=1, user-scalable=no` blocks pinch zoom. | Remove both unless the native wrapper requires it; keep `viewport-fit=cover`. |
| P2 | `index.html:9`, `state.ts:92` | Theme-color is raw `#ffffff` / `#212121` / `#ffffff` outside theme tokens. | Derive from a shared constant or CSS variable. |
| P2 | `api.ts:4` | No cloud server default (relay-per-QR only). | Keep it empty; pairing supplies the origin. `friendlyError` already strips URLs. |
| P2 | `app.tsx:30`, `screens/types.ts:8` | `onOpenDrawer` is passed as `() => undefined` and is unused. | Remove the prop or wire it to the drawer. |
| P2 | `components/ui.tsx:16`, `theme.css:286` | `IconButton variant="filled"` is unused. | Remove the prop and dead CSS, or use it for one clear action. |
| P2 | `components/ui.tsx:224,228,259` | `List`, `Empty`, and `IconList` are unused. | Remove or document as available primitives. |
| P2 | `index.html:7` | `interactive-widget=resizes-content` is Chrome-only; iOS keyboard may cover the composer. | Verify with `visualViewport`; add a fallback if needed. |

### Data

| Sev | File:line | Issue | Recommended fix |
| --- | --- | --- | --- |
| P2 | `screens/chat/tool-labels.ts:77-86` | `webfetch` title includes the full URL, clipped at 56px; query tokens can surface in a tool row. | Show host plus a short path; strip query and hash. |
| P2 | `screens/chat/tool-labels.ts:252-257` | Short absolute paths appear in tool titles; long paths already collapse to two segments. | Prefer basename or the last two segments for all tool titles. |
| P2 | `screens/settings.tsx:364` | Project directory sublabel shows the full path. | Accept for diagnostics, or show basename with the full path only in Diagnostics. |
| P2 | `errors.ts:12-20` | `friendlyError` strips URLs and maps HTTP statuses to plain copy. | Pass; keep raw URLs out of user-facing errors. |
| P2 | `screens/chat/tool-labels.ts:37-42` | Tool group label handles singular/plural and running counts. | Pass; no change. |

### Audit summaries

- Raw URLs / `omnia.local`: no `omnia.local`. No user-visible raw URLs in errors. `api.ts:4` is a config URL, not rendered. The only user-visible URL risk is the `webfetch` tool title above.
- Emoji: none in `src`.
- 10/11px help text: no 10px. `.chat-code-lang` is the only 11px screen text; `.m-badge` is the only 11px shared text. `.m-tiny` is 12px and used only for the setup step index.
- Nested buttons / clickable divs: no nested buttons. The only clickable div is the chat drawer backdrop (`drawer.tsx:59`, `role="presentation"`), which has a keyboard-reachable close button.
- Missing aria-labels on icon-only buttons: none found.
- Sub-44px tap targets: `.chat-copy-text`, `.chat-search-clear`, `.chat-model-clear`; everything else meets 44 or has a 44px hit overlay.
- Duplicate CSS/style tags: no duplicate `<style>` tags. `tool-group.tsx` still injects the same rules now in `theme.css`; `voice.tsx` still overrides `.m-voice-panel` radius/background.
- Dead props: `onOpenDrawer`; `IconButton variant="filled"`; unused `List`, `Empty`, `IconList`.
- Header/spacing deviations: chat header 52px override is gone; setup uses a 44px custom header; voice is full-screen rather than compact; settings diagnostics uses 20px horizontal; setup buttons are 46px; chat code header is 34px; chat suggestions add a gradient fade; voice panel is 18px radius with a 220ms entrance.
