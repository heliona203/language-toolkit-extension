// Pure caption selection and timing logic, shared with Node regression tests.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.LTYoutubeTypingCore = api;
})(globalThis, function () {
  "use strict";

  function normalize(text, accentMode = "flexible") {
    let value = String(text ?? "").normalize("NFKC").toLowerCase();
    // Captions differ in punctuation and line breaks. Retain letters, marks,
    // numbers and spaces; don't require typists to reproduce editorial punctuation.
    value = value.replace(/[\p{P}\p{S}]/gu, "").replace(/\s+/gu, " ").trim();
    if (accentMode !== "strict") {
      value = value.normalize("NFD").replace(/\p{Diacritic}/gu, "").normalize("NFC");
    }
    return value;
  }

  function compare(typed, expected, accentMode) {
    const actual = normalize(typed, accentMode);
    const target = normalize(expected, accentMode);
    if (actual === target) return "complete";
    return target.startsWith(actual) ? "prefix" : "wrong";
  }

  function parseTimestamp(text) {
    const value = String(text ?? "").trim();
    if (!/^\d+:\d{2}(?::\d{2})?(?:\.\d+)?$/.test(value)) return NaN;
    const parts = value.split(":").map(Number);
    if (parts.slice(1).some(part => part >= 60)) return NaN;
    return parts.reduce((seconds, part) => seconds * 60 + part, 0);
  }

  function captionText(text) {
    return String(text ?? "")
      .replace(/\[[^\]]*\]/gu, " ") // e.g. [Applause]
      .replace(/\s+/gu, " ").trim();
  }

  // Transcript rows offer start times, not durations. A row ends at the
  // next row's start (including non-speech rows); the final row ends at the
  // media duration. Native TextTrack cues retain their actual end times.
  function buildCues(rows, duration) {
    const sorted = rows
      .map(row => ({ start: Number(row.start), end: row.end == null ? NaN : Number(row.end), text: captionText(row.text) }))
      .filter(row => Number.isFinite(row.start) && row.start >= 0 &&
        (!Number.isFinite(duration) || row.start < duration))
      .sort((a, b) => a.start - b.start);
    const groups = [];
    for (const row of sorted) {
      const prior = groups.at(-1);
      if (prior && prior.start === row.start) {
        if (row.text && !prior.texts.includes(row.text)) prior.texts.push(row.text);
        if (Number.isFinite(row.end)) prior.end = Math.max(prior.end || 0, row.end);
      } else {
        groups.push({ start: row.start, end: row.end, texts: row.text ? [row.text] : [] });
      }
    }
    return groups.flatMap((row, i) => {
      const nextStart = groups[i + 1]?.start ?? duration;
      const end = Math.min(
        Number.isFinite(row.end) ? row.end : nextStart,
        Number.isFinite(nextStart) ? nextStart : Infinity,
        Number.isFinite(duration) ? duration : Infinity
      );
      const text = row.texts.join(" ");
      return Number.isFinite(end) && end > row.start && normalize(text, "strict")
        ? [{ start: row.start, end, text }] : [];
    });
  }

  class TypingSession {
    constructor(cues, accentMode = "flexible") {
      this.cues = cues;
      this.accentMode = accentMode;
      this.reset(0);
    }

    reset(time) {
      this.index = -1;
      this.next = this.cues.findIndex(cue => cue.end > time);
      if (this.next < 0) this.next = this.cues.length;
      this.typed = "";
      this.result = "prefix";
      this.hold = null;
      this.resume = false;
      this.attempt = (this.attempt || 0) + 1;
      this.selectAt(time);
    }

    get cue() { return this.cues[this.index] || null; }

    selectAt(time) {
      if (this.next >= this.cues.length || time < this.cues[this.next].start) return;
      this.index = this.next++;
      this.typed = "";
      this.result = "prefix";
      this.hold = null;
      this.resume = false;
      this.attempt++;
    }

    // Calling tick with the actual media time (not wall time) naturally
    // supports all playback rates. Never replace an unfinished current cue.
    tick(time, playing) {
      if (this.hold) {
        if (!playing) return {};
        return this.hold === "boundary" ? { pause: true, seek: this.cue.end } : { pause: true };
      }
      if (!this.cue) this.selectAt(time);
      if (!this.cue) return {};
      if (time < this.cue.end) return {};
      if (this.result !== "complete" && this.result !== "skipped") {
        this.hold = "boundary";
        this.resume = playing;
        return { pause: true, seek: this.cue.end };
      }
      this.index = -1;
      this.typed = "";
      this.result = "prefix";
      this.attempt++;
      this.selectAt(time);
      // Even if a slow tab misses more than one cue, keep the earliest
      // unfinished cue rather than silently skipping ahead.
      return this.cue && time >= this.cue.end ? this.tick(time, playing) : {};
    }

    type(value, playing) {
      if (!this.cue || this.result === "complete" || this.result === "skipped") return {};
      this.typed = value;
      this.result = compare(value, this.cue.text, this.accentMode);
      if (this.result === "wrong") {
        if (!this.hold) {
          this.hold = "error";
          this.resume = playing;
        }
        return { pause: true };
      }
      if (this.result === "complete" && this.hold) {
        const play = this.resume;
        this.hold = null;
        this.resume = false;
        return { play };
      }
      return {};
    }

    manualPlay(time) {
      if (!this.hold) return;
      if (this.hold === "boundary") {
        this.reset(Math.max(time, this.cue.end));
      } else {
        this.result = "skipped";
        this.hold = null;
        this.resume = false;
      }
    }

    manualPause() { this.resume = false; }

    replay() {
      if (!this.cue) return {};
      this.typed = "";
      this.result = "prefix";
      this.hold = null;
      this.resume = false;
      this.attempt++;
      return { seek: this.cue.start, play: true };
    }
  }

  // Calculate a centered stack, leaving room for the measured typing panel.
  // All values are CSS pixels; the caller supplies the actual media aspect.
  function practiceLayout(viewportWidth, viewportHeight, panelHeight, aspect = 16 / 9) {
    const margin = viewportWidth < 500 || viewportHeight < 400 ? 8 : 12;
    const gap = margin;
    const width = Math.max(1, viewportWidth - 2 * margin);
    const height = Math.max(1, viewportHeight - panelHeight - 2 * margin - gap);
    const ratio = Number.isFinite(aspect) && aspect > 0 ? Math.min(3, Math.max(0.35, aspect)) : 16 / 9;
    const videoWidth = Math.min(1280, width, height * ratio);
    const videoHeight = videoWidth / ratio;
    const top = Math.max(margin, (viewportHeight - (videoHeight + gap + panelHeight)) / 2);
    return { videoWidth, videoHeight, videoTop: top, panelTop: top + videoHeight + gap };
  }

  return { normalize, compare, parseTimestamp, buildCues, TypingSession, practiceLayout };
});
