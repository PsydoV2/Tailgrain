# Tailgrain: brand and design system

**Idea.** A *log* is also a tree trunk, *grain* is what time leaves in it. Growth rings record years the
way a log records events: in order, without gaps, and trouble shows. Everything below follows from that.

## Mark

Grain around a knot, whose lines run out like log lines. The innermost line is resin: the newest entry, the tail.

| File | Use |
| --- | --- |
| `mark-on-dark.svg`, `mark-on-light.svg` | the mark alone, at least 18 px high |
| `icon.svg`, `icon-512.png` | app icon, avatar |
| `social-preview.png` | link preview, repository image |

Keep clear space of one line gap around it. Do not rotate or outline it, and give no second line the resin colour.
The name is set in Recursive, weight 800, letter spacing -0.02em: "Tailgrain", never "TailGrain".

## Colour

Logs are read for hours, often at night, and only trouble should stand out. So the interface is a quiet
blue grey, and amber is the single brand colour: resin, and the glow of an amber terminal.

| Name | Light | Dark | Role |
| --- | --- | --- | --- |
| Ink | `#1f2836` | `#1f2836` | header band, sign-in, save bar; the brand in both themes |
| Resin | `#f5b335` | `#f5b335` | the one main action, the open entry; always with dark text |
| Mist (ground) | `#ebedf0` | `#12161d` | page |
| Sheet | `#fbfbfc` | `#191f28` | log list, inputs |
| Steel (accent) | `#2b5589` | `#8fbcf0` | links, focus, selection |

Only warnings (burnt orange) and errors (red) are coloured, always together with the level as text. Info is the
normal case and stays grey. All values live in `apps/web/src/styles/tokens.css`; components use only those variables.

## Type

One family, [Recursive](https://www.recursive.design) (OFL, self-hosted), in two voices: proportional
(`MONO` 0) for the interface, monospaced (`MONO` 1) for everything that comes from a log, a path or a pattern.
If text is monospaced, it is data.

## Rules

- **The core sample is the signature.** The strip beside the list shows every loaded entry as a ring at its
  place in time: gaps, bursts and errors are visible at once. Nothing else competes with it.
- Separate with surface and space, not with boxes. Lines only between rows of data. No cards, and shadows only on
  things that float.
- Corner radius 4 px. Buttons are filled; there is one resin button per view.
- Sentence case everywhere, no icons without a label except in the header.
- Motion only answers an action, at most 160 ms.
