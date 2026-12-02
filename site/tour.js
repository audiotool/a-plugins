// Guided tour on the live device of a page (the player, player/main.js). No framework, no build step.
//
// A ring over the real interface marks each step's area (the step's `hole`, in percent of the interface as the player
// crops it) and dims the rest; a card beside it explains the step. The device keeps working while the card is open,
// so the visitor turns the lit control as they read. Steps come from <site>/tours/<device>.json (scripts/build.mjs);
// the screenshots in there are only the noscript and search fallback of the page's tour section.
//
//   window.aPluginsTour.start()   starts the tour of the device the player shows; resolves to false if it has none
//   window.aPluginsTour.stop()    closes it
//   any element with data-tour-start starts it on click (a link's href stays the fallback without this script)
//
// A device with its own built-in tour (data-help="own" on the player, the Nitida devices) gets one card that points
// to it instead, so the page never runs two tours. A page opened at #tour starts the tour once the player is there.

(() => {
  const SHEET_BELOW = 720;
  const GAP = 14;
  const PAD = 12;
  const SITE = new URL(".", document.currentScript?.src || document.baseURI);
  const TOURS = new URL("tours/", SITE);

  // Area names that recur across the tours, as the action the step is about. Other titles stay as they are.
  const ACTIONS = {
    presets: "Pick a preset",
    "factory sounds": "Pick a factory sound",
    bypass: "Switch the effect off and on",
    active: "Switch the effect off and on",
    footswitch: "Switch the effect off and on",
    output: "Set the output level",
    volume: "Set the volume",
    filter: "Shape the filter",
    envelope: "Shape the envelope",
    envelopes: "Shape the envelopes",
    "loudness contour": "Shape the envelope",
    lfo: "Add movement with the LFO",
    lfos: "Add movement with the LFOs",
    mix: "Balance the mix",
    mixer: "Balance the mix",
    patterns: "Pick a pattern",
    steps: "Set the steps",
    oscillators: "Choose the oscillators",
    oscillator: "Choose the oscillator",
    pads: "Hit the pads",
    spectrum: "Watch the spectrum",
    "the curve": "Shape the curve",
    speed: "Change the speed",
    meters: "Watch the meters",
    sound: "Shape the sound",
    effects: "Add effects",
    macros: "Turn the macros",
    tone: "Set the tone",
    width: "Set the width",
  };

  const L = {
    start: "Start playing",
    startEffect: "Press Play track below the device, then turn any knob.",
    startInstrument: "Click a key below the device, or type A S D F on your computer keyboard. A MIDI keyboard works too.",
    tryIt: "The lit controls work while this card is open: try them now.",
    back: "← Back",
    next: "Next →",
    done: "Finish",
    close: "Close the tour",
    step: "Step {i} of {n}",
    end: "End of the tour",
    endText: "Keep playing, or open {name} in Audiotool to make a track with it.",
    endTextPlain: "Keep playing, or start the tour again.",
    restart: "Start again",
    open: "Open in Audiotool ↗",
    ownKicker: "Guided tour",
    ownTitle: "Use the tour inside the device",
    ownText: "{name} has its own guided tour. Press the help button (?) on the device to start it.",
    ok: "Got it",
  };

  const cache = new Map();
  const getJson = (url) => {
    if (!cache.has(url)) cache.set(url, fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null));
    return cache.get(url);
  };

  const el = (tag, cls, attrs = {}) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
  };

  /** Fills `node` with paragraphs of `text`, keeping only <strong>, <em> and <br>. */
  function rich(node, text) {
    const paras = String(text).split(/\n+/).map((line) => {
      const p = el("p");
      const stack = [p];
      let at = 0;
      for (const m of line.matchAll(/<(\/?)(strong|em)>|<br\s*\/?>/g)) {
        stack[stack.length - 1].append(line.slice(at, m.index));
        at = m.index + m[0].length;
        if (!m[2]) stack[stack.length - 1].append(el("br"));
        else if (!m[1]) {
          const inner = el(m[2]);
          stack[stack.length - 1].append(inner);
          stack.push(inner);
        } else if (stack.length > 1 && stack[stack.length - 1].localName === m[2]) stack.pop();
      }
      stack[stack.length - 1].append(line.slice(at));
      return p;
    });
    node.replaceChildren(...paras);
  }
  const plain = (text) => String(text).replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();

  /**
   * The steps as the live tour tells them. The overview (the step without a box) describes the device in its first
   * paragraph, which the page's lede already does; its second paragraph says how to start playing, so that becomes the
   * first step. Recurring area names become actions and move to the kicker.
   */
  function liveSteps(tour, isEffect) {
    return tour.steps.map((s, i) => {
      if (i === 0 && !s.hole) {
        const how = String(s.body).split(/\n+/).slice(1).join("\n");
        return { title: L.start, area: null, body: how || (isEffect ? L.startEffect : L.startInstrument), hole: null };
      }
      const action = ACTIONS[plain(s.title).toLowerCase()];
      return { title: action || s.title, area: action ? s.title : null, body: s.body, hole: s.hole };
    });
  }

  const player = () => document.querySelector(".player[data-device]");
  const navOffset = () => {
    const nav = document.querySelector("header.nav");
    return nav && getComputedStyle(nav).position === "sticky" ? nav.offsetHeight : 0;
  };
  const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  let active = null;

  function stop() {
    if (!active) return;
    active.dispose();
    active = null;
  }

  /** The card and ring over the player; `steps` null shows the pointer to a device's own tour. */
  function open(root, { name, steps, href }) {
    const stage = root.querySelector(".player-stage");
    const box = root.querySelector(".player-box");
    if (!stage || !box) return false;

    const ring = el("div", "ltour-ring", { "aria-hidden": "true" });
    ring.hidden = true;
    box.append(ring);

    const card = el("div", "ltour-card", { role: "dialog", "aria-modal": "false", "aria-label": `Guided tour of ${name}` });
    const progress = el("div", "ltour-progress", { "aria-hidden": "true" });
    const bar = el("span");
    progress.append(bar);
    const closeBtn = el("button", "ltour-close", { type: "button", "aria-label": L.close, title: L.close });
    closeBtn.textContent = "×";
    const text = el("div", "ltour-text", { "aria-live": "polite", "aria-atomic": "true" });
    const kicker = el("div", "ltour-kicker");
    const title = el("h3");
    const body = el("div", "ltour-body");
    const hint = el("p", "ltour-hint");
    text.append(kicker, title, body, hint);
    const nav = el("div", "ltour-nav");
    card.append(progress, closeBtn, text, nav);
    stage.append(card);
    root.classList.add("is-touring");

    const total = steps ? steps.length : 0;
    let index = -1;
    let ended = false;

    const button = (cls, label, onClick) => {
      const b = el("button", cls, { type: "button" });
      b.textContent = label;
      b.addEventListener("click", onClick);
      return b;
    };
    const back = button("ltour-back", L.back, () => (ended ? show(total - 1) : show(index - 1)));
    const next = button("ltour-next", L.next, () => (index === total - 1 ? finish() : show(index + 1)));
    const restart = button("ltour-back", L.restart, () => show(0));
    const done = button("ltour-next", L.ok, stop);
    const openLink = href ? el("a", "ltour-open", { href, target: "_blank", rel: "noopener", "data-cta": `tour-${root.dataset.device}` }) : null;
    if (openLink) openLink.textContent = L.open;

    /**
     * Keeps the ring (or the device) in view, clear of the sticky menu, of the player's bar fixed to the bottom of the
     * window (--player-bar-h, player/main.js) and of the card when it sits at the bottom.
     */
    function reveal() {
      const target = ring.hidden ? box : ring;
      const r = target.getBoundingClientRect();
      const top = navOffset() + PAD;
      const barH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--player-bar-h")) || 0;
      const bottom = innerHeight - barH - (card.classList.contains("is-sheet") ? card.offsetHeight + PAD : PAD);
      if (r.top >= top && r.bottom <= bottom) return;
      const room = bottom - top;
      const dy = r.height > room || r.top < top ? r.top - top : r.bottom - bottom;
      window.scrollBy({ top: dy, behavior: reducedMotion() ? "auto" : "smooth" });
    }

    function layout() {
      const W = stage.clientWidth;
      const H = stage.clientHeight;
      const h = !ended && steps ? steps[index]?.hole : null;
      ring.hidden = !h;
      if (h) Object.assign(ring.style, { left: `${h.x}%`, top: `${h.y}%`, width: `${h.w}%`, height: `${h.h}%` });

      const sheet = () => {
        card.classList.add("is-sheet");
        card.style.left = card.style.top = "";
      };
      if (W < SHEET_BELOW) return sheet();
      card.classList.remove("is-sheet");
      const cw = card.offsetWidth;
      const ch = card.offsetHeight;
      if (ch > H - 2 * PAD) return sheet();
      let left = W - cw - PAD;
      let top = PAD;
      if (h) {
        const bx = box.offsetLeft;
        const by = box.offsetTop;
        const x = bx + (h.x / 100) * box.clientWidth;
        const y = by + (h.y / 100) * box.clientHeight;
        const w = (h.w / 100) * box.clientWidth;
        const hh = (h.h / 100) * box.clientHeight;
        const options = [
          { left: x + w + GAP, top: y, room: W - x - w, need: cw + GAP },
          { left: x - GAP - cw, top: y, room: x, need: cw + GAP },
          { left: x, top: y + hh + GAP, room: H - y - hh, need: ch + GAP },
          { left: x, top: y - GAP - ch, room: y, need: ch + GAP },
        ];
        const pick = options.find((o) => o.room >= o.need) || options.slice().sort((a, b) => b.room - b.need - (a.room - a.need))[0];
        left = pick.left;
        top = pick.top;
      }
      card.style.left = `${Math.round(Math.min(Math.max(left, PAD), W - cw - PAD))}px`;
      card.style.top = `${Math.round(Math.min(Math.max(top, PAD), H - ch - PAD))}px`;
    }

    function show(i) {
      ended = false;
      index = Math.min(Math.max(i, 0), total - 1);
      const s = steps[index];
      const count = L.step.replace("{i}", index + 1).replace("{n}", total);
      kicker.textContent = s.area ? `${s.area} · ${count}` : count;
      title.textContent = s.title;
      rich(body, s.body);
      const firstLit = steps.findIndex((x) => x.hole);
      hint.textContent = index === firstLit ? L.tryIt : "";
      hint.hidden = index !== firstLit;
      bar.style.transform = `scaleX(${(index + 1) / total})`;
      back.disabled = index === 0;
      next.textContent = index === total - 1 ? L.done : L.next;
      nav.replaceChildren(back, next);
      layout();
      ring.classList.remove("is-pulsing");
      void ring.offsetWidth;
      ring.classList.add("is-pulsing");
      reveal();
    }

    function finish() {
      ended = true;
      kicker.textContent = L.step.replace("{i}", total).replace("{n}", total);
      title.textContent = L.end;
      rich(body, (href ? L.endText : L.endTextPlain).replace("{name}", name));
      hint.hidden = true;
      bar.style.transform = "scaleX(1)";
      nav.replaceChildren(restart, ...(openLink ? [openLink] : [button("ltour-next", L.ok, stop)]));
      layout();
      (openLink || restart).focus({ preventScroll: true });
    }

    function own() {
      kicker.textContent = L.ownKicker;
      title.textContent = L.ownTitle;
      rich(body, L.ownText.replace("{name}", name));
      hint.hidden = true;
      progress.hidden = true;
      nav.replaceChildren(done);
      layout();
      reveal();
    }

    closeBtn.addEventListener("click", stop);
    const onKey = (e) => {
      if (e.key === "Escape" && !e.defaultPrevented) stop();
    };
    document.addEventListener("keydown", onKey);

    let touch = null;
    card.addEventListener("touchstart", (e) => {
      if (e.touches.length === 1) touch = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    }, { passive: true });
    card.addEventListener("touchend", (e) => {
      if (!touch || !steps) return;
      const dx = e.changedTouches[0].clientX - touch.x;
      const dy = e.changedTouches[0].clientY - touch.y;
      touch = null;
      if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      if (dx < 0 && !ended) index === total - 1 ? finish() : show(index + 1);
      else if (dx > 0) ended ? show(total - 1) : show(index - 1);
    }, { passive: true });

    const ro = new ResizeObserver(() => layout());
    ro.observe(stage);
    ro.observe(box);

    active = {
      root,
      dispose() {
        ro.disconnect();
        document.removeEventListener("keydown", onKey);
        ring.remove();
        card.remove();
        root.classList.remove("is-touring");
      },
    };

    if (steps) show(0);
    else own();
    (steps ? next : done).focus({ preventScroll: true });
    return true;
  }

  /** Starts the tour of the device the player shows now. */
  async function start() {
    const root = player();
    if (!root) return false;
    const device = root.dataset.device;
    stop();
    const name = root.dataset.name || device;
    if (root.dataset.help === "own") return open(root, { name, steps: null, href: null });
    const [tour, links] = await Promise.all([getJson(new URL(`${device}.json`, TOURS).href), getJson(new URL("links.json", TOURS).href)]);
    if (root.dataset.device !== device || !tour?.steps || tour.steps.length < 2) return false;
    stop();
    return open(root, { name: tour.name || name, steps: liveSteps(tour, !!root.dataset.loops), href: (links && links[device]) || null });
  }

  document.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const trigger = e.target instanceof Element ? e.target.closest("[data-tour-start]") : null;
    if (!trigger || !player()) return;
    e.preventDefault();
    start();
  });

  const startFromHash = () => {
    if (location.hash === "#tour") start();
  };

  // Device pages swap their content without a reload (player/navigate.js): a running tour belongs to the old device.
  window.aPluginsTour = {
    start,
    stop,
    scan() {
      stop();
      startFromHash();
    },
  };
  startFromHash();
})();
