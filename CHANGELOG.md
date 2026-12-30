# Changelog

What changed in each version of Mothtune, newest first.

**Every change is written down here, in the same commit as the change itself.**
New entries go under "Unreleased". When a version is built, they move under its
number and date. Each entry says what is different for the person using the app,
which systems it affects if not all of them, and what could not be tested.

Versions 0.1 and 0.2 and the first Android app are described in
[docs/legacy-notes.txt](docs/legacy-notes.txt).

## Unreleased

Nothing yet.

## 0.5.0 (2026-12-30)

Linux and Windows. The Android app was not rebuilt; it has no buttons for the new
UUID functions yet.

### Added
- **Mothtune can write UUIDs into your files.** Until now it only read them.
  Settings, Library health, "Without UUID" gives them to the selected tracks or to
  the whole list; Track identity has a button for the whole library.
  - Only the UUID tag is written, with the same checks as the tag editor (the sound
    must stay identical). Ratings, play counts and playlists stay with the tracks.
  - Tracks that already have a UUID are never changed.
  - Other text in the tag, such as a real album name, is kept unless you choose to
    replace it. The old text is then saved in a list first (`replaced-tags` in the
    data folder).
  - After choosing another UUID tag, the UUIDs can be copied over from the old tag,
    so nothing is lost.
  - Writing runs in the background and can be stopped.
- Library health, "Shared UUIDs": gives duplicates a UUID of their own. One file of
  each group keeps the old UUID and its ratings and play counts.
- Track identity shows what each tag holds in your library and recommends one if the
  chosen tag is not in use. The README explains how to set up UUIDs.

### Changed
- Library health has a row of numbers that open the lists, starts with the first
  list that has something in it, and has a "Scan again" button. Tracks that share a
  UUID stand next to each other. "Forget" also works for selected tracks only.

### Fixed
- After adding a UUID in the tag editor, the rating of the track was not shown until
  the next scan, and the numbers in Library health were out of date.
- Library health in a small window: the track list had no room and could not be seen.

### Known limits
- WMA files can hold a UUID in `ALBUM`, `COMMENT` or `MUSICBRAINZ_TRACKID`, but not in
  `UUID`, `GROUPING` or `DESCRIPTION`. Mothtune says so; the tags stay as they were.
- Tested on Linux with throwaway files in every supported format. The Windows engine was
  tested under Wine only; the app has not been tried on a real Windows computer yet.

### Documentation
- Added this changelog.
- The old development notes ("ASSUMPTIONS" and "Made in Windows") are now one
  archived file, `docs/legacy-notes.txt`. Their text is unchanged.
- `BUILD.txt`: corrected which key signs the Android app.
- Added `CLAUDE.md`, so that Claude Code follows the rule above on every computer.

## 0.4.2 (2026-12-30)

A design polish of the Linux and Windows app. The Android app keeps its own
design; only its version number changed, and it was not rebuilt.

### Changed
- Queue: session cards are readable in every window size. The explanation of
  how the queue works moved below the sessions, so more tracks fit on screen.
- Statistics: the four key numbers share one panel, the tabs stay in one row,
  names in the top list have room, and the chart has a scale with values. Month
  labels no longer overlap.
- Library: the toolbar fits on one line in smaller windows.
- Now playing: the space for the spectrum closes while playback is paused.
- Now playing: the details list under the cover uses one text size and
  brightness. **Size and opacity set for "Everywhere" (Settings, Metadata
  display) no longer affect this list**; those set for the right sidebar do.
- Genre, year and other fields without a style of their own are quieter than
  the artist.
- Messages: the same message appears once with a counter instead of piling up,
  and can be dismissed.
- Dates are written like "Dec 30, 2026", and times have no seconds.
- Secondary text is brighter, which also helps with a transparent window.
- Labels in small capitals are normal text. Corners, spacing, shadows and
  drop-down lists are the same on every page. Pages change with a short fade.
- The equalizer curve is no longer stretched in narrow or wide windows.
- The settings page adapts to the room it has, not to the size of the window.

### Added
- Keyboard: the sidebar, folders, settings sections and seek bar can be reached
  with Tab. Enter opens, the arrow keys open and close folders and seek by
  5 seconds. The focused control has a visible outline. Space still plays and
  pauses everywhere.
- Animations are reduced when the system asks for it.

### Fixed
- The import and export icons were the wrong way round.

### Tested
- Linux, with real playback: the spectrum moves while playing, and its space
  closes when paused.

### Not tested
- The Windows files were built, but not started on Windows.

## 0.4.1 (2026-12-29)

### Removed
- Everything that read data written before version 0.4: old data folders, old
  cloud files and old export files. **To update from a version before 0.4,
  start 0.4.0 once first.**

### Changed
- The GitHub history starts at this version.

### Not tested
- The Android app was not built for this version. The Windows files were not
  started on Windows.

## 0.4.0 (2026-12-29)

### Added
- Backup and moving, on all systems (Settings, "Backup & moving"). One file
  holds the library, plays, ratings, playlists with their covers, settings and
  the sync identity. It does not hold the music or the Google sign-in.
  - "Move here" continues as the same sync device; "Copy here" becomes a new
    one. Neither counts plays twice.
  - An import takes effect at the next start. The library it replaces is kept
    as a snapshot.

### Changed
- The name Mothtune is used everywhere, also for the Android app ID
  (`io.github.medinstead.mothtune`), data folders, cloud files and export files.
  Existing desktop data is taken over at the first start.
- Because of the new app ID, Android treats this as a new app: move the data
  with a backup file.
- The Android app is signed with its own private key instead of the standard
  debug key.

### Fixed
- Linux: "Restart" in the AppImage closed the app without opening it again.
- Repeating a move to another device no longer leaves automatic sync off there.

## 0.3.0 (2026-12-29)

The first version with the same number on Linux, Windows and Android, and the
first one published on GitHub.

### Added
- The name Mothtune and a new icon: a grey moth on black, with records as the
  spots on its wings.
- Android: the tag that holds the track UUID can be chosen (Settings, Music
  folders, Track identity), as on the desktop.
- The GPL-3.0 license and a README.

### Fixed
- Changing the UUID tag:
  - Manually edited and imported play counts of a track that gained a UUID
    were lost, and its rating could be missing until the next scan.
  - A track gets back exactly the plays it had when the tag is switched back.
  - Spaces around the tag name made every track lose its identity.
  - The confirmation now says that ratings and plays can be hidden until the
    tag is switched back.
- Lyrics search: a UUID in the album tag is no longer sent to the lyrics
  service as an album name, and the desktop lyrics window no longer shows it.
- Linux: the system's media controls follow when you seek inside the app.
- Android: track properties and other sheets no longer jump up and down after
  a quick swipe.
- Android: the play buttons and seek bar on Now playing are no longer cut off
  when the phone is held sideways.

### Not tested
- The Windows app window on a real Windows computer.
- Android: a tag typed by hand, the "Only accept real UUIDs" switch and a live
  lyrics search.
