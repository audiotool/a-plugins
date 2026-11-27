// Guided tour viewer of the device pages (taken over from the Nitida site). No framework, no build step.
//
//   <div class="tourv" data-tour-device="cascade" data-tour-base="../tours/"></div>
//
// Reads <base><device>.json (steps, screenshots and the highlighted box, written by scripts/build.mjs) and
// <base>links.json (the "Open in Audiotool" link per device; no link, no button). A step's body may use <strong>,
// <em> and <br> and starts a new paragraph at a line break; any other markup shows as text. If the tour fails to
// load, its <section> is hidden.

(() => {
  const NAMES = { wt: "Nitida WT", keys: "Nitida Keys", organ: "Nitida Organ", fx: "Nitida FX", chords: "Nitida Chords" };
  const STACK_BELOW = 720;
  const GAP = 14;
  const PAD = 12;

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

  const viewers = [];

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

  function openLink(href, device, label, external = true) {
    const a = el("a", "btn tourv-open", external ? { href, target: "_blank", rel: "noopener", "data-cta": `tour-${device}` } : { href, "data-cta": `tour-${device}` });
    a.textContent = label;
    return a;
  }

  function build(root, device, tour, base, href) {
    const name = tour.name || NAMES[device] || device;
    const L = {
      back: "← Back",
      next: "Next →",
      done: "Finish",
      end: "End of the tour",
      endText: href ? `Open ${name} in Audiotool to try it, or start the tour again.` : "Start the tour again to see it once more.",
      restart: "Start again",
      open: "Open in Audiotool ↗",
      step: "Step {i} of {n}",
      steps: "Tour steps",
      ...(tour.labels || {}),
    };
    if (!href && !tour.open && L.endTextPlain) L.endText = L.endTextPlain;
    L.endText = L.endText.replace("{name}", name);
    const external = !tour.open;
    if (tour.open) href = tour.open.href;
    const stepText = (i) => L.step.replace("{i}", i).replace("{n}", total);
    const steps = tour.steps;
    const total = steps.length;
    const imageUrl = (i) => new URL(steps[i].image, base).href;
    let index = -1;
    let ended = false;

    root.setAttribute("role", "region");
    root.setAttribute("aria-roledescription", "guided tour");
    root.setAttribute("aria-label", `Guided tour of ${name}`);

    const frame = el("div", "tourv-frame");
    const stage = el("div", "tourv-stage");
    if (tour.size) stage.style.aspectRatio = `${tour.size.width} / ${tour.size.height}`;
    const img = el("img", "tourv-img", { alt: "", decoding: "async" });
    if (tour.size) {
      img.width = tour.size.width;
      img.height = tour.size.height;
    }
    const ring = el("div", "tourv-ring", { "aria-hidden": "true" });

    const card = el("div", "tourv-card");
    const progress = el("div", "tourv-progress", { "aria-hidden": "true" });
    const bar = el("span");
    progress.append(bar);
    const kicker = el("div", "tourv-kicker");
    const text = el("div", "tourv-text", { "aria-live": "polite", "aria-atomic": "true" });
    const title = el("h3");
    const body = el("div", "tourv-body");
    text.append(kicker, title, body);
    const navRow = el("div", "tourv-nav");
    const back = el("button", "tourv-back", { type: "button" });
    back.textContent = L.back;
    const next = el("button", "tourv-next", { type: "button" });
    navRow.append(back, next);
    card.append(progress, text, navRow);
    if (href) card.append(openLink(href, device, L.open, external));

    const end = el("div", "tourv-end");
    end.hidden = true;
    const endBox = el("div", "tourv-end-box", { role: "group", "aria-label": L.end });
    const endHead = el("h3");
    endHead.textContent = L.end;
    const endText = el("p");
    endText.textContent = L.endText;
    const endActions = el("div", "tourv-end-actions");
    const restart = el("button", "btn ghost tourv-restart", { type: "button" });
    restart.textContent = L.restart;
    if (href) endActions.append(openLink(href, device, L.open, external));
    endActions.append(restart);
    endBox.append(endHead, endText, endActions);
    end.append(endBox);

    stage.append(ring);
    frame.append(stage, card, end);

    const dots = el("div", "tourv-dots", { role: "group", "aria-label": L.steps });
    const dotButtons = steps.map((s, i) => {
      const b = el("button", "tourv-dot", { type: "button", "aria-label": `${stepText(i + 1)}: ${plain(s.title)}` });
      b.addEventListener("click", () => show(i));
      dots.append(b);
      return b;
    });

    root.replaceChildren(frame, dots);

    const loading = new Map();
    const load = (i) => {
      if (i < 0 || i >= total) return Promise.resolve(null);
      if (!loading.has(i)) {
        loading.set(
          i,
          new Promise((resolve) => {
            const pre = new Image();
            pre.decoding = "async";
            pre.onload = () => resolve(pre);
            pre.onerror = () => resolve(null);
            pre.src = imageUrl(i);
          }),
        );
      }
      return loading.get(i);
    };

    function layout() {
      const W = stage.clientWidth;
      const H = stage.clientHeight;
      if (ended) {
        root.classList.toggle("is-stacked", W < STACK_BELOW);
        return;
      }
      const s = steps[index];
      const h = s.hole;
      if (h) Object.assign(ring.style, { left: `${h.x}%`, top: `${h.y}%`, width: `${h.w}%`, height: `${h.h}%` });
      ring.hidden = !h;

      const stack = () => {
        root.classList.add("is-stacked");
        card.style.left = card.style.top = "";
      };
      if (W < STACK_BELOW) return stack();
      root.classList.remove("is-stacked");
      const cw = card.offsetWidth;
      const ch = card.offsetHeight;
      if (ch > H - 2 * PAD) return stack();
      let left = (W - cw) / 2;
      let top = (H - ch) / 2;
      if (h) {
        const x = (h.x / 100) * W;
        const y = (h.y / 100) * H;
        const w = (h.w / 100) * W;
        const hh = (h.h / 100) * H;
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

    function setImage(i) {
      load(i).then((pic) => {
        if (i !== index || !pic) return;
        img.src = pic.src;
        img.alt = `${name} with “${steps[i].title}” highlighted`;
        if (!img.isConnected) stage.prepend(img);
        load(i + 1);
        load(i - 1);
      });
    }

    function show(i) {
      i = Math.min(Math.max(i, 0), total - 1);
      ended = false;
      end.hidden = true;
      card.hidden = false;
      root.classList.remove("is-ended");
      index = i;
      const s = steps[i];
      kicker.textContent = `${s.viewLabel ? `${s.viewLabel} · ` : ""}${stepText(i + 1)}`;
      title.textContent = s.title;
      rich(body, s.body);
      bar.style.transform = `scaleX(${(i + 1) / total})`;
      back.disabled = i === 0;
      next.textContent = i === total - 1 ? L.done : L.next;
      dotButtons.forEach((b, k) => {
        if (k === i) b.setAttribute("aria-current", "step");
        else b.removeAttribute("aria-current");
      });
      setImage(i);
      layout();
      ring.classList.remove("is-pulsing");
      void ring.offsetWidth;
      ring.classList.add("is-pulsing");
    }

    function finish() {
      ended = true;
      card.hidden = true;
      ring.hidden = true;
      end.hidden = false;
      root.classList.add("is-ended");
      layout();
      dotButtons.forEach((b) => b.removeAttribute("aria-current"));
      (endBox.querySelector(".tourv-open") || restart).focus({ preventScroll: true });
    }

    const forward = () => (ended ? null : index === total - 1 ? finish() : show(index + 1));
    const backward = () => (ended ? show(total - 1) : show(index - 1));

    back.addEventListener("click", backward);
    next.addEventListener("click", forward);
    restart.addEventListener("click", () => {
      show(0);
      next.focus({ preventScroll: true });
    });

    let touch = null;
    frame.addEventListener("touchstart", (e) => {
      if (e.touches.length === 1) touch = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    }, { passive: true });
    frame.addEventListener("touchend", (e) => {
      if (!touch) return;
      const dx = e.changedTouches[0].clientX - touch.x;
      const dy = e.changedTouches[0].clientY - touch.y;
      touch = null;
      if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      if (dx < 0) forward();
      else backward();
    }, { passive: true });

    new ResizeObserver(layout).observe(stage);

    viewers.push({ root, forward, backward });
    show(0);
  }

  async function start(root) {
    const device = root.dataset.tourDevice;
    const base = new URL(root.dataset.tourBase || "tours/", document.baseURI);
    const section = root.closest("section");
    const links = await getJson(new URL("links.json", base).href);
    const href = (links && links[device]) || null;
    const lang = (document.documentElement.lang || "en").toLowerCase();
    const go = async () => {
      const own = lang !== "en" && !device.includes("-") ? await getJson(new URL(`${device}-${lang}.json`, base).href) : null;
      const tour = own || (await getJson(new URL(`${device}.json`, base).href));
      if (tour && tour.steps && tour.steps.length) build(root, device, tour, base, href);
      else if (section) section.hidden = true;
    };
    if (!("IntersectionObserver" in window)) return go();
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      go();
    }, { rootMargin: "600px 0px" });
    io.observe(root);
  }

  document.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const active = document.activeElement;
    const v =
      viewers.find((x) => x.root.contains(active)) ||
      (active === document.body || active === null
        ? viewers.find((x) => {
            const r = x.root.getBoundingClientRect();
            const visible = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
            return visible > Math.min(r.height, innerHeight) / 2;
          })
        : null);
    if (!v) return;
    e.preventDefault();
    if (e.key === "ArrowRight") v.forward();
    else v.backward();
  });

  // Device pages swap their content without a reload (player/navigate.js): the new tour starts from here.
  window.aPluginsTour = {
    scan(scope) {
      for (let i = viewers.length - 1; i >= 0; i--) if (!viewers[i].root.isConnected) viewers.splice(i, 1);
      scope.querySelectorAll(".tourv[data-tour-device]").forEach(start);
    },
  };
  document.querySelectorAll(".tourv[data-tour-device]").forEach(start);
})();
