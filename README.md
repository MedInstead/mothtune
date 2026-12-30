<img src="build/icon.svg" width="112" alt="">

# Mothtune

A local music player for Linux, Windows and Android.

- Plays the music files you already have and keeps your folder structure as it is
- Play counts, ratings, statistics, playlists and smart playlists
- Lyrics, equalizer, crossfade and loudness matching
- Shows what is playing to the system: media keys, lock screen, MPRIS
- Optional sync of play counts, ratings and playlists between your devices through your own Google Drive

The audio and library engine is written in Rust (with FFmpeg, TagLib and SQLite).
The desktop app uses Electron and React, the Android app Kotlin and Compose.

## Building

See [BUILD.txt](BUILD.txt).

## Changes

[CHANGELOG.md](CHANGELOG.md) lists what changed in each version. Every change gets
an entry there, in the same commit. Older development notes are archived in
[docs/legacy-notes.txt](docs/legacy-notes.txt).

## License

Copyright (C) 2026 MedInstead

Mothtune is free software under the [GNU General Public License, version 3](LICENSE).
It comes without any warranty.
