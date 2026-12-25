# YouTube caption typing (experimental)

## Start a session

1. Reload the unpacked extension in Chrome, then **reload the entire YouTube tab**. The caption bridge must be installed before YouTube loads the video's captions.
2. Open an ordinary YouTube watch page. Choose the desired caption language using YouTube's CC controls.
3. Open the Language Toolkit popup and select **Start caption typing**. The compact practice view uses the existing player, resized to fit above the typing panel in the visible window. Use **Show full page** to restore the ordinary YouTube layout; **Compact view** returns to practice.
4. The extension automatically reads available caption data and turns native CC on if needed. If it cannot find captions, click **Load / reload captions**. This can toggle native CC off and back on to let the player reload the selected track.
5. If no captions arrive, click **Show transcript**. The trainer opens the full-page layout and attempts to open YouTube's own transcript panel (expand the description manually if needed). Select the desired language there. The trainer detects the transcript automatically; if necessary, use Load / reload captions. You can close the transcript after loading.
6. Keep the video visible above the typing panel. Use the normal YouTube playback-speed controls. The trainer checks the current line as you type. If necessary, press Play.
7. A wrong input pauses playback. Press **Alt+R** (Option+R on Mac), or click **Replay line**, to clear your attempt and play again from the beginning of the same line. Alternatively, correct and finish the line.
8. If playback reaches the line's end before your answer is complete, the trainer pauses, preserves the line and your existing text, and automatically resumes at the boundary once the answer matches. A manually paused video is not resumed merely by typing.
9. Correct early completion lets the video continue at the selected playback speed. The next input is cleared automatically when the next caption begins. Use **Reveal caption** if you cannot work out the answer, or uncheck **Hide on-video captions** for copy practice.
10. Seeking manually starts a new attempt at the destination. Closing the typing panel restores caption visibility and the ordinary page layout; it does not change the player's paused/playing state. Navigating to another video closes the trainer.

## Caption loading and timing

- The trainer first checks the browser's showing HTML media TextTrack. Many YouTube watch videos instead render captions with their own player and do not expose a native TextTrack.
- A YouTube-only MAIN-world bridge, installed at document start, passively observes successful caption/transcript fetch/XHR responses that the native page itself makes. It parses JSON3, XML (legacy and srv3), WebVTT, and native transcript JSON when available. The original response stays untouched. The bridge does not call caption endpoints itself, perform downloads, or send request URLs, tokens, headers, cookies, captions or attempts to an external service.
- The fallback reads timestamps and text already rendered by YouTube's transcript UI, including legacy and newer layouts. Rendered transcript rows often have only rounded start timestamps; the line boundary is the next row's timestamp (or the media duration for the final row). The panel identifies approximate timing when precise ends are unavailable.
- The caption snapshot remains in memory for the current video only. Reload captions to switch track/language. Partial or virtualized transcripts, rolling auto-generated captions, player changes, or requests made outside the observable page fetch/XHR APIs may limit coverage. Videos without available captions/transcript, live streams, Shorts, and unsupported YouTube layouts are not guaranteed to work.
- The compact layout measures the typing panel and fits the native player into the remaining viewport; it does not move the player, alter playback speed, or persist page styling. On very small windows the typing panel can scroll internally. Native fullscreen temporarily disables compact layout.
- Playback is suspended by the trainer during mistakes and incomplete lines, not during ads. After an ad, the trainer resynchronizes to the media position.
- Caption comparison ignores punctuation, capitalization and non-speech bracket labels, normalizes whitespace and Unicode, and honors the extension's existing strict/flexible accent mode. IME composition is checked only after commitment. Automatic caption mistakes can still cause a mismatch; reveal the source line or seek to skip it.
- The trainer is opt-in, and does not store typed attempts or transcripts.

## Tests

Run dependency-free regression tests:

```sh
node --test tests/youtube-typing.test.js tests/youtube-caption-parser.test.js
```

An optional synthetic watch-page browser fixture exercises the content script and UI. With Playwright and its browser installed:

```sh
npm install --no-save playwright
npx playwright install chromium
node --test tests/youtube-typing.browser.test.js
```

Set `CHROMIUM_PATH` to use an existing compatible Chromium executable. The fixture uses synthetic captions, media state, and local request interception; it does not test the live YouTube player. For live manual verification, reload the entire tab after extension reload, enable CC, activate the trainer, confirm the source label and that the typing panel and player fit without vertical scrolling, toggle compact/full page, try both caption adapters and different speeds, type too slowly, mistype then replay, run a Chinese/Korean IME, and navigate to another video.
