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

## UUIDs

A UUID is a unique code saved in a tag of a music file. Mothtune recognises the
track by it, so ratings, play counts and playlists stay with the song when the file
is renamed, moved or used on another device. Tracks without one work too, but their
data is not synced.

To set them up on Linux or Windows:

1. Settings, **Track identity**: choose the tag for the UUIDs. The page shows what
   each tag already holds. `ALBUM` is set at first; if your files have real album
   names, choose `UUID`. (WMA files can't store that one.)
2. Press **Add UUIDs**. Mothtune says what it will write before it does. Only that
   tag changes, and the sound of every file is checked to be identical.
3. On your other devices, choose the same tag and copy the files over. Adding UUIDs
   on each device separately would give the same song different ones.

New tracks later on: Settings, **Library health**, **Without UUID**.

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
