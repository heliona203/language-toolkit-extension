// YouTube-only content script. Works with caption data already exposed by the
// browser/player or YouTube's own transcript UI; no network requests.
(() => {
  "use strict";
  const core = globalThis.LTYoutubeTypingCore;
  let active = null;

  const getVideoId = () => location.pathname === "/watch"
    ? new URLSearchParams(location.search).get("v") : null;
  const getVideo = () => document.querySelector("#movie_player video.html5-main-video") || document.querySelector("#movie_player video");
  const isAd = () => Boolean(document.querySelector("#movie_player.ad-showing, #movie_player.ad-interrupting"));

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
      "ytd-transcript-segment-renderer, transcript-segment-view-model, yt-transcript-segment-view-model, .ytTranscriptSegmentViewModel"
    );
    const rows = Array.from(nodes, node => {
      const stamp = node.querySelector(".segment-timestamp, .ytTranscriptSegmentViewModelTimestamp, [class*='transcript-segment-view-model-wiz__timestamp']");
      const caption = node.querySelector(".segment-text, .ytTranscriptSegmentViewModelText, [class*='transcript-segment-view-model-wiz__text']");
      return { start: core.parseTimestamp(stamp?.textContent), text: caption?.textContent || "" };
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
      this.composing = false;
      this.revealed = false;
      this.wasAd = isAd();
      this.lastAttempt = null;
      this.abort = new AbortController();
      this.buildPanel(anchor);
      const signal = this.abort.signal;
      for (const name of ["timeupdate", "play", "pause", "ratechange", "ended"]) {
        video.addEventListener(name, () => this.tick(), { signal });
      }
      video.addEventListener("seeked", () => {
        if (isAd() || !this.session) return;
        const internal = this.internalSeek != null && Math.abs(video.currentTime - this.internalSeek) < 0.15;
        this.internalSeek = null;
        if (!internal) this.session.reset(video.currentTime);
        this.tick();
      }, { signal });
      document.addEventListener("keydown", event => this.onHotkey(event), { capture: true, signal });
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
      header.append(this.source, button("Close", () => this.close()));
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
      this.loadButton = button("Load / reload captions", () => this.load());
      const label = make("label", "lt-yt-hide");
      this.hide = make("input");
      this.hide.type = "checkbox";
      this.hide.checked = true;
      this.hide.addEventListener("change", () => this.updateCaptionVisibility());
      label.append(this.hide, document.createTextNode(" Hide on-video captions"));
      controls.append(this.retryButton, this.revealButton, this.loadButton, label);
      panel.append(controls);

      this.help = make("p", "lt-yt-help");
      panel.append(this.help);
      if (before) element.before(panel);
      else element.after(panel);
      this.render();
    }

    load() {
      if (isAd()) {
        this.render();
        return;
      }
      const data = nativeCues(this.video) || transcriptCues(this.video);
      if (!data) {
        // Retain a working snapshot if the user closed the transcript and
        // accidentally clicked reload.
        if (!this.session) this.source.textContent = "No captions loaded";
        else this.source.textContent = this.sourceLabel + " (kept previous captions)";
        this.render();
        return;
      }
      this.session = new core.TypingSession(data.cues, this.accentMode);
      this.session.reset(this.video.currentTime);
      this.sourceLabel = data.label;
      this.source.textContent = data.label;
      this.internalSeek = null;
      this.composing = false;
      this.lastAttempt = null;
      this.updateCaptionVisibility();
      this.tick();
      this.input.focus();
    }

    updateCaptionVisibility() {
      document.documentElement.classList.toggle("lt-yt-hide-captions", Boolean(this.session && this.hide.checked));
    }

    loop() {
      if (active !== this) return;
      if (getVideoId() !== this.videoId || getVideo() !== this.video || !this.panel.isConnected) {
        this.close();
        return;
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
      if (effect.pause && !this.video.paused) this.video.pause();
      if (Number.isFinite(effect.seek) && Math.abs(this.video.currentTime - effect.seek) > 0.015) {
        this.internalSeek = effect.seek;
        this.video.currentTime = effect.seek;
      }
      if (effect.play && !this.video.ended && this.video.paused) {
        this.video.play().catch(() => {
          // Browser autoplay restrictions: let the user use the player.
          if (this.panel.isConnected) this.status.textContent = "Press Play to continue.";
        });
      } else if (effect.play && this.video.ended && Number.isFinite(effect.seek) &&
                 effect.seek < this.video.duration) {
        // Replay after the last caption of a video; seeking away from the end
        // may not clear the ended flag until the seek completes.
        this.video.play().catch(() => {});
      }
    }

    render() {
      const session = this.session;
      const cue = session?.cue;
      const ad = isAd();
      if (session && this.lastAttempt !== session.attempt) {
        this.lastAttempt = session.attempt;
        this.input.value = session.typed;
        this.revealed = false;
        this.composing = false;
      }
      this.input.readOnly = !cue || ad || session.result === "complete";
      this.input.classList.toggle("lt-yt-wrong", session?.result === "wrong");
      this.input.classList.toggle("lt-yt-correct", session?.result === "complete");
      this.input.setAttribute("aria-invalid", String(session?.result === "wrong"));
      this.retryButton.disabled = !cue || ad;
      this.revealButton.disabled = !cue || ad;
      this.loadButton.disabled = ad;
      this.answer.hidden = !cue || ad || !this.revealed;
      const answer = this.revealed && cue && !ad ? cue.text : "";
      if (this.answer.textContent !== answer) this.answer.textContent = answer;
      const revealLabel = this.revealed ? "Hide caption" : "Reveal caption";
      if (this.revealButton.textContent !== revealLabel) this.revealButton.textContent = revealLabel;

      let message;
      if (ad) message = "Practice suspended during the ad.";
      else if (!session) message = "No caption data available yet.";
      else if (!cue) message = session.next >= session.cues.length ? "All available captions finished." : "Waiting for the next caption…";
      else {
        const line = "Line " + (session.index + 1) + " / " + session.cues.length + " · ";
        if (session.result === "wrong") message = line + "Mismatch — replay with Alt+R or correct the text.";
        else if (session.hold === "error") message = line + "Paused after mismatch — replay or finish this line.";
        else if (session.hold === "boundary") message = line + "Paused at end of line — finish typing to continue.";
        else if (session.result === "complete") message = line + "Correct — waiting for the next caption.";
        else message = line + (this.video.paused ? "Paused · type or press Play." : "Keep typing at the current playback speed.");
      }
      if (this.status.textContent !== message) this.status.textContent = message;
      const help = !session
        ? "Turn on CC, or open YouTube’s Show transcript panel (expand the video description if needed), select the desired language, then click Load / reload captions."
        : "Punctuation and capitalization are ignored. Accents: " + this.accentMode + ". You can close YouTube’s transcript after loading. Replay clears the current attempt.";
      if (this.help.textContent !== help) this.help.textContent = help;
    }

    close() {
      this.abort.abort();
      cancelAnimationFrame(this.frame);
      this.panel.remove();
      document.documentElement.classList.remove("lt-yt-hide-captions");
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
  document.addEventListener("yt-navigate-start", () => active?.close());
})();
