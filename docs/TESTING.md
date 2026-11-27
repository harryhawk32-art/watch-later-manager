# Manual Testing Guide (Real Browser Verification)

Extension network requests can only be verified in a real browser. Check the following items first:

1. Open the side panel on the Watch Later (`WL`) page and confirm the status shows "Connected" along with the item count.
2. **Verify response shape**: Open DevTools → Network, inspect the `youtubei/v1/browse` response, and check whether `playlistVideoRenderer` contains `thumbnailOverlayProgressBarRenderer.percent`. If it is missing, `percentWatched` will be `null` and "Watched"-based operations will not work.
3. Manually delete 1 item and confirm it disappears from Watch Later, is recorded in the audit log, and can be restored with **Undo**.
4. **Quick Watch**: Click **Play** on a row → confirm the tab navigates to `watch?v=...`, the panel remains on the list with the "Now Playing" bar at the top, and the **persistent 3 buttons (Next (Delete) / Random (Delete) / Skip) appear near the left of the search bar without overlapping the YouTube logo**. Confirm the on-page buttons work regardless of whether the panel is open or closed, the progress bar updates, and the buttons remain visible across **Skip** → next video (storage restoration). Confirm **Random (Delete)** jumps to a random video from the full list and the panel list stays in sync.
5. Confirm that simply navigating to the `WL` page automatically refreshes the list without needing a manual reload.
6. Without ever opening the right side panel, click an on-page left button and confirm it fetches the list, starts playback, and handles in-playback actions. When opening the panel afterward, confirm the state is restored and deletions appear in the audit log.
7. Confirm **Random Play** in the panel and the on-page 3 buttons actually switch videos, and "Play" is only recorded after playback starts. Confirm rapid double-clicks do not cause double deletions, and errors are shown on failure.
8. Confirm that manually opening another video or being mid-load does not delete the old video in the queue.

If the response shape changes and extraction fails, update `extractEntriesAndContinuation` / `entryFromLockup` in `engine-parser.js` (or `engine.js`).
