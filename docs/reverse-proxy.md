# Reverse proxy

Four things matter in every setup:

1. **Pass on the client IP** (`X-Forwarded-For`) and the scheme (`X-Forwarded-Proto`).
2. **Trust the proxy** in Tailgrain: Settings → General → Trusted proxies, or `TAILGRAIN_TRUSTED_PROXIES`.
   Tailgrain shows the address of an unknown proxy and offers to trust it.
3. **No buffering or compression for `/api/live/`**, and a read timeout well above 15 seconds
   (Tailgrain sends a heartbeat every 15 seconds).
4. **Keep the `Host` header**, or set the public address in Settings → General. Otherwise the
   origin check rejects the login.

A web application firewall may block searches for text such as `<script>` or `../`. Exclude
`/api/search`, `/api/related` and `/api/settings` from body inspection if searches fail with 403.

These examples are not covered by automated tests yet. Please report problems.

## nginx

```nginx
server {
    listen 443 ssl;
    server_name logs.example.com;
    # ssl_certificate ...

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_read_timeout 90s;
    }
}
```

## Apache

```apache
<VirtualHost *:443>
    ServerName logs.example.com
    # SSLEngine on ...
    ProxyPreserveHost On
    RequestHeader set X-Forwarded-Proto "https"
    SetEnvIf Request_URI "/api/(live|search|related)" no-gzip=1
    ProxyPass / http://127.0.0.1:8080/ flushpackets=on timeout=90
    ProxyPassReverse / http://127.0.0.1:8080/
</VirtualHost>
```

Modules: `proxy`, `proxy_http`, `headers`, `setenvif`, `ssl`. Apache adds `X-Forwarded-For` itself.

## Caddy

```caddyfile
logs.example.com {
    reverse_proxy 127.0.0.1:8080 {
        flush_interval -1
    }
}
```

## Traefik (labels)

```yaml
services:
  tailgrain:
    labels:
      - traefik.enable=true
      - traefik.http.routers.tailgrain.rule=Host(`logs.example.com`)
      - traefik.http.routers.tailgrain.entrypoints=websecure
      - traefik.http.routers.tailgrain.tls.certresolver=letsencrypt
      - traefik.http.services.tailgrain.loadbalancer.server.port=8080
```

Do not attach the `compress` middleware to this router.

## Below a path

Set `TAILGRAIN_BASE_PATH=/logs/` and forward the path unchanged:

```nginx
location /logs/ {
    proxy_pass http://127.0.0.1:8080;   # no trailing slash
    # headers as above
}
```
