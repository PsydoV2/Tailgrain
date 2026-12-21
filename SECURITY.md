# Security

Please report vulnerabilities privately through
[GitHub security advisories](https://github.com/PsydoV2/tailgrain/security/advisories/new),
not in a public issue. Include the version, the steps to reproduce and the impact.

Only the latest release receives fixes.

## What Tailgrain does for you

- Log folders are mounted read-only; nothing outside `/logs` can be read, including through symlinks.
- Everything except setup, login and `/healthz` needs a session. A one-time code in the container log protects the setup.
- Log content is treated as untrusted and only ever rendered as text, backed by a strict Content Security Policy.
- No outgoing connections, no telemetry, no Docker socket.

## What you should do

- Use HTTPS as soon as Tailgrain is reachable from outside your machine ([reverse proxy guide](docs/reverse-proxy.md)).
- Behind a reverse proxy, add its address under Settings → General, so that the login lock works per visitor.
