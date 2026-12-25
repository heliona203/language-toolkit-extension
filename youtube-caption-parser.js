// Parse only caption/transcript responses already requested by YouTube.
// The same parser is usable in the page's MAIN world and in Node tests.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.LTYoutubeCaptionParser = api;
})(globalThis, function () {
  "use strict";

  const MAX_ROWS = 20000;
  const MAX_TEXT = 4000;
  const MAX_PAYLOAD = 8 * 1024 * 1024;

  function row(start, end, text) {
    const cleaned = String(text ?? "").replace(/\r\n?/g, "\n").trim();
    if (!Number.isFinite(start) || start < 0 || !cleaned) return null;
    return { start, end: Number.isFinite(end) && end > start ? end : null, text: cleaned.slice(0, MAX_TEXT) };
  }

  function millis(value) {
    return value == null || value === "" ? NaN : Number(value) / 1000;
  }

  function durationEnd(start, duration) {
    return Number.isFinite(duration) && duration > 0 ? start + duration : null;
  }

  function json3(payload) {
    return (Array.isArray(payload?.events) ? payload.events : []).slice(0, MAX_ROWS)
      .flatMap(event => {
        if (!Array.isArray(event.segs)) return [];
        const start = millis(event.tStartMs);
        const text = event.segs.map(seg => typeof seg.utf8 === "string" ? seg.utf8 : "").join("");
        const result = row(start, durationEnd(start, millis(event.dDurationMs)), text);
        return result ? [result] : [];
      });
  }

  function richText(value) {
    if (typeof value === "string") return value;
    if (!value || typeof value !== "object") return "";
    if (typeof value.simpleText === "string") return value.simpleText;
    if (typeof value.content === "string") return value.content;
    if (typeof value.text === "string") return value.text;
    if (Array.isArray(value.runs)) return value.runs.map(run => run.text || "").join("");
    return richText(value.attributedString);
  }

  function transcript(payload) {
    const stack = [payload];
    const rows = [];
    let visited = 0;
    while (stack.length && rows.length < MAX_ROWS && visited++ < 200000) {
      const node = stack.pop();
      if (!node || typeof node !== "object") continue;
      const segment = node.transcriptSegmentRenderer || node.transcriptSegmentViewModel;
      if (segment) {
        const start = millis(segment.startMs ?? segment.startTimeMs);
        const end = millis(segment.endMs ?? segment.endTimeMs);
        const text = richText(segment.snippet ?? segment.text ?? segment.content);
        const result = row(start, end, text);
        if (result) rows.push(result);
        continue;
      }
      const values = Object.values(node);
      for (let i = values.length - 1; i >= 0; i--) {
        if (values[i] && typeof values[i] === "object") stack.push(values[i]);
      }
    }
    return rows;
  }

  function xml(payload) {
    if (typeof DOMParser === "undefined") return [];
    const doc = new DOMParser().parseFromString(payload, "text/xml");
    if (doc.querySelector("parsererror")) return [];
    const rows = [];
    for (const node of doc.querySelectorAll("transcript > text, timedtext body p")) {
      const isLegacy = node.localName === "text";
      const start = isLegacy
        ? Number(node.getAttribute("start") ?? NaN)
        : millis(node.getAttribute("t"));
      const duration = isLegacy
        ? Number(node.getAttribute("dur") ?? NaN)
        : millis(node.getAttribute("d"));
      const result = row(start, durationEnd(start, duration), node.textContent);
      if (result) rows.push(result);
      if (rows.length >= MAX_ROWS) break;
    }
    return rows;
  }

  function vttTime(value) {
    if (!/^(?:\d+:)?\d{2}:\d{2}\.\d{3}$/.test(value)) return NaN;
    return value.split(":").map(Number).reduce((t, part) => t * 60 + part, 0);
  }

  function vtt(payload) {
    const chunks = payload.replace(/\r\n?/g, "\n").split(/\n{2,}/);
    const rows = [];
    for (const chunk of chunks) {
      const lines = chunk.split("\n");
      const timing = lines.findIndex(line => line.includes(" --> "));
      if (timing < 0) continue;
      const match = lines[timing].match(/^\s*(\S+)\s+-->\s+(\S+)/);
      if (!match) continue;
      const text = lines.slice(timing + 1).join("\n").replace(/<[^>]+>/g, "");
      const result = row(vttTime(match[1]), vttTime(match[2]), text);
      if (result) rows.push(result);
      if (rows.length >= MAX_ROWS) break;
    }
    return rows;
  }

  function parse(payload, kind = "timedtext") {
    if (typeof payload === "string") {
      if (payload.length > MAX_PAYLOAD) return [];
      const text = payload.replace(/^\uFEFF/, "").trim().replace(/^\)\]\}'\s*/, "").trim();
      if (!text) return [];
      if (text.startsWith("<")) return kind === "timedtext" ? xml(text) : [];
      if (text.startsWith("WEBVTT")) return kind === "timedtext" ? vtt(text) : [];
      try { payload = JSON.parse(text); } catch { return []; }
    }
    return kind === "transcript" ? transcript(payload) : json3(payload);
  }

  return { parse, MAX_ROWS, MAX_TEXT, MAX_PAYLOAD };
});
