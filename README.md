# Nachhall

Ein TeamSpeak-3-Client in Rust mit einer Oberfläche, die man gern ansieht.
Er verbindet sich mit ganz normalen TeamSpeak-Servern, niemand sonst muss etwas umstellen.

Stand: **0.1, früher Prototyp.** Siehe „Was geprüft ist“ weiter unten.

## Was drin ist

- Verbinden per Adresse, Nickname und Serverpasswort, Lesezeichen
- Channel-Baum in Server-Reihenfolge inklusive Spacer, Suche, Beitreten (auch mit Passwort)
- „Bühne“: die Leute in deinem Channel als Kacheln, wer spricht, leuchtet
- Sprechen und Hören über Opus, Rauschunterdrückung (RNNoise), Sprachaktivierung, Push-to-Talk oder Dauersenden
- Lautstärke pro Person, für sich stummschalten
- Chat: Channel, Server, privat, Anstupsen
- Mikrofon/Ton stumm, Abwesend, Nickname ändern
- Automatisches Neuverbinden bei Aussetzern, Ping und Paketverlust in der Titelleiste
- Die Identität (dein Schlüssel) wird einmal erzeugt und wiederverwendet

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

## Aufbau

```
crates/core   Verbindung, Zustand, Audio. Kennt keine Oberfläche.
  session.rs    eine Verbindung auf eigenem Thread, Befehle rein, Ereignisse raus
  audio/        Aufnahme, Sprachverarbeitung (Gate, RNNoise, Opus), Mixer, Resampler
  tree.rs       Channel-Reihenfolge und Spacer
  identity.rs   Schlüssel laden und speichern
src-tauri     Fenster, Einstellungen, Push-to-Talk-Taste, Brücke zur Oberfläche
ui            HTML, CSS, JavaScript ohne Framework
```

Das TeamSpeak-Protokoll selbst kommt von [tsclientlib](https://github.com/ReSpeak/tsclientlib)
(auf einen festen Commit gepinnt).

## Was geprüft ist

- 27 automatische Tests: Channel-Reihenfolge, Spacer, Resampler, Sprach-Gate,
  Opus hin und zurück durch den Mixer, Lautstärken, Identität, Einstellungen
- Der Fehlerpfad „Server nicht erreichbar“ und „kein Audiogerät“ lief real durch
- Die Oberfläche wurde mit dem Schein-Server im Browser durchgeklickt

**Noch nicht geprüft:** eine Verbindung zu einem echten TeamSpeak-Server und echte Audiogeräte.
Die Entwicklungsumgebung hatte beides nicht. Der erste Start gegen deinen Server ist also der eigentliche Test.
Gebaut wurde bisher nur unter Linux; macOS und Windows sollten gehen, sind aber ungetestet.

## Bekannte Lücken

- Passwörter werden nicht gespeichert (bewusst, bis der System-Schlüsselbund angebunden ist)
- Die globale Push-to-Talk-Taste blockiert diese Taste für andere Programme und kann keine Maustasten.
  Unter Wayland gibt es keine globalen Tasten, dort gilt sie nur bei fokussiertem Fenster
- Keine Avatare, Server-Icons, Dateiübertragung, Whisper, Channel-Verwaltung
- Links im Chat sind nur unterstrichen, nicht klickbar
- Der Mikrofonpegel in den Einstellungen läuft nur, während man verbunden ist
- Rahmenloses Fenster: falls dein Fenstermanager damit Probleme hat, `NACHHALL_NATIVE_FRAME=1` setzen

## Rechtliches

Nachhall ist ein unabhängiges Projekt und steht in keiner Verbindung zur TeamSpeak Systems GmbH.
„TeamSpeak“ ist deren Marke. Der Client nutzt eine per Reverse Engineering entstandene
Protokoll-Bibliothek; ob der Betreiber deines Servers fremde Clients duldet, klärst du am besten mit ihm.

Lizenz: MIT oder Apache-2.0. Schrift: Geist (SIL Open Font License, siehe `ui/fonts/OFL.txt`).
