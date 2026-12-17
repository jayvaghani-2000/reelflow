# ReelFlow — Video Controls & Downloader for Instagram

Instagram Reels on the web don't give you a scrubber — you can't jump to a spot in the video. This Chrome extension (Manifest V3) overlays a real video control bar on the reel you're watching, so you can seek, skip, pause, and change speed like any normal player.

## Features

**Player controls**

- **Seekable progress bar** — click anywhere on the track or drag the thumb to jump to any point in the video. Shows played and buffered progress.
- **Play / pause**, **skip ±N seconds** and a **time display**.
- **Volume** — a speaker button with a slider (hover it, scroll over it, or use `Shift+↑/↓`). It replaces Instagram's own sound button, which is hidden while the bar is showing. The level is remembered and re-applied to every video, and if you last had sound on it is switched back on after a page load, as soon as you first click or press a key (browsers block it earlier).
- **Playback speed** — a menu from 0.25× to 3× (or the `<` / `>` keys). The speed you pick is remembered for the next videos.
- **Hold for 2×** — press and hold on a video to play it at 2× until you let go.
- **Auto-next** — toggle (or press `a`) to jump to the next reel when the current one ends.

**Downloads**

- **Reels, video posts and photos** — a floating button in the top-right corner of the media (press `d`). Grabs the highest-quality version Instagram serves.
- **Stories and highlights** — the same button on the story viewer, for both video and photo stories.
- **Carousels** — a second "download all" button (or `Shift+D`) saves every slide of the post as one zip.
- **Bulk download from a profile** — a "Bulk download" pill on profile grids opens selection mode: click tiles to tick them and choose *Download selected*, or pick *Latest 25 / 50 / 100 / 200* and *Download latest*. Everything arrives as a zip (split into parts above ~350 MB). Requests to Instagram are spaced about 1.5–2 s apart and a run is capped at 200 posts, to stay clear of rate limits. A Cancel button keeps what was fetched so far.

**Also**

- **Popup settings** — toggle auto-next, downloads, hold-for-2× and remembered volume, and set the default speed and skip amount.
- **Side panel** — open Instagram in Chrome's side panel (button in the popup) and keep watching while you work in other tabs.
- The bar binds to whichever video is currently playing / most on-screen and follows it as you scroll.
- Built entirely inside a Shadow DOM, so Instagram's styles never interfere with it.

## Install (load unpacked)

1. Open Chrome and go to `chrome://extensions`.
2. Turn on **Developer mode** (top-right).
3. Click **Load unpacked** and select this `ig-reels-seekbar` folder.
4. Open [instagram.com/reels](https://www.instagram.com/reels/) and start watching — the bar appears at the bottom of the reel.

## Notes

- Works **anywhere a video is on screen** — Reels (`/reels`, `/reel/...`), posts (`/p/...`), stories, and the feed. The bar hides when no video is visible.
- No data collection, no analytics, no external servers. The only network requests are to Instagram itself: its media-info endpoint (to find a post's files) and its CDN (to fetch them). Permissions: `scripting`, `sidePanel`, `declarativeNetRequest`, and host access to instagram.com only.
- Downloads are for content you have the right to save. Bulk downloading uses your own logged-in session; very heavy use can still get an account rate-limited by Instagram.
- Bulk download walks the profile grid (it scrolls the page while collecting) and then asks Instagram for each post, so 200 posts take several minutes.
- Instagram frequently changes its markup. The extension finds videos generically (by the on-screen `<video>` element) rather than relying on Instagram's class names, which makes it resilient, but if a future redesign breaks it, the detection logic in `content/content.js` (`pickActiveVideo`) is the place to adjust.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `,` / `.` | Back / forward (skip amount from the popup) |
| `k` | Play / pause |
| `m` | Sound on/off (Instagram's native toggle) |
| `Shift+↑` / `Shift+↓` | Volume up / down |
| `<` / `>` | Slower / faster |
| `d` | Download the current video, photo or story |
| `Shift+D` | Download every slide of the current post (zip) |
| `a` | Toggle auto-next |
