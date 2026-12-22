# Tailgrain – Konzept

Version 3.0, Stand 21.12.2026

**Tailgrain** ist ein leichtgewichtiger, selbst gehosteter Log-Viewer für alle, die
Logdateien haben. Ordner einbinden, Container starten, im Browser suchen.

> **Leitsatz:** Container starten, Rest im Browser einrichten. Niemand muss eine Datei
> bearbeiten oder Regex können, um seine Logs zu lesen.

## 1. Ziel

Ein einzelner Docker-Container bindet beliebige Log-Ordner nur lesend ein und macht sie
durchsuchbar. Er erkennt Ordnerstruktur, Rotation, Kompression und Zeilenformat
möglichst selbst. Was er nicht erkennt, zeigt er als Text und macht es trotzdem durchsuchbar.

**Zielgruppe:** Selfhoster, Entwickler und kleine Teams, denen ein Stack aus Grafana, Loki
und Collector zu groß ist.

**Kernfunktionen:** lesen, suchen, nach Feldern filtern, zusammengehörige Einträge
verknüpfen, live mitlesen, grafisch einrichten, eigener Login.

**Nicht-Ziele:** Dashboards, Metriken, Alerts, Datenbank, persistenter Index,
Rollenverwaltung, Schreiben oder Löschen von Logs, Telemetrie.

### Was „egal wie und wo“ bedeutet

|                  | Version 1                                                                           | Später möglich                 | Nicht geplant                      |
| ---------------- | ----------------------------------------------------------------------------------- | ------------------------------ | ---------------------------------- |
| **Wo**           | alles, was sich als Ordner einbinden lässt: lokale Ordner, Docker-Volumes, NFS, SMB | S3, SSH, Docker-API, journald  | eigene Agenten auf anderen Servern |
| **Wie abgelegt** | einzelne Dateien, Tagesordner, beliebig verschachtelt, rotiert, archiviert          |                                |                                    |
| **Aufbau**       | bekannte Formate automatisch, eigene per Klick oder Regex, sonst als Text           | Formate als Community-Sammlung | Binärformate                       |

### Größenordnung

Ohne Index liest jede Suche die Dateien. Das passt für einige GB. Wer täglich viele GB
erzeugt, ist mit Loki oder VictoriaLogs besser bedient. Das steht auch so im README.

## 2. Schnellstart

```bash
docker run -d --name tailgrain \
  -p 127.0.0.1:8080:8080 \
  -v /var/log:/logs:ro \
  -v tailgrain-data:/data \
  ghcr.io/psydov2/tailgrain:1
```

Danach führt ein Assistent im Browser durch die Einrichtung:

1. **Einrichtungscode** aus dem Container-Log eingeben. So kann niemand Fremdes eine
   frisch gestartete Instanz übernehmen.
2. **Benutzername und Passwort** festlegen
3. **Gefundene Logs ansehen:** Ordner, erkannte Formate und Beispielzeilen, alles vorausgewählt
4. **Fertig.** Sprache und Zeitzone kommen vom Browser und sind änderbar.

Wer nichts anpassen will, klickt nur weiter. Alles lässt sich später ändern.

## 3. Technik

