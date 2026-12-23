# Privacy Policy for Media Bulk Downloads

_Last updated: 2026-12-23_

Media Bulk Downloads ("the extension") is a browser extension that finds images,
video, and audio on the web page you are viewing and lets you preview, filter,
and download them.

## Summary

**The extension does not collect, store off your device, transmit, or sell any
personal information.** All of its work happens locally in your browser.

## What the extension accesses

- **The content of the page you are actively using.** When you open the popup or
  the on-page panel, the extension reads the page's media elements (image, video,
  and audio URLs and their dimensions/types) so it can list them. This runs on the
  page you choose to use it on; it is not sent anywhere.
- **The active tab's URL and title.** Used only to label a download with the page
  it came from (shown in your local download history) and, when you click "Open
  source", to open that URL in a new tab.
- **A folder you choose, if you choose one.** The optional duplicate check reads
  the images in a folder you pick in the browser's own dialog, so it can skip
  downloads that are already there. The files are read on your device and never
  uploaded.

## What the extension stores (locally, on your device)

- **Your settings**: via `chrome.storage.sync` (so they follow your Chrome
  profile). No content, only preferences.
- **Your download history**: via `chrome.storage.local`. A list of files you
  downloaded through the extension (filename, source page, timestamp, thumbnail
  URL).
- **Your favourites**: a list of media you have starred to re-download later
  (URL, thumbnail, source page). Local only.
- **Your blocked/excluded sources**: hosts or URL patterns you chose to hide from
  results. Local only, a list of your own choices.
- **Your download queue**: the pending/in-progress batch, so it survives closing
  the popup and resumes interrupted items. Local only.
- **A list of the images in the folder you chose** (only if you use the duplicate
  check): each file's path, size, date, and a SHA-256 fingerprint, plus the
  browser's reference to the folder in Chrome and Edge. Local only; never synced
  or included in a backup.

For durability, history, favourites, blocked sources, and the queue are also
mirrored to an on-device IndexedDB store (requested via `navigator.storage.persist()`)
so the browser does not evict them under storage pressure. Everything here stays on
your device (and, for settings, within your own Chrome sync account); the extension
has no server and no analytics.

You control all of it: clear download history from the History panel, and use
**Settings → Data** to **reset all settings to defaults** or **clear all local
data** (history, favourites, blocked sources, and the folder list) in one step. You can also export
any of it to a JSON file and re-import it (Settings → Backup).

## Network requests

By default the extension is network-free: it only reads what the page has
already loaded and hands URLs to Chrome's download manager. A few features make
network requests, each opt-in and each going only to the item's own media
host (the same host your browser already loads that page's media from), carrying
no identifying information beyond a normal browser request to that host:

- **"Resolve exact originals"** (off by default) fetches a higher-resolution
  version of an item you are downloading from that item's own media host. It
  covers a broad set of platforms: Twitter/X, Instagram, Facebook, Threads,
  Pinterest, Reddit, Flickr, ArtStation, Behance, Bluesky, Unsplash, Wallhaven,
  Vimeo, Dailymotion, Mastodon, YouTube, Booru sites, and similar; for most items
  the original is derived with no network call at all. The current list lives in
  [https://mralaminahamed.github.io/media-bulk-downloads/how-it-works/resolve-originals/](https://mralaminahamed.github.io/media-bulk-downloads/how-it-works/resolve-originals/).
- **HLS / DASH stream capture** (triggered per item, only when you capture a
  stream) fetches the stream's manifest and its media segments from the stream's
  own host to assemble the file locally. Nothing about you is sent; it only
  requests the segments the player itself would.
- **Checking a folder for duplicates** (off until you choose a folder) requests
  each image once from its own host before downloading it, with the cookies your
  browser has for that host, as the download itself does. The comparison happens on
  your device.
- A **passive network sniffer** notes the request URLs of `.m3u8` / `.mpd`
  manifests the page's own player fetches, so a stream that never appears in the
  page can still be captured. It only observes request URLs (never response
  bodies) and forges no requests of its own.
- **"Retry with page referer"** (only when you click it on a download a site
  blocked with HTTP 403) sets that one request's `Referer`/`Origin` to the item's
  source page so the file downloads, then removes the rule.

**The Support link.** The popup and on-page panel include an optional **Support the
project** link to the developer's donation page (`alaminahamed.com/donate`). It is a
plain link: the extension makes no automatic or background request to it and
sends nothing; it opens that page in a new tab only if *you* click it, exactly
like clicking any link on a web page.

## Permissions

See the extension's Chrome Web Store listing for a plain-language justification of
each permission. In short: `downloads`/`downloads.open` save and open your files,
`storage` keeps your settings and history on your device, `tabs` labels downloads
with their source page, `alarms` wakes the extension to retry a failed download,
and host access lets the extension read media on the page
you are using.

Two permissions are optional and requested only when you turn the matching
feature on, never at install: `notifications` (a local desktop toast when a
download batch finishes) and `declarativeNetRequestWithHostAccess` (used only if you choose
"Retry with page referer" on a download a site blocked with HTTP 403: it sets
that one request's `Referer`/`Origin` to the item's own source page so the file
downloads, then removes the rule). Both act entirely on your device; neither sends
any data off it.

## Data sharing

None. No data is sold, rented, or shared with any third party. No data is used for
advertising, creditworthiness, or any purpose unrelated to the single purpose
above.

## Contact

Questions about this policy: alamin.ahamed.dev@gmail.com
