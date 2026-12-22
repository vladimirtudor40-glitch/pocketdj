# PocketDJ

A two-deck DJ mixer for your phone and your computer, built as an installable web app. No App Store or Google Play needed.

**Open on your phone or computer:** https://vladimirtudor40-glitch.github.io/pocketdj/

## Install
- **iPhone / iPad:** open the link in Safari, tap Share, then "Add to Home Screen".
- **Android:** open the link in Chrome, tap the menu (⋮), then "Install app" or "Add to Home screen".
- **Windows / Mac / Linux:** open the link in Chrome or Edge, then click "Install on this computer" on the start screen (or the install icon in the address bar).

After the first open it works offline.

## On a computer
The same link opens a desktop layout with both decks, the mixer and a music library on one screen. Drop songs or folders into it, or straight onto a deck. In Chrome and Edge, added folders are remembered. Press SHORTCUTS in the app for the keyboard controls. `index.html?phone` opens the phone layout on a computer.

Code: `engine.js` (audio) and `ui.js` (controls, waveform) are shared; `app.js` is the phone layout; `pc.html`, `pc.js`, `pc.css` and `library.js` are the desktop layout.

## Features
Two decks with jog wheel, tempo ±16 %, auto BPM detection and sticky auto-SYNC (the first deck playing is the master; synced decks follow its tempo and stay locked on its beat), CUE, 4 hot cues, beat loops (½–16), 3-band EQ and filter per deck, crossfader, master limiter, and mix recording (saved or shared as an audio file). Load songs from your phone's files (MP3, M4A/AAC, WAV, FLAC where supported).
