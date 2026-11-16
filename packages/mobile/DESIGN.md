# Omnia Mobile design contract

This app is a native-feeling phone client for an Omnia desktop. The reference is the ChatGPT iOS app: quiet surfaces, one accent, generous tap targets, and a conversation that reads like a document.

## Non-negotiables

- **No emoji anywhere.** Not in copy, labels, empty states, buttons, or sample data.
- **No gradients** except the composer's bottom fade. No glassmorphism, no neon, no decorative blobs.
- **One accent per screen.** Black/white for primary actions, blue only for links and iOS-style destructive/cancel text.
- **Type is the hierarchy.** Use weight and color, not boxes and shadows.
- **Tap targets at least 44px.** Icon buttons are 40px with 24px glyphs.
- **Safe areas.** Use `env(safe-area-inset-top)` and `env(safe-area-inset-bottom)` through the CSS variables.

## Type

- Family: `-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Inter", "Segoe UI", Roboto, sans-serif`.
  On iOS this is SF Pro. On Android it falls back to the bundled Inter, which is the closest open metric match.
- Header title: 17px / 600 / -0.2px.
- Body: 16px / 400 / 1.45–1.58.
- Secondary: 15px / 400.
- Meta and section labels: 13px and 12px / 600 uppercase with 0.04em tracking.
- Code: 13px mono, 1.5 line height.
- Never use font sizes below 11px.

## Color

Light: background `#ffffff`, elevated `#f7f7f8`, text `#0d0d0d`, muted `#8f8f8f`, bubble/composer `#f4f4f4`, border `#e5e5e5`, primary `#0d0d0d` on white.

Dark: background `#212121`, elevated `#2f2f2f`, text `#ececec`, muted `#9b9b9b`, bubble/composer `#303030`, border `#3a3a3a`, primary white on `#0d0d0d`.

## Chat

- User message: right-aligned, `#f4f4f4` bubble, 22px radius, max width 84%, 10px 16px padding.
- Assistant message: full-width document text, no bubble, 16px / 1.58.
- Message actions: copy and retry, 28px icon buttons, muted, visible on touch and hover.
- Composer: one 26px-radius field, 52px min height, plus/mic on the left, send on the right. Send is a 34px filled circle. No separate toolbar row.
- Suggestions: horizontal chips above the composer only on an empty chat.

## Tool activity

This is the signature detail. Match the calm of the reference, not its exact pixels.

- A run of tool calls collapses into one line: **"Used 4 tools"**, 15px muted, optional spinner while running, chevron on the right.
- Tapping expands a single bordered list, not a stack of cards.
- Each row: 26px icon tile, 14px title, 12px detail, status glyph at the end.
- Status: spinner while running, check when complete, small x when failed. No colored backgrounds.
- Tapping a row opens its detail inline: 12px mono, 260px max height, subtle elevated surface.
- Do not show raw JSON unless the user expands a specific tool.
- Do not animate height with bounce. 180ms ease-out only.
- Running state can show a text shimmer, but no pulsing dots or emoji.

## Settings

Mobile-specific, not a copy of desktop settings:

- **Account**: local profile, connection identity, sign out.
- **Paired devices**: desktop name, last seen, connection state, unlink.
- **Connection**: transport (WebRTC), host, reconnect, pairing code.
- **Appearance**: system / light / dark.
- **Voice**: input language, silence timeout, progress sound.
- **Notifications**: permission, approvals, finished turns.
- **About**: version, licenses, diagnostics.

Rows are 52px, 29px icon tiles, 16px labels, 15px muted values, 18px chevrons. Section headers are uppercase 12px. Destructive rows use red text only, no red fills.

## Voice

- The voice surface stays compact: 240px wide, 56px tall, centered.
- 8 square bars, 4px each with 6px gaps, 5 rows. Center bars lead.
- No panel growth when adding bars. The panel width and height do not change.
- Transcribing state loops the bundled progress sound; cancel is a plain X.
