# Nachhall

Ein inoffizieller Client für TeamSpeak-3-Server, gebaut in Rust, mit einer Oberfläche, die man gern ansieht.
Er verbindet sich mit ganz normalen TeamSpeak-Servern, niemand sonst muss etwas umstellen.

Stand: **0.1, früher Prototyp.** Siehe „Was geprüft ist“ weiter unten.

## Herunterladen

Fertige Installer gibt es unter [Releases](https://github.com/aronk11/nachhall/releases/latest):

- **Windows:** `Nachhall_x.y.z_x64-setup.exe`. Installiert ohne Adminrechte für deinen Benutzer.
  Der Installer ist nicht code-signiert, Windows SmartScreen fragt deshalb beim ersten Mal nach
  („Weitere Informationen“ → „Trotzdem ausführen“).
- **Linux:** `.AppImage` (aktualisiert sich selbst) oder `.deb`.
- **macOS:** noch kein fertiges Paket, selbst bauen (siehe unten).

### Updates

Nachhall schaut kurz nach dem Start und danach alle sechs Stunden nach, ob es ein neueres Release gibt.
Ein Update wird im Hintergrund geladen und gegen den Signaturschlüssel des Projekts geprüft; unsignierte
oder fremd signierte Pakete werden verworfen. Danach bietet Nachhall den Neustart an. Wer nicht klickt,
bekommt das Update beim Schließen installiert. Von Hand: „Nach Updates suchen“ unten auf dem Startbildschirm.

## Was drin ist

- Verbinden per Adresse, Nickname und Serverpasswort; Lesezeichen mit gespeichertem Passwort
  (im System-Schlüsselbund, nicht in der Einstellungsdatei)
- Auf Wunsch automatisch verbinden beim Start, zurück in den zuletzt genutzten Channel
- Channel-Baum in Server-Reihenfolge inklusive Spacer, Suche, Beitreten (auch mit Passwort, das sich
  merken lässt und dann wie die Server-Passwörter im System-Schlüsselbund liegt)
- „Bühne“: die Leute in deinem Channel als Kacheln, wer spricht, leuchtet
- Sprechen und Hören über Opus, Rauschunterdrückung (RNNoise), Sprachaktivierung, Push-to-Talk oder Dauersenden
- Globale Tastenkürzel für Push-to-Talk, Mikrofon, Ton, Abwesend und das Overlay, mit Kombinationen und
  Maustasten 3–5. Unter Windows über einen Eingabe-Hook: geht auch im Spiel und nimmt die Taste niemandem weg
- Overlay im Spiel (Windows): wer im Channel ist und wer spricht, in einer Bildschirmecke über dem Spiel,
  mit Hinweisen auf Kommen, Gehen, Anstupser und Nachrichten. Ein eigenes Fenster, das nie den Fokus
  nimmt und Klicks durchlässt; ins Spiel wird nichts eingeschleust
- Lautstärke pro Person, für sich stummschalten; Nachhall merkt sich das je Person, auf jedem Server
- „Hör dich selbst“: das eigene Mikrofon so abhören, wie es bei den anderen ankommt
- Symbol neben der Uhr: Fenster schließen und verbunden bleiben, stummschalten und beenden per Rechtsklick
- Avatare, Server-, Channel- und Gruppen-Icons, Ränge und TeamSpeak-Abzeichen neben den Namen;
  „Profil ansehen“ zeigt alles zu einer Person auf einen Blick
- Rechte-Editor für Servergruppen, Channelgruppen, Channels und Personen: eine einfache Ansicht mit den
  gängigen Rechten in klaren Worten und eine erweiterte mit allen Rechten des Servers. Er zeigt auf
  Wunsch nur, was du selbst ändern darfst, rechnet vor, was für jemanden gilt und woher es kommt, und
  vergibt Ränge
- Chat: Channel, Server, privat, Anstupsen; klickbare Links, ts3server://-Links verbinden direkt
- „Einladen“ kopiert einen ts3server://-Link in deinen Channel
- Hinweistöne (Kommen, Gehen, Anstupser, Nachricht, Stummschalten), Taskleiste blinkt bei Anstupsern
  und Privatnachrichten, ungelesene Nachrichten im Fenstertitel
- Mikrofon/Ton stumm (auch vor dem Verbinden), Abwesend, Nickname ändern
- Aussehen einstellbar: hell, dunkel oder wie das System, Akzentfarbe, Schrift, Größe, Dichte, Ecken;
  dein Channel als Kacheln oder als Liste
- Automatisches Neuverbinden bei Aussetzern, Ping und Paketverlust in der Titelleiste
- Identität aus TeamSpeak 6 oder 3 übernehmen (automatisch gefunden oder als Export eingefügt), damit
  Server dich wiedererkennen; sonst wird einmal eine eigene erzeugt

## Bauen und starten

Voraussetzungen: Rust (stable) und die Systembibliotheken für Tauri 2.

```sh
# Debian/Ubuntu
sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libasound2-dev libopus-dev \
  libayatana-appindicator3-dev librsvg2-dev libxdo-dev build-essential pkg-config cmake

# macOS: Xcode Command Line Tools, sonst nichts
# Windows: WebView2 (bei Windows 11 dabei) und die MSVC-Build-Tools
```

```sh
cargo run                      # startet die App (Debug)
cargo install tauri-cli        # einmalig, für Installer
cargo tauri build              # baut .dmg / .msi / .deb / AppImage
```

Die Oberfläche braucht keinen Build-Schritt, sie liegt als statische Dateien in `ui/`.

### Ohne Server ansehen

```sh
cd ui && python3 -m http.server 8765
# http://localhost:8765/?demo
```

Im Browser läuft ein eingebauter Schein-Server (`ui/mock.js`), praktisch zum Arbeiten an der Oberfläche.

### Ohne Oberfläche testen

```sh
cargo run -p nachhall-core --example probe -- ts.example.org MeinName
```

Gibt jedes Ereignis der Verbindung als JSON-Zeile aus.

### Ein Release veröffentlichen

1. Version in `src-tauri/tauri.conf.json` und `Cargo.toml` hochzählen, Abschnitt in `CHANGELOG.md` ergänzen.
2. Committen, Tag setzen und pushen: `git tag v0.2.0 && git push origin main v0.2.0`.
3. Der Workflow `release.yml` baut die Installer, signiert die Update-Pakete und veröffentlicht das Release
   samt `latest.json`. Der Changelog-Abschnitt wird zu den Release-Notizen, die Nachhall beim Update anzeigt.

Dafür braucht das Repo die Secrets `TAURI_SIGNING_PRIVATE_KEY` und `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
Der passende öffentliche Schlüssel steht in `tauri.conf.json`.

## Aufbau

```
crates/core   Verbindung, Zustand, Audio. Kennt keine Oberfläche.
  session.rs    eine Verbindung auf eigenem Thread, Befehle rein, Ereignisse raus
  audio/        Aufnahme, Sprachverarbeitung (Gate, RNNoise, Opus), Mixer, Resampler
  tree.rs       Channel-Reihenfolge und Spacer
  identity.rs   Schlüssel laden und speichern
  teamspeak.rs  Identitäten aus TeamSpeak 6/3 lesen
src-tauri     Fenster, Einstellungen, Push-to-Talk-Taste, Self-Update, Brücke zur Oberfläche
ui            HTML, CSS, JavaScript ohne Framework
```

Das TeamSpeak-Protokoll selbst kommt von [tsclientlib](https://github.com/ReSpeak/tsclientlib)
(auf einen festen Commit gepinnt).

## Was geprüft ist

- 45 automatische Tests: Channel-Reihenfolge, Spacer, Resampler, Sprach-Gate, Tastenkürzel,
  Opus hin und zurück durch den Mixer, Lautstärken, Identität, TeamSpeak-Identitäten lesen, Einstellungen,
  Position des Overlays und Vollbild-Erkennung, Mikrofon-Abhören, Tray-Symbol, Bilder vom Server
  (Dateinamen, Bildformate, Warteschlange), Abzeichen, Rechte (Befehle an den Server und die Rechnung,
  welcher Wert am Ende gilt)
- Der Fehlerpfad „Server nicht erreichbar“ und „kein Audiogerät“ lief real durch
- Die Oberfläche wurde mit dem Schein-Server im Browser durchgeklickt

- Unter Windows 11 gebaut, gestartet und alle Tests grün; Linux baut in der CI

**Noch nicht geprüft:** eine Verbindung zu einem echten TeamSpeak-Server und echte Audiogeräte.
Der erste Start gegen deinen Server ist also der eigentliche Test. macOS ist ungetestet.
Das Overlay (seit 0.5.0) ist im Browser mit Beispieldaten geprüft, aber noch nicht über einem echten Spiel.
Das Symbol neben der Uhr und „Hör dich selbst“ (seit 0.6.0) sind gebaut und getestet, aber noch nicht
in der laufenden App ausprobiert.
Avatare, Icons und Ränge (seit 0.7.0) sind mit dem Schein-Server geprüft; das Laden der Bilder von einem
echten Server ist es noch nicht.
Der Rechte-Editor (seit 0.8.0) ist mit dem Schein-Server durchgeklickt, aber noch an keinem echten
Server ausprobiert. Er ändert nur etwas, wenn du einen Schalter oder Wert anfasst; zeigt er an deinem
Server Unsinn oder gar nichts an, lass die Finger von den Schaltern und melde es.

## Bekannte Lücken

- Außerhalb von Windows reservieren globale Tasten die Taste für andere Programme und können keine
  Maustasten; sie gelten nur, solange man verbunden ist. Unter Wayland gibt es keine globalen Tasten
- Das Overlay gibt es nur unter Windows, und es liegt nur über Spielen im randlosen Vollbild oder im
  Fenster, nicht über exklusivem Vollbild
- Läuft ein Spiel mit Administratorrechten, sieht Nachhall dessen Tastendrücke nicht (das verhindert
  Windows); Tastenkürzel gehen dort nur, wenn auch Nachhall als Administrator läuft
- Hinweistöne kommen über das Standard-Ausgabegerät des Systems, nicht über das in Nachhall gewählte
- Kein eigener Avatar hochladbar, kein Dateibrowser, kein Whisper, keine Channel-Verwaltung
- Im Rechte-Editor: Ränge und Einzelrechte nur für Leute, die gerade online sind (Mitglieder einer
  Servergruppe lassen sich auch offline entfernen); keine Berechtigungsschlüssel, keine Vorlagen-Gruppen,
  Gruppen-Icons lassen sich nicht hochladen
- Die Bilder der Abzeichen lädt Nachhall von TeamSpeaks Server; ohne Internet bleiben sie leer
- Nachhall registriert sich nicht als Standardprogramm für ts3server://-Links im Browser
- Rahmenloses Fenster: falls dein Fenstermanager damit Probleme hat, `NACHHALL_NATIVE_FRAME=1` setzen

## Rechtliches

Nachhall ist ein unabhängiges Projekt und steht in keiner Verbindung zur TeamSpeak Systems GmbH.
„TeamSpeak“ ist deren Marke. Der Client nutzt eine per Reverse Engineering entstandene
Protokoll-Bibliothek; ob der Betreiber deines Servers fremde Clients duldet, klärst du am besten mit ihm.

Lizenz: MIT oder Apache-2.0, nach deiner Wahl (`LICENSE-MIT`, `LICENSE-APACHE`).
Schrift: Geist (SIL Open Font License, siehe `ui/fonts/OFL.txt`).
