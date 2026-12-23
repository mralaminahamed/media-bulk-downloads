---
title: "Download"
description: "How selected media is named, de-duplicated, and saved through the service worker: the queue, context-menu path, and ZIP/text/converted downloads."
---

Everything you save goes through the service worker, which owns
`chrome.downloads`. The popup and the in-page bubble never call it directly.

![The popup grid with the filter toolbar: filter by kind/format/size, search, and sort, then download one item or the whole filtered set.](../../../assets/screenshots/filters.png)

Every save path now goes through the same persistent download queue:

- **Bulk download** from the popup or bubble grid sends a `DOWNLOAD_IMAGES`
  message. The worker enqueues the batch.
- **The keyboard command and the right-click menu** enqueue the same way, through
  `enqueueMedia`. Because usually no popup is open, this path also shows a desktop
  toast when the batch finishes.

Both paths share the same filename builder, the same duplicate handling, and the
same queue, described below. History is recorded when each file actually finishes,
not when it is dispatched.

## Naming a file (`buildDownloadFilename`)

`buildDownloadFilename(image, index, settings, sourcePageUrl?)` returns a relative path (a folder template plus a filename) that
`chrome.downloads` saves inside `Downloads/`. It lives in `packages/core` so the queue and the ZIP builder produce identical names and folders.

### The extension (`downloadExtension`)

