// Optional browser integration test. No YouTube network requests: a synthetic
// watch-page fixture provides a video clock and caption/transcript data.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
let chromium;
try { ({ chromium } = require("playwright")); } catch {}
const executablePath = process.env.CHROMIUM_PATH || chromium?.executablePath();
const browserOptions = {
  skip: !chromium || !executablePath || !fs.existsSync(executablePath)
    ? "Install Playwright and Chromium to run the browser fixture." : false
};

async function fixture(browser, native = true) {
  const page = await browser.newPage();
  await page.route("https://www.youtube.com/watch?*", route => route.fulfill({
    contentType: "text/html",
    body: '<div id="primary-inner"><div id="player"><div id="movie_player"><video class="html5-main-video"></video><div id="ytp-caption-window-container">Caption</div></div></div><div id="below">Metadata</div></div>'
  }));
  await page.goto("https://www.youtube.com/watch?v=fixture");
  await page.evaluate(native => {
    let listener;
    window.chrome = { runtime: { onMessage: { addListener: fn => { listener = fn; } } } };
    window.activate = () => new Promise(resolve => listener({ type: "START_YOUTUBE_TYPING", accentMode: "flexible" }, {}, resolve));
    const video = document.querySelector("video");
    let time = 1, paused = false, seeking = false;
    const dispatch = name => video.dispatchEvent(new Event(name));
    Object.defineProperties(video, {
      duration: { get: () => 10 },
      currentTime: {
        get: () => time,
        set: value => {
          time = value;
          seeking = true;
          dispatch("seeking");
          queueMicrotask(() => { seeking = false; dispatch("seeked"); });
        }
      },
      paused: { get: () => paused },
      ended: { get: () => time >= 10 },
      seeking: { get: () => seeking },
      textTracks: { get: () => native ? [{
        kind: "subtitles", mode: "showing", language: "fr",
        cues: [{ startTime: 1, endTime: 3, text: "Bonjour mes amis" },
          { startTime: 3, endTime: 6, text: "Ça va" },
          { startTime: 7, endTime: 9, text: "À bientôt" }]
      }] : [] }
    });
    video.pause = () => { if (!paused) { paused = true; dispatch("pause"); } };
    video.play = async () => { if (paused) { paused = false; dispatch("play"); } };
    window.advance = value => { time = value; dispatch("timeupdate"); };
    window.clock = () => ({ time, paused });
  }, native);
  await page.addScriptTag({ path: path.join(__dirname, "../youtube-typing-core.js") });
  await page.addScriptTag({ path: path.join(__dirname, "../youtube-typing.js") });
  await page.addStyleTag({ path: path.join(__dirname, "../youtube-typing.css") });
  assert.deepEqual(await page.evaluate(() => window.activate()), { ok: true });
  return page;
}

