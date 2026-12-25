# YouTube caption typing (experimental)

1. Reload the unpacked extension in Chrome and then reload an ordinary YouTube watch page.
2. Turn on CC in the language you want to practice. Open the Language Toolkit popup and select **Start caption typing**.
3. If no caption data is loaded, expand the video description, open YouTube's **Show transcript**, select the caption language in that panel, and click **Load / reload captions** in the typing panel. Once loaded, you can close the transcript.
4. Keep the video visible above the typing panel. Use the normal YouTube playback-speed controls. The trainer checks the current line as you type. If necessary, press Play.
5. A wrong input pauses playback. Press **Alt+R** (Option+R on Mac), or click **Replay line**, to clear your attempt and play again from the beginning of the same line. Alternatively, correct and finish the line.
6. If playback reaches the line's end before your answer is complete, the trainer pauses, preserves the line and your existing text, and automatically resumes at the boundary once the answer matches. A manually paused video is not resumed merely by typing.
7. Correct early completion lets the video continue at the selected playback speed. The next input is cleared automatically when the next caption begins. Use **Reveal caption** if you cannot work out the answer, or uncheck **Hide on-video captions** for copy practice.
8. Seeking manually starts a new attempt at the destination. Closing the typing panel restores caption visibility; it does not change the player's paused/playing state. Navigating to another video closes the trainer.

## Data and timing

- Uses the page's showing HTML media TextTrack when it exposes timed caption cues. Otherwise uses the timestamps and text already rendered by native YouTube's transcript panel. No caption downloads, undocumented network endpoints, extra permissions, Language Reactor requirement, or server-side processing.
- Transcript rows have start timestamps, often rounded to whole seconds, not exact end times. In that mode the line boundary is the next row's timestamp (or the media duration for the final row). Timing may therefore include intervening silence and isn't frame-accurate. The panel identifies this mode.
- The caption snapshot remains in memory for the current video only. Reload captions to switch track/language. Partial or virtualized transcripts may expose only some rows. Videos without available captions/transcript, live streams, Shorts, and unsupported YouTube layouts are not guaranteed to work.
- Playback is suspended by the trainer during mistakes and incomplete lines, not during ads. After an ad, the trainer resynchronizes to the media position. Native player speed remains unchanged. The typing UI is below the watch player (not in fullscreen).
- Caption comparison ignores punctuation, capitalization and non-speech bracket labels, normalizes whitespace and Unicode, and honors the extension's existing strict/flexible accent mode. IME composition is checked only after commitment. Automatic caption mistakes can still cause a mismatch; reveal the source line or seek to skip it.
- The trainer is opt-in, and does not store typed attempts or transcripts.

## Tests

Run the dependency-free regression tests:

```sh
node --test tests/youtube-typing.test.js
```

An optional synthetic watch-page browser fixture exercises the content script and UI. With Playwright and its browser installed:

```sh
npm install --no-save playwright
npx playwright install chromium
node --test tests/youtube-typing.browser.test.js
```

Set `CHROMIUM_PATH` to use an existing compatible Chromium executable. The fixture uses synthetic captions, media state, and local request interception; it does not test the live YouTube player. For live manual verification, try both caption adapters, different speeds (0.75× and 1.5×), typing too slowly, mistyping then replaying, correcting a line while paused, changing videos, and Korean/Chinese IME typing.
