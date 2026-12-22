---
title: "Check a folder for duplicates"
description: "Skip an image when an identical file is already in a folder you choose, whatever its name and whichever program saved it."
---

**Skip images already downloaded** knows about files this extension saved. If you also
keep images that other programs saved, or that you copied in by hand, choose that folder
as well. An image is then skipped when a file with exactly the same content is already
there, under any name.

This works in Chrome, Edge and Firefox. It is off until you choose a folder.

## Choose the folder

1. Open **Settings → Media** and leave **Skip images already downloaded** on.
2. Click **Choose folder**. A page opens in a new tab.
3. Click **Choose folder** there and pick the folder. Its subfolders are included.
4. Wait for the scan. The first one reads every image; later ones read only new or
   changed files.

In Chrome and Edge, choose **Allow on every visit** if the browser asks. With the other
choice, the list stops updating when you restart the browser, and Settings shows
**Reconnect folder**.

### The Downloads folder itself

Chrome and Edge do not allow the top-level Downloads folder in their folder picker, only
folders inside it. Use **Choose the Downloads folder itself** on the same page. You then
have to rescan by hand.

## Keep the list up to date

| Browser | How the list updates |
|---|---|
| Chrome, Edge | Automatically when you download, if the last scan is over 10 minutes old. You can also click **Rescan**. |
| Chrome, Edge with the Downloads folder itself | Click **Rescan** and choose the folder again. |
| Firefox | Click **Rescan** and choose the folder again. Firefox gives no lasting access to a folder. |

Files added since the last scan are not recognised until the next one.

## What happens to a match

The [download queue](/media-bulk-downloads/guides/download-queue/) shows **Already in
folder** on the row. In the popup, point at it to see the matching file; the on-page
bubble leaves the name out, because websites can read the bubble. If you want a second copy, or
deleted the file after the scan, click **Download anyway**.

## What is not detected

- The same picture resized, re-encoded or with changed metadata. For lookalikes on a page,
  use [Find near-duplicates](/media-bulk-downloads/guides/near-duplicates/).
- Images changed by [Convert on download](/media-bulk-downloads/guides/convert-on-download/).
- Video, audio and captured streams, ZIP downloads, and files over 50 MB.
- Single right-click downloads, and downloads from Favourites or History. You asked for
  those files, so they are always saved.

If an image cannot be checked, for example because the server refuses the request or
takes over 15 seconds, it is downloaded as usual.

## Privacy

Your files are read on your device and never uploaded. The extension stores each image's
path, size, date and a fingerprint (SHA-256) in your browser. This list is not synced or
included in backups. **Forget folder** and **Clear all data** delete it.

With a folder chosen, each checked image is requested once from its own site before the
download.
