// The music an effect page plays through the effect: Play loop and the effect's loops (three per effect), at the start
// of the control bar. A source is anything with this shape, so another one (a mix of several layers) can take its
// place in player/main.js:
//
//   source.el                  its controls; the player puts them in the bar's source slot
//   source.setChoices(ids)     what this effect offers (loop ids from data-loops), or null on an instrument
//   source.toggle(), stop()    Play loop and Stop (the player calls stop() when it leaves the effects)
//   source.playing
//
// A source plays into sends of the effect bus (player/routing.js: audio.bus.createSend()), one per layer, after
// audio.start() resolved; each send can go through the effect or around it.

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else e.setAttribute(k, v);
  }
  e.append(...children);
  return e;
}

/** Loops are mastered to −1 dBFS; this leaves the effect room to add level. */
const LOOP_GAIN = 0.55;

export class LoopSource {
  /**
   * @param S          the player's strings (play, stop, loop, loops: id → name)
   * @param loopBase   where <id>.m4a are, absolute
   * @param build      cache key for the files
   * @param audio      { start(): Promise, ctx, bus }: the player's audio, started on demand
   * @param onError    called when a loop can't load
   */
  constructor({ S, loopBase, build, audio, onError }) {
    this.S = S;
    this.loopBase = loopBase;
    this.build = build;
    this.audio = audio;
    this.onError = onError;
    this.playing = false;
    this.choices = null;
    this.current = null;
    this.node = null;
    this.send = null;
    this.buffers = new Map();

    this.playButton = el("button", { type: "button", class: "player-loop-play player-play", "aria-pressed": "false", text: S.play });
    this.choiceBox = el("div", { class: "player-loop-choices", role: "group", "aria-label": S.loop });
    this.el = el("div", { class: "player-loops" }, this.playButton, this.choiceBox);
    this.playButton.addEventListener("click", () => this.toggle());
    this.choiceBox.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-loop]");
      if (!b) return;
      this.choose(b.dataset.loop);
      this.play();
    });
  }

  setChoices(ids) {
    this.choices = ids;
    if (!ids) {
      if (this.playing) this.stop();
      return;
    }
    const keep = ids.includes(this.current);
    this.choiceBox.replaceChildren(...ids.map((id) => el("button", { type: "button", class: "player-loop-choice", "data-loop": id, "aria-pressed": "false", text: this.S.loops[id] ?? id })));
    this.choose(keep ? this.current : ids[0]);
    // A running loop goes on if this effect offers it too, else the new effect's first one takes over.
    if (!keep && this.playing) this.play();
  }

  choose(id) {
    this.current = id;
    for (const b of this.choiceBox.children) b.setAttribute("aria-pressed", String(b.dataset.loop === id));
  }

  toggle() {
    return this.playing ? this.stop() : this.play();
  }

  buffer(id) {
    if (!this.buffers.has(id)) {
      const p = fetch(`${this.loopBase}${id}.m4a?v=${this.build}`)
        .then((r) => {
          if (!r.ok) throw new Error(`${id}: HTTP ${r.status}`);
          return r.arrayBuffer();
        })
        .then((b) => this.audio.ctx.decodeAudioData(b));
      p.catch(() => this.buffers.delete(id));
      this.buffers.set(id, p);
    }
    return this.buffers.get(id);
  }

  async play() {
    this.playing = true;
    this.show();
    await this.audio.start();
    const id = this.current;
    try {
      const buffer = await this.buffer(id);
      if (!this.playing || this.current !== id || !this.choices) return;
      this.stopNode();
      this.send ??= this.audio.bus.createSend({ level: LOOP_GAIN });
      const src = this.audio.ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.connect(this.send.input);
      src.start();
      this.node = src;
    } catch (err) {
      console.warn(err);
      this.onError?.(err);
    }
  }

  stop() {
    this.playing = false;
    this.stopNode();
    this.show();
  }

  stopNode() {
    this.node?.stop();
    this.node?.disconnect();
    this.node = null;
  }

  show() {
    this.playButton.setAttribute("aria-pressed", String(this.playing));
    this.playButton.textContent = this.playing ? this.S.stop : this.S.play;
  }
}
