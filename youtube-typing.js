// YouTube-only trainer. Reads native tracks, the passive page caption bridge,
// or the rendered transcript UI; no extension-initiated caption requests.
(() => {
  "use strict";
  const core = globalThis.LTYoutubeTypingCore;
  let active = null;
  let captured = { videoId: null, tracks: [], selectedLanguage: "" };
  const BRIDGE_REQUEST = "LT_YT_CAPTIONS_REQUEST_V1";
  const BRIDGE_RESPONSE = "LT_YT_CAPTIONS_V1";

  const getVideoId = () => location.pathname === "/watch"
    ? new URLSearchParams(location.search).get("v") : null;
  const getVideo = () => document.querySelector("#movie_player video.html5-main-video") || document.querySelector("#movie_player video");
  const isAd = () => Boolean(document.querySelector("#movie_player.ad-showing, #movie_player.ad-interrupting"));

  function requestCaptionSnapshot() {
    const videoId = getVideoId();
    if (videoId) window.postMessage({ type: BRIDGE_REQUEST, videoId }, location.origin);
  }

  window.addEventListener("message", event => {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin ||
        data?.type !== BRIDGE_RESPONSE || data.videoId !== getVideoId() || !Array.isArray(data.tracks)) return;
    // The page world is untrusted. Accept only bounded, plain caption rows.
    const tracks = data.tracks.slice(0, 3).flatMap(track => {
      if (!track || !["timedtext", "transcript"].includes(track.kind) || !Array.isArray(track.rows)) return [];
      const rows = track.rows.slice(0, 20000).flatMap(row => {
        if (!row || typeof row.text !== "string" || !Number.isFinite(row.start) || row.start < 0) return [];
        return [{ start: row.start, end: Number.isFinite(row.end) ? row.end : null, text: row.text.slice(0, 4000) }];
      });
      return rows.length ? [{ kind: track.kind, language: typeof track.language === "string" ? track.language.slice(0, 40) : "", sourceLanguage: typeof track.sourceLanguage === "string" ? track.sourceLanguage.slice(0, 40) : "", rows }] : [];
    });
    captured = { videoId: data.videoId, tracks,
      selectedLanguage: typeof data.selectedLanguage === "string" ? data.selectedLanguage.slice(0, 40) : "" };
    if (active && !active.session && !isAd()) active.tryLoad();
  });

  function capturedCues(video) {
    if (captured.videoId !== getVideoId()) return null;
    const tracks = captured.tracks;
    // Prefer the currently selected language where the player exposes it;
    // otherwise prefer the latest native timedtext response.
    const timed = tracks.filter(track => track.kind === "timedtext");
    const selected = captured.selectedLanguage;
    const sameLanguage = (a, b) => a && b && a.toLowerCase().split("-")[0] === b.toLowerCase().split("-")[0];
    const matching = selected ? timed.filter(track => sameLanguage(track.language, selected) || sameLanguage(track.sourceLanguage, selected)) : timed;
    const candidates = [...matching, ...tracks.filter(track => track.kind === "transcript")];
    // Some versions report the source language rather than the translated
    // language. A single observed native track is still usable, with its
    // actual captured language clearly indicated in the source label.
    if (!candidates.length && timed.length === 1) candidates.push(timed[0]);
    for (const track of candidates) {
      const cues = core.buildCues(track.rows, video.duration);
      if (!cues.length) continue;
      const exact = track.rows.every(row => row.end != null);
      const label = track.kind === "timedtext" ? "YouTube timed captions" : "YouTube transcript response";
      return { cues, label: label + (track.language ? " · " + track.language : "") +
        (exact ? "" : " · approximate boundaries") };
    }
    return null;
  }

  function nativeCues(video) {
    for (const track of Array.from(video.textTracks || [])) {
      if (track.mode !== "showing" || !["captions", "subtitles"].includes(track.kind)) continue;
      const rows = Array.from(track.cues || [], cue => ({
        start: cue.startTime,
        end: cue.endTime,
        text: typeof cue.getCueAsHTML === "function" ? cue.getCueAsHTML().textContent : cue.text
      }));
      const cues = core.buildCues(rows, video.duration);
      if (cues.length) return { cues, label: "Native timed captions" + (track.language ? " · " + track.language : "") };
    }
    return null;
  }

  function transcriptCues(video) {
    // Support legacy Polymer and newer view-model layouts. Reading rendered
    // rows avoids depending on undocumented timedtext/network endpoints.
    const nodes = document.querySelectorAll(
      "ytd-transcript-segment-renderer, transcript-segment-view-model, yt-transcript-segment-view-model, .ytTranscriptSegmentViewModel, .transcript-segment-view-model-wiz"
    );
    const rows = Array.from(nodes, node => {
      const stamp = node.querySelector(".segment-timestamp, .ytTranscriptSegmentViewModelTimestamp, [class*='timestamp'], [class*='Timestamp']");
      const caption = node.querySelector(".segment-text, .ytTranscriptSegmentViewModelText, [class*='transcript-segment-view-model-wiz__text'], [class*='SegmentText']");
      const time = stamp?.textContent?.match(/\d+:\d{2}(?::\d{2})?(?:\.\d+)?/)?.[0];
      // Some view-model revisions have no dedicated text class.
      let text = caption?.textContent || "";
      if (!text && stamp) {
        const copy = node.cloneNode(true);
        copy.querySelector(".segment-timestamp, .ytTranscriptSegmentViewModelTimestamp, [class*='timestamp'], [class*='Timestamp']")?.remove();
        text = copy.textContent || "";
      }
      return { start: core.parseTimestamp(time), text };
    });
    // Do not infer the final cue's end if the media has no finite duration.
    if (!Number.isFinite(video.duration)) return null;
    const cues = core.buildCues(rows.filter(row => row.text), video.duration);
    return cues.length ? { cues, label: "YouTube transcript · approximate boundaries" } : null;
  }

  function findAnchor() {
    const below = document.querySelector("#primary-inner #below, ytd-watch-flexy #below");
    if (below?.parentNode) return { element: below, before: true };
    const player = document.querySelector("#primary-inner #player");
    return player?.parentNode ? { element: player, before: false } : null;
  }

  function make(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = text;
    return el;
  }

  function button(text, action) {
    const el = make("button", "", text);
    el.type = "button";
    el.addEventListener("click", action);
    return el;
  }

  class Trainer {
    constructor(video, videoId, accentMode, anchor) {
      this.video = video;
      this.videoId = videoId;
      this.accentMode = accentMode;
      this.session = null;
      this.internalSeek = null;
      this.internalPause = false;
      this.internalPlay = false;
      this.composing = false;
      this.revealed = false;
      this.wasAd = isAd();
      this.lastAttempt = null;
      this.compact = true;
      this.player = video.closest("#movie_player");
      this.frozenCaption = make("div", "lt-yt-frozen-caption");
      this.frozenCaption.hidden = true;
      this.player?.append(this.frozenCaption);
      this.nextCaptionPoll = 0;
      this.captionWaitUntil = 0;
      this.returnToCompactOnLoad = false;
      this.ccTimer = null;
      this.abort = new AbortController();
      this.buildPanel(anchor);
      const signal = this.abort.signal;
      for (const name of ["timeupdate", "ratechange", "ended"]) {
        video.addEventListener(name, () => this.tick(), { signal });
      }
      video.addEventListener("play", () => {
        const internal = this.internalPlay;
        this.internalPlay = false;
        if (!internal && !isAd()) this.session?.manualPlay(video.currentTime);
        this.tick();
      }, { signal });
      video.addEventListener("pause", () => {
        const internal = this.internalPause;
        this.internalPause = false;
        if (!internal && !isAd()) this.session?.manualPause();
        this.tick();
      }, { signal });
      video.addEventListener("seeked", () => {
        if (isAd() || !this.session) return;
        const internal = this.internalSeek != null && Math.abs(video.currentTime - this.internalSeek) < 0.15;
        this.internalSeek = null;
        if (!internal) this.session.reset(video.currentTime);
        this.tick();
      }, { signal });
      document.addEventListener("keydown", event => this.onHotkey(event), { capture: true, signal });
      window.addEventListener("resize", () => this.updateLayout(), { signal });
      video.addEventListener("loadedmetadata", () => this.updateLayout(), { signal });
      video.addEventListener("resize", () => this.updateLayout(), { signal });
      document.addEventListener("fullscreenchange", () => this.updateLayout(), { signal });
      this.panelObserver = typeof ResizeObserver === "function" ? new ResizeObserver(() => this.updateLayout()) : null;
      this.panelObserver?.observe(this.panel);
      this.updateLayout();
      this.load();
      this.frame = requestAnimationFrame(() => this.loop());
    }

    buildPanel({ element, before }) {
      const panel = this.panel = make("section");
      panel.id = "lt-youtube-typing";
      panel.setAttribute("aria-label", "Caption typing practice");

      const header = make("div", "lt-yt-header");
      header.append(make("h2", "", "Caption typing"));
      this.source = make("span", "lt-yt-source", "No captions loaded");
      this.layoutButton = button("Show full page", () => {
        this.returnToCompactOnLoad = false;
        this.compact = !this.compact;
        this.updateLayout();
      });
      const optionsButton = button("Options", () => { this.options.hidden = !this.options.hidden; this.updateLayout(); });
      header.append(optionsButton, button("Close", () => this.close()));
      panel.append(header);

      this.status = make("div", "lt-yt-status");
      this.status.setAttribute("role", "status");
      this.status.setAttribute("aria-live", "polite");
      panel.append(this.status);

      this.input = make("textarea", "lt-yt-input");
      this.input.rows = 2;
      this.input.placeholder = "Type what you hear…";
      this.input.setAttribute("aria-label", "Type the current caption");
      this.input.autocomplete = "off";
      this.input.setAttribute("autocapitalize", "off");
      this.input.spellcheck = false;
      this.input.addEventListener("input", event => {
        if (!this.composing && !event.isComposing) this.checkInput();
      });
      this.input.addEventListener("compositionstart", () => { this.composing = true; });
      this.input.addEventListener("compositionend", () => {
        this.composing = false;
        this.checkInput();
      });
      // Don't let ordinary typing trigger the site's playback shortcuts.
      for (const name of ["keydown", "keyup", "keypress"]) {
        this.input.addEventListener(name, event => event.stopPropagation());
      }
      panel.append(this.input);
      this.feedback = make("div", "lt-yt-feedback");
      this.feedback.setAttribute("aria-hidden", "true");
      panel.append(this.feedback);

      this.answer = make("div", "lt-yt-answer");
      this.answer.hidden = true;
      panel.append(this.answer);

      const controls = make("div", "lt-yt-controls");
      this.retryButton = button("Replay line (Alt+R)", () => this.retry());
      this.revealButton = button("Reveal caption", () => {
        this.revealed = !this.revealed;
        this.render();
        this.input.focus();
      });
      this.loadButton = button("Load / reload captions", () => this.load(true));
      this.openTranscriptButton = button("Show transcript", () => this.openTranscript());
      const label = make("label", "lt-yt-hide");
      this.hide = make("input");
      this.hide.type = "checkbox";
      this.hide.checked = false;
      this.hide.addEventListener("change", () => { this.updateCaptionVisibility(); this.savePreferences(); });
      label.append(this.hide, document.createTextNode(" Hide on-video captions"));
      controls.append(this.retryButton);
      panel.append(controls);
      this.options = make("div", "lt-yt-options");
      this.options.hidden = true;
      const replayLabel = make("label", "lt-yt-hide");
      this.autoReplay = make("input");
      this.autoReplay.type = "checkbox";
      this.autoReplay.addEventListener("change", () => { if (this.session) this.session.autoReplay = this.autoReplay.checked; this.savePreferences(); });
      replayLabel.append(this.autoReplay, document.createTextNode(" Replay completed captions once"));
      this.options.append(label, replayLabel, this.layoutButton, this.revealButton, this.loadButton, this.openTranscriptButton, this.source);
      panel.append(this.options);
      chrome.storage.local.get("youtubeTypingPreferences", data => {
        if (!this.panel.isConnected) return;
        const prefs = data.youtubeTypingPreferences || {};
        this.hide.checked = prefs.hide === true;
        this.autoReplay.checked = prefs.autoReplay === true;
        if (this.session) this.session.autoReplay = this.autoReplay.checked;
        this.render();
      });

      this.help = make("p", "lt-yt-help");
      this.options.append(this.help);
      if (before) element.before(panel);
      else element.after(panel);
      this.render();
    }

    savePreferences() {
      chrome.storage.local.set({youtubeTypingPreferences: {hide: this.hide.checked, autoReplay: this.autoReplay.checked}});
    }

    updateLayout() {
      const focused = this.compact && !document.fullscreenElement && this.panel.isConnected;
      const root = document.documentElement;
      root.classList.toggle("lt-yt-practice", focused);
      this.player?.classList.toggle("lt-yt-practice-player", focused);
      this.layoutButton.textContent = this.compact ? "Show full page" : "Compact view";
      if (!focused) {
        for (const key of ["video-width", "video-height", "video-top", "panel-top"]) {
          root.style.removeProperty("--lt-yt-" + key);
        }
        return;
      }
      const ratio = this.video.videoWidth && this.video.videoHeight ? this.video.videoWidth / this.video.videoHeight : 16 / 9;
      const layout = core.practiceLayout(window.innerWidth, window.innerHeight, this.panel.getBoundingClientRect().height, ratio);
      const values = { "video-width": layout.videoWidth, "video-height": layout.videoHeight,
        "video-top": layout.videoTop, "panel-top": layout.panelTop };
      for (const [key, value] of Object.entries(values)) {
        root.style.setProperty("--lt-yt-" + key, value.toFixed(2) + "px");
      }
    }

    load(refresh = false) {
      if (isAd()) { this.render(); return; }
      this.captionWaitUntil = Date.now() + 6000;
      requestCaptionSnapshot();
      if (this.tryLoad()) return;
      this.ensureNativeCaptions(refresh);
      this.render();
    }

    tryLoad() {
      if (isAd() || getVideoId() !== this.videoId) return false;
      const data = nativeCues(this.video) || capturedCues(this.video) || transcriptCues(this.video);
      if (!data) return false;
      this.session = new core.TypingSession(data.cues, this.accentMode);
      this.session.autoReplay = this.autoReplay.checked;
      this.session.reset(this.video.currentTime);
      this.sourceLabel = data.label;
      this.source.textContent = data.label;
      this.internalSeek = null;
      this.composing = false;
      this.lastAttempt = null;
      this.captionWaitUntil = 0;
      if (this.returnToCompactOnLoad) {
        this.returnToCompactOnLoad = false;
        this.compact = true;
        this.updateLayout();
      }
      this.updateCaptionVisibility();
      this.tick();
      this.input.focus();
      return true;
    }

    ensureNativeCaptions(refresh) {
      const cc = this.player?.querySelector(".ytp-subtitles-button");
      if (!cc || cc.disabled || cc.getAttribute("aria-disabled") === "true") return;
      if (cc.getAttribute("aria-pressed") === "false") { cc.click(); return; }
      // When already on but no capture was available, an explicit Reload
      // asks the native player to reload its existing selected caption track.
      if (refresh && cc.getAttribute("aria-pressed") === "true") {
        cc.click();
        clearTimeout(this.ccTimer);
        this.ccTimer = setTimeout(() => {
          this.ccTimer = null;
          if (this.panel.isConnected && getVideoId() === this.videoId && cc.getAttribute("aria-pressed") === "false") cc.click();
        }, 180);
      }
    }

    openTranscript() {
      this.returnToCompactOnLoad = this.compact;
      this.compact = false;
      this.updateLayout();
      // Prefer YouTube's own accessible transcript button; if the description
      // is collapsed, expand it first. No hidden API or network request.
      const find = () => Array.from(document.querySelectorAll("ytd-video-description-transcript-section-renderer button, button[aria-label='Show transcript']"))
        .find(btn => !btn.disabled && btn.getClientRects().length);
      const clickTranscript = () => {
        const btn = find();
        if (!btn) return false;
        btn.click();
        return true;
      };
      if (!clickTranscript()) {
        document.querySelector("#description-inline-expander #expand, ytd-text-inline-expander #expand")?.click();
        setTimeout(() => { if (this.panel.isConnected) clickTranscript(); }, 350);
      }
      this.captionWaitUntil = Date.now() + 6000;
      requestCaptionSnapshot();
      this.render();
    }

    updateCaptionVisibility() {
      const root = document.documentElement;
      const hidden = Boolean(this.session && this.hide.checked);
      const freeze = Boolean(this.frozenCaption.isConnected && !hidden && !isAd() &&
        this.video.paused && (!this.video.seeking || this.internalSeek != null) &&
        this.session?.hold && this.session.cue && this.session.result !== "complete");
      root.classList.toggle("lt-yt-hide-captions", hidden);
      root.classList.toggle("lt-yt-freeze-caption", freeze);
      this.frozenCaption.hidden = !freeze;
      const text = freeze ? this.session.cue.text : "";
      if (this.frozenCaption.textContent !== text) this.frozenCaption.textContent = text;
    }

    loop() {
      if (active !== this) return;
      if (getVideoId() !== this.videoId || getVideo() !== this.video || !this.panel.isConnected) {
        this.close();
        return;
      }
      if (!this.session && !isAd() && Date.now() >= this.nextCaptionPoll) {
        this.nextCaptionPoll = Date.now() + 500;
        this.tryLoad();
      }
      this.tick();
      this.frame = requestAnimationFrame(() => this.loop());
    }

    tick() {
      if (active && active !== this) return;
      if (getVideoId() !== this.videoId || !this.panel.isConnected) return;
      const ad = isAd();
      if (ad) {
        this.wasAd = true;
        this.render();
        return;
      }
      if (this.wasAd) {
        this.wasAd = false;
        this.internalSeek = null;
        this.session?.reset(this.video.currentTime);
      }
      if (this.session && !this.video.seeking) {
        this.apply(this.session.tick(this.video.currentTime, !this.video.paused));
      }
      this.render();
    }

    checkInput() {
      if (!this.session || !this.session.cue || isAd() || (this.video.seeking && this.internalSeek == null)) return;
      this.apply(this.session.type(this.input.value, !this.video.paused));
      this.tick();
    }

    onHotkey(event) {
      if (event.isComposing || this.composing || event.repeat || event.code !== "KeyR" ||
          !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !this.session?.cue || isAd()) return;
      const target = event.target;
      if (target !== this.input && (target?.isContentEditable || target?.matches?.("input, textarea, select"))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      this.retry();
    }

    retry() {
      if (!this.session?.cue || isAd()) return;
      this.composing = false;
      this.apply(this.session.replay());
      this.render();
      this.input.focus();
    }

    apply(effect) {
      if (isAd()) return;
      if (effect.pause && !this.video.paused) {
        this.internalPause = true;
        this.video.pause();
      }
      if (Number.isFinite(effect.seek) && Math.abs(this.video.currentTime - effect.seek) > 0.015) {
        this.internalSeek = effect.seek;
        this.video.currentTime = effect.seek;
      }
      if (effect.play && !this.video.ended && this.video.paused) {
        this.internalPlay = true;
        this.video.play().catch(() => {
          this.internalPlay = false;
          // Browser autoplay restrictions: let the user use the player.
          if (this.panel.isConnected) this.status.textContent = "Press Play to continue.";
        });
      } else if (effect.play && this.video.ended && Number.isFinite(effect.seek) &&
                 effect.seek < this.video.duration) {
        // Replay after the last caption of a video; seeking away from the end
        // may not clear the ended flag until the seek completes.
        this.internalPlay = true;
        this.video.play().catch(() => { this.internalPlay = false; });
      }
    }

    render() {
      this.updateCaptionVisibility();
      const session = this.session;
      const cue = session?.cue;
      const ad = isAd();
      if (session && this.lastAttempt !== session.attempt) {
        this.lastAttempt = session.attempt;
        this.input.value = session.typed;
        this.revealed = false;
        this.composing = false;
      }
      const feedbackKey = JSON.stringify([cue?.text, this.input.value, ad]);
      if (this.feedbackKey !== feedbackKey) {
        this.feedbackKey = feedbackKey;
        this.feedback.replaceChildren();
        if (cue && !ad) for (const part of core.feedback(this.input.value, cue.text)) {
          const span = make("span", "lt-yt-char-" + part.kind, part.text);
          if (part.missing) span.classList.add("lt-yt-char-missing");
          this.feedback.append(span);
        }
      }
      this.feedback.hidden = !cue || ad || !this.input.value;
      this.input.readOnly = !cue || ad || ["complete", "skipped"].includes(session.result);
      this.input.classList.toggle("lt-yt-wrong", session?.result === "wrong");
      this.input.classList.toggle("lt-yt-correct", session?.result === "complete");
      this.input.setAttribute("aria-invalid", String(session?.result === "wrong"));
      this.retryButton.disabled = !cue || ad;
      this.revealButton.disabled = !cue || ad;
      this.loadButton.disabled = ad;
      this.openTranscriptButton.hidden = Boolean(session);
      this.openTranscriptButton.disabled = ad;
      this.answer.hidden = !cue || ad || !this.revealed;
      const answer = this.revealed && cue && !ad ? cue.text : "";
      if (this.answer.textContent !== answer) this.answer.textContent = answer;
      const revealLabel = this.revealed ? "Hide caption" : "Reveal caption";
      if (this.revealButton.textContent !== revealLabel) this.revealButton.textContent = revealLabel;

      let message;
      if (ad) message = "Practice suspended during the ad.";
      else if (!session) message = Date.now() < this.captionWaitUntil
        ? "Waiting for YouTube’s caption data…"
        : "No captions received. Reload captions or open the transcript.";
      else if (!cue) message = session.next >= session.cues.length ? "All available captions finished." : "Waiting for the next caption…";
      else {
        const line = "Line " + (session.index + 1) + " / " + session.cues.length + " · ";
        if (session.result === "wrong") message = line + "Mismatch — replay with Alt+R, correct the text, or press Play to skip.";
        else if (session.hold === "error") message = line + "Paused after mismatch — replay or finish this line.";
        else if (session.hold === "boundary") message = line + "Paused at end of line — finish typing or press Play to skip.";
        else if (session.result === "skipped") message = line + "Skipped — waiting for the next caption.";
        else if (session.result === "complete") message = line + (session.replaying ? "Correct · replaying" : "Correct");
        else message = line + (this.video.paused ? "Paused · type or press Play." : "Keep typing at the current playback speed.");
      }
      if (this.status.textContent !== message) this.status.textContent = message;
      this.loadButton.hidden = false;
      if (!session && Date.now() >= this.captionWaitUntil) this.options.hidden = false;
      const help = !session
        ? "Choose the caption language with YouTube’s CC controls. If loading fails, use Show transcript (or switch to the full page and open it manually). Caption data is detected automatically."
        : "Punctuation and capitalization are ignored. Accents: " + this.accentMode + ". You can close YouTube’s transcript after loading. Replay clears the current attempt.";
      if (this.help.textContent !== help) this.help.textContent = help;
    }

    close() {
      this.abort.abort();
      cancelAnimationFrame(this.frame);
      if (this.ccTimer != null) {
        clearTimeout(this.ccTimer);
        const cc = this.player?.querySelector(".ytp-subtitles-button");
        if (this.panel.isConnected && getVideoId() === this.videoId && cc?.getAttribute("aria-pressed") === "false") cc.click();
      }
      this.panelObserver?.disconnect();
      this.compact = false;
      this.updateLayout();
      this.panel.remove();
      this.frozenCaption.remove();
      document.documentElement.classList.remove("lt-yt-hide-captions", "lt-yt-freeze-caption");
      if (active === this) active = null;
      // Never change playback simply because the practice panel was closed.
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message.type !== "START_YOUTUBE_TYPING") return;
    if (active && active.videoId === getVideoId() && active.panel.isConnected && active.video === getVideo()) {
      active.input.focus();
      reply({ ok: true });
      return;
    }
    active?.close();
    const videoId = getVideoId();
    const video = getVideo();
    const anchor = findAnchor();
    if (!videoId || !video || !anchor) {
      reply({ ok: false, error: "Open a regular YouTube video and wait for the player to load." });
      return;
    }
    if (document.querySelector(".cloze-wrapper, .cloze-selectable-word")) {
      reply({ ok: false, error: "Restore the cloze page before starting caption typing." });
      return;
    }
    active = new Trainer(video, videoId, message.accentMode === "strict" ? "strict" : "flexible", anchor);
    reply({ ok: true });
  });

  // YouTube changes videos without a full page reload. Tear down before
  // the new video's transcript/player can be confused with the old one.
  document.addEventListener("yt-navigate-start", () => {
    active?.close();
    captured = { videoId: null, tracks: [], selectedLanguage: "" };
  });
  requestCaptionSnapshot();
})();