Gleicher Aufbau wie bei [LazySentry](https://github.com/PsydoV2/LazySentry), damit sich Code,
Werkzeuge und Erfahrung übertragen lassen.

| Bereich                | Technik                                                                    |
| ---------------------- | -------------------------------------------------------------------------- |
| Sprache                | TypeScript (strict), ESM                                                   |
| Laufzeit               | Node 24 LTS (LazySentry nutzt Node 22, dessen Support im April 2027 endet) |
| Repository             | pnpm-Workspace: `apps/api`, `apps/web`, `packages/shared`                  |
| Backend                | Fastify 5 mit `helmet`, `cookie`, `session`, `rate-limit`, `static`        |
| Prüfung aller Eingaben | Zod, Schemas in `packages/shared` für API und Oberfläche                   |
| Frontend               | React 19, Vite, TanStack Query, eigenes CSS, keine externen CDNs           |
| Suche und Parser       | Worker-Threads (`node:worker_threads`) im selben Container                 |
| Passwort               | argon2id                                                                   |
| Speicherung            | `/data/settings.json` und `/data/auth.json`, keine Datenbank               |
| Archive                | `node:zlib`, `tar-stream`, `yauzl`                                         |
| Tests                  | Vitest                                                                     |
| Image                  | `node:24-alpine` mit `tini`, Benutzer `node`, für `amd64` und `arm64`      |
| CI                     | GitHub Actions, Veröffentlichung auf GHCR bei einem Release-Tag            |

### 3.1 Aufbau im Betrieb

Ein Container, ein Node-Prozess:

- **Hauptthread:** HTTP, Login, Einstellungen, Auslieferung der Oberfläche. Er führt nie
  Regex von Benutzern aus und liest nie große Dateien, damit die Oberfläche immer reagiert.
- **Such-Worker:** einer pro laufender Suche, höchstens zwei gleichzeitig, mit eigener
  Speichergrenze (`resourceLimits`)
- **Live-Worker:** einer für alle Streams, prüft Dateigrößen und liest neue Zeilen
- **Vorschau:** Muster und Formate aus den Einstellungen testet ebenfalls ein Worker

### 3.2 Schutz vor blockierenden Regex

JavaScript-Regex können bei ungünstigen Mustern extrem lange laufen. Das betrifft
Suchbegriffe und eigene Formate:

- Worker melden regelmäßig Fortschritt. Bleibt die Meldung 2 Sekunden aus, beendet der
  Hauptthread den Worker mit `terminate()` und meldet „Dieses Muster ist zu aufwendig“.
- Eine Nachricht an den Worker reicht dafür nicht, weil ein hängender Regex sie nicht verarbeitet
- Blockiert das Format einer Quelle den Live-Worker, wird nur diese Quelle im Live-Modus
  angehalten und der Fehler auf der Quellen-Seite angezeigt
- Freitextsuche ohne Regex nutzt einfache Textsuche und ist nicht betroffen

### 3.3 Aus LazySentry übernehmen

| Teil                                                                                                       | Anpassung                                                                        |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Fastify-Grundgerüst, Fehlerformat (`lib/errors.ts`)                                                        | keine                                                                            |
| Origin-Prüfung (`auth/session.ts`)                                                                         | `public_url` aus den Einstellungen statt `APP_ORIGIN`                            |
| Session                                                                                                    | `SameSite=Lax` statt `Strict`, eigener Speicher im RAM mit Ablauf und Obergrenze |
| Passwortregeln und argon2-Parameter (`auth/users.ts`)                                                      | `auth.json` statt SQLite, nur ein Benutzer                                       |
| Setup-Assistent                                                                                            | Einrichtungscode ergänzen, Log-Vorschau statt Git-Konto                          |
| UI-Bausteine: `Modal`, `Popup`, `Select`, `SearchField`, `FilterChip`, `EmptyState`, `LoadingState`, Theme | nur das Verhalten, Aussehen siehe Abschnitt 8.1                                                              |
| `Dockerfile` und Workflow für GHCR                                                                         | ohne Scanner, `git` und zweiten Dienst                                           |

Nicht übernommen werden SQLite/Drizzle, Rollen, Job-Queue und Benachrichtigungen.

### 3.4 Zielwerte

| Zielwert                                                 | Grenze            |
| -------------------------------------------------------- | ----------------- |
| RAM im Leerlauf                                          | unter 100 MB      |
| RAM bei einer Suche, unabhängig von der Datenmenge       | unter 200 MB      |
| Suche über 20 MB unkomprimierte Logs                     | unter 1 Sekunde   |
| Suche über 1 GB unkomprimierte Logs (ein Worker, SSD)    | unter 15 Sekunden |
| Schnellstart bis zum ersten Suchtreffer, inkl. Assistent | unter 3 Minuten   |

Die Image-Größe wird gemessen und im README genannt, ist aber kein hartes Ziel.

**Grundlage:** Ein Prototyp mit Node 22 las 200 MB künstliche Logs mit Regex in rund 1,3
Sekunden bei etwa 95 MB RAM. Ein Fastify-Server ohne Funktionen belegte rund 66 MB. Das fertige
Tool prüft mehr pro Zeile, deshalb sind die Grenzen großzügiger und nach Schritt 3 neu zu messen.

## 4. Dateien finden

### 4.1 Automatisch

- Eingebundene Ordner rekursiv durchsuchen, Binärdateien am Inhalt erkennen und überspringen
- Labels ohne Konfiguration: `folder` (relativer Ordner) und `file` (Name ohne Rotationszusatz)
- Grenzen für Tiefe und Dateizahl; werden sie erreicht, erscheint ein Hinweis
- Dateiliste bei jeder Suche neu ermitteln, damit neue Dateien sofort erscheinen

### 4.2 Mit Pfadmustern

Muster machen aus Ordner- und Dateinamen eigene Filter. Normalerweise entstehen sie per
Klick (Abschnitt 6.2), von Hand schreiben muss man sie nur in Sonderfällen:

| Struktur                | Muster                                         |
| ----------------------- | ---------------------------------------------- |
| Ein Ordner pro App      | `{app}/*.log`                                  |
| Tagesordner             | `{app}/{date:%Y-%m-%d}/{level}.log`            |
| Datum im Namen          | `{service}-{date:%Y%m%d}.log`                  |
| Beliebige Tiefe         | `{host}/**/{file}.log`                         |
| Dateien in einem Archiv | `{app}/{date:%Y-%m-%d}.tar.gz!/**/{level}.log` |

- `{name}` ist ein frei benannter Filter, `*` gilt innerhalb eines Ordners, `**` darüber hinweg
- `!/` trennt Archiv und Inhalt. Steht derselbe Name zweimal im Muster, müssen beide Werte gleich sein.
- `{date}` grenzt vorab ein. Ein Tag Spielraum davor und danach fängt Einträge um Mitternacht ab.

### 4.3 Rotation, Archive und Duplikate

- Übliche Rotation erkennen: `app.log.1`, `app.log.2.gz`, `app.log-20260101`,
  Umbenennen und `copytruncate`. Alle Teile erscheinen als eine zusammenhängende Datei.
- **Formate in Version 1:** gz, zip, tar und tar.gz. Danach zst, bz2 und xz.
- Den Typ am Inhalt erkennen, nicht an der Endung
- Direkt aus dem Stream lesen, nichts entpacken; in Archiven nur reguläre Dateien lesen
- Obergrenze für die entpackte Größe. Defekte Archive ergeben einen Hinweis, die Suche läuft weiter.
- **Dateien am Inhalt wiedererkennen:** Fingerabdruck über die ersten bis zu 1024 Byte.
  Verweise und Cursor bleiben so gültig, wenn eine Datei umbenannt oder komprimiert wird.
- Liegt derselbe Inhalt innerhalb einer Rotationsreihe doppelt vor, z. B. als Datei und im
  Archiv, zählt nur das unkomprimierte Original. Dateien unter 1024 Byte gelten nie als
  Duplikat. Übersprungenes steht in der Diagnose.

## 5. Zeilen verstehen

### 5.1 Eingebaute Formate

| Gruppe       | Formate                                                                    |
| ------------ | -------------------------------------------------------------------------- |
| Strukturiert | JSON Lines (z. B. Pino, Winston, Bunyan, Zap, Serilog), logfmt             |
| Webserver    | Apache/Nginx Access (common, combined), Nginx Error, Apache Error, IIS W3C |
| System       | Syslog RFC 3164 und RFC 5424                                               |
| Container    | Docker `json-file`, CRI/Kubernetes; die innere Zeile wird erneut erkannt   |
| Frameworks   | Python `logging`, Log4j/Logback/Spring Boot, Monolog (Symfony, Laravel)    |
| Allgemein    | Zeitstempel am Zeilenanfang, Level im Kopf, Rest als Nachricht             |
| Rückfall     | reiner Text, jede Zeile ein Eintrag                                        |

### 5.2 Automatische Erkennung

- Pro Datei eine Stichprobe von bis zu 200 Zeilen gegen alle Formate prüfen.
- **Eigene Formate zuerst:** Selbst angelegte Formate nehmen an der Erkennung teil und haben
  Vorrang vor eingebauten. So dürfen in einem Ordner Apps mit verschiedenem Zeilenaufbau liegen.
- Bei Gleichstand gewinnt das speziellere Format.
- Reicht die Trefferquote nicht, gilt das allgemeine Format oder reiner Text.
  Nichts wird verworfen.
- Das Ergebnis ist in der Oberfläche sichtbar und dort änderbar
- Nur im RAM merken, begrenzt, und neu prüfen, wenn sich die Datei ersetzt

### 5.3 Einheitliches Modell

Jeder Eintrag besteht aus Zeit, Level, Nachricht, Feldern, Labels und dem Original.

- **Zeit:** ISO 8601, Unix-Zeit (s, ms, µs, ns) und gängige Schreibweisen automatisch,
  andere per `strftime`-Muster
  - ohne Zeitzone: `timezone` der Quelle
  - ohne Jahr (klassisches Syslog): aus Dateidatum und Reihenfolge ableiten
  - ohne Zeitstempel: Zeit des vorherigen Eintrags, sonst Dateidatum; als „geschätzt“ markieren
- **Level:** Varianten wie `WARN`, `warning`, `W` oder Pino `40` auf Trace, Debug, Info,
  Warn, Error, Fatal abbilden. Eigene Level wie `REQUEST` oder `AUDIT` bleiben erhalten.
  Das Level der Zeile hat Vorrang vor einem Level aus dem Pfad, deshalb werden Dateien
  nie allein wegen ihres Namens übersprungen.
- **Felder:** aus JSON, logfmt, benannten Regex-Gruppen und `key=value`. Verschachteltes
  JSON wird zu `user.id`.
- **Mehrzeilig:** Zeilen, die nicht zum Format passen (z. B. Stacktraces), gehören zum
  vorherigen Eintrag. Bei reinem Text gilt das nicht.
- **Zeichensatz:** UTF-8, UTF-16 mit BOM, sonst in der Quelle einstellbar; CRLF verarbeiten,
  ANSI-Farbcodes in der Anzeige entfernen

### 5.4 Eigene Formate

Drei Stufen, vom Einfachen zum Genauen:

| Stufe            | Bedienung                                                                                      | Geeignet für                           |
| ---------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------- |
| **Trennzeichen** | Trennzeichen wählen, Spalten benennen                                                          | feste Spalten, z. B. `Zeit;Level;Text` |
| **Markieren**    | In einer Beispielzeile Text markieren und „Zeit“, „Level“, „ID“ oder ein eigenes Feld zuweisen | die meisten eigenen Formate            |
| **Regex**        | erzeugten Regex bearbeiten oder eigenen schreiben                                              | Sonderfälle, optionale Teile           |

Regex folgen der JavaScript-Schreibweise. Die verbreitete Form `(?P<name>...)` wird beim
Speichern automatisch in `(?<name>...)` umgewandelt. Im Regex haben `time`, `level`, `message` und `id` feste Bedeutung, alle anderen benannten
Gruppen werden zu Feldern.

## 6. Konfiguration

### 6.1 Grundregel

| Ort                 | Inhalt                                                         | Wer braucht es                      |
| ------------------- | -------------------------------------------------------------- | ----------------------------------- |
| **Oberfläche**      | alles, was sich im laufenden Betrieb ändern lässt              | alle                                |
| **`.env`**          | was vor dem Start feststehen muss: Port, Log-Ordner, Unterpfad | wer von den Standardwerten abweicht |
| **`settings.json`** | dieselben Einstellungen wie in der Oberfläche, als Datei       | Backup, Weitergabe, Automatisierung |

Eine Einstellung gehört nur dann in die `.env`, wenn sie in der Oberfläche technisch nicht
möglich oder unsicher wäre. Neue Funktionen brauchen immer zuerst einen Platz in der Oberfläche.

### 6.2 In der Oberfläche

- **Quellen:** Ordner aus einer Liste der eingebundenen Verzeichnisse wählen, Dateien
  ausschließen, Zeitzone und Format festlegen
- **Pfade per Klick:** Tailgrain zeigt einen echten Pfad als Bausteine, z. B.
  `shop` / `2026-01-01` / `error.log`. Man klickt einen Baustein an und nennt ihn „App“,
  „Datum“ oder „Level“. Das Muster entsteht automatisch.
- **Formate:** die drei Stufen aus Abschnitt 5.4
- **Presets, Ansichten, Verknüpfungsfelder:** aus der aktuellen Suche heraus speichern
- **Allgemein:** Sprache, Zeitzone, öffentliche Adresse, Hinweis auf neue Versionen, Passwort ändern
- **Reverse Proxy:** Erkennt Tailgrain einen unbekannten Proxy, zeigt es dessen Adresse und
  bietet nach Erklärung „Diesem Proxy vertrauen“ an
- **Erweitert:** Grenzwerte, standardmäßig eingeklappt

**Bedienregeln:**

- Jede Änderung zeigt vor dem Speichern eine **Vorschau mit echten Zeilen**: was erkannt
  wird, was nicht, und wie viele Dateien betroffen sind
- Speichern wirkt sofort, ohne Neustart
- Die letzten 10 Stände bleiben erhalten und lassen sich mit einem Klick zurückholen
- Verständliche Begriffe, Hilfetext direkt am Feld, sinnvolle Vorauswahl
- Export und Import als JSON; der Import zeigt vorher, was sich ändert

### 6.3 `.env`

Alle Werte haben Standards, die Datei ist optional. Eine kommentierte `.env.example` liegt bei.

```bash
# Ordner mit Logs auf dem Server
LOG_PATH=/var/log
# Adresse und Port, unter denen Tailgrain erreichbar ist
BIND_ADDRESS=127.0.0.1
PORT=8080
# Gruppe, die die Logs lesen darf (herausfinden: getent group adm)
LOG_GROUP=4
# Nur für Betrieb im Unterpfad, z. B. /logs/
TAILGRAIN_BASE_PATH=/
```

- Jede Einstellung aus „Allgemein“ und „Erweitert“ geht zusätzlich als Variable, z. B.
  `TAILGRAIN_TIMEZONE`. **Reihenfolge:** Umgebungsvariable vor `settings.json` vor Standardwert.
- Durch eine Variable gesetzte Werte sind in der Oberfläche gesperrt und nennen deren Namen
- Login abschalten geht nur hier (`TAILGRAIN_AUTH=off`), damit es nicht aus Versehen passiert

**Grenze der Oberfläche:** Ein Container kann sich keine neuen Ordner vom Server holen. Für
weitere Log-Ordner zeigt Tailgrain deshalb die passende Zeile für die `docker-compose.yaml` zum
Kopieren. Nach dem Neustart erscheint der Ordner automatisch in der Auswahl.

### 6.4 `settings.json`

Die Oberfläche liest und schreibt `/data/settings.json`. Von Hand bearbeiten ist möglich, aber
nie nötig. In JSON müssen Backslashes in Regex doppelt stehen, die Oberfläche macht das selbst.

```json
{
  "version": 1,
  "general": {
    "public_url": "",
    "timezone": "UTC",
    "language": "auto",
    "trusted_proxies": []
  },
  "sources": [
    {
      "name": "webserver",
      "root": "/logs/nginx"
    },
    {
      "name": "shop",
      "root": "/logs/shop",
      "paths": [
        "{service}/{date:%Y-%m-%d}.log",
        "{service}/old/{date:%Y-%m-%d}.log.gz"
      ],
      "exclude_paths": ["**/debug-*"],
      "format": "shop-app",
      "timezone": "Europe/Berlin"
    }
  ],
  "formats": [
    {
      "name": "shop-app",
      "type": "regex",
      "regex": "^\\[(?<time>[^\\]]+)\\] (?<level>\\w+) \\((?<id>[^)]*)\\) (?<message>.*)$",
      "time_format": "%d.%m.%Y %H:%M:%S",
      "key_values": {
        "separator": " ",
        "only_head": true
      },
      "extract": [
        {
          "field": "status",
          "regex": "\\bHTTP (\\d{3})\\b"
        }
      ]
    }
  ],
  "link_fields": ["id", "trace_id", "request_id", "correlation_id"],
  "presets": [
    {
      "name": "Hide successful health checks",
      "default": false,
      "exclude": {
        "status": "200-399",
        "regex": "/(health|healthz|ping)\\b"
      }
    }
  ],
  "views": [],
  "limits": {
    "search_timeout": "30s",
    "concurrent_searches": 2,
    "archive_bytes": 2147483648
  }
}
```

- Fehlende Einträge bekommen Standardwerte, unbekannte ergeben eine Warnung
- Ein JSON-Schema, erzeugt aus den Zod-Schemas, liefert Autovervollständigung im Editor
- Schreiben erst in eine temporäre Datei, dann umbenennen, damit ein Absturz nichts zerstört
- Bei fehlerhafter Datei startet Tailgrain mit dem letzten gültigen Stand und zeigt Zeile und
  Fehler. Die fehlerhafte Datei bleibt unverändert liegen.
- Wurde die Datei zwischenzeitlich geändert, überschreibt die Oberfläche sie nicht, sondern
  fragt nach
- `version` erlaubt automatische Umstellung bei Updates, mit Sicherung der alten Datei
- **Zugangsdaten** liegen getrennt in `/data/auth.json` (nur Hash, Modus 600). Export und
  `settings.json` lassen sich daher ohne Passwort-Hash weitergeben.
- **Automatisierung:** Wird `settings.json` schreibgeschützt eingebunden, schaltet die
  Oberfläche auf „nur ansehen und exportieren“
- Fehlt das Volume `/data`, warnt Tailgrain, dass Einstellungen beim Neuerstellen des
  Containers verloren gehen

### 6.5 Beispiel: mehrere Backends in einem Ordner

```
/opt/backend-apps/logs/
  beerhunter/2026-12-21/request.log
  beerhunter/Archive/2026-12-01.gz      (tar.gz)
  geobingogo/2026-12-21/error.log
  skribblex/2026-12-21/info.log
```

1. `LOG_PATH=/opt/backend-apps/logs` in der `.env` setzen und starten
2. In einem Beispielpfad `beerhunter` als „App“, das Datum als „Datum“ und `request` als
   „Level“ anklicken. Die Zuordnung gilt sofort für alle Apps.
3. Für `Archive` einmal wiederholen
4. In einer Beispielzeile Zeit, Level und ID markieren

Neue Apps im selben Ordner erscheinen automatisch. Backends an anderen Orten brauchen eine
weitere Zeile in der `docker-compose.yaml` und danach dieselben Schritte.

## 7. Suchen

### 7.1 Ablauf

- Dateien im Such-Worker streamend lesen, nie komplett in den RAM laden
- Zeilen auf Byte-Ebene trennen und erst danach dekodieren. Offsets sind immer Bytes, sonst
  stimmen sie bei Umlauten nicht.
- Bei Freitext zuerst prüfen, ob der Begriff im Rohtext vorkommt, und nur dann zerlegen
- Vorab eingrenzen über Labels, Datum im Pfad und den bekannten Zeitbereich der Datei
- Standard: letzte 24 Stunden, neueste zuerst. Dateien in zeitlicher Reihenfolge lesen und
  aufhören, sobald die Seite voll ist und alle übrigen Dateien nur Älteres enthalten.
- Fortschritt anzeigen, Abbrechen jederzeit möglich; Abbruch auch, wenn der Client trennt
- **Zeitablauf:** Tailgrain zeigt, bis zu welchem Zeitpunkt das Ergebnis vollständig ist,
  und bietet „Weitersuchen“ an. Unsichere Treffer davor werden nicht gezeigt.

### 7.2 Suchmöglichkeiten

- Freitext oder Regex, Groß-/Kleinschreibung, Ausschlusstext
- Feldfilter: `status>=500`, `method=POST`, `user.id=42`, `duration>1000`
- Labels, Level und Zeitraum als eigene Filter
- Presets und eigene Ansichten, gespeichert in den Einstellungen und auf jedem Gerät verfügbar

### 7.3 Speicher und Blättern

- 200 Einträge pro Seite. Nur die besten Treffer der Seite behalten, je mit Vorschau;
  der volle Eintrag lädt beim Aufklappen.
- Eindeutige Reihenfolge: Zeit, Quelle, Datei-Fingerabdruck, Offset
- Cursor und Verweise sind undurchsichtig und per HMAC signiert (Schlüssel im RAM)
- Überlange Zeilen und Einträge kürzen, sichtbar kennzeichnen, nie abbrechen.
  `readline` ist dafür ungeeignet, weil es Zeilen unbegrenzt puffert.
- An den Hauptthread gehen nur fertige Seiten mit Vorschauen, nie Rohdaten
- Höchstens zwei Suchen gleichzeitig, weitere warten kurz und erhalten dann HTTP 429

## 8. Oberfläche

Englisch ist Standard, Deutsch ist enthalten. Texte liegen in Sprachdateien, damit andere
weitere Sprachen beitragen können.

- **Filterleiste:** baut sich aus den tatsächlich vorhandenen Labels, Leveln und Feldern auf
- **Ergebnisliste:** Zeit, Quelle, Level (farbig und als Text), Nachricht, Treffer
  hervorgehoben; Spalten für beliebige Felder zuschaltbar
- **Details:** Originaleintrag, Felder, Dateipfad, Kopieren, „danach filtern“, „ausschließen“
  und „Umgebung zeigen“ (Zeilen davor und danach in derselben Datei)
- **Verknüpfen:** Bei `link_fields` zeigt ein Klick alle Einträge mit demselben Wert, über
  alle Quellen und chronologisch. Für jedes andere Feld geht das über das Menü. Umschaltbar
  auf „überall im Text“. Aktive Filter gelten hier nicht.
- **Live-Modus:** neue Einträge erscheinen automatisch, pausiert beim Scrollen, zeigt „X neue Einträge“
- **Archive:** standardmäßig aus. Liegt ein Teil des Zeitraums nur im Archiv, erscheint ein
  Hinweis mit Knopf zum Einbeziehen.
- **Quellen-Seite:** Dateien, erkanntes Format, Trefferquote, Zeitbereich und Probleme, jeweils
  mit Knopf zum Beheben
- **Einstellungen:** wie in Abschnitt 6.2
- **Teilbare Links:** Der Filterzustand steht im URL-Fragment (`#...`) und landet nicht im Access-Log
- Dark Mode, mobil nutzbar, per Tastatur bedienbar, klare Lade-, Leer- und Fehlerzustände
- Aktive Presets sind immer sichtbar, damit nichts unbemerkt fehlt

### 8.1 Gestaltung

Tailgrain hat eine eigene Marke und ein eigenes Design-System, unabhängig von LazySentry.
Leitidee ist die Holzmaserung: Jahresringe halten Zeit fest wie ein Log. Zeichen, Farben, Schrift
und Regeln stehen in `docs/brand/README.md`, die Werte in `apps/web/src/styles/tokens.css`.

## 9. API

| Methode   | Pfad                                         | Zweck                                                                                                         |
| --------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| POST      | `/api/setup`                                 | Ersteinrichtung, nur mit Einrichtungscode und nur einmal                                                      |
| POST      | `/api/login`, `/api/logout`, `/api/password` | Anmelden, abmelden, Passwort ändern                                                                           |
| GET       | `/api/meta`                                  | Quellen, Labels, Level, Felder, Zeitbereich, Presets                                                          |
| GET       | `/api/sources`                               | Dateien, erkannte Formate, Probleme                                                                           |
| POST      | `/api/search`                                | `sources, labels, levels, fields, from, to, q, regex, case, exclude, presets, archives, order, cursor, limit` |
| POST      | `/api/entry`                                 | vollständiger Eintrag, optional mit Umgebung                                                                  |
| POST      | `/api/related`                               | `field`, `value`, `scope` (`field` oder `text`), `archives`, `cursor`                                         |
| GET, POST | `/api/settings`                              | Einstellungen lesen und speichern, mit Revisionsprüfung                                                       |
| POST      | `/api/settings/preview`                      | Quelle, Pfadmuster oder Format an echten Zeilen testen                                                        |
| GET, POST | `/api/settings/history`                      | frühere Stände ansehen und zurückholen                                                                        |
| POST      | `/api/live`                                  | Filter übergeben, liefert eine zufällige Stream-ID                                                            |
| GET       | `/api/live/{stream}`                         | Server-Sent Events zu dieser Stream-ID                                                                        |
| GET       | `/healthz`                                   | ohne Login, nur `ok`                                                                                          |

Suchbegriffe stehen immer im JSON-Body, nie in der URL. `from` ist einschließlich, `to` ausschließlich.

### Live-Modus

- `EventSource` kann nur GET, deshalb werden die Filter vorab per POST hinterlegt.
  Die Stream-ID gehört zur Session und verfällt nach 60 Sekunden ohne Verbindung.
- Dateigrößen abfragen statt `inotify`, weil das auch auf NFS und SMB funktioniert:
  kürzlich geänderte Dateien alle 500 ms, alle anderen alle 10 Sekunden
- Den letzten Eintrag 500 ms zurückhalten, damit Folgezeilen noch angehängt werden
- Rotation, neue und verkürzte Dateien sowie halb geschriebene Zeilen berücksichtigen
- Heartbeat alle 15 Sekunden; Puffer pro Client begrenzen und „X Einträge übersprungen“ anzeigen
- Bei Logout oder Ablauf der Session den Stream sofort schließen

## 10. Sicherheit

Logs enthalten oft IP-Adressen und andere persönliche Daten. Die Standardwerte müssen
deshalb auch ohne Fachwissen sicher sein.

### Anmeldung und Session

- Alles außer Ersteinrichtung, Login, deren Assets und `/healthz` erfordert eine Session
- **Ersteinrichtung:** zufälliger Code im Container-Log, nach 5 Fehlversuchen ein neuer. Bis
  zum Abschluss sind keine Logs abrufbar, danach ist der Endpunkt dauerhaft gesperrt.
- Passwort als argon2id-Hash (19 MiB, 2 Durchläufe, wie LazySentry), 12 bis 1024 Zeichen;
  höchstens zwei Prüfungen gleichzeitig, damit viele Anmeldungen den Speicher nicht füllen
- Passwort ändern verlangt das alte und beendet alle anderen Sessions
- Passwort vergessen: `docker exec tailgrain tailgrain reset-password` erzeugt einen neuen
  Einrichtungscode, die übrigen Einstellungen bleiben erhalten
- Für automatische Installationen geht der Hash auch über `TAILGRAIN_PASSWORD_HASH_FILE`
- Fehlt oder beschädigt sich `auth.json` nach der Einrichtung, bleibt der Zugang gesperrt, bis
  ein neuer Einrichtungscode verwendet wird
- `TAILGRAIN_AUTH=off` zeigt eine dauerhafte Warnung
- Gleiche Meldung und ähnliche Antwortzeit bei falschem Benutzer und falschem Passwort
- **Pro IP:** nach 5 Fehlversuchen 15 Minuten Sperre, bei IPv6 pro /64-Netz
- **Global:** bei vielen Fehlversuchen nur verzögern, nie sperren
- **Unbekannter Proxy:** Kommt `X-Forwarded-For` von einer privaten, nicht eingetragenen
  Adresse, teilen sich vermutlich alle Besucher diese IP. Dann nur verzögern statt sperren
  und eine Warnung mit der passenden Einstellung ausgeben.
- `X-Forwarded-For` nur von `trusted_proxies` auswerten, von rechts nach links bis zur
  ersten nicht vertrauenswürdigen Adresse
- Session-ID zufällig (mind. 128 Bit), serverseitig im RAM; ein Neustart meldet ab. Der
  Signaturschlüssel entsteht beim Start, es ist also kein Schlüssel in der `.env` nötig.
- Cookie: `HttpOnly`, `SameSite=Lax`, `Secure` bei HTTPS. Bei reinem HTTP im Heimnetz
  funktioniert der Login, die Oberfläche warnt aber.
- Alle POST-Anfragen gegen `Origin` prüfen: gegen `public_url`, sonst gegen den `Host`-Header

### Log-Inhalte und Dateizugriff

- **Log-Inhalte sind nicht vertrauenswürdig:** nur als React-Text ausgeben. `dangerouslySetInnerHTML`
  ist im ganzen Projekt verboten und wird per Lint-Regel geprüft. Treffer werden über einzelne
  Textteile hervorgehoben, Links aus Logs nicht anklickbar gemacht.
- CSP: `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'self'; frame-ancestors 'none'`
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, API mit `Cache-Control: no-store`
- Quellen sind nur unterhalb von `/logs` erlaubt, auch über Einstellungen und Import. Die
  Such-API nimmt keine Dateipfade an; Nach dem Öffnen den tatsächlichen Pfad der Datei
  prüfen und alles außerhalb der Quelle ablehnen, damit Symlinks nicht herausführen. Übersprungene Symlinks stehen in der Diagnose.
- Regex nur in Workern ausführen (Abschnitt 3.2), Eingabelängen begrenzen
- Keine Shell-Aufrufe; Suchbegriffe und Log-Inhalte nicht selbst protokollieren
- Kein Docker-Socket nötig. Einzige ausgehende Verbindung ist die Update-Prüfung: einmal am Tag fragt der Server
  bei GitHub nach dem neuesten Release, ohne Daten zu senden. Abschaltbar in der Oberfläche oder mit
  `TAILGRAIN_UPDATE_CHECK=off`

## 11. Deployment

Diese `docker-compose.yaml` muss man normalerweise nicht bearbeiten, Abweichungen stehen in der `.env`:

```yaml
services:
  tailgrain:
    image: ghcr.io/psydov2/tailgrain:latest
    container_name: tailgrain
    ports:
      - "${BIND_ADDRESS:-127.0.0.1}:${PORT:-8080}:8080"
    volumes:
      - ${LOG_PATH:-/var/log}:/logs/main:ro
      # weitere Ordner:
      # - /opt/app/logs:/logs/app:ro
      - tailgrain-data:/data
    group_add: ["${LOG_GROUP:-4}"]
    environment:
      TAILGRAIN_BASE_PATH: ${TAILGRAIN_BASE_PATH:-/}
    healthcheck:
      test: ["CMD", "tailgrain", "healthcheck"]
      interval: 30s
      timeout: 3s
      retries: 3
    read_only: true
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    mem_limit: 384m
    restart: unless-stopped

volumes:
  tailgrain-data:
```

- **Reserve:** Das Speicherlimit liegt bewusst über dem Zielwert, damit ein Ausreißer den
  Container nicht beendet
- **Schreibrechte:** Nur `/data` ist beschreibbar. Das Image legt den Ordner mit passendem
  Besitzer an; bei einem eigenen Ordner statt Volume nennt Tailgrain den nötigen `chown`-Befehl.
- **Leserechte** sind der häufigste Stolperstein: Viele Logs sind nur für `root` oder `adm`
  lesbar. Tailgrain nennt die betroffenen Dateien und den passenden Wert für `LOG_GROUP`.
- **Reverse Proxy:** getestete Anleitungen für nginx, Apache, Caddy und Traefik. Darin:
  Client-IP weitergeben, Pufferung und Kompression für den Stream abschalten, Timeout über
  15 Sekunden, Hinweis auf Web-Application-Firewalls, die Suchen nach `<script>` blockieren.

## 12. Projekt und Veröffentlichung

- **Repository:** `github.com/PsydoV2/tailgrain`, Image `ghcr.io/psydov2/tailgrain`
- **Lizenz: MIT**, damit alle es frei nutzen können, auch Firmen. LazySentry steht unter
  CC BY-NC. Eigenen Code daraus darf der Urheber unter MIT neu veröffentlichen, Beiträge anderer
  nur mit deren Zustimmung.
- Öffentliches Repository mit README auf Englisch: Screenshot, Schnellstart, Vergleich,
  „Wann Tailgrain nicht passt“
- `examples/` mit fertigen `settings.json` zum Importieren, die alle im CI mitgetestet werden: Nginx,
  Syslog, Docker-Logs, Laravel, Spring Boot, Node mit Pino, Tagesordner mit Archiven
- **Formate beitragen:** ein JSON-Block, direkt aus der Oberfläche exportiert, plus Beispielzeilen und erwartetes Ergebnis,
  ganz ohne Programmieren
- Semantische Versionen, Changelog, Image-Tags `1`, `1.2`, `1.2.3` und `latest`, Images signiert und für beide Architekturen
- `SECURITY.md` mit Meldeweg, automatische Prüfung der Abhängigkeiten

## 13. Umsetzung in Schritten

1. Workspace, CI und Grundgerüst aus LazySentry; einheitliches Modell, Testdaten, Formate
   JSON, logfmt, allgemein und Text, eigene Regex
2. Dateisuche, Pfadmuster, automatische Erkennung, Befehl `tailgrain check` als Diagnose im Terminal
3. Suche im Worker mit Zeitbereich, Feldfiltern, Cursor, Speichergrenzen und Abbruch
   hängender Regex; **Zielwerte messen**
4. Ersteinrichtung, Login, Sessions, Sicherheits-Header, Speichern der Einstellungen
5. Docker-Image und Probelauf hinter einem echten Reverse Proxy inkl. Test-Stream
6. Oberfläche: Suche, Details, Presets, Quellen-Seite, Einstellungen mit Vorschau
7. Verknüpfte Einträge und Umgebung
8. Rotation, Archive, Duplikate
9. Übrige eingebaute Formate, Pfade per Klick, Formate per Markieren → **öffentliche Beta**
10. Live-Modus
11. Dokumentation, Beispiele, Messungen → **Version 1.0**

Nach jedem Schritt müssen `pnpm typecheck`, `pnpm test` und `pnpm build` grün sein.

## 14. Tests

Nur künstliche Testdaten verwenden, keine echten Logs ins Repository.

- **Formate:** für jedes eingebaute Format Beispielzeilen mit erwartetem Ergebnis; ein
  Vergleichstest stellt sicher, dass kein Format die Beispiele eines anderen an sich zieht
- **Robustheit:** Fuzzing der Parser, leere Dateien, Binärdaten, UTF-16, CRLF, ANSI-Codes,
  überlange Zeilen, gemischte Formate in einer Datei
- **Zeit:** ohne Zeitzone, ohne Jahr über den Jahreswechsel, Sommerzeitwechsel, Unix-Zeit in allen Einheiten
- **Pfade:** alle Muster aus Abschnitt 4.2, Einträge um Mitternacht im Ordner des Nachbartags
- **Rotation:** Umbenennen, `copytruncate`, Komprimieren während des Blätterns, Datei doppelt vorhanden
- **Archive:** alle Formate, falsche Endung, defekt, Größenlimit
- **Regex:** absichtlich blockierendes Muster in Suche, Format, Vorschau und Live-Modus; die
  Oberfläche muss währenddessen weiter antworten
- **Erkennung:** zwei Apps mit verschiedenem eigenem Format im selben Ordner
- **Suche:** Offsets bei Umlauten und Emojis, identische Zeitstempel ohne Lücken oder Dopplungen, Zeitablauf, Abbruch
- **Speicher:** 1 GB Logs, 200 Treffer mit je 1 MB, Stacktrace über 1 MB
- **Einstellungen:** Vorrang der Variablen, defekte Datei, Absturz beim Schreiben, gleichzeitige
  Änderung, Rückgängig, Import, fehlendes oder schreibgeschütztes `/data`
- **Klick-Assistenten:** erzeugte Muster und Regex treffen die Beispielzeilen aller Formate
- **Live:** Rotation, halbe Zeile, langsamer Client, Logout
- **Sicherheit:** Einrichtung ohne oder mit falschem Code, zweite Einrichtung, Quelle außerhalb
  von `/logs`, API ohne Session, falscher `Origin`, gefälschtes `X-Forwarded-For`,
  unbekannter Proxy, `<script>` in einer Log-Zeile, manipulierter Verweis, Symlink nach außen

## 15. Abnahmekriterien für Version 1.0

- [ ] Der Schnellstart mit `/var/log` funktioniert, ohne eine Datei zu bearbeiten
- [ ] Jede Einstellung aus `settings.json` ist auch in der Oberfläche änderbar
- [ ] Jemand ohne Regex-Kenntnisse richtet ein eigenes Zeilenformat in unter 5 Minuten ein
- [ ] Jedes Beispiel in `examples/` wird vollständig eingelesen und richtig erkannt
- [ ] Eine unbekannte Textdatei ist trotzdem les- und durchsuchbar
- [ ] Ein eigenes Zeilenformat funktioniert allein über die Einstellungen, ohne Codeänderung
- [ ] Eine eigene Ordnerstruktur lässt sich allein per Klick zuordnen
- [ ] Im Code steht nichts, das nur für eine bestimmte Installation gilt
- [ ] Zusammengehörige Einträge aus verschiedenen Dateien erscheinen in einer Ansicht
- [ ] Neue Zeilen erscheinen im Live-Modus innerhalb von 2 Sekunden
- [ ] Ein blockierender Regex wird beendet, ohne die Oberfläche anzuhalten
- [ ] Ohne Login sind keine Logdaten abrufbar
- [ ] Der Container kann die Log-Ordner nicht verändern
- [ ] Zielwerte aus Abschnitt 3 sind gemessen und im README dokumentiert
- [ ] Eine außenstehende Person hat es nur mit dem README zum Laufen gebracht

## 16. Entscheidungen

**Getroffen:** TypeScript, Fastify und React wie LazySentry · keine Datenbank · Lizenz MIT ·
Veröffentlichung unter `PsydoV2` · Oberfläche auf Englisch und Deutsch

**Noch offen:**

- [ ] **Name:** Domain und Marken zu „Tailgrain“ vor der Veröffentlichung prüfen