1. If the item already carries an extension (`image.ext`), use it. The resolver that built the item reports the real one (Wallhaven `.jpg`, Twitter's
   `format`, the generic resolver's URL extension), so the download keeps the source's spelling. This check runs first for images and for video/audio.
2. Image with no `image.ext`: `extensionForType(type)`. `jpeg` becomes `jpg`;
   `png` / `gif` / `webp` / `svg` / `avif` / `bmp` / `ico` pass through; anything else falls back to `jpg`.
3. Video/audio with no `image.ext`: `avExtensionForType(type)` (mp4/webm/mov/…, mp3/wav/flac/…), then the URL's path extension, then `mp4` for video / `mp3`
   for audio as a last resort.

### The name (`namingMode`)

- **`prefixed`**: `<fileNamePrefix><n>.<ext>`, where `n` is the item's 1-based position in the batch (`image_1.jpg`, `image_2.png`). A blank prefix falls back to `image_`.
- **`original`** (default): the source URL's basename, with the extension re-derived as above (`sunset.jpg`). Falls back to the prefixed form when the URL has no usable name: `data:` / `blob:` URIs, or a path
  that ends in a slash or has no basename.

### The folder

`buildDownloadFilename` prepends the expanded `downloadPath` template. This is how you get one folder per site, per day, or per media kind. The tokens (`{host}` `{domain}` `{date}` `{kind}`) and the
safety rules that keep a path inside `Downloads/` are documented in
[Download paths](/media-bulk-downloads/guides/download-paths/), not repeated here.

### Settings that shape a download

| Setting                  | Default    | Effect                                                               |
|--------------------------|------------|----------------------------------------------------------------------|
| `namingMode`             | `original` | Keep the source name (`original`) or use `fileNamePrefix` + index    |
| `fileNamePrefix`         | `image_`   | Prefix for the `prefixed` form                                       |
| `downloadPath`           | *(empty)*  | Relative folder template, see [Download paths](/media-bulk-downloads/guides/download-paths/) |
| `saveAs`                 | `false`    | Show Chrome's native "Save As" dialog for each file                  |
| `skipDuplicateDownloads` | `true`     | Skip items already saved and still on disk (see below)               |
| `notifyOnComplete`       | `false`    | Desktop toast when a command / right-click batch finishes            |
| `downloadConcurrency`    | `5`        | How many queued files download at once                               |

`conflictAction: 'uniquify'` is **not** a setting. It is set on every
`chrome.downloads.download` call as a backstop (see the next section).

## Skipping duplicates and de-colliding names

Three independent steps avoid duplicates.

**Skip files already on disk.** When `skipDuplicateDownloads` is on (and the download is not an explicit re-download), `partitionByDownloaded` splits the batch into `keep` and `skipped` by canonical
src key. The "already downloaded"
set comes from `downloadedOnDiskKeys()`: it loads the download history and runs one `chrome.downloads.search({ limit: 0 })` (no row cap, so a heavy downloader's older entries aren't dropped and
re-offered), then keeps only the entries whose file still exists. Any error yields an empty set, so a dedup hiccup never blocks a download. Skipped items are counted, not saved.

**Skip files identical to one in a chosen folder.** When the user has chosen a [folder to check](/media-bulk-downloads/guides/folder-check/), `enqueueMedia` marks each image `folderCheck`, and the queue calls
`checkFolder` just before dispatch. It requests the image, stops if the reported size matches no listed file, and otherwise compares SHA-256 hashes. A match ends the row as `done` with `inFolder` set, without a
download or a history entry. Any doubt (error, redirect, timeout) means a normal download.

**De-collide within the batch.** `uniquifyBatchNames` walks the built relative paths; when two distinct items derive the same path, it inserts `-2`, `-3`, … before the basename's extension
(`image.png`, `image-2.png`), keeping the directory. Matching is case-insensitive (Windows/macOS). This is why you never see Chrome's " (2)" *within* one batch.

`conflictAction: 'uniquify'` is the cross-batch backstop: a name that clashes with a file from an earlier batch still gets Chrome's " (1)".

## Bulk download: the queue (`DOWNLOAD_IMAGES`)

The popup and bubble grid send `DOWNLOAD_IMAGES { images, sourcePage,
explicit? }`. The handler:

1. Awaits `settingsReady` and `excludedReady` (see the gate below).
2. Picks the eligible set. An **explicit** re-download (from History or Favourites) is used as-is. Any other batch is re-filtered through
   `filterImagesBySettings` + `filterExcluded`, the same rule that drives the badge and the visible grid.
3. Skips on-disk duplicates, unless the download is explicit or
   `skipDuplicateDownloads` is off.
4. Builds and de-collides the filenames.
5. Calls `enqueueDownloads`, which appends the items to the persistent queue in
   `storage.local`. The worker's dispatcher pumps them `downloadConcurrency` at a time through `chrome.downloads.download`.
6. Records each file to history **when it completes** (`onChanged` → `complete`), tagged with its source page and real `downloadId`. Nothing is recorded at enqueue time.
7. Replies with the queued count: `Queued N downloads`,
   `Nothing new — N already saved.` (every item was a duplicate), or
   `No files to download.`

A failed download is retried with backoff rather than dropped; a `403` can arm an optional Referer-rewrite retry when the user has opted in. Progress and retries are visible in the popup's queue
panel.

## Command and right-click

The `download-all-media` keyboard command and the "Download all" /
"Download image/media" context-menu items go through the same queue as a bulk
download, via `enqueueMedia`:

1. "Download all" skips on-disk duplicates when `skipDuplicateDownloads` is on. A
   single right-click download never skips, because the user picked that exact item.
2. Builds and de-collides the filenames, then hands the batch to the queue.
3. Each file downloads, retries on transient failure, and is recorded to history
   only when it completes, exactly as a bulk download.
4. When the queue drains, `notifyBatchDone` fires. If `notifyOnComplete` is on and
   the optional `notifications` permission is granted, it shows a desktop toast,
   the only feedback when no popup is open. `downloadStatusMessage` builds the
   text: `Downloaded 5 files.`, `Downloaded 3 of 5 files — 2 failed.`,
   `Couldn't download 5 files.`, or `Nothing new — N already saved.`

`Nothing new — N already saved` means the batch had items but every eligible one
was skipped as an on-disk duplicate, so nothing was queued.

When browser storage is too full to keep the queue, the downloads still run from
memory, and the reply asks the user to keep the browser open until they finish.

## Archive, text, and converted downloads

Building a file needs the images' bytes, which the popup and the on-page bubble are the wrong place for: both can close at any moment, and the bubble is bound by the page's CORS rules. So they only send the
list, and the work runs in the context that also captures streams: the offscreen document on Chrome and Edge, the background page on Firefox and Safari (`capture/media-jobs.ts`). It publishes the result as a
`blob:` URL for the worker to download, so a file can be larger than one extension message. Requests carry cookies like a normal download, time out after 30 seconds without an answer or without data, and refuse
internal addresses. Closing the popup doesn't stop the job. These messages all honor `saveAs`.

- **`DOWNLOAD_ZIP`**: fetches and zips the media, naming the entries with the same `buildDownloadFilename`. The reply says what was saved. No per-file history is recorded. Files that couldn't be added, or all of
  them if the ZIP couldn't be built, are queued as normal downloads.
- **`DOWNLOAD_CONVERTED`**: convert-on-download. Each image is re-encoded to PNG/JPEG via canvas, upright, and the filename uses the converted extension. The worker records the original source src to history, so a
  converted file still gets the "already downloaded" mark and dedups like a plain download. Files that can't be converted are queued as they are.
- **`DOWNLOAD_TEXT`**: a text export (a URL list or a JSON backup), written as a `data:` URL of the given MIME. Fire-and-forget, no history. Firefox refuses `data:` downloads, so there the downloader turns it into
  a `blob:` URL first.

## The `settingsReady` gate

The service worker is ephemeral (MV3): a `DOWNLOAD_*` message can wake it, and that wake-up races the async `chrome.storage.sync` read of settings. If filtering or naming ran against
`DEFAULT_SETTINGS` in that window, a file could land in the wrong folder, use the wrong prefix, or skip the user's real size/base64 filters. Every download handler awaits `settingsReady` before it
filters, names, or reads
`saveAs` (and `DOWNLOAD_IMAGES` also awaits `excludedReady`), so a download that woke the worker always runs against the user's real settings.

## Notes

- Eligibility is re-checked in the worker via `filterImagesBySettings` +
  `filterExcluded`, so the same rule that drives the badge and the visible grid also gates every non-explicit download.
- Streaming (`.m3u8` / `.mpd`) and `blob:` media never reach `chrome.downloads`. HLS/DASH are captured (fetch + mux segments) and blobs are dropped at collection.
  See [Collection Pipeline](/media-bulk-downloads/how-it-works/collection-pipeline/).
- Re-download from History or Favourites sends `DOWNLOAD_IMAGES` with
  `explicit: true`. The user picked those exact items, so the size/base64/exclude filters and the on-disk dedup skip are all bypassed; naming and folder tokens still apply.
  See [Download History](/media-bulk-downloads/guides/history/) and
  [Favourites](/media-bulk-downloads/guides/favourites/).
- One filename source of truth: `buildDownloadFilename` lives in `packages/core`, so the queue and the ZIP builder can never disagree on a name or folder.

## Related

- [The download queue](/media-bulk-downloads/guides/download-queue/) for pause, cancel, retry, and hotlink-403 recovery.
- [Filter, search & sort](/media-bulk-downloads/guides/filter-search-sort/) to narrow what you download.
- [Select & bulk actions](/media-bulk-downloads/guides/select-and-bulk-actions/) to download a chosen subset, ZIP, or copy links.

---

