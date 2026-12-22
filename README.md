# Tailgrain

A lightweight, self-hosted log viewer. Mount a folder, start one container, search in the browser.

![Search results with an opened entry](docs/screenshot.png)

- **No configuration files needed.** Folders, rotation, compression and line formats are detected.
  Whatever is not recognised is still shown as text and searchable.
- **Search** by text, regex, level, time and fields (`status>=500`, `user.id=42`), across all files.
- **Follow a request** across files and services through its ID, or watch new lines live.
- **Your own formats and folder structures** by clicking and marking, without writing a regex.
- **One container, no database, no index, no telemetry**. Logs are mounted read-only. The only outgoing connection asks
  GitHub once a day for a new release; switch it off under Settings → General or with `TAILGRAIN_UPDATE_CHECK=off`.

## Quick start

```bash
docker run -d --name tailgrain \
  -p 127.0.0.1:8080:8080 \
  -v /var/log:/logs:ro \
  -v tailgrain-data:/data \
  ghcr.io/psydov2/tailgrain:0.2

docker logs tailgrain   # shows the setup code
```

Open <http://127.0.0.1:8080>, enter the code, choose a user name and password. Done.

**Files are missing?** Many logs are readable only by `root` or the group `adm`. The page "Sources"
names the files and the group; add it with `--group-add <gid>`, or as `LOG_GROUP` with Compose.

### Docker Compose

Take [`docker-compose.yaml`](docker-compose.yaml), and [`.env.example`](.env.example) as `.env` if you need other
values than the defaults. Further folders are one more line each below `volumes`.

Tailgrain tells you when a new release is out. To update, run `docker compose pull && docker compose up -d`.
Settings stay in the volume. To stay on one version, replace `latest` in `docker-compose.yaml`, for example with `0.2`.

To reach Tailgrain from outside, put it behind HTTPS: [reverse proxy guide](docs/reverse-proxy.md).

## Formats

JSON Lines (Pino, Winston, Bunyan, Zap, Serilog), logfmt, Apache and Nginx access and error logs, IIS,
Syslog (RFC 3164 and 5424), Docker `json-file`, CRI/Kubernetes, Python `logging`,
Log4j/Logback/Spring Boot, Monolog (Laravel, Symfony), and anything with a timestamp at the start.

Rotated files (`app.log.1`, `app.log-20260101`) appear as one. Compressed files (`gz`, `zip`, `tar`,
`tar.gz`) are searched on request, without unpacking them to disk.

Everything else: Settings → Formats. See [`examples/`](examples) for ready-made settings, and for
how to contribute a format without programming.

## When Tailgrain does not fit

Without an index, every search reads the files. That works well for a few GB. If you produce many GB
a day, or need dashboards, metrics or alerts, use Loki or VictoriaLogs.

| | Tailgrain | Loki + Grafana | `grep`, `lnav` |
| --- | --- | --- | --- |
| Setup | one container | several services and a collector | none |
| Suited for | a few GB | large amounts | one server, terminal |
| Browser, login, shareable links | yes | yes | no |
| Dashboards, alerts | no | yes | no |

## Measurements

Production build on a Windows 11 PC with an SSD, synthetic JSON logs, one search at a time:

| | |
| --- | --- |
| Memory, idle | 95 MB |
| Memory, peak while searching 1 GB | 160 MB |
| 20 MB, any search | under 0.3 s |
| 1 GB, text or simple regex | about 2 s |
| 1 GB, comparison (`status>=500`) or a regex that may span lines | 12 to 15 s |
| 1 GB, last 24 hours, newest first | under 0.1 s |
| New line until it appears in live mode | under 1 s |

Repeat the search times with `node apps/api/src/search/bench.ts 1024`. Its memory column includes the generator.
A file that was silent for more than 10 minutes can take up to 10 seconds to appear in live mode.

## Command line

```bash
docker exec tailgrain tailgrain check            # what was found, which formats, which problems
docker exec tailgrain tailgrain reset-password   # prints a new setup code, keeps all settings
docker exec tailgrain tailgrain schema           # JSON schema of settings.json
```

For automated installations: every setting from "General" and "Advanced" also exists as a variable
(`TAILGRAIN_TIMEZONE`), the password hash (argon2id) can come from `TAILGRAIN_PASSWORD_HASH_FILE`, and a
read-only `settings.json` in `/data` switches the UI to view and export.

## Development

Node 24 and pnpm. Put test logs into `dev-logs/`, then:

```bash
pnpm install
pnpm dev        # API on 8080, UI on the port that Vite prints
pnpm typecheck && pnpm lint && pnpm test && pnpm build
```

`KONZEPT.md` is the specification (German), [`AGENTS.md`](AGENTS.md) the working rules.
Security reports: [`SECURITY.md`](SECURITY.md).

## License

[MIT](LICENSE)
