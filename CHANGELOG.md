# Changelog

All notable changes to **Deemix Remastered** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Entries use a compact format, short bullets, one line each. Full per-version detail and release notes live on the [GitHub Releases page](https://github.com/DRAZY/deemix-remastered/releases).

> **Releasing:** add entries under `## [Unreleased]` as you work. At release time, rename that heading to `## [X.Y.Z] - <date>` (the hyphen matters, the About page parser keys on it), add a fresh empty `## [Unreleased]` above it, then run `scripts/release-notes.sh X.Y.Z` to emit that version's notes for `gh release create --notes-file`.

## [Unreleased]

## [2.6.12] - 2026-12-30

### Added
- **Artist sync can skip or keep albums by title.** Each synced artist's edit window has two new boxes: "Skip titles containing" (for example live, remix, karaoke, instrumental, deluxe, christmas) and "Only titles containing" (for one series). Separate words with commas or new lines, and put a title with a comma in double quotes ("10,000 Days"). Each box takes up to 50 phrases of 100 characters. Case doesn't matter, a skip always wins, and leaving both empty syncs exactly as before. Like the release-type boxes, a change applies from the next sync, and an album you later stop skipping downloads then (#248).

### Fixed
- **Large backups of synced playlists and artists can be restored.** A backup the app made could fail with "Request body too large" once its synced lists passed 1 MB, or 500 entries. Restores now take lists up to 24 MB each, names and paths in any language come through intact, and a list over that limit is named in a message while the rest of the backup restores (#245).
- **Spotify songs with non-Latin titles are matched to the right song.** A title written only in Cyrillic, Japanese, Arabic, Hebrew or another non-Latin script was ignored, so any song by the same artist counted as a perfect match. Those titles are now compared letter for letter, and every other match scores exactly as before (#243).
- **"Refresh tags" never writes to another artist's song.** When the file wasn't where expected, refresh could pick a same-titled file by another artist in that folder. It now updates only the file it would have picked before, and only when the file's own ISRC tag or its name confirms it's this recording; otherwise it skips the track (#244).
- **"On app launch" syncs wait for the Deezer login.** They started before the app had signed in, so songs could fail only because the login wasn't ready. They now wait up to a minute for it, and start at once for users without a Deezer login (#242).

## [2.6.11] - 2026-12-27

### Note for Windows portable users
- **On 2.6.8 or earlier? Download this version by hand once.** The in-app update in those versions can't replace the running app and stops with "EBUSY: resource busy or locked". 2.6.9 and later update themselves after the app closes, so from here on updates work in the app.

### Fixed
- **A failed tag save in Retag is reported as failed.** When an MP3's tags couldn't be written (a read-only file, for example), Retag still reported it as updated.
- **Titles in non-Latin scripts are no longer garbled in retag lookups.** A character split across two pieces of a Deezer answer could come out as "���" when Retag looked a track up, and in the app's shared Deezer requests (album details, sync, Spotify conversion).
- **Quitting after a startup problem keeps your sync lists.** If the app's sync services never started, quitting saved empty sync lists over your real ones.
- **Only one copy of the app runs at a time.** Opening it again while it was already running started a second copy that wrote over the first one's settings, queue and sync list. A second launch now just brings the open window forward (#225).
- **A locked keychain no longer deletes your saved login.** If the system keychain or keyring couldn't be unlocked at startup, the app tried the still-encrypted login with Deezer, which refused it, and the app then deleted the saved login. It now waits and uses it on the next launch instead (#227).
- **Retag and Refresh tags no longer damage music files.** A file whose tag sizes were wrong could lose part of its audio, a save that failed partway (a full disk, for example) could leave the file empty, and tags you didn't change could be rewritten ("AC/DC" split into two artists). Tags are now saved to a checked copy that replaces the file only after the audio and the tags you didn't change are confirmed intact, and a file whose layout can't be confirmed is left untouched with a reason.
- **Retag no longer replaces good album details with another edition's.** When a folder held a standard and a deluxe edition, or a single beside its album, Retag could rewrite a fully tagged file as the wrong release. Retag now keeps the album details a file already has and fills empty ones only when the file's album name (and barcode, when it has one) matches. Tick "Replace existing album details" to overwrite on purpose, for that run only (#223).
- **Every "On app launch" sync starts, and a failed first check no longer downloads an artist's whole back catalogue.** Launch syncs past the first three now wait their turn; an artist set to watch for new releases only is never treated as new after a failed first check; Cancel and Clear All really stop a sync and never count against its retries (#229).
- **Pause and Cancel reach songs that are still being prepared,** a paused Qobuz song waits instead of failing, and a playlist's file waits for every song before it's written (#231).
- **A Deezer error partway through an album or playlist download is shown, not taken as the end of the list.** A long list that hit a rate limit used to download only its first part with no error; the page is now retried and, if Deezer keeps refusing, the row says why (#205).
- **Login with Deezer finishes after its security check.** When Deezer ran its "Security check in progress" and then dropped you back on its login form, you had to press Log in again; the app now does that once for you, only on Deezer's own login page with the form you filled in. The login box also forgets the typed email and password once the browser login succeeds. (#218).
- **Unsynced lyrics in FLAC files keep their line breaks.** Each line used to start with a literal "\n" in players; the lyrics are now saved with real line breaks (reported by @ENG963).
- **A Deezer error no longer leaves an artist's discography or a genre page short.** A partly loaded discography isn't cached (the artist page uses its public-API fallback instead), a genre page that hit a rate limit keeps its More button, and switching artists while one loads never shows the previous artist's albums.
- **Link Analyzer playlist downloads write their playlist file,** in playlist order, beside the songs. An existing playlist file is never replaced (#213).
- **Retry failed asks the right service and keeps playlist positions.** A Qobuz track is retried on Qobuz, a playlist track keeps its number, and a track a service refuses stays on the failed list instead of disappearing (#233).
- **The first download after a restart no longer wipes your library list.** With "Skip tracks already in my library" off, the saved list was replaced by that one song; it now loads first, follows a file that's replaced or upgraded, and keeps everything else (#237).
- **"Clear queue on close" works, and the last changes before closing are kept.** The queue is saved as the window closes, after the clear, and a row being retried isn't lost if you close mid-retry (#235).
- **A refused tag refresh shows as failed, not completed,** a cancelled one is no longer saved, and its retry refreshes tags instead of starting a download. Refresh rows no longer offer to delete the album's files, and Qobuz albums no longer show a Refresh button that started a download.

## [2.6.10] - 2026-12-26

### Added
- **See the file name a template makes.** Settings → Templates shows an example file name under each template as you type, a variable you click goes in at the cursor, and `%barcode%` now works in file names like `%upc%` (reported and fixed by @radialmonster).

### Fixed
- **Single tracks keep their full tags when Deezer is busy.** A track downloaded on its own looks up its album for the release type, label, barcode and genre. When Deezer turned that lookup away, usually for too many requests at once, those tags were left out with no warning, and every other track from the album missed them until restart. The lookup is now retried, and a failed one is asked again on the next track (#220).
- **Your saved Deezer login survives a bad connection.** If the automatic login at startup failed for any reason, such as no internet, the app deleted the saved login. It now only forgets a login Deezer actually refused, and otherwise keeps retrying in the background (reported and fixed by @radialmonster).
- **Importing favorites no longer empties them.** When Deezer answered with an error, such as a rate limit or a private profile, the import treated it as an empty list and removed your saved favorites; Qobuz favorites were removed on every import too. Both are kept now (reported and fixed by @radialmonster).
- **An existing file is kept until the new one is complete.** A failed or cancelled Qobuz download could leave you with neither the old file nor the new one. Downloads now finish in a temporary file first, and the overwrite setting is respected when Qobuz sends MP3 instead of FLAC or two downloads want the same name (reported and fixed by @radialmonster).
- **Presets and Reset keep your download folder and logins.** Applying a preset, resetting settings or importing a backup could wipe the download folder or logins (reported and fixed by @radialmonster).
- **The music file server no longer receives your Deezer login cookie.** The download links are already signed, so the cookie was never needed (reported and fixed by @radialmonster).
- **Spotify help page images load on Windows**, and open pick-lists and accent buttons are readable in dark mode (reported and fixed by @radialmonster).

## [2.6.9] - 2026-12-25

### Security
- **Web pages can no longer control the app.** While Deemix was running, a website open in your browser could send it commands, such as pausing the queue, and read its settings. The app's local server now only answers the app's own window. Your saved Deezer and Qobuz logins were never exposed (reported by @radialmonster).
- **Browser logins no longer leave a copy of your Deezer token on disk.** Logging in through the Deezer or Qobuz window kept an unencrypted copy of the login in that window's cookies, even after logging out. Login windows now keep nothing on disk, and the copies older versions left are deleted the first time 2.6.9 starts. The app's own saved login was always encrypted and is unchanged (reported by @radialmonster).

### Fixed
- **Portable Windows updates install and restart.** From 2.6.6 to 2.6.8 the portable version downloaded an update and then said it could not be installed. It now closes, swaps in the new version and starts it again. Because the fix is in the new version, portable users on 2.6.8 or older need to download 2.6.9 by hand once; updates after that install themselves.
- **Portable updates download at full speed.** The in-app download of the Windows portable took more than half an hour on some machines; on the same laptop it now takes seconds.
- **A failed single track always says why.** A single track that failed could show FAILED with no reason under it, and the download history lost the reason too. The reason now shows on the row and stays in history, and a failure with no reason from the server still reads "Download failed" (reported by @alex5908 in Discussions #105).
- **FLAC tags are written safely.** Tagging a FLAC rewrote the file in place, so a crash or sleep at that moment could damage the track. Tags are now written to a temporary copy that replaces the file only when complete, as MP3s and covers already were.

## [2.6.8] - 2026-12-18

### Added
- **Export a playlist to CSV.** Save a playlist's track list as a spreadsheet file without downloading any music. Open a playlist, right-click its cover or title, and choose **Export to CSV**; for your liked songs, use the **Export to CSV** button on the Favorites Tracks tab. The file lists position, track ID, title, artist, album, length, ISRC, date added and link, keeps the playlist's order and duplicates, and opens cleanly in Excel, Numbers or Google Sheets. Large playlists export in full, including a Loved Tracks list past Deezer's 5,000-track playlist limit; Deezer doesn't send ISRCs for liked songs, so that column is empty there (requested by @GravuTrad on #188).
- **Sort Favorites by when you liked them.** The sort menu on Favorites now offers Newest first, Oldest first, Name A-Z and Z-A, Artist and Album. Newest first uses the date you liked each item on Deezer, so your latest likes are at the top. The old "Date Added" sorted by when the app imported things, which put songs liked later at the bottom (requested by @Angeldead2105 on #196).
- **Keep an artist's top tracks in one folder.** Download Top Tracks used to file each song under the artist who owns its album, so one click could create a dozen folders. Turn on **Save an artist's top tracks in one artist folder** in Settings → Folders, and they all go into the folder of the artist whose page you're on. Off by default; tags are not changed, and album and playlist downloads are not affected (requested by @adoniasalmeida on #194).

### Fixed
- **Retag finds Qobuz matches again.** Since 2.6.0, when Deezer couldn't match a file, Retag always reported no Qobuz match either, even with Qobuz connected. Files were never damaged; run Retag again to fill in the tags it missed.
- **Spotify playlists that arrive without their songs say why.** Converting one now shows the explanation instead of a generic failure.
- **New Releases no longer fails at startup** when the page loads while the Deezer login is still running.

## [2.6.7] - 2026-12-01

### Added
- **Hi-res FLAC from Deezer.** Deezer HiFi added 24-bit FLAC (up to 192 kHz) in October 2026, and the app now asks for it first whenever a track has it, with CD-quality FLAC as before for tracks that don't. Deezer FLAC rows now show the real resolution from the file, such as FLAC 24/88.2 or FLAC 16/44.1, the same way Qobuz rows do. With bitrate fallback off, a track that only has a hi-res FLAC is no longer refused.
- **Hi-Res badge before you download.** Deezer album and playlist pages mark every track that has a 24-bit FLAC, and the header shows HI-RES, or HI-RES 7/12 when only part of the release has it. Deezer's own apps don't show this.

### Fixed
- **Settings changes now reach syncs right away.** Playlist and artist syncs, the Sync page's retry and scheduled syncs used the settings from when the app opened, so turning on bitrate fallback or switching to MP3 did nothing for a sync until the app was restarted. Every change in Settings now applies immediately, and each sync sends the current settings before it runs.
- **Link Analyzer keeps its work when you switch tabs.** Leaving the page used to blank it and throw away a Spotify match that was still running. The link, results and any match in progress are now still there when you come back (reported by @sedivy94 on #185).

## [2.6.6] - 2026-11-04

### Added
- **In-app updates.** When a new version is out, the app asks: Update now, Update later or Skip this version, with the release notes in the dialog. Update now downloads it and restarts into it, and waits for your restart if downloads are running. Update later asks again the next time the app opens. Skip this version stays quiet until a newer one comes out. Settings > Other has how often to check and a Check now button. Mac, the Windows installer and portable builds, and the Linux AppImage update themselves; .deb and AUR installs get a link to the release page.

### Changed
- **The Mac app is now signed with a Developer ID and notarized by Apple,** so it opens without a Gatekeeper warning. Mac users need to download this version by hand once, since an ad-hoc build can't update itself to a signed one. Later updates install themselves.

### Fixed
- Album playlist files for multi-disc Deezer albums go through disc 1, then disc 2, instead of mixing the discs together (reported by @username227 on #176).
- When a firewall, antivirus, VPN or proxy blocks the connection to Deezer, the login screen says so instead of showing a raw `connect EACCES` error, and a block like that no longer signs you out (#175).
- If saved credentials can't be decrypted, for example because keychain access was denied, the app now treats them as missing instead of trying to use the encrypted text.
- `%date%` in an artist or album folder name is the album's release date again, as it was in the original deemix (reported by @chmasek2269-oss on #172). It used to put in the day of the download, while the same variable in a file name already gave the release date. The playlist folder and the M3U name keep the download date, which is what they were built for.

## [2.6.5] - 2026-10-03

### Summary

- **The rest of the interface is translated. About 200 strings that were typed straight into the code, from the startup messages and login errors to the keyboard shortcut list, the Link Analyzer and the built-in profile names, now go through the translation system in all 21 languages, and the check that guards this was rewritten so the same patterns cannot slip past it again. Favourites save again: since 2.6.3 every change to them, including the Deezer import, failed to store. The Transfer Rack stays collapsed if you left it that way. No change to downloading, tagging or settings.**

### Fixed
- Favourites save again (reported by @SchwanzusLongus on #168). Since 2.6.3 every change to favourites failed to store with "could not be cloned": importing from Deezer did nothing on any tab, and a favourite added or removed by hand was back to its old state after a restart. Favourites already stored were never touched. The move to IndexedDB in 2.6.3 handed the database the app's live list, which Chromium cannot copy; the list is now converted to plain data before it is written.
- The Transfer Rack remembers whether you left it collapsed (requested by @cisko99za on Discussions #105). It used to start open on every launch, so anyone who keeps it closed for the extra page width had to close it again each time. It now comes back the way you left it, the same as the Settings sections have since 2.6.1, and nothing reopens it on its own: a download that starts while it is collapsed shows in the counter on the strip.
- The interface no longer falls back to English in places the 2.6.2 and 2.6.3 sweeps missed (reported by @GravuTrad on #160, with a full list). Startup messages, login and session errors, the keyboard shortcut list, the download bar's Pause/Resume/Cancel, the Downloads page stat chips and error details, the Link Analyzer's buttons, panels and messages, the Sync page's "just now" times, the About page's release grouping, the built-in profile names and descriptions, backup and restore errors, and the Qobuz connection messages are all translated now. Several already had a key in every language that simply was never used.
- Country names in the Link Analyzer's availability panel follow the app language. The 159-entry English table is gone; names come from the browser's own region-name data, so every language gets them without a translation pass.
- Relative times on the Sync page ("5m ago", "3h ago") are formatted by the browser for the current language instead of an English template.

### Changed
- `scripts/i18n-check.ts` now reads string literals in scripts, bound attributes (`:title="x ? 'Resume' : 'Pause'"`), `{{ }}` expressions, text mixed with interpolation and single-word labels, on top of the template text and toast calls it read before. Internal error messages, comparison operands, enum values, key names and console output are recognised and skipped, and a line can carry `// i18n-exempt` when a string is deliberately not copy. On the 2.6.4 source it reports over 370 findings; on this release, none.

## [2.6.4] - 2026-09-27

### Summary

- **A maintenance release. Download rows keep their title in a narrow window instead of collapsing behind the badges, log output can no longer be tampered with through terminal escape codes, and the build toolchain's dependency audit is clean again. No change to downloading, tagging or settings.**

### Fixed
- Download rows no longer lose their title in a narrow window (reported by @alex5908 on Discussions #105). When the row ran out of room, the title was the only thing allowed to shrink, so it vanished while the badges spilled across the status text, which is why a playlist with failed tracks showed no name and an Alternate version badge drawn over the failure count. The title now keeps a minimum width, badges wrap onto a second line, the widest badge truncates before it can clip, and the status column gives up room before the title does. The playlist name and the completed-of-total count were always meant to be there; they are just visible again.

### Security
- The build toolchain's dependency audit is clean again: six packages used only while building installers (`fast-uri`, `@xmldom/xmldom`, `js-yaml`, `brace-expansion`, `postcss-selector-parser`, `nanoid`) were moved to their patched versions. None of them ship inside the app.
- Log lines can no longer be tampered with through terminal escape codes. Text from outside the app (API errors, track and playlist names, links) was only having line breaks removed before it was logged, so an escape sequence could recolour, hide or rewrite lines for anyone reading the log in a terminal. One shared sanitiser now escapes every control character and replaces seven separate copies of the old one. Found while triaging the three code-scanning alerts raised by 2.6.3, two of which were false positives on the cover-writing code and are recorded in `docs/SECURITY_TRIAGE.md`.

## [2.6.3] - 2026-09-19

### Summary

- **Albums with rights-locked tracks now come down looking like one album, and the app is honest about what it substituted: alternate versions keep the requested album's cover and dates, each one is marked same or different recording, and turning alternates off finally means the exact track or nothing. Also fixed: favourites vanishing on restart for large libraries, stray `.tmp` files in place of cover art on Windows, and missing synced lyrics on newer tracks. The rack buttons and title-bar labels are translated in all 21 languages, and the packaged app ships with Electron's hardening fuses.**

### Security
- The packaged app now ships with Electron's hardening fuses set on every platform: `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS` and `--inspect` are ignored, and the app only loads its own integrity-checked `app.asar`. The shipped binary can no longer be repurposed as a bare Node interpreter running under the app's identity.

### Changed
- The "ISRC fallback" setting is now "Alternate version fallback", with a hover explanation, because it covers every kind of substitution. Your saved choice carries over.
- The three Transfer Rack buttons (Folder, Clear, Abort) and the Region and Quality labels in the title bar are now translated in all 21 languages (#148, raised by @GravuTrad). They are controls and field labels, not branding. The status readouts that give the app its instrument-panel voice, such as LINK ESTABLISHED, LIVE and STORED, stay in English on purpose.
- The alternate-version track list marks each track **Same recording** or **Different recording** by comparing the ISRC you asked for with the one you got, so you can see at a glance whether an album came down as a hybrid of masters. All five new and reworded strings ship in all 21 languages.

### Fixed
- Favorites no longer vanish on restart for large libraries (#149). Favourites now persist in IndexedDB instead of localStorage, whose 5 MB cap silently rejected libraries past roughly 3,000 tracks; existing favourites migrate on first launch. Import only counts a section once it has actually been saved, a failed save rolls that section back, and the app says so instead of reporting success.
- The Favorites tracks tab renders in windows of 150 and grows as you scroll, so a 7,000-track library opens instantly instead of holding the page black for several seconds (#149).
- Synced lyrics (.lrc) come through again for newer tracks (#158, reported by @popoche). Deezer's legacy lyrics endpoint has started returning plain text only for part of the catalog while the Deezer app still shows timed lyrics. When that happens the app now asks Deezer's newer lyrics API for the timed lines, so the .lrc file, the SYLT tag and the FLAC synced comment all get them. Tracks Deezer has no lyrics licence for in your country still yield nothing, which is a Deezer gap no client can fill.
- Playlist covers, album art and artist images no longer end up as stray `.tmp` files on Windows (#159, reported by @SchwanzusLongus). Since 2.5.8 every image was staged as `cover.jpg.<pid>.<hex>.tmp` and renamed into place, and on Windows that rename fails while Defender, Explorer's thumbnail pass or a cloud-sync client still holds the new file, leaving the `.tmp` behind and no `.jpg` at all. The rename now retries with backoff for about three seconds, falls back to writing the file directly if the lock never clears, and each successful write removes any leftover `.tmp` siblings from earlier runs, so the next sync cleans the folder up. The same helper writes MP3 tags, so under the same lock a track could land untagged with nothing but a log line to show for it.
- An album no longer comes down with mixed cover art when some of its tracks are alternate versions. The alternate's cover and release date used to leak in from whatever release it lived on, so Mötley Crüe's *Shout At The Devil (40th Anniversary)* arrived with three different covers, one of them from The Dirt Soundtrack, and a folder `cover.jpg` from the wrong release. In an album download, cover, folder cover, release date, album, barcode and label now stay those of the album you asked for. The track title and ISRC still describe the recording you actually received, and the Alternate version badge still says so. Single tracks and playlists are unchanged. Albums already on disk keep their mixed art until you download them again with overwrite on.
- Turning off alternate versions now really means the exact track or nothing. The toggle only stopped the ISRC lookups, while Deezer's own fallback pointer still ran and could quietly hand back a different master. With it off, a rights-locked track now fails with a message that says so and says whether Deezer offered an alternate. With it on, which is the default, nothing changes.
- The "Alternate version" explanation no longer claims the substitute was ISRC-matched, which was untrue whenever Deezer's fallback pointer supplied it. Found on Mötley Crüe's *Shout At The Devil (40th Anniversary)*, where eight tracks are locked worldwide and Deezer substitutes the older master from the standard album.

## [2.6.2] - 2026-09-13

### Summary

- **Link Analyzer takes a whole list of links at once, Favorites loads each section on its own and can open on the tab you choose, imported favourites play their previews, an older lyrics .txt can be cleaned up when the synced one arrives, Copy Link now always copies, and every one of the 21 languages is complete for the first time.**

### Added

- **Link Analyzer takes many links at once (#142, requested by @cisko99za).** Paste any number of Deezer, Spotify or Qobuz links into the box, separated by spaces, commas or new lines, and the analyzer works through them one at a time with a row per link. Each row turns green when it is ready or red with the reason when it fails, and one failure does not stop the rest. Spotify links are matched during the run, so a green row is ready to download. Click a row to see its full details below, download a single row, or use Download all ready to queue everything that resolved. A single link behaves exactly as before.

- **Favorites loads each section on its own and can open on the tab you choose (#149, requested by @GravuTrad).** Import from Deezer used to fetch tracks, albums, artists and playlists as one request and show nothing until the largest had finished, so a library with thousands of favourite tracks made every tab wait on the tracks. Each section is now its own request and appears the moment it arrives, with a small spinner on any tab still loading. A section that fails to load is reported and left as it was instead of sinking the whole import. Settings > Appearance has a new "Favorites: open on" choice for which tab the Favorites page opens to.

- **Optional clean-up of an older lyrics .txt (#141, requested by @shark0151).** Under Skip the plain .txt when synced lyrics exist there is a new opt-in toggle that also removes a .txt written by an earlier run once the synced .lrc for the same track is saved. Off by default, and it only ever touches the lyrics file that shares the track's exact name.

### Fixed

- **Preview playback on favourites imported from Deezer (#153, reported by @GravuTrad).** Tracks brought in with Import from Deezer arrive without the preview link that the play button keys on, so the button never appeared on those rows while it did on tracks hearted inside the app. The player now fetches the preview the first time you click, and remembers it. Tracks Deezer has no clip for show no button rather than one that does nothing.

- **Copy actions now use the system clipboard directly and only say "copied" when they did (reported by @alex5908 on #105).** Copy Link and Copy Title went through the browser clipboard, which can refuse a write depending on window focus, and the fallback reported success whether or not anything was written. So a second copy could leave the previous link on the clipboard while the app said it had copied the new one. Every copy in the app now goes through Electron's clipboard, and a write that fails is reported as a failure.

- **Every message in the app now follows your language setting (reported by @GravuTrad on #148).** About 130 strings were written straight into the interface and never went through the translation system, so they stayed English whatever language you chose: the download and favourites notifications, the Link Analyzer page, the sort menus, the Downloads statistics, the login help text and the sync schedule options. They are all translatable now, and every language ships with them filled in. The same pass also found that only French was actually complete: the other nineteen languages had each been missing between 255 and 388 of the app's strings since earlier releases, so a German or Chinese user was seeing roughly a third of the interface in English. Every language is now complete at 969 strings. A handful of the app's own labels, such as Transfer Rack and Signal Deck, stay in English by design.

## [2.6.1] - 2026-09-10

### Summary

- **A fix release: the synced-lyrics toggle from 2.6.0 now works, Settings keeps your panels folded, a higher quality setting can re-download something you already have, and you can copy a Deezer or Qobuz link back out of the app. French is now fully translated.**

### Added

- **Copy Link on downloads and on playlist and album pages (#150, requested by @alex5908).** Right-click any row in the Downloads rack for Copy Link and Copy Title, and the playlist and album pages now have Copy Link at the top of their right-click menu. The link is the public Deezer or Qobuz address, so a playlist that failed can be pasted straight back into Link Analyzer or a browser. Rows that finished before this version show Copy Link greyed out, since they were recorded without the id needed to rebuild it.

- **French is complete (#148, contributed by @GravuTrad).** Every string in the app now has a French translation, replacing the partial one that fell back to English for about a third of the interface. Existing strings were polished too, with proper French quotation marks and apostrophes.

### Fixed

- **The "prefer synced lyrics" toggle from 2.6.0 did nothing (#141, reported by @shark0151).** The setting saved and showed as on, but the app kept writing both the .lrc and the .txt. The checkbox was never sent to the part of the app that writes the files, so it always ran with the option off. It is now sent, and it was tested both ways on a real download: on gives one .lrc, off gives both files. It also now survives switching profiles.
- **Settings remembers which panels you collapsed (reported by @cisko99za in discussion #105).** The collapse state of each Settings section was never saved, so every launch reopened Profiles, Appearance, Languages, Downloads, Accounts, Spotify and Qobuz, and anyone who rotates their Deezer ARL had to fold the same panels again to reach Accounts. The state is now kept between launches.
- **Switching to a higher quality lets you download an item again (#144, requested by @username227).** A track, album or playlist that had already come down as MP3 128 was refused with "was already downloaded" even after you changed the setting to 320 or FLAC. The check now compares the quality it was delivered at with the quality you have selected, and steps aside when yours is higher. Same or lower quality still gets the notice, so nothing is refetched for a downgrade. The quality shown on the transfer row at the moment you start a download is the tier being requested; it updates to the delivered tier once Deezer answers.

## [2.6.0] - 2026-08-23

### Summary

- **Two additions: you can now follow a playlist creator to see everything else they've made, and lyrics no longer have to arrive as two files.**

### Added

- **Click a playlist's creator to browse their other playlists (#135, requested by @alex5908).** On a Deezer playlist, the creator's name under the title is now a link that opens everything else they've shared, so finding one playlist you like leads to the rest of that person's taste. Creators who keep their profile private show as plain text instead of a link, since there's nothing behind it to open. Qobuz playlists list an owner without a profile to link to, so those are unchanged.
- **Retag can now backfill the copyright tag (#139).** Anything downloaded before 2.5.10 has no copyright tag, and Retag couldn't repair it because it reads a different source than downloads do. Point Retag at those folders with Copyright ticked and it fills them in, no re-downloading needed. Requires a Deezer login; without one the field is skipped and everything else still retags.
- **A setting to skip the plain .txt when synced lyrics are available (#141, requested by @shark0151).** The app used to save both the .lrc and the .txt for the same track, which meant two files saying the same thing. Turn this on and only the .lrc is kept, with the .txt still written for tracks that have no synced version. Off by default, so nothing about your existing library changes unless you ask.

## [2.5.10] - 2026-08-23

### Fixed

- **Copyright was missing from every Deezer download (#139, reported by @lukisbaby).** Deezer publishes copyright, but not on the endpoint the app was asking. The call it used for track details doesn't include the field at all, so the tag had nothing to write and silently stayed empty. It now reads the endpoint that does carry it, and only when the copyright tag is switched on, so nobody pays an extra request for a tag they don't use. Applies to both MP3 and FLAC.

## [2.5.9] - 2026-08-21

### Summary

- **MP3 downloads were being saved with no tags at all.** A single malformed lyric timestamp aborted the whole tag write, so the file arrived with no title, artist, album, artwork or anything else. FLAC was never affected.

### Fixed

- **MP3 files downloaded with synced lyrics enabled had no tags whatsoever (#139, reported by @lukisbaby).** The tag library requires a synced-lyric timestamp to be a whole number and refuses anything else. Deezer returns them as text, so the write was rejected outright, and the fallback path was rejected for the same reason, leaving the file with no tag block at all. It looked like individual fields were missing because every field was. Timestamps are now converted before use, and any line that still cannot be read is dropped rather than taking the whole file down with it. Synced lyrics are enabled by default, so this affected most MP3 downloads.

## [2.5.8] - 2026-08-21

### Summary

- **Playlist folders were saving one track's album cover instead of the playlist's own artwork, and a security pass hardened how the app writes files and logs.** Downloading itself is unchanged. Covers now land correctly, and several ways a file could be left half-written are closed.

### Fixed

- **A playlist folder showed a random track's album cover instead of the playlist artwork.** The playlist's own cover has to be fetched over the network before it can be saved, while a finished track already holds its album art in memory. With several tracks downloading at once, a track's cover reached `cover.jpg` first and the playlist's image then found the file already there and gave up. The playlist now claims that filename before it starts fetching. Album downloads are unaffected.
- **Qobuz playlists were labelled as albums in the downloads list.** The badge was fixed to "album" regardless of what had actually been queued. Deezer playlists were always labelled correctly.
- **Album art and tags could be left truncated when several tracks finished at the same moment.** Covers, playlist covers, artist images and tag writes now go to a temporary file and are swapped into place in one step, so a partly written file can never be read or left behind.
- **A track title containing a line break could forge extra rows in `errors.txt`.** Those fields are flattened to a single line before the file is written.

### Changed

- **Remote text has line breaks stripped before it reaches the app's logs**, across the download, authentication and server paths, so a crafted track or playlist name cannot fake log entries.
- **The build workflow pins its Bun setup action to an exact commit** instead of a moving tag, so an upstream change cannot alter what runs in CI.
- **Deezer share links are matched on the actual hostname** rather than by searching for that text anywhere in the address, so a lookalike address is no longer accepted.

## [2.5.7] - 2026-08-15

### Summary

- **Spotify changed the shape of its playlist replies, and downloads stopped working for anyone who registered a developer app recently.** The app now reads both the old and the new format, and explains the one case Spotify will not let it read at all.

### Fixed

- **Spotify links failed with "Cannot read properties of undefined" (discussion #105, reported by @alex5908).** In February 2026 Spotify renamed the fields carrying a playlist's songs. Apps registered before that change are still sent the old names and kept working, which is why this only affected people who created their Spotify credentials recently. The app now accepts either format, so both groups work.
- **A playlist whose songs Spotify withholds now explains itself instead of failing strangely.** The same change means a developer app only receives the contents of playlists owned by the account that authorised it; everything else arrives with the name and artwork but no songs. That is a successful reply as far as Spotify is concerned, so it used to slip past the error handling entirely. It is now recognised and explained.
- **Explanations reached people syncing a playlist but not people downloading one.** The messages written for 2.5.5 were only wired into the sync path, so the same underlying problem produced a clear answer in one place and a raw error in another. Both paths now use them.
- **The suggested workaround no longer sends recent setups down a dead end.** Both messages used to say that copying the tracks into a playlist of your own would fix it. That holds only for Spotify credentials created before February 2026. Newer ones are refused the songs for every playlist including one you just made yourself, so the messages now say which case you are in and point at requesting extended access. Thanks to @alex5908, who tested the old advice and reported that it did not work.

### Changed

- **Long playlists page through Spotify's own paging links** rather than a fixed address, so a future rename of the endpoint cannot break them either.

## [2.5.6] - 2026-08-14

### Fixed

- **A playlist's M3U file was written into the first track's album folder instead of the download root (#138).** With folder creation for playlists switched off, the M3U tracker latched onto whichever album folder appeared first, so the playlist file ended up filed under an unrelated album. Album M3U generation, which shares the same tracker, is unchanged.

## [2.5.5] - 2026-08-11

### Summary

- **When a playlist fails to sync, the app now tells you why.** Two different Spotify problems used to look identical, and neither of them explained itself. Both now say what happened and what to do about it.

### Fixed

- **A failed sync showed a red ERROR label and nothing else (#137).** The reason was being recorded the whole time, it simply was never displayed, so there was no way to tell a Spotify restriction apart from a problem with your own settings. The explanation now appears on the playlist itself.
- **Syncing one of Spotify's own playlists now explains itself.** Spotify no longer lets other apps read the playlists it makes: the editorial ones such as "All Out 60s" and "Today's Top Hits", and the automatic ones such as "Discover Weekly". Spotify reports these as though the playlist does not exist, which previously surfaced as an unexplained failure. The app now recognises them and tells you to copy the tracks into a playlist of your own and sync that instead, which works. Playlists made by people were never affected.
- **The Test Connection button no longer reports success when Spotify will refuse every request.** Since 9 March 2026 Spotify requires the account that created your developer app to hold Spotify Premium. Spotify still hands out an access token in that situation and only refuses the actual requests, so the button was reporting a good connection to people whose every sync was going to fail. It now performs a real read before saying it worked, and explains the subscription requirement if that is what is blocking you. This affects only the owner of the developer app, not the people whose playlists you read.

### Changed

- **The Spotify setup instructions now state both of Spotify's restrictions up front**, in the README and in the troubleshooting guide, so they are visible before you spend time on a setup that cannot work.

## [2.5.4] - 2026-08-09

### Summary

- **Small text throughout the app is easier to read, in every theme.** This is the same problem as the track count in 2.5.2, found everywhere else it occurs. Nothing moves and no colours change character; the greyer text simply stops being quite so faint.

### Fixed

- **The muted grey used for secondary text was too light on cards and panels.** Labels, hints, settings descriptions and similar small text are drawn in a lighter grey so they sit behind the main text. That grey was measured against every one of the app's twenty theme and mode combinations, on all three background shades each of them uses, and it fell below the recognised minimum for readable text in four of them, on the darker card and tile backgrounds in particular. It was slightly too light before anything else was done to it, so the grey itself has been adjusted: a little darker in light mode and in the light Signal theme, a little lighter in Dracula. Every combination now clears the minimum. The other seventeen were already fine and are untouched.
- **Thirty-three places were fading that text further still.** On top of the grey, individual labels were being drawn at partial opacity, some as low as 30%, which took them well below readable. That extra fading has been removed. These elements are still clearly secondary, because they were already set apart by size, spacing, capitals and typeface rather than by the fading. Twelve other faded elements were left exactly as they are on purpose: the drawings on empty pages, and options that are switched off, where the fading is what tells you the option is unavailable.

## [2.5.3] - 2026-08-09

### Fixed

- **Track counts now appear on New Releases, Charts and Genres.** These pages never showed the `TRK` line, while search results and Qobuz pages did. The reason is that the Deezer feeds behind them do not include a track total: the New Releases feed returns thirteen fields per album and a track count is not one of them, and the public chart and editorial feeds leave it out as well. The app was correctly hiding a number it had never been given. It now looks the count up separately for those albums and remembers it, so the first visit to one of those pages takes a couple of seconds longer while the numbers come in and every visit after that is immediate. Nothing was removed in 2.5.2; that release made the existing counts easier to read, which is what made the pages that never had them stand out. Reported by DRAZY.

## [2.5.2] - 2026-08-09

### Fixed

- **The track count on album and playlist cards is readable now.** The small `109 TRK` line under the artist name was being dimmed twice, a muted grey then dropped to 60% opacity, at a 9.5px size. Measured against every one of the ten themes in both dark and light mode, all twenty combinations fell below the WCAG AA minimum for text this size, the worst of them at less than half the required contrast. The extra dimming is gone and the line now sits at the same grey as the artist name above it. It stays clearly distinct because it is already set in the monospace face, smaller, uppercase and widely letter-spaced, so the hierarchy never depended on the fading. This also brings it in line with the identical `TRK` readout in the download panel, which was full strength all along. Reported by alex5908, with a useful observation from cisko99za that the line only appears when the service actually returns a track count, which is why some cards show it and others do not.

## [2.5.1] - 2026-08-09

### Summary

- **A fix-only release for two problems in 2.5.0. Nothing in the app itself changed.** If your 2.5.0 macOS download refused to open, this is the release that fixes it. Windows and Linux users are on identical code to 2.5.0 and have nothing to gain by updating, though nothing to lose either.

### Fixed

- **macOS builds are properly signed again.** The 2.5.0 macOS downloads failed to open, with macOS calling the app damaged and offering only to move it to the Trash. The app was not damaged. Moving to a newer build tool in 2.5.0 silently dropped a step: older versions automatically applied a basic signature when no developer certificate was present, and the newer one stopped doing that and simply skipped signing. That left the bundle carrying the stock signature from an unmodified copy of Electron, which no longer matched its own contents, and macOS refuses to open an app whose signature does not verify. Signing is now requested explicitly rather than left to a default, so the macOS builds carry the same valid signature every release before 2.5.0 did. Windows and Linux downloads were never affected. Reported by DRAZY.
- **Building from source with npm works again (#136).** `npm install` stopped at once with an `EOVERRIDE` error about postcss. The 2.5.0 security pass pinned a minimum version for postcss in two places and the two did not agree, and npm refuses to continue when they disagree. It is a source-build problem only: the released downloads were built and shipped correctly and nobody using them was affected. The pin is now written so the two places cannot drift apart again. Reported by username227.

## [2.5.0] - 2026-08-07

### Summary

- **This is a security release. Nothing in the app itself changed, but everything underneath it did.** No settings move, no features are added or removed, and the app looks and behaves exactly as 2.4.4 did. The version number moved to 2.5.0 rather than 2.4.5 because the entire engine the app runs on was replaced, and if some display oddity does turn up, it will help to know which release it arrived in.
- **Updating is safe and nobody gets left behind.** Existing settings, library, and download history carry over untouched. System requirements are unchanged: macOS Monterey or newer, Windows 10 or newer, and the same Linux versions as before.

### Security

- **The app runs on a current browser engine again.** Deemix Remastered is built on Electron, which bundles the same engine Chrome uses to draw the interface and talk to Deezer, Qobuz, and Spotify. It had been sitting on Electron 39, and Electron only issues security fixes for its three newest versions. 39 fell out of that window and received its last fix on 5 May 2026, so for three months every browser security fix published had been missing from the app. This release moves to Electron 43, which takes the engine from Chromium 142 to Chromium 150, eight versions of accumulated fixes, and the copy of Node inside the app from 22 to 24. This matters more here than it would in an offline tool, because the app loads real web pages: the Deezer sign-in window, the Qobuz player used to sign in, and cover art fetched from their servers.
- **Linux AppImage builds no longer add the folder they are launched from to the library search path.** Every AppImage released up to and including 2.4.4 was built by a version of the packaging tool that left a stray separator at the end of `LD_LIBRARY_PATH`. Linux reads that empty entry as "look in the current directory", so a file placed next to the AppImage could be loaded and run in place of a real system library. Anyone using the `.AppImage` should replace it with this build. The `.deb` packages were never affected, and neither were the Windows or macOS builds.
- **Twenty-two of the thirty-two known issues in the build toolchain are resolved.** These sit in the tools that assemble the installers rather than in the app you run, but they are worth closing regardless. The ten that remain are all the same component on one build-time path, they cannot be reached by anything a user does, and they are documented in `docs/DEPENDENCY_SECURITY_AUDIT.md` along with why forcing a fix would break the packaging instead.

### Changed

- **The interface libraries the app is built on were brought up to date.** Pinia, Vue I18n, Vue Router, and Vite all moved up a major version. None of this is meant to be visible. It is listed because it is the kind of change that can produce an odd rendering or layout glitch, and if you hit one it will help to know the version it arrived in.
- **Installers no longer carry leftover files from previous builds.** The build wrote each release into a folder it never cleared first, so unused fragments from earlier versions had been accumulating and shipping inside the app. The build now starts clean.

## [2.4.4] - 2026-07-31

### Fixed

- **Turning off album playlist files now works (#131).** 2.4.3 added the "Also create one for each album" option but the app never told its own download engine what the checkbox was set to, so the engine stayed on its built-in default of on and kept writing an .m3u8 into every album folder no matter what you chose. The setting is now sent through correctly. Verified by downloading a 14 track album with the option off, which produced no playlist file, and again with it on, which produced one. Reported by SchwanzusLongus.

## [2.4.3] - 2026-07-31

### Added

- **Playlist files for albums are now a separate setting (#131).** "Create playlist file" meant two different things at once: an .m3u8 for playlists, and one for every album as well. The two are not equally useful. A playlist's file is the only record of its ordering and selection, while an album folder and its tags already say the same thing. Downloading a whole discography therefore left one file in every album folder, and Navidrome, MusicBee and similar tools ingest each of those as its own playlist, filling the library with entries that duplicate albums it already shows. A new sub-option, "Also create one for each album", is on by default so nothing changes for anyone already using playlist files, and can be turned off to keep playlist files while stopping the per-album ones. Reported by SchwanzusLongus.
- **Option to skip the folder for one and two track releases (#129).** Pulling a discography used to leave a folder for every single, each holding one file. A new folder option, "Create a folder for releases with 1 or 2 tracks", is on by default and can be turned off to send those tracks straight into the artist folder instead. It keys on how many tracks a release actually has rather than on how the service labels it, so a one-track EP is treated the same as a one-track single, and a five-track EP still gets its folder. Works the same for Deezer and Qobuz, on manual album downloads and on artist sync. Requested by AmiFox.

### Fixed

- **Re-downloading a track at a higher bitrate no longer keeps the lower one.** MP3 128 and MP3 320 produce the same filename, since the naming templates have no bitrate variable. With the overwrite mode set to its default of "no", asking for 320 over a track already on disk at 128 found the file, skipped the download, reported success, and showed MP3 320 on the row with no downgrade warning, while the 128 file stayed where it was. The app now reads the real bitrate out of the file already on disk and only skips when it is the same tier or better, so an upgrade always downloads and a downgrade never overwrites. The same check was added to the duplicate-track skip, which matched on recording identity alone and would keep a 128 file for a download that would have been lossless. FLAC was never affected, because it has its own file extension.
- **Every completed download is now checked against the file it actually produced.** The quality shown on a finished download came from what the service said it was sending, and nothing ever compared that to the bytes on disk. The app now reads the encoding out of the finished file. If the tier disagrees with the label, the label is corrected so the quality chip and the downgrade warning tell the truth; if the file is not even the right kind of audio, the download fails and the file is removed rather than being left with a misleading extension and the wrong tags written into it.
- **A failed decryption chunk can no longer reach the file.** An internal fallback would have copied still-encrypted bytes into the output on a decryption error, producing a file that reported success but held noise. It now stops the download instead. The related buffer guarantee that keeps decryption lossless is asserted at runtime rather than assumed.
- **A private Spotify playlist is no longer blamed on the editorial API change.** Spotify answers 404 both for its own editorial and algorithmic playlists and for a user's private playlist, and the app reported every one of them as the first case, ending with "playlists created by regular users still work" while someone stared at their own playlist failing. The message now branches on the playlist ID: links starting with `37i9` keep the editorial explanation, everything else says the playlist is private or gone, explains that Spotify credentials identify the app rather than the person, and points to the Make public option. Raised by alex5908 on #117.

### Changed

- **The Replay Gain setting now says what the tag does to playback (#130).** It was a bare checkbox, which left people to discover by ear that files can play quieter than expected. It is now labelled "Replay Gain (playback loudness tag)" and explains that the tag holds the service's reference loudness, that players which understand it (foobar2000, VLC, most car and USB head units) use it to level playback, that the audio itself is never modified, and that this is why a file can sound quieter than the same track from a tool that writes no tag. Raised on #130.
- **The Settings description for Spotify now names Qobuz.** It still described the pre-2.4.0 behavior, converting to Deezer only, three lines above a disclaimer that correctly named both services. Updated across all 21 languages.
- **Two folder options now say what they do.** "Create playlist structure" and "Create singles structure" were bare checkboxes whose names described nothing, and the second was actively misleading: it reads as though it governs releases Deezer and Qobuz classify as singles, when it only ever applies to tracks downloaded individually. They are now "Create artist and album folders inside playlists" and "Create artist and album folders for individual tracks". Behavior is unchanged, only the labels. Updated across all 21 languages.

## [2.4.2] - 2026-07-24

### Changed

- **Linux window can be sized narrower (#125).** On Linux the window minimum width is lowered from 1024 to 800, so it can be resized smaller than before, which helps on smaller displays and for placing it side by side manually. macOS and Windows keep the 1024 minimum.

## [2.4.1] - 2026-07-24

### Fixed

- **Linux window frame corrected (#125).** 2.4.0 applied the window frame logic backwards, which left Linux with no title bar and no window controls, and put a duplicate title bar on Windows. Linux now correctly uses a native title bar with working minimize, maximize, and top-snap, and Windows is back to a single custom title bar. macOS unaffected. Reported by username227.

## [2.4.0] - 2026-07-24

### Added

- **Multi-service Link Analyzer (#117).** A Spotify link can be converted to Deezer, Qobuz, or both, with the service picker on the analyzer. Requested by alex5908 and cisko99za.
- **Cross-service availability matrix.** In Both mode, every track shows whether it is on Deezer, Qobuz, or both, and how it matched (ISRC or search). A preferred service with automatic fallback resolves each track, and any track can be overridden by clicking its cell. Tracks on neither service are listed and skipped.
- **Per-track source chips and expandable track lists.** Every album and playlist row expands to its full track list, each track tagged with a D (Deezer) or Q (Qobuz) chip. A mixed-source download carries both chips on the row, and downloads across the app are now uniformly source-tagged.
- **Live conversion progress.** Converting a large playlist shows a progress bar with real per-track match counts instead of a static message.

## [2.3.2] - 2026-07-23

### Changed

- **Clearer, more complete disclaimers.** The in-app About disclaimer now names Deezer, Qobuz, and Spotify, states that the app is for personal use with your own accounts, and asks users to follow local laws, copyright, and each service's terms of service (it previously mentioned only Deezer and Spotify). Short per-service reminders were also added at each connect section in Settings. Localized across all 21 languages.

## [2.3.1] - 2026-07-23

### Fixed

- **Maximized window is remembered across launches.** A window closed while maximized reopened at its normal size, because only the size and position were restored, not the maximized state. It now re-maximizes on launch, and the restore-down size is saved correctly so un-maximizing still lands where expected. Reported by cisko99za.

## [2.3.0] - 2026-07-23

### Added

- **Advanced Qobuz connect (from #105).** Settings, Qobuz gains an optional Advanced section where a token minted by another tool (streamrip, qobuz-dl, and similar) can be paired with that tool's App ID and App Secret (and an optional User ID). Qobuz binds tokens to the app that created them, so a token from elsewhere previously read as "expired"; supplying the matching app credentials lets it connect and downloads sign correctly. The username and password login window and plain token paste are unchanged. Confirmed with alex5908 and cisko99za.
- **Album M3U files (#121, legacy Deemix parity).** With "create playlist file" enabled, album downloads now write an .m3u8 into the album folder alongside the tracks, matching the behavior playlists already had. Reported by username227.

### Security

- **Removed the unused `sharp` dependency (Dependabot #46, high).** `sharp` 0.34.5 carried high-severity inherited libvips CVEs but was never imported anywhere in the app (artwork sizing uses CDN-served sizes, not local resizing). Removing it resolves the alert outright and trims a native dependency from the build.

## [2.2.3] - 2026-07-22

### Changed

- **Album covers now open the album (#105 follow-up).** Clicking an album cover opens its detail page and track list, matching Spotify, Apple Music, and Deezer's own client, instead of downloading the whole album. The one-click whole-album download is now the explicit **GET** button that appears on hover. This resolves the common confusion where users clicked the cover expecting to open the album and instead queued a download, never finding the tracklist.
- **Paste-to-bulk-download is now discoverable.** A hint under the search box tells users they can paste Deezer / Spotify / Qobuz links, and that pasting several downloads them in bulk, a capability that already existed but was invisible. Localized across all 21 languages.

### Fixed

- **Spotify → Deezer conversion no longer misreports a rate-limit as "no match."** The converter's Deezer client now retries transient failures (with jittered backoff) via the shared hardened helper, and a real rate-limit surfaces as a clear "Deezer is rate-limiting, try again" message instead of silently marking every track unmatched.
- **Truncated downloads are now detected.** If a transfer closes cleanly but delivers fewer bytes than promised, it's rejected and cleaned up instead of being saved as a corrupt file.
- **Download-row cover art no longer flashes when a cover fails to load.** A failed cover (e.g. a flaky CDN response) used to trigger an infinite reload loop against a broken placeholder; it now settles on a fallback tile.
- **Track preview button now has a tooltip.**

## [2.2.2] - 2026-07-22

### Fixed

- **Spotify Link Analyzer no longer fails opaquely (#119).** The Spotify client used to collapse every non-JSON response into a bare "Failed to parse Spotify response," hiding the real cause (a transient gateway error, a rate-limit, an empty body, or a proxy page) and never retrying. It now retries transient failures (429/5xx and network errors) with backoff honoring Retry-After, and when a response genuinely can't be read it reports the HTTP status and a snippet instead of a dead-end message. The editorial-playlist error now names the real cause, Spotify's late-2024 API change that made its own curated/algorithmic playlists (Today's Top Hits, RapCaviar, Discover Weekly, links starting `37i9`) require a personal login this app doesn't use. Reported by lazside and alex5908.
- **Playlist M3U is saved with the music (#121).** With "create playlist folder" on, the `.m3u8` was written to the download root while the tracks went into the playlist's own subfolder, so it appeared to be missing. It's now written inside the playlist folder, next to the songs, with correct relative paths. Reported by username227.

## [2.2.1] - 2026-07-22

### Fixed

- **Canceling a download actually stops it (#118).** Trash-canning a queue row previously only removed it from the screen, the server kept downloading every remaining track (an entire album, in the report) until the app was quit. Cancel now stops the server-side work: pending tracks are dequeued, the in-flight stream is aborted mid-transfer with its partial file cleaned up, and completed tracks are left untouched. Clear All had the same defect and now aborts in-flight work too. Canceling in the instant before the server has even replied with download ids is also handled. Reported by cisko99za.

## [2.2.0] - 2026-07-20

### Added

- **Token-based Qobuz login (#114).** Settings → Qobuz gains an "Or connect with a token" field: paste a bare `user_auth_token` (e.g. from another tool's configuration, or when the login window is unavailable in your region) and Qobuz identifies the account from the token itself, single-field paste, validated with a plan check, stored through the same encrypted path as the login window. A bad token can never disturb an existing session.
- **Retagger Qobuz fallback (#108).** Files Deezer can't match by ISRC now fall back to Qobuz's catalog (search-then-verify, a candidate is only accepted when its ISRC equals the file's). Retag rows disclose cross-catalog sourcing with a Q chip; fields Qobuz doesn't expose stay untouched rather than guessed.
- **Full localization of the Qobuz era (#109).** Every Channel Q / Genres / token-login / downloads-UX string is keyed and translated across all 20 non-English locales.
- **Qobuz artist Top Tracks wired.** Qobuz artist pages now load the artist's popularity-ordered top tracks (the same list Qobuz's own artist page shows), so the Top Tracks section renders and Download Top Tracks queues them; the button is disabled instead of silently inert when no top tracks exist.
- **Duplicate toast covers album-downloaded tracks.** Album and playlist rows remember the catalog ids of their contained tracks, so re-queuing one of those songs as a single is refused with the familiar "already downloaded" toast instead of creating a row the ISRC library check then skips. Failed tracks inside an album stay re-downloadable.

### Performance

- **Album/playlist downloads skip a per-track metadata round-trip (#112).** The queue reuses the listing's own track metadata, falling back to a live fetch only when essentials are missing.
- **The Downloads view stays smooth with huge queues (#113).** Queue and history rows use browser-native windowing (content-visibility) so a 1,000-row Transfer Rack renders at the cost of the visible screen; the queue endpoint no longer logs a status reduce on every poll.

## [2.1.2] - 2026-07-19

### Added

- **Full genre browsing.** The Genres tab is now dual-service. Qobuz (primary): every primary genre, with a feed-tabbed (New Releases / Most Streamed / Press Awards / Editor's Picks), continuously paginated catalog grid that goes to the end of the genre. Deezer: editorial picks plus Top Tracks / Top Albums now paginate toward Deezer's 100-per-chart API cap (the public API's per-genre limit; its editorial releases endpoint is dead upstream).

- **Qobuz album covers are fetched once per album, not once per track.** The Qobuz path was missing the artwork cache the Deezer path has always had, every track re-downloaded the album cover (at >600px settings, the multi-megabyte original scan), a major share of per-track overhead on large album/playlist runs.

- **Permanent Qobuz link indicator + expiry toast.** The title-bar Q readout no longer disappears when disconnected, it shows Q:LINKED (lit cyan LED) or Q:OFFLINE (dark LED) at all times, with a tooltip. When Qobuz rejects the session token, a toast now announces it immediately ("reconnect your Qobuz account in Settings") and the indicator drops to Q:OFFLINE, previously the user only found out when a download failed.

### Security

- **Spotify client secret is never stored in cleartext.** The legacy localStorage fallback could persist the secret unencrypted when OS-level safeStorage was unavailable; it is now stored safeStorage-encrypted only, or kept in-memory for the session.
- **Server error responses never leak stack traces.** All error-status payloads pass through a central scrub that strips stack fields and collapses raw error objects to message-only.
- **Outbound request guards hardened.** The share-link redirect resolver now also rejects non-default ports, and the Deezer API proxy pins the full origin (scheme + host + port), not just the hostname.
- **Log-forgery hygiene.** User-supplied ids are passed to loggers as arguments instead of being interpolated into format strings.
- All eight open CodeQL alerts resolved; triage log at `docs/SECURITY_TRIAGE.md`.

## [2.1.1] - 2026-07-19

### Added

- **In Library chip.** Downloads whose tracks all skipped as library duplicates show an emerald IN LIBRARY chip (queue + history) explaining nothing was re-downloaded, disambiguating the bare FLAC badge from rows with a real delivered tier.
- **Hover tooltips across the Downloads views.** Truncated album/track titles reveal their full name on hover; every action icon (open folder, retry, retry-failed, download next, delete, remove) carries an instant styled descriptor.

### Fixed

- **Download queue and history now survive app updates.** Both lived only in renderer localStorage, which proved lossy across macOS version rolls, the Transfer Rack and full download history vanished on every update. They now persist to a real file in the app's data folder (`downloads-state.json`, written atomically), with existing localStorage state migrated automatically on first launch.

- **Large Qobuz playlists and albums now download in full (#100).** Qobuz pages track listings at 50 per request, and only the first page was ever fetched, a 273-track playlist queued just 50 tracks. Track pages are now followed until the full listing is held, for both playlists and albums.
- **Qobuz no longer falsely reports "session expired" on Windows and other setups (#100).** Qobuz answers an invalid request *signature* with the same HTTP 401 as a dead session token, so a wrong/stale app secret during download-URL signing killed the whole session state, Settings said connected while everything else demanded a reconnect, forever. Signature failures are now treated as app-credential problems (never session problems); genuine token expiry is still detected on ordinary authenticated calls and via an explicit token-error check.
- **Qobuz artist pages no longer render broken for imageless duplicate catalog entities** (rolled into the final 2.1.0 build): missing artist images self-heal from an exact-name sibling entity, an initial-letter tile stands in when Qobuz truly has no image, and the empty "fans" label is hidden.
- **Open-folder icon restored on duplicate-skipped downloads.** Completions that skipped every track (already in library) never recorded a file path on the queue row, hiding the open-folder button and the delivered-tier badge.

## [2.1.0] - 2026-07-18

### Added

- **Qobuz integration (hi-res downloads).** Connect your Qobuz account (Settings → Qobuz) via a real Qobuz login window, your session token is stored encrypted in OS secure storage, never in plain files. Paste a Qobuz track, album, or playlist link into the Link Analyzer, or search/browse Qobuz directly, everything flows through the same Transfer Rack queue. Qobuz files come down DRM-free, so downloads reach true hi-res FLAC (up to 24-bit/192 kHz) when your plan and the track allow, tagged (title/artist/album/ISRC + embedded cover art) and organized with your existing folder-structure and track-naming templates. Albums and playlists download as one grouped queue item; multi-disc albums get CD subfolders. A paid Qobuz plan is required (free accounts can't download). Deezer and Spotify behavior is unchanged.
- **Channel Q, a Qobuz discover tab.** Your Purchases and Favorites lead, followed by Qobuz's editorial feeds (New Releases, Editor's Picks, Press Awards, Most Streamed) and playlists, with per-row LOAD MORE and SEE ALL full-catalog pages, genre filter chips (Qobuz's own genre taxonomy), and 30-second track previews. Search has a source toggle (Deezer/Qobuz) that sticks between sessions, and Qobuz artist pages get release-type tabs (Albums/EPs/Singles/Compilations) with download buttons throughout.
- **Quality transparency on Qobuz.** Album cards carry a quality-ceiling chip (e.g. "24/192" for hi-res, "CD" for 16-bit), and downloads report the actually-delivered tier ("FLAC 24/96"). When a hi-res stream is repeatedly cut off by the CDN, the app steps down one lossless tier only if Bitrate Fallback is enabled, never silently, and the delivered tier is always disclosed.
- **Genre browsing for Deezer too.** A Genres view with Deezer's editorial picks and per-genre charts (#106).

### Fixed

- **Qobuz downloads honor the app's settings in full parity with Deezer.** Quality follows the Quality setting exactly (a format-key mismatch made every Qobuz download silently fall back to MP3 320 even with FLAC selected); Bitrate Fallback is enforced with correct file extensions and the "Lower bitrate" indicator; playlist folder/track-template/compilation tagging, cover files, embedded artwork, duplicate-track skip (by ISRC), overwrite modes, and the full tagging option set all apply. Qobuz has no lyrics API, so lyrics settings don't apply to Qobuz downloads.
- **Large-transfer reliability.** Qobuz streams use the same battle-tested HTTPS transport as Deezer with a stall watchdog, incomplete-transfer detection, and automatic fresh-URL retries; purchased releases that Qobuz only serves through its own account page now say so plainly instead of failing cryptically.
- **Track Total and Disc Total tags write for Deezer downloads (#107)**, carried in from 2.0.3.
- Review hardening: cancelling a Qobuz download now aborts the in-flight stream immediately; duplicate GET clicks can't queue an album twice; expired preview links resolve fresh on every play; failed playlist loads show a retry instead of a blank page; search and genre browsing are protected against slow stale responses overwriting newer results.

### Security

- **Deletes are recoverable and bounded.** "Delete Files" moves to the system Trash (never permanent deletion), and the download root itself can never be deleted, enforced at the app's process boundary.
- **Credential hygiene.** The Qobuz session token lives only in OS secure storage, it is never written to the settings file, browser storage, settings/configuration exports, or Backup & Restore files (the credentials segment covers Deezer/Spotify only, by design, reconnect Qobuz after restoring on another machine). Qobuz session expiry is now detected and surfaced as a clear "reconnect in Settings" prompt.
- All Qobuz server endpoints validate ids and sanitize error messages before they reach the UI.

## [2.0.3] - 2026-07-18

### Fixed

- **Track Total and Disc Total tags now write for Deezer downloads (#107).** With "Track total" / "Disc total" enabled, files were still tagged with a bare track/disc number (e.g. `5` instead of `5/12`, no disc-of-total). Deezer's private track metadata carries the track's own number but not the album-wide totals, so the tagger never had a value to write. The totals are now sourced from the album, the album context on album/playlist downloads, or an authoritative album lookup for standalone tracks, and applied to the Track Total / Disc Total tags and the `%tracktotal%` / `%disctotal%` filename tokens on both MP3 and FLAC.

## [2.0.2] - 2026-07-16

### Fixed

- **Restored the "New Releases" section on Home, now showing genuinely new, dated releases.** Deezer retired the public endpoint that fed it, so the section had quietly disappeared. It now reads Deezer's real new-release feed, including your personalized "New releases for you" list when signed in, newest first from the last 90 days. Home shows the 30 most recent; See All shows the full window. Old catalog stays out.

## [2.0.1] - 2026-07-15

### Fixed

- **Lyrics files now match their audio file's name (#104).** Synced `.lrc` and plain `.txt` lyrics were named from the bare track title, so with a template like `03 - Song` the lyrics file was called `Song.lrc` and players that match by filename never found it. Lyrics files now take their name directly from the audio file, on every download path including playlist and artist sync.

## [2.0.0] - 2026-07-14

### Changed

- **A complete redesign: "Signal Deck."** The app moves to an industrial-console look: acid chartreuse on blue-black, bold display type, hard edges, and monospaced readouts. The title bar is a live status strip (connection LED, region, quality, real-time throughput, clock), the sidebar is a numbered channel rail with a download-activity sparkline, and the download panel is a "Transfer Rack" where each download is a hardware-style unit with a 16-segment meter and a status edge-light. Search is a QUERY command bar with dense console rows. Signal is the new default theme, every previous theme is kept, and light mode gets a tuned "paper console" variant. Downloads, sync, retag, and settings behave exactly as before.

### Added

- **New DM/RM "Console Stack" app icon**, stacked chartreuse letters with a cyan cursor, on the Dock/taskbar, sidebar, and every OS build.
- **Live album and playlist download speed, plus a clickable "Alternate version" badge** that lists exactly which tracks were fulfilled from an ISRC-matched alternate release, in the panel and in history.

## Earlier releases

Versions before 2.0.0 (the 1.10.x line and earlier) are not detailed here. See the [GitHub Releases page](https://github.com/DRAZY/deemix-remastered/releases) for the full history.
