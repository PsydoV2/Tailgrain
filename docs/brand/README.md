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

Logs are read for hours, often at night, and trouble should stand out most. So the interface is white or
near-black with neutral greys, and one blue for everything that can be pressed or is chosen.

| Name | Light | Dark | Role |
| --- | --- | --- | --- |
| Sheet | `#ffffff` | `#1c1e23` | content, inputs, floating panels |
| Ground | `#f7f8f9` | `#16181c` | sidebar, sign-in, code, table heads |
| Primary | `#1a5fd0` | `#2f6fe4` | main action, always with white text |
| Accent | `#1a5fd0` | `#86b4ff` | links, focus, active filters |
| Resin | `#f0a81e` | `#f5b335` | the mark and the open entry in the core sample |

Levels are coloured chips, always with the level as text: info blue, request green, warnings burnt orange, errors
red. Trace and debug step back without a chip, unknown levels are neutral grey. In the core sample only warnings and
errors are coloured, so that trouble stays visible at a glance. All values live in `apps/web/src/styles/tokens.css`; components use only those variables.

## Type

The interface uses the system font. Everything that comes from a log, a path or a pattern is set in
[Recursive](https://www.recursive.design) (OFL, self-hosted) with `MONO` 1, and so is the name with `MONO` 0.
If text is monospaced, it is data.

## Rules

- **The content comes first.** Navigation sits in the sidebar, which folds away to icons (saved views to
  their initials); filters are menus above the list.
- **The core sample is the signature.** The strip beside the list shows every loaded entry as a ring at its
  place in time: gaps, bursts and errors are visible at once.
- **Nothing is out of reach.** The list scrolls both ways in its own pane; the time column stays in view.
- Thin lines and space separate. Shadows only on things that float.
- Corner radius 6 px for controls, 10 px for panels. At most one primary button per view.
- Sentence case everywhere. A button with only an icon has a tooltip and an accessible name.
- Motion only answers an action, at most 160 ms; loading and live are the exceptions.
