# Working on Mothtune

## Document every change
- Every change gets an entry in `CHANGELOG.md`, in the same commit as the change.
- Put it under "Unreleased". When a version is built, move the entries under its
  number and date.
- Write what is different for the person using the app, which systems it affects
  if not all of them, any setting that now behaves differently, and what could
  not be tested.
- `docs/legacy-notes.txt` is an archive. Read it for background, don't add to it.

## Good to know
- Linux and Windows share the interface (`src/`, `electron/`). All systems share
  the engine (`engine/`). The Android interface is in `android/`.
- How to build: `BUILD.txt`. Engine tests: `npm test`. Type check and interface
  build: `npm run build`.
- The version number is in `package.json`, `package-lock.json`,
  `engine/Cargo.toml`, `engine/Cargo.lock`, `android/app/build.gradle.kts` (also
  raise `versionCode`) and `BUILD.txt`.
- The app is called Mothtune everywhere: names, folders, files and IDs.
- This repository is public. Never commit personal data, listening history,
  sign-in files or signing keys.
