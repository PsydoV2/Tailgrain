# Changelog

Format: [Keep a Changelog](https://keepachangelog.com), versions: [SemVer](https://semver.org).

## Unreleased

- `compose.yaml` is now `docker-compose.yaml` and uses the image tag `latest`, so that `docker compose pull` always
  gets the newest release. Replace your existing Compose file instead of keeping both.

## 0.2.0 - 2026-12-22

- The start page tells you when a new release is out. For this the server asks GitHub once a day, without sending
  any data. Switch it off under Settings > General or with `TAILGRAIN_UPDATE_CHECK=off`.
- Compose now uses the image tag `0.2`. With an older `compose.yaml`, change the tag to get this version.
- The list scrolls sideways when the columns need more room; the time stays in view. Columns fit their content.
- New switch "Wrap lines": when off, long messages stay on one line. The browser remembers it.
- Saved views stay reachable as initials when the sidebar is collapsed.
- INFO is blue and REQUEST is green.
- The theme is a small switch with three icons. Settings are imported by choosing or dropping a file.
- Fixed: marking a long sample line in the format editor. The line wraps, and the selection stays visible while
  you type a field name; Enter assigns it.
- Fixed: with several columns or an open entry, the message column could disappear.

## 0.1.0 - 2026-12-22

First official release.

- New interface: collapsible sidebar with saved views, filters as menus above the full-width list,
  previous and next entry in the side panel, grouped settings, new light and dark colours.
- Fixed: after changing the language, the settings showed the old values and the next save reported a conflict.

## 0.1.0-rc.1 - 2026-12-22

Test release.

First version: file discovery with path patterns, format detection, search, live mode,
setup wizard, login, settings in the browser.
