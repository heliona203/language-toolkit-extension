const test = require("node:test");
const assert = require("node:assert/strict");
const { compare, parseTimestamp, buildCues, TypingSession } = require("../youtube-typing-core");

const cues = [
  { start: 1, end: 3, text: "Bonjour, mes amis !" },
  { start: 3, end: 5, text: "Ça va ?" },
  { start: 7, end: 9, text: "À bientôt." }
];
const makeSession = () => new TypingSession(cues);

test("clean input may be partial or complete, with flexible or strict accents", () => {
  assert.equal(compare("Bonjour, ", cues[0].text), "prefix");
  assert.equal(compare("bonjour mes amis", cues[0].text), "complete");
  assert.equal(compare("ca va", cues[1].text, "flexible"), "complete");
  assert.equal(compare("ca va", cues[1].text, "strict"), "wrong");
  assert.equal(compare("안녕", "안녕하세요", "strict"), "prefix");
  assert.equal(compare("你好", "你好！", "strict"), "complete");
  assert.equal(compare("cafe\u0301", "café", "strict"), "complete");
  assert.equal(compare("bonjour mec", cues[0].text), "wrong");
});

test("transcript timestamps, duplicate starts, and non-speech boundaries", () => {
  assert.equal(parseTimestamp("1:02:03"), 3723);
  assert.equal(parseTimestamp("02:03"), 123);
  assert.equal(parseTimestamp("0:04.5"), 4.5);
  assert.ok(Number.isNaN(parseTimestamp("0:99")));
  assert.ok(Number.isNaN(parseTimestamp("text")));
  assert.deepEqual(buildCues([
    { start: 0, text: "Hello" }, { start: 0, text: "Hello" },
    { start: 0, text: "there" }, { start: 2, text: "[Applause]" },
    { start: 3, text: "Goodbye" }
  ], 7), [{ start: 0, end: 2, text: "Hello there" }, { start: 3, end: 7, text: "Goodbye" }]);
});

test("native cues keep real end times and prevent overlapping attempts", () => {
  assert.deepEqual(buildCues([
    { start: 0, end: 2, text: "Early" },
    { start: 3, end: 6, text: "Overlap" },
    { start: 5, end: 7, text: "Later" }
  ], 10), [
    { start: 0, end: 2, text: "Early" },
    { start: 3, end: 5, text: "Overlap" },
    { start: 5, end: 7, text: "Later" }
  ]);
});

test("unfinished line pauses at its own boundary, not the next line; completion resumes", () => {
  const s = makeSession();
  assert.deepEqual(s.tick(0.9, true), {});
  assert.equal(s.cue, null);
  s.tick(1, true);
  s.type("bonjour", true);
  assert.deepEqual(s.tick(3.14, true), { pause: true, seek: 3 });
  assert.equal(s.cue, cues[0]);
  assert.equal(s.typed, "bonjour");
  assert.equal(s.hold, "boundary");
  assert.deepEqual(s.tick(3, false), {});
  assert.deepEqual(s.tick(3.06, true), { pause: true, seek: 3 });
  assert.deepEqual(s.type("bonjour mes amis", false), { play: true });
  s.tick(3, true);
  assert.equal(s.cue, cues[1]);
  assert.equal(s.typed, "");
});

test("correct early completion never pauses and waits for next actual start", () => {
  const s = makeSession();
  s.tick(1, true);
  assert.deepEqual(s.type("bonjour mes amis", true), {});
  assert.deepEqual(s.tick(2, true), {});
  assert.deepEqual(s.tick(3, true), {});
  s.type("ça va", true);
  assert.deepEqual(s.tick(5, true), {});
  assert.equal(s.cue, null);
  s.tick(7, true);
  assert.equal(s.cue, cues[2]);
});

test("first mismatch pauses; replay clears input and seeks original line start", () => {
  const s = makeSession();
  s.reset(1.6);
  assert.deepEqual(s.type("bonx", true), { pause: true });
  assert.equal(s.hold, "error");
  assert.deepEqual(s.type("bon", false), {});
  assert.equal(s.hold, "error");
  assert.deepEqual(s.replay(), { seek: 1, play: true });
  assert.equal(s.typed, "");
  assert.equal(s.cue, cues[0]);
  assert.equal(s.hold, null);
});