test("native UI holds an unfinished line, corrects a mismatch, and replays at the original start", browserOptions, async () => {
  const browser = await chromium.launch({
    executablePath,
    args: ["--no-sandbox"]
  });
  try {
    const page = await fixture(browser);
    const panel = page.locator("#lt-youtube-typing");
    const input = panel.locator("textarea");
    const status = panel.locator(".lt-yt-status");
    assert.match(await panel.locator(".lt-yt-source").textContent(), /Native timed captions/);
    const player = page.locator("#movie_player");
    const videoBox = await player.boundingBox();
    const panelBox = await panel.boundingBox();
    const viewport = page.viewportSize();
    assert.ok(videoBox.y >= 0 && videoBox.y + videoBox.height <= panelBox.y + 1);
    assert.ok(panelBox.y + panelBox.height <= viewport.height + 1);
    await panel.getByRole("button", { name: "Show full page" }).click();
    assert.equal(await page.locator("html.lt-yt-practice").count(), 0);
    await panel.getByRole("button", { name: "Compact view" }).click();
    assert.equal(await page.locator("html.lt-yt-practice").count(), 1);
    assert.equal(await page.locator("#ytp-caption-window-container").evaluate(el => getComputedStyle(el).visibility), "hidden");
    await input.fill("Bonjour");
    await page.evaluate(() => window.advance(3.2));
    assert.deepEqual(await page.evaluate(() => window.clock()), { time: 3, paused: true });
    assert.match(await status.textContent(), /Paused at end of line/);
    assert.equal(await input.inputValue(), "Bonjour");
    await input.fill("Bonjour mes amis");
    assert.deepEqual(await page.evaluate(() => window.clock()), { time: 3, paused: false });
    assert.match(await status.textContent(), /Line 2/);
    assert.equal(await input.inputValue(), "");
    await page.evaluate(() => window.advance(4));
    await input.fill("X");
    assert.deepEqual(await page.evaluate(() => window.clock()), { time: 4, paused: true });
    assert.match(await status.textContent(), /Mismatch/);
    await input.press("Alt+r");
    assert.deepEqual(await page.evaluate(() => window.clock()), { time: 3, paused: false });
    assert.equal(await input.inputValue(), "");
    // IME preedit should never be graded.
    await input.evaluate(el => {
      el.dispatchEvent(new CompositionEvent("compositionstart"));
      el.value = "X";
      el.dispatchEvent(new InputEvent("input", { isComposing: true }));
    });
    assert.equal((await page.evaluate(() => window.clock())).paused, false);
    await input.evaluate(el => {
      el.value = "Ca";
      el.dispatchEvent(new CompositionEvent("compositionend"));
      el.dispatchEvent(new InputEvent("input"));
    });
    assert.equal((await page.evaluate(() => window.clock())).paused, false);
    await input.fill("Ca va");
    await page.evaluate(() => window.advance(6.2));
    assert.match(await status.textContent(), /Waiting for the next caption/);
    assert.equal((await page.evaluate(() => window.clock())).paused, false);
    await page.evaluate(() => window.advance(7.1));
    assert.match(await status.textContent(), /Line 3/);
    // Ad playback is never paused by the trainer.
    await page.evaluate(() => {
      document.getElementById("movie_player").classList.add("ad-showing");
      window.advance(9.5);
    });
    assert.equal((await page.evaluate(() => window.clock())).paused, false);
    assert.match(await status.textContent(), /suspended during the ad/);
    await page.evaluate(() => {
      document.getElementById("movie_player").classList.remove("ad-showing");
      window.advance(7.1);
      document.dispatchEvent(new Event("yt-navigate-start"));
    });
    assert.equal(await panel.count(), 0);
    assert.equal(await page.locator("html.lt-yt-practice").count(), 0);
    assert.equal(await page.locator("#ytp-caption-window-container").evaluate(el => getComputedStyle(el).visibility), "visible");
  } finally {
    await browser.close();
  }
});

test("transcript fallback loads from rendered rows and retains them after transcript closes", browserOptions, async () => {
  const browser = await chromium.launch({
    executablePath,
    args: ["--no-sandbox"]
  });
  try {
    const page = await fixture(browser, false);
    const panel = page.locator("#lt-youtube-typing");
    assert.match(await panel.locator(".lt-yt-status").textContent(), /Waiting for YouTube|No captions received/);
    await page.evaluate(() => {
      document.body.insertAdjacentHTML("beforeend", '<div id="transcript"><ytd-transcript-segment-renderer><span class="segment-timestamp">0:01</span><span class="segment-text">Bonjour</span></ytd-transcript-segment-renderer><transcript-segment-view-model><span class="ytTranscriptSegmentViewModelTimestamp">0:04</span><span class="ytTranscriptSegmentViewModelText">Merci</span></transcript-segment-view-model></div>');
    });
    await panel.getByRole("button", { name: "Load / reload captions" }).click();
    assert.match(await panel.locator(".lt-yt-source").textContent(), /approximate boundaries/);
    await page.locator("#transcript").evaluate(el => el.remove());
    await page.evaluate(() => window.advance(4.2));
    assert.deepEqual(await page.evaluate(() => window.clock()), { time: 4, paused: true });
    await panel.locator("textarea").fill("Bonjour");
    assert.equal((await page.evaluate(() => window.clock())).paused, false);
    assert.match(await panel.locator(".lt-yt-status").textContent(), /Line 2/);
    await panel.getByRole("button", { name: "Close" }).click();
    assert.equal(await panel.count(), 0);
  } finally {
    await browser.close();
  }
});
