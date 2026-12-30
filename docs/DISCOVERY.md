# Discover on desktop and mobile

Discover opens first on desktop. A shared link still opens its destination. Use ⌘6 or Alt+6 to return to Discover. Enter an artist for a temporary exploration, or play a song from Search or Library to start a personal edition.

## What shapes an edition

The full player counts a listen after 30 audible seconds or half the track, whichever comes first. Previews, muted playback and seeking do not earn listening time. The most recent 1,000 qualifying listens stay in local storage. In Discover, open the sliders to pause collection or clear both history and the saved edition. Pausing keeps previous picks and their source history.

Each play contributes one point to its primary artist. That contribution halves every 21 days. The galaxy shows the nine highest scoring artists, sized by total plays. Select a star to explore that artist's catalog neighbors. The recent list shows the latest 50 plays.

Discover sends up to four artist names to the local backend, which looks up related artists and release metadata on Deezer. Artwork loads from catalog image hosts. The history log and play counts stay on the device. Picks depend on the catalog, and smaller discographies can yield shorter lists.

- Two album slots rotate at local midnight. An album heard under the same artist and title drops out of future selections.
- Five more albums and up to 16 tracks rotate in shared 14-day calendar periods. The listening guide compares catalog dates, genres and connections. Albums can be older releases that are new to the listener.
- Saved picks survive restarts. Missing sections can be retried. Use the playlist button to keep a mix after the next rotation.
- A new edition is calculated when Discover is open. There is no background service or notification schedule.

## Shared visual rules

Use black for the frame and page, charcoal for elevated surfaces, and white for primary actions. Reserve lime for small state indicators such as the current destination, selected tab and playback progress. Album art supplies most of the color. Alternate palettes remain available in Settings.

Keep the cover square, title first, artist second and recommendation reason nearby. Preserve the content's own writing direction inside the interface. Mirror navigation for Persian and keep time controls left to right. Use the same actions at every width.

- At 900 px and above, show the labeled sidebar and centered transport controls.
- Below 900 px, collapse the sidebar to icons. Below 640 px, move navigation to the bottom.
- Below 740 px of available content width, stack daily picks, scroll the five covers horizontally and use one column for songs.

## Mobile path

The responsive shell can be exercised with the development frontend at `/?desktop-preview`. The shipped desktop window has a 640 px minimum. The public downloader has no desktop playback service.

A first phone build can reuse the React screens and scoring functions. Start with local playback from files the listener imports, a device storage adapter for history and playlists, and media session controls for background playback and interruptions. Provide catalog access through a dedicated metadata service. Keep the desktop sidecar private. Cross-device history would require opt-in pairing and a way to merge individual play events without double counting. Test safe areas, offline playback, headset controls and RTL on both iOS and Android before shipping.