test("correcting an error resumes only if the trainer interrupted playback", () => {
  let s = makeSession();
  s.reset(2);
  s.type("bad", true);
  assert.deepEqual(s.type("bonjour mes amis", false), { play: true });
  s = makeSession();
  s.reset(2);
  s.type("bad", false);
  assert.deepEqual(s.type("bonjour mes amis", false), { play: false });
});

test("error during an unfinished boundary does not clear the boundary lock", () => {
  const s = makeSession();
  s.reset(2);
  s.tick(3, true);
  s.type("wrong", false);
  assert.equal(s.hold, "boundary");
  s.type("bonjour", false);
  assert.equal(s.hold, "boundary");
  assert.deepEqual(s.type("bonjour mes amis", false), { play: true });
});

test("manual seek resets; gaps, final line, and delayed ticks are safe", () => {
  const s = makeSession();
  s.reset(2);
  s.type("bad", true);
  s.reset(6);
  assert.equal(s.cue, null);
  assert.equal(s.hold, null);
  s.tick(7, true);
  assert.equal(s.cue, cues[2]);
  s.tick(9, false);
  assert.deepEqual(s.type("à bientôt", false), { play: false });
  s.tick(9, false);
  assert.equal(s.cue, null);
  assert.equal(s.next, 3);
  s.reset(1);
  s.type("bonjour mes amis", true);
  assert.deepEqual(s.tick(8, true), { pause: true, seek: 5 });
  assert.equal(s.cue, cues[1]);
});

test("invalid rows cannot create unbounded or zero-length exercises", () => {
  assert.deepEqual(buildCues([{ start: 1, text: "A" }], Infinity), []);
  assert.deepEqual(buildCues([{ start: 4, text: "A" }], 4), []);
  assert.deepEqual(buildCues([{ start: NaN, end: 4, text: "A" }], 9), []);
});

test("manual play skips a boundary hold and selects the next caption", () => {
  const s = makeSession();
  s.reset(1);
  s.tick(3, true);
  s.manualPlay(3);
  assert.equal(s.cue, cues[1]);
  assert.deepEqual(s.tick(3, true), {});
});
test("manual play skips a mismatch until the next caption; replay remains available", () => {
  const s = makeSession();
  s.reset(1);
  s.type("wrong", true);
  s.manualPlay(2);
  assert.equal(s.result, "skipped");
  assert.deepEqual(s.tick(2, true), {});
  assert.deepEqual(s.replay(), { seek: 1, play: true });
  s.type("wrong", true);
  s.manualPlay(2);
  assert.deepEqual(s.tick(3, true), {});
  assert.equal(s.cue, cues[1]);
});
test("manual seek abandons an unfinished caption in either direction", () => {
  const s = makeSession();
  s.reset(1);
  s.type("bon", true);
  s.reset(8);
  assert.equal(s.cue, cues[2]);
  assert.equal(s.typed, "");
  s.reset(2);
  assert.equal(s.cue, cues[0]);
});
test("manual pause cancels trainer auto-resume", () => {
  const s = makeSession();
  s.reset(1);
  s.type("wrong", true);
  s.manualPause();
  assert.deepEqual(s.type("bonjour mes amis", false), { play: false });
});

test("optional replay retains completed input and advances after one replay", () => {
  const s = makeSession();
  s.autoReplay = true;
  s.reset(1);
  s.type("bonjour mes amis", true);
  assert.deepEqual(s.tick(3, true), {seek:1, play:true});
  assert.equal(s.typed, "bonjour mes amis");
  assert.deepEqual(s.tick(2, true), {});
  assert.deepEqual(s.tick(3, true), {});
  assert.equal(s.cue, cues[1]);
});
test("aligned feedback distinguishes accents and does not cascade a typo", () => {
  const {feedback} = require("../youtube-typing-core");
  assert.equal(feedback("cafe", "café").at(-1).kind, "accent");
  const result = feedback("hxllo", "hello");
  assert.equal(result[1].kind, "wrong");
  assert.equal(result[4].kind, "correct");
});
