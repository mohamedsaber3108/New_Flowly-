# FLW-FUX-09: contrast and focus ring notes

Matrix row FUX-09. File changed: `frontend/app/globals.css` (tokens near line 30 and four small rules). Check: `e2e/contrast.mjs`
(prints the exact ratios). Ratios below were worked out by hand with the WCAG 2.x formula and rounded; the script is the proof.

Brand colours are not touched: orange `#ce4816` (action) and `#ed541d` / `#ff8753` (accent), sage `#e9ede4` / `#293326`. PR #43 allow-lists them; the owner decides.

## What changed (before hex, after hex, ratio)

| Token or rule | Before | After | Where it was too weak (before) | Now |
|---|---|---|---|---|
| `--muted` light (secondary text, card meta, footer links, placeholders) | `#6b6d62` | `#62645a` | on soft 4.49, on peach 4.25, on sage 4.43 | bg 5.57, surface 5.96, soft 5.13, peach 4.86, sage 5.07 |
| `--accent-text` light (hover and link colour on cards, step numbers) | `#be3b0e` | `#b0360c` | on peach 4.44 | bg 5.75, surface 6.16, soft 5.30, peach 5.02, sage 5.23 |
| `.ia0` text on the sage insight card | `#6f7e61` (hard coded) | `var(--sage-ink)` = `#55634a` light | light 3.66, dark 3.03 | light 5.41 on sage; dark `#b3c4a3` on dark sage 7.1 |
| `.insight-meta > span` and `.filter-tabs > button > span` | `opacity .7` and `.65` | `opacity 1` | faded text, below 4.5 | full token colour (muted ratios above) |
| placeholders (`input`, `textarea`) | browser default grey (search box, team toolbar had no rule) | `color: var(--muted); opacity: 1` | dark theme about 3.4 | dark muted on surface 7.26; light 5.96 |
| focus ring | `outline: 2px solid var(--focus)` on five element types, other focusable things unstyled | one token `--focus-ring: 2px solid var(--focus)` and `--focus-ring-offset: 5px`, applied to button, a, input, textarea, select, summary, `[tabindex]`, `[role=button]`, `[role=tab]`, `[role=menuitem]` | | `--focus` light `#a43f16`: bg 5.88, surface 6.30, soft 5.42, peach 5.13, sage 5.36. dark `#ffac83`: above 9 on every dark surface |

## Dark theme

Checked, no change needed: `--muted #afb5a8` on bg 8.1, surface 7.26, soft 6.54, peach 6.39, sage 6.27; `--accent-text #ffac83` above 7 everywhere; `--ink #f4f1e9` above 12. Dark surfaces were not the problem; the failures were the light `--muted` / `--accent-text` on the tinted cards, the hard-coded sage text and the faded text.

## Not changed, on purpose (owner decision or exempt)

- Brand orange as text: `em` (`color: var(--accent)`), `.ia1`, `.sl0` white on orange, and `.primary` label. Orange `#ed541d` on the page background is about 3.3:1. This is the brand pair, so it stays and the owner decides.
- `.tech-strip b` (the technology names at opacity .58): logo-type text, exempt under WCAG 1.4.3.
- Disabled calendar days, time slots and buttons (opacity .25 to .4): inactive controls are exempt. A booked slot also says "booked" in text.
- `admin.css` and the admin focus rules (another open PR owns them). The new ring token is declared in `:root`, so the admin can use it later; where an admin rule is more specific it keeps its own ring.
- Not run here: a screen reader or a real browser pass; a full-page axe color-contrast scan (the home page still lists other muted-on-peach spots the script does not cover).
