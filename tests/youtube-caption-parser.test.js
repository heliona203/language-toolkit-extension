const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { parse } = require("../youtube-caption-parser");
const { practiceLayout, buildCues } = require("../youtube-typing-core");

const synthetic = { events: [
  { tStartMs: 0, dDurationMs: 400, id: 1 },
  { tStartMs: 1000, dDurationMs: 1800, segs: [{ utf8: "Bonjour " }, { utf8: "mes amis" }] },
  { tStartMs: 2800, dDurationMs: 900, segs: [{ utf8: "\n" }] },
  { tStartMs: 3900, dDurationMs: 2500, segs: [{ utf8: "Merci" }] }
] };

test("native JSON3 captions retain text and precise timings, and drop window controls", () => {
  assert.deepEqual(parse(JSON.stringify(synthetic)), [
    { start: 1, end: 2.8, text: "Bonjour mes amis" },
    { start: 3.9, end: 6.4, text: "Merci" }
  ]);
  assert.equal(buildCues(parse(synthetic), 10)[0].end, 2.8);
  assert.deepEqual(parse(""), []);
  assert.deepEqual(parse("<html>not a caption</html>"), []);
});

test("WebVTT captions retain timings and strip formatting tags", () => {
  assert.deepEqual(parse("WEBVTT\n\n1\n00:01.350 --> 00:03.120 align:start\n<c>Bonjour</c>\n\n00:04.000 --> 00:05.500\nMerci"), [
    { start: 1.35, end: 3.12, text: "Bonjour" },
    { start: 4, end: 5.5, text: "Merci" }
  ]);
});

test("native transcript response handles original and view-model renderer shapes", () => {
  const payload = { actions: [{ panel: { segments: [
    { transcriptSegmentRenderer: { startMs: "1200", endMs: "3450", snippet: { runs: [{ text: "One " }, { text: "line" }] } } },
    { transcriptSegmentViewModel: { startTimeMs: "4000", endTimeMs: "6200", text: { content: "Next line" } } },
    { transcriptSectionHeaderRenderer: { title: "Not a cue" } }
  ] } }] };
  assert.deepEqual(parse(")]}'\n" + JSON.stringify(payload), "transcript"), [
    { start: 1.2, end: 3.45, text: "One line" },
    { start: 4, end: 6.2, text: "Next line" }
  ]);
});

test("compact geometry fits landscape, portrait, laptop and small-window viewports", () => {
  for (const [width, height, panel, aspect] of [
    [1440, 900, 245, 16 / 9], [1366, 768, 235, 16 / 9],
    [800, 450, 240, 16 / 9], [500, 800, 200, 9 / 16]
  ]) {
    const layout = practiceLayout(width, height, panel, aspect);
    assert.ok(layout.videoWidth <= width);
    assert.ok(layout.videoTop >= 0);
    assert.ok(layout.panelTop > layout.videoTop + layout.videoHeight);
    assert.ok(layout.panelTop + panel <= height);
    assert.ok(Math.abs(layout.videoWidth / layout.videoHeight - aspect) < 1e-6);
  }
});

function bridgeFixture() {
  const messages = [];
  const listeners = {};
  const docListeners = {};
  const location = new URL("https://www.youtube.com/watch?v=fixture1234");
  let calls = [];
  class FakeXHR extends EventTarget {
    open(_method, url) { this.url = url; }
    send() { this.status = 200; this.responseType = "text"; this.responseText = JSON.stringify(synthetic); this.dispatchEvent(new Event("load")); }
  }
  const window = {
    XMLHttpRequest: FakeXHR,
    fetch(...args) {
      calls.push(args);
      return Promise.resolve({ ok: true, headers: { get: () => null },
        clone: () => ({ text: async () => JSON.stringify(synthetic) }), body: "original" });
    },
    postMessage(data, origin) { messages.push({ data, origin }); },
    addEventListener(name, callback) { listeners[name] = callback; }
  };
  const document = {
    getElementById: () => ({ getOption: () => ({ languageCode: "fr" }) }),
    addEventListener(name, callback) { docListeners[name] = callback; }
  };
  const context = vm.createContext({ window, document, location, URL, URLSearchParams, TextDecoder, LTYoutubeCaptionParser: require("../youtube-caption-parser") });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../youtube-caption-bridge.js"), "utf8"), context);
  return { window, document, location, calls, messages, listeners, docListeners };
}

test("bridge observes existing fetch/XHR and sends caption rows without sending URL or credentials", async () => {
  const f = bridgeFixture();
  const url = "/api/timedtext?v=fixture1234&lang=fr&pot=secret";
  const response = await f.window.fetch(url);
  assert.equal(response.body, "original");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.length, 1);
  assert.equal(f.messages.length, 1);
  assert.equal(f.messages[0].data.tracks[0].rows[0].text, "Bonjour mes amis");
  assert.equal(f.messages[0].data.selectedLanguage, "fr");
  assert.ok(!JSON.stringify(f.messages).includes("secret"));
  assert.equal(f.messages[0].origin, f.location.origin);
  const xhr = new f.window.XMLHttpRequest();
  xhr.open("GET", url);
  xhr.send();
  assert.equal(f.messages.length, 2);
  await f.window.fetch("https://example.com/api/timedtext?v=fixture1234");
  await f.window.fetch("/api/timedtext?v=other-video");
  await f.window.fetch("/youtubei/v1/player");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.messages.length, 2);
  // Cache is available when the isolated-world script requests it after load.
  f.listeners.message({ source: f.window, origin: f.location.origin, data: { type: "LT_YT_CAPTIONS_REQUEST_V1", videoId: "fixture1234" } });
  assert.equal(f.messages[2].data.tracks.length, 1);
  f.docListeners["yt-navigate-start"]();
  f.location.search = "?v=another1234";
  f.listeners.message({ source: f.window, origin: f.location.origin, data: { type: "LT_YT_CAPTIONS_REQUEST_V1", videoId: "another1234" } });
  assert.equal(f.messages[3].data.tracks.length, 0);
});
