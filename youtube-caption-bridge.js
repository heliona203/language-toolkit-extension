// MAIN-world passive bridge. Observe ONLY existing YouTube caption and
// transcript requests. Never issue a request or forward URLs/tokens/cookies.
(() => {
  "use strict";
  const parser = globalThis.LTYoutubeCaptionParser;
  if (!parser || globalThis.__ltYoutubeCaptionBridgeInstalled) return;
  globalThis.__ltYoutubeCaptionBridgeInstalled = true;

  const REQUEST = "LT_YT_CAPTIONS_REQUEST_V1";
  const RESPONSE = "LT_YT_CAPTIONS_V1";
  const cache = new Map();
  let cacheVideo = null;

  const videoId = () => location.pathname === "/watch"
    ? new URLSearchParams(location.search).get("v") : null;

  function classify(input) {
    let url;
    try { url = new URL(typeof input === "string" || input instanceof URL ? input : input?.url, location.href); }
    catch { return null; }
    if (url.protocol !== "https:" || !["www.youtube.com", "youtube.com"].includes(url.hostname)) return null;
    const id = videoId();
    if (!id) return null;
    if (url.pathname === "/api/timedtext") {
      const requestId = url.searchParams.get("v") || id;
      if (requestId !== id) return null;
      const sourceLanguage = url.searchParams.get("lang") || "";
      const lang = url.searchParams.get("tlang") || sourceLanguage;
      const key = ["timedtext", url.searchParams.get("lang"), url.searchParams.get("tlang"),
        url.searchParams.get("kind"), url.searchParams.get("name")].join(":").slice(0, 200);
      return { id, kind: "timedtext", language: lang.slice(0, 40), sourceLanguage: sourceLanguage.slice(0, 40), key };
    }
    if (url.pathname === "/youtubei/v1/get_transcript") {
      return { id, kind: "transcript", language: "", key: "transcript" };
    }
    return null;
  }

  function selectedLanguage() {
    try {
      const track = document.getElementById("movie_player")?.getOption?.("captions", "track");
      const language = track?.translationLanguage?.languageCode || track?.languageCode;
      return typeof language === "string" ? language.slice(0, 40) : "";
    } catch { return ""; }
  }

  function publish() {
    const id = videoId();
    if (!id) return;
    if (cacheVideo !== id) { cache.clear(); cacheVideo = id; }
    const tracks = Array.from(cache.values()).reverse();
    // Only the current video's parsed rows, never request URLs or headers.
    window.postMessage({ type: RESPONSE, videoId: id, tracks, selectedLanguage: selectedLanguage() }, location.origin);
  }

  function remember(meta, payload) {
    if (!meta || meta.id !== videoId()) return;
    let rows;
    try { rows = parser.parse(payload, meta.kind); } catch { return; }
    if (!rows.length) return;
    if (cacheVideo !== meta.id) { cache.clear(); cacheVideo = meta.id; }
    cache.delete(meta.key);
    cache.set(meta.key, { kind: meta.kind, language: meta.language, sourceLanguage: meta.sourceLanguage || "", rows });
    // Limit cache to current/recent tracks for this single watch page.
    while (cache.size > 3) cache.delete(cache.keys().next().value);
    publish();
  }

  const originalFetch = window.fetch;
  if (typeof originalFetch === "function") {
    window.fetch = function (...args) {
      const meta = classify(args[0]);
      const promise = Reflect.apply(originalFetch, this, args);
      if (meta) {
        // Read a clone asynchronously; the player's original promise/body is untouched.
        promise.then(response => {
          if (!response.ok) return;
          const size = Number(response.headers?.get("content-length"));
          if (size > parser.MAX_PAYLOAD) return;
          return response.clone().text().then(text => remember(meta, text));
        }).catch(() => {});
      }
      return promise;
    };
  }

  const xhr = window.XMLHttpRequest?.prototype;
  if (xhr) {
    const originalOpen = xhr.open;
    const originalSend = xhr.send;
    const pending = new WeakMap();
    xhr.open = function (...args) {
      const result = Reflect.apply(originalOpen, this, args);
      pending.set(this, classify(args[1]));
      return result;
    };
    xhr.send = function (...args) {
      const meta = pending.get(this);
      if (meta) {
        this.addEventListener("load", () => {
          if (pending.get(this) !== meta || this.status < 200 || this.status >= 300) return;
          try {
            if (this.responseType === "json") remember(meta, this.response);
            else if (this.responseType === "document") remember(meta, new XMLSerializer().serializeToString(this.responseXML));
            else if (this.responseType === "arraybuffer" && this.response.byteLength <= parser.MAX_PAYLOAD) {
              remember(meta, new TextDecoder().decode(this.response));
            } else if (this.responseType === "blob" && this.response.size <= parser.MAX_PAYLOAD) {
              this.response.text().then(text => remember(meta, text)).catch(() => {});
            } else if (!this.responseType || this.responseType === "text") remember(meta, this.responseText);
          } catch { /* do not interfere with native playback */ }
        }, { once: true });
      }
      return Reflect.apply(originalSend, this, args);
    };
  }

  window.addEventListener("message", event => {
    if (event.source !== window || event.origin !== location.origin ||
        event.data?.type !== REQUEST || event.data.videoId !== videoId()) return;
    publish();
  });
  document.addEventListener("yt-navigate-start", () => { cache.clear(); cacheVideo = null; });
})();
