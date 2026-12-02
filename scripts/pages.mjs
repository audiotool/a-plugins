// The site's HTML (scripts/build.mjs writes it): a page per device, the start page with the plugin of the day, every
// plugin with sorting, the packs, tutorials (with the player alone in a frame), the search index, sitemap and robots.
//
// All links are relative, so the site works wherever it is served from (GitHub Pages now, a path on audiotool.com
// later, behind a reverse proxy); ORIGIN only goes into canonical URLs, structured data and the sitemap.
import { createHash } from "node:crypto";
import { ALIASES, LOGIN_ORIGINS, MORE_PLUGINS_URL, ORIGIN, PACKS, SIGNUP_ORIGINS, TUTORIALS } from "./data.mjs";
import { ALL, CATEGORIES, ids, isEffect, pickOf, pickRule, recentPicks, related } from "./model.mjs";

export const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const AT = "https://www.audiotool.com";
const DEV = "https://developer.audiotool.com";

/** Links into Audiotool carry where they came from, so its analytics can tell this site's visitors apart. */
export function utm(url, content) {
  const u = new URL(url);
  if (!/(^|\.)audiotool\.com$/.test(u.hostname)) return url;
  u.searchParams.set("utm_source", "a-plugins");
  u.searchParams.set("utm_medium", "referral");
  if (content) u.searchParams.set("utm_content", content);
  return u.href;
}
const pluginUrl = (d) => `${AT}/plugin/${d.plugin}`;
const userUrl = (author) => `${AT}/user/${author}`;
const date = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export const PLAYER_STRINGS = {
  octave: "Octave",
  tempo: "Tempo",
  bar_more: "Octave, keys, MIDI and presets",
  tempo_hint: "Tempo: drag up or down, or click to type. The track follows, and its pitch moves with it",
  notes_na: "This device doesn't play notes",
  keys_off: "On-screen keys are off: switch them on in settings, or play with your computer or MIDI keyboard",
  presets_na: "This device has no presets",
  settings_na: "Nothing to set here: this device has no notes or presets",
  effect_na: "An instrument has no effect to switch: the track plays along dry",
  mix_fx_na: "On an instrument the track plays along without an effect",
  mix_meta: "{key} · {bpm} BPM",
  mix_along: "Play along in {key}",
  play: "Play track",
  stop: "Stop",
  bar_label: "Player controls",
  mix_label: "Layers of the track",
  mix_on: "On or off",
  mix_fx: "FX",
  mix_fx_title: "Through the effect",
  mix_placeholder: "Placeholder",
  midi_label: "MIDI input",
  midi_connect: "MIDI connect",
  midi_all: "All MIDI inputs",
  midi_none: "No MIDI keyboard found",
  midi_denied: "MIDI access was not allowed. You can still play with the computer keyboard, mouse or touch.",
  midi_unsupported: "This browser has no MIDI support (Safari, for example). For a MIDI keyboard use Chrome, Edge or Firefox; the computer keyboard, mouse and touch work everywhere.",
  panic: "Notes off",
  preset: "Preset",
  preset_default: "Default",
  keys_label: "On-screen keyboard",
  error_browser: "This browser cannot run the player. Please use a current version of Chrome, Edge, Firefox or Safari.",
  error_load: "Loading did not work. Please reload the page and try again.",
  fault: "The device stopped after an error. Reload the page to start again.",
  loading: "Loading sound … {pct} %",
  keys_mode: "Keyboard",
  fullscreen: "Full screen",
  fullscreen_exit: "Exit full screen",
  fullscreen_play: "Play full screen",
  effect: "Effect",
  effect_on: "On",
  effect_off: "Off",
  effect_title: "Hear the track with and without the effect (B)",
  // The start line over the device: "{name} · {kind} by {author} — what to press". **…** is bold; {keys} the keys of
  // the visitor's keyboard layout that play C to F.
  potd: "Plugin of the day",
  strip_by: "{kind} by {author}",
  start_effect: "Press **▶** to play the track, turn a knob, press **B** to compare.",
  start_effect_touch: "Tap **▶** to play the track, then turn any knob.",
  start_instrument: "Click a key or type **{keys}** to play, or press **▶** to play along.",
  start_instrument_touch: "Tap a key to play, or **▶** to play along.",
  start_drums: "Hit a key or type **{keys}** to play the drums, or press **▶** to play along.",
  start_drums_touch: "Tap a key to play the drums, or **▶** to play along.",
  keys_hint: "Press a key, or type **{keys}**",
  keys_hint_touch: "Tap a key to play",
  tour_start: "Take the tour",
  tour_steps: "Guided tour · {n} steps",
};

/** What the start line tells the visitor to press: a loop through an effect, notes, or drum pads. */
const DRUMS = /drum|rhythm box|beatbox|kick/i;
export const roleOf = (d) => (d.type === "effect" ? "effect" : DRUMS.test(d.kind) ? "drums" : "instrument");
/** The layer of the mini mix's track (player/tracks.js) an instrument plays when the visitor plays along: muted, so
 *  the visitor takes its place. A kind that fits none plays on top of the whole track. */
const PLAY_ALONG = [
  [/bass/i, "bass"],
  [/piano|organ|keys|polysynth/i, "keys"],
  [/string|ensemble|pad/i, "pad"],
  [/guitar|pluck|harp/i, "pluck"],
  [/vocal|talking|voice|lead|chip|8-bit|supersaw/i, "voice"],
];
export const playAlongOf = (d) => (d.type === "effect" ? null : roleOf(d) === "drums" ? "drums" : (PLAY_ALONG.find(([re]) => re.test(d.kind))?.[1] ?? null));

/** The a-plugins mark: Audiotool's "a" (tribe: src/lib/assets/svg/icons.svg, logo-a) with a plug cut out. */
const LOGO_PLUG = "M20.84 24a3.156 3.156 0 0 1-2.772-1.646A11.95 11.95 0 0 1 12 24C5.37 24 0 18.625 0 11.998 0 5.371 5.37 0 12 0s12 5.371 12 12.002v8.842A3.157 3.157 0 0 1 20.844 24ZM7.21 8.51H8.8V6.06h1.57v2.45h3.26V6.06h1.56v2.45h1.6v5.54a2.45 2.45 0 0 1-2.45 2.45h-1.53v2.35h-1.63V16.5H9.66a2.45 2.45 0 0 1-2.45-2.45ZM8.8 10.08v4.03c0 .45.37.82.82.82h4.75c.45 0 .82-.37.82-.82v-4.03Z";
const svgMark = (cls) => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="${LOGO_PLUG}"/></svg>`;
const HEART = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M12 20.5 4.2 12.9a4.9 4.9 0 0 1 6.9-6.9l.9.9.9-.9a4.9 4.9 0 0 1 6.9 6.9Z" fill="var(--heart-fill, none)" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';

/** The header's primary action (open.js on a page with a device: one click signed in, else sign-up or sign-in and back). */
const CTA_TITLE = "Opens in Audiotool Studio, free";
export const HOME_TITLE = "Free synths and effects for your browser";
const HOME_LEDE = "Play free synthesizers, drum machines and effects right in your browser, then open them in Audiotool and make a track.";
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const LIKE_TITLE = "Like (saved in this browser)";

/** Audiotool's cookie banner (tribe: src/lib/analytics/init-cookie-banner.ts). Without `manual` it loads Google Tag
 * Manager itself and sends a custom_page_view for the page and for every history.pushState, so switching devices in
 * place counts too. Only on https, so local builds stay out of the numbers. */
const ANALYTICS = `<script type="module">if (location.protocol === "https:") import("https://cdn.audiotool.com/website-assets/cookie-banner/latest/cookie-banner.js").then((m) => m.banner()).catch(() => {});</script>`;

export function makePages(ctx) {
  const { infos, versions, openUrl, today, tourOf } = ctx;
  const live = ids.filter((id) => infos[id]);
  const featured = live.filter((id) => ALL[id].featured);
  const instruments = featured.filter((id) => !isEffect(id));
  const effects = featured.filter((id) => isEffect(id));
  const cover = (id, up) => `${up}media/covers/${id}.webp`;
  const ogOf = (id) => `${ORIGIN}/media/og/${id}.jpg`;
  const typeLabel = (id) => (isEffect(id) ? "Effects" : "Instruments");
  const typeQuery = (id) => (isEffect(id) ? "effect" : "instrument");

  /** The categories that have live devices, instruments first, for the catalog's filter and the search's suggestions. */
  const categories = Object.keys(CATEGORIES).filter((c) => live.some((id) => ALL[id].category === c));
  const catLabel = (c) => cap(CATEGORIES[c].plural);

  /** What the header search looks through: name, aliases, tags, kind and description of every live plugin, in
   * site-ui.js. */
  const searchJson = JSON.stringify(
    live.map((id) => {
      const d = ALL[id];
      return { id, name: d.name, kind: d.kind, author: d.author, cat: d.category, tags: d.tags ?? [], alias: ALIASES[id] ?? [], text: [d.lede, ...(d.about ?? [])].join(" ") };
    }),
  );
  const searchVersion = createHash("sha1").update(searchJson).digest("hex").slice(0, 8);

  // --- shared parts --------------------------------------------------------------------------------------------------

  function head({ title, description, path, image, ld, up, extra = "", noindex = false, type = "website" }) {
    const url = `${ORIGIN}/${path}`;
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}" />
  <link rel="canonical" href="${url}" />${noindex ? '\n  <meta name="robots" content="noindex, follow" />' : ""}
  <meta property="og:type" content="${type}" />
  <meta property="og:site_name" content="a-plugins by Audiotool" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(description)}" />
  <meta property="og:url" content="${url}" />
  <meta property="og:image" content="${esc(image)}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:site" content="@audiotool" />
  <meta name="twitter:title" content="${esc(title)}" />
  <meta name="twitter:description" content="${esc(description)}" />
  <meta name="twitter:image" content="${esc(image)}" />
  <meta name="theme-color" content="#0a0a0d" />
  <link rel="icon" href="${up}favicon.svg" type="image/svg+xml" />
  <link rel="stylesheet" href="${up}site.css?v=${versions.css}" />
  <link rel="stylesheet" href="${up}a-plugins.css?v=${versions.own}" />
  <script type="application/ld+json">${JSON.stringify(ld).replace(/</g, "\\u003c")}</script>
  ${ANALYTICS}${extra}
</head>`;
  }

  /** The header: the mark, the instruments and effects menus (featured first, all at a switch), the plugin search in the
   * middle (site-ui.js, over search.json) and the claim beside it. */
  /** "Make a track with {Plugin}" where the page plays a device (its sound goes along), else "Open Audiotool". */
  function navCta(current, up) {
    if (!ALL[current] || !infos[current]) return `<a class="nav-cta" href="${utm(`${AT}/studio`, "nav")}" target="_blank" rel="noopener" data-cta="nav" title="${CTA_TITLE}">Open Audiotool</a>`;
    const name = esc(ALL[current].name);
    return `<a class="nav-cta" href="${utm(openUrl(current), `nav-${current}`)}" target="_blank" rel="noopener" data-cta="${current}" title="${CTA_TITLE}" aria-label="Make a track with ${name}"><span class="nav-cta-long" aria-hidden="true">Make a track with <span class="nav-cta-name">${name}</span></span><span class="nav-cta-short" aria-hidden="true">Make a track</span></a>`;
  }

  function nav(current, up) {
    const item = (k) => `<a href="${up}${k}/" data-spa data-id="${k}"${k === current ? ' aria-current="page"' : ""}${ALL[k].featured ? "" : " data-all"}><img src="${cover(k, up)}" alt="" width="28" height="28" loading="lazy" /><span><b>${esc(ALL[k].name)}</b><span>${esc(ALL[k].kind)}</span></span></a>`;
    const menu = (label, type, list) => {
      const rest = live.filter((k) => !ALL[k].featured && ALL[k].type === type).sort((a, b) => ALL[a].name.localeCompare(ALL[b].name, "en", { sensitivity: "base" }));
      return `<details class="nav-menu" data-type="${type}">
        <summary>${label}</summary>
        <div class="nav-menu-panel">
          <div class="scope" role="group" aria-label="${label}: featured or all"><button type="button" data-scope="featured" aria-pressed="true">Featured</button><button type="button" data-scope="all" aria-pressed="false">All ${list.length + rest.length}</button></div>
          <div class="nav-menu-list">
${list.map((k) => `            ${item(k)}`).join("\n")}
            <p class="nav-menu-divider" data-all>More ${label.toLowerCase()}</p>
${rest.map((k) => `            ${item(k)}`).join("\n")}
            <span class="nav-menu-cue" aria-hidden="true" hidden></span>
          </div>
          <div class="nav-menu-foot"><a class="nav-menu-more" href="${up}plugins/?type=${type}">Sort by newest or popular →</a><a class="nav-menu-liked" href="${up}plugins/?scope=liked&amp;type=${type}" hidden>Liked <span></span></a></div>
        </div>
      </details>`;
    };
    return `<div class="nav-start">
      <a class="brand" href="${up || "./"}" data-spa aria-label="a-plugins: start">${svgMark("brand-mark")}<img class="brand-word" src="${up}media/a-plugins-wordmark.png" alt="a-plugins" width="89" height="20" /></a>
      <nav class="nav-menus" aria-label="Plugins">
        ${menu("Instruments", "instrument", instruments)}
        ${menu("Effects", "effect", effects)}
      </nav>
    </div>
    <form class="nav-search" role="search" action="${up}plugins/" data-base="${up}" data-index="${up}search.json?v=${searchVersion}" data-cats="${esc(JSON.stringify(categories.map((c) => [c, CATEGORIES[c].plural])))}">
      <input type="search" name="q" placeholder="Search plugins" aria-label="Search plugins" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="false" aria-controls="search-results" aria-autocomplete="list" />
      <ul class="nav-search-results" id="search-results" role="listbox" hidden></ul>
    </form>
    ${navCta(current, up)}`;
  }

  /** Audiotool's footer (tribe: global-footer.svelte), with the site's own links first. */
  function footer(up) {
    return `<footer class="at-footer">
    <a class="at-footer-logo" href="${utm(`${AT}/`, "footer")}"><img src="${up}media/audiotool.svg" alt="Audiotool" width="117" height="18" /></a>
    <nav class="at-footer-links" aria-label="Footer">
      <span><a href="${up}plugins/">All plugins</a><a href="${up}packs/">Packs</a><a href="${up}learn/">Tutorials</a></span>
      <span><a href="${utm(`${AT}/product`, "footer")}">Product</a><a href="${utm(`${AT}/devices`, "footer")}">Devices</a><a href="${utm(DEV, "footer")}">Developers</a></span>
      <span><a href="${utm(`${AT}/privacy`, "footer")}">Privacy</a><a href="${utm(`${AT}/terms`, "footer")}">Terms</a><a href="${utm(`${AT}/contact`, "footer")}">Contact</a></span>
    </nav>
  </footer>`;
  }

  function page({ head: h, current = null, up, main, player = false }) {
    return `${head({ ...h, up, extra: `${player ? `\n  <link rel="stylesheet" href="${up}play/player.css?v=${versions.player}" />` : ""}${h.extra ?? ""}` })}
<body>
  <a class="skip" href="#main">Skip to content</a>
  <header class="nav">
    ${nav(current, up)}
  </header>
  <main id="main">
    <div class="wrap">
${main}
    </div>
  </main>
  ${footer(up)}
  <script src="${up}site-ui.js?v=${versions.ui}" defer></script>${player ? `\n  <script src="${up}play/player.js?v=${versions.player}" defer></script>\n  <script src="${up}tour.js?v=${versions.tour}" defer></script>` : ""}
</body>
</html>
`;
  }

  const likeButton = (id, cls = "like") => `<button type="button" class="${cls}" data-like="${ALL[id].plugin ?? `local:${id}`}" data-like-id="${id}" data-likes="${ALL[id].likes}" aria-pressed="false" aria-label="Like ${esc(ALL[id].name)}" title="${LIKE_TITLE}">${HEART}<span class="like-n">${ALL[id].likes || ""}</span></button>`;

  /** A plugin as a card: cover, name, kind and maker, likes. The data attributes let site-ui.js filter and sort. */
  const card = (id, up, { level = 3, note = "" } = {}) => {
    const d = ALL[id];
    return `<article class="pcard" data-id="${id}" data-type="${d.type}" data-category="${d.category}" data-featured="${d.featured}" data-likes="${d.likes}" data-created="${d.created ?? ""}" data-order="${ids.indexOf(id)}" data-name="${esc(d.name.toLowerCase())}">
          <a class="pcard-link" href="${up}${id}/" data-spa><img src="${cover(id, up)}" alt="${esc(d.name)} plugin icon" width="64" height="64" loading="lazy" /><span class="pcard-text"><h${level} class="pcard-name">${esc(d.name)}</h${level}><span class="pcard-kind"><span>${esc(d.kind)}</span><span class="pcard-by">&nbsp;· ${esc(d.author)}</span></span>${note ? `<span class="pcard-note">${note}</span>` : ""}</span></a>
          ${likeButton(id, "like like-sm")}
        </article>`;
  };

  function playerSection(id, up, { potd = false } = {}) {
    const d = ALL[id];
    const info = infos[id];
    const [w, h] = info.size;
    const crop = d.crop ?? info.manifest.crop;
    const attrs = [
      `class="player" id="play" aria-label="${esc(d.name)}, playable"`,
      `data-device="${id}" data-base="${up}play/" data-build="${versions.player}" data-version="${esc(info.manifest.version)}"`,
      `data-keys="${d.keys}" data-size="${w}x${h}" data-max-height="${ctx.maxPlayerHeight}"`,
      d.octave ? `data-octave="${d.octave}"` : "",
      crop ? `data-crop="${crop.join(",")}"` : "",
      isEffect(id) ? `data-loops="${(d.loops ?? ["mix", "drums", "pad"]).join(",")}"` : "",
      isEffect(id) && !d.notes ? `data-notes="off"` : "",
      playAlongOf(d) ? `data-play-along="${playAlongOf(d)}"` : "",
      `data-loop-base="${up}media/loops/"`,
      `data-name="${esc(d.name)}" data-kind="${esc(d.kind)}" data-author="${esc(d.author)}" data-role="${roleOf(d)}"`,
      d.hint ? `data-hint="${esc(d.hint)}"` : "",
      potd ? "data-potd" : "",
      d.plugin ? `data-plugin="${d.plugin}"` : "",
      d.local ? `data-native="${id}"` : "",
      `data-login-origins="${LOGIN_ORIGINS.join(",")}" data-signup-origins="${SIGNUP_ORIGINS.join(",")}"`,
      d.nitida ? `data-help="own"` : hasTour(id) ? `data-tour="${infos[id].tour.steps}"` : "",
      `data-strings="${esc(JSON.stringify(PLAYER_STRINGS))}"`,
    ].filter(Boolean).join(" ");
    return `<section ${attrs}>
        <noscript><p class="player-note">${esc(PLAYER_STRINGS.error_browser)}</p><img src="${up}tours/${id}/0.webp" alt="${esc(d.name)} interface" loading="lazy" /></noscript>
      </section>`;
  }

  /** The side arrows flip through every plugin in catalog order; the "Next" card stays in the device's category (else
   * its type), so a drum machine leads to another drum machine. */
  const step = (seq, id, by) => seq[(seq.indexOf(id) + by + seq.length) % seq.length];
  const nextOf = (id, by = 1) => step(live, id, by);
  const nextLike = (id) => {
    const d = ALL[id];
    const same = live.filter((o) => ALL[o].category === d.category);
    if (same.length > 1) return { n: step(same, id, 1), label: `Next ${CATEGORIES[d.category].one}` };
    return { n: step(live.filter((o) => ALL[o].type === d.type), id, 1), label: `Next ${d.type}` };
  };
  const nextCard = (id, up) => {
    const { n, label } = nextLike(id);
    return `<a class="stage-device next-device" href="${up}${n}/" data-spa>
          <span class="next-label">${esc(label)} →</span>
          <span class="stage-device-main"><img src="${cover(n, up)}" alt="" width="56" height="56" loading="lazy" /><span><b>${esc(ALL[n].name)}</b><span>${esc(ALL[n].kind)}</span></span></span>
        </a>`;
  };
  const sideArrows = (id, up) => {
    const arrow = (cls, n, label) => `<a class="side-arrow ${cls}" href="${up}${n}/" data-spa aria-label="${label}: ${esc(ALL[n].name)}" title="${label}: ${esc(ALL[n].name)}"></a>`;
    return `${arrow("side-prev", nextOf(id, -1), "Previous in all plugins")}
      ${arrow("side-next", nextOf(id, 1), "Next in all plugins")}`;
  };
  const openButton = (id) => `<a class="btn" href="${utm(openUrl(id), id)}" target="_blank" rel="noopener" data-cta="${id}">Open in Audiotool</a>`;
  /** A tour step's text for the page: its <strong> and <em> kept, everything else as text, on one line. */
  const tourText = (s) => esc(String(s).replace(/<br\s*\/?>|\n+/g, " ")).replace(/&lt;(\/?)(strong|em)&gt;/g, "<$1$2>");
  const hasTour = (id) => infos[id].tour.steps > 1;
  /** The start page's and the start strip's label for a device's tour. */
  const tourLabel = (id) => (ALL[id].nitida ? "Guided tour" : `Guided tour · ${infos[id].tour.steps} steps`);

  /**
   * The tour where a device has one, else its interface as a picture. The tour itself runs on the player (tour.js); the
   * section says what it covers and starts it. Its screenshots are only for visitors and crawlers without scripts.
   */
  function tourOrShot(id, up) {
    const d = ALL[id];
    const t = infos[id].tour;
    const [w, h] = t.ratio.split("/").map((s) => Number(s.trim()));
    if (hasTour(id)) {
      const steps = tourOf(id).steps;
      const intro = d.nitida
        ? `${esc(d.name)} has its own guided tour inside the device: press its help button (?) to start it.`
        : `${steps.length} steps on the live device above. Each step lights up one part of ${esc(d.name)}, and the lit controls keep working while you read.`;
      return `<section class="tour" id="tour" aria-labelledby="tour-head">
        <div class="section-head">
          <h2 id="tour-head">Guided tour of ${esc(d.name)}</h2>
        </div>
        <p class="tour-intro">${intro}</p>${d.nitida ? "" : `\n        <div class="hero-actions"><button type="button" class="btn" data-tour-start>Start the guided tour</button></div>`}
        <details class="tour-list">
          <summary>${d.nitida ? `The parts of ${esc(d.name)}` : "What the tour covers"}</summary>
          <ol>
${steps.map((s) => `            <li><b>${tourText(s.title)}</b>: ${tourText(s.body)}</li>`).join("\n")}
          </ol>
        </details>
        <noscript><div class="tour-shots">
${steps.map((s, i) => `          <figure><img src="${up}tours/${id}/${i}.webp" alt="${esc(d.name)} with “${esc(s.title)}” highlighted" width="${w}" height="${h}" loading="lazy" /><figcaption>${tourText(s.title)}</figcaption></figure>`).join("\n")}
        </div></noscript>
      </section>`;
    }
    return `<section class="shot" aria-labelledby="shot-head">
        <div class="section-head">
          <h2 id="shot-head">The ${esc(d.name)} interface</h2>
        </div>
        <figure><img src="${up}tours/${id}/0.webp" alt="The interface of ${esc(d.name)}, ${esc(d.kind.toLowerCase())} by ${esc(d.author)}" width="${w}" height="${h}" loading="lazy" /></figure>
      </section>`;
  }

  // --- device pages ----------------------------------------------------------------------------------------------------

  function deviceLd(id) {
    const d = ALL[id];
    const url = `${ORIGIN}/${id}/`;
    return [
      {
        "@context": "https://schema.org",
        "@type": "SoftwareApplication",
        name: d.name,
        applicationCategory: "MultimediaApplication",
        applicationSubCategory: d.kind,
        operatingSystem: "Web",
        browserRequirements: "Requires a current browser with WebAssembly and Web Audio (Chrome, Edge, Firefox or Safari).",
        description: d.lede,
        url,
        image: ogOf(id),
        screenshot: `${ORIGIN}/tours/${id}/0.webp`,
        author: { "@type": "Person", name: d.author, url: userUrl(d.author) },
        publisher: { "@type": "Organization", name: "Audiotool", url: `${AT}/` },
        ...(d.created ? { datePublished: d.created.slice(0, 10) } : {}),
        isAccessibleForFree: true,
        offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
        ...(d.tags?.length ? { keywords: d.tags.join(", ") } : {}),
        inLanguage: "en",
      },
      {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "a-plugins", item: `${ORIGIN}/` },
          { "@type": "ListItem", position: 2, name: typeLabel(id), item: `${ORIGIN}/plugins/?type=${typeQuery(id)}` },
          { "@type": "ListItem", position: 3, name: d.name, item: url },
        ],
      },
    ];
  }

  /** What a device page shows below the player (also the start page's, under the plugin of the day). */
  function deviceBody(id, up) {
    const d = ALL[id];
    const specs = (d.specs ?? []).map(([k, v]) => `          <div>\n            <dt>${esc(k)}</dt>\n            <dd>${esc(v)}</dd>\n          </div>`).join("\n");
    const about = (d.about ?? []).map((p) => `        <p>${esc(p)}</p>`).join("\n");
    const pack = d.pack ? PACKS[d.pack] : null;
    const near = related(id, ids.length).filter((o) => infos[o]);
    const cat = CATEGORIES[d.category];
    const same = near.filter((o) => ALL[o].category === d.category);
    const more = (same.length ? same : near).slice(0, 4);
    const moreTitle = same.length ? `More ${cat.plural}` : `More ${d.type}s`;
    return `      ${sideArrows(id, up)}
      <section class="device-intro">
        <div class="device-intro-text">
          <nav class="crumbs" aria-label="Breadcrumb"><a href="${up || "./"}">a-plugins</a><span aria-hidden="true">/</span><a href="${up}plugins/?type=${typeQuery(id)}">${typeLabel(id)}</a></nav>
          <p class="eyebrow">${esc(d.kind)} · by <a href="${utm(userUrl(d.author), id)}" target="_blank" rel="noopener">${esc(d.author)}</a></p>
          <h1>${esc(d.name)} <span class="h1-sub">Free ${esc(d.kind.toLowerCase())}, play it in your browser</span></h1>
          <p class="lede">${esc(d.lede)}</p>
          <div class="hero-actions">
            ${openButton(id)}
            <button type="button" class="btn ghost add-project" data-add>Add to project</button>
            ${likeButton(id, "btn ghost like like-btn")}
          </div>
          ${pack ? `<p class="in-pack">Part of the <a href="${up}packs/${d.pack}/">${esc(pack.name)}</a> pack.</p>` : ""}
        </div>
        ${nextCard(id, up)}
      </section>

      ${tourOrShot(id, up)}

      <section class="about" aria-labelledby="about-head">
        <div class="section-head">
          <h2 id="about-head">About ${esc(d.name)}</h2>
        </div>
${about}
      </section>
${specs ? `
      <section class="facts" aria-labelledby="facts-head">
        <div class="section-head">
          <h2 id="facts-head">${esc(d.name)} specifications</h2>
        </div>
        <dl>
${specs}
        </dl>
      </section>
` : ""}
      <section class="related" aria-labelledby="related-head">
        <div class="section-head">
          <h2 id="related-head">${esc(moreTitle)}</h2>
          <a class="section-more" href="${up}plugins/?scope=all&amp;cat=${d.category}">All ${esc(cat.plural)} →</a>
        </div>
        <div class="pgrid">
${more.map((o) => `        ${card(o, up)}`).join("\n")}
        </div>
      </section>

      <section class="outro">
        <div class="hero-actions">
          <a class="btn ghost" href="#play">Play it again ↑</a>
          ${openButton(id)}
        </div>
      </section>`;
  }

  function devicePage(id) {
    const d = ALL[id];
    const up = "../";
    const kind = d.kind.toLowerCase();
    return page({
      head: {
        title: `${d.name}: free ${kind}, play it in your browser | Audiotool`,
        description: `${d.name} by ${d.author}: ${d.lede}`.slice(0, 300),
        path: `${id}/`,
        image: ogOf(id),
        ld: deviceLd(id),
      },
      current: id,
      up,
      player: true,
      main: `      <div id="page-head" hidden></div>
      ${playerSection(id, up)}
      <div id="device-content">
${deviceBody(id, up)}
      </div>`,
    });
  }

  // --- start page ------------------------------------------------------------------------------------------------------

  const packCover = (k, up, size = 2) => {
    const list = PACKS[k].ids.filter((i) => infos[i]).slice(0, size * size);
    return `<span class="pack-cover pack-cover-${size}" aria-hidden="true"><span class="pack-cover-in">${list.map((i) => `<img src="${cover(i, up)}" alt="" loading="lazy" />`).join("")}</span></span>`;
  };
  const packCard = (k, up, level = 3) => {
    const p = PACKS[k];
    const n = p.ids.filter((i) => infos[i]).length;
    return `<a class="pack-card" href="${up}packs/${k}/">${packCover(k, up)}<span class="pack-text"><h${level} class="pack-name">${esc(p.name)}</h${level}><span class="pack-meta">${n} plugins · by ${esc(p.by)}</span></span></a>`;
  };

  function buildTeaser(up) {
    return `<section class="build-teaser" aria-labelledby="build-head">
        <div class="section-head">
          <p class="eyebrow">For developers</p>
          <h2 id="build-head">Build your own NXS plugin</h2>
        </div>
        <p class="lede">NXS is Audiotool's plugin format: instruments and effects that run in the browser, with WebAssembly for the sound and HTML for the interface. They play live with your collaborators and anyone on Audiotool can use them.</p>
        <div class="build-cards">
          <div class="build-card"><h3>No code</h3><p>Describe the plugin in Spaces in Google Flow Music, download it and upload it to Audiotool.</p></div>
          <div class="build-card"><h3>With your coding agent</h3><p>Install the Audiotool skills and describe your plugin: <code>npx skills add https://developer.audiotool.com -g</code></p></div>
          <div class="build-card"><h3>Bring your VST, AU, CLAP or JUCE plugin</h3><p>Have the source? One prompt ports the DSP to WebAssembly and rebuilds the interface as an NXS plugin.</p></div>
        </div>
        <div class="hero-actions"><a class="btn" href="${utm(`${DEV}/nxs-plugins`, "home")}" target="_blank" rel="noopener">How to build one on developer.audiotool.com</a></div>
      </section>`;
  }

  /** Until the next build: a start page older than a day drops its date and links the day's pick, picked as pickOf does. */
  function repick() {
    const names = Object.fromEntries([...pickRule.turn, ...Object.values(pickRule.picks)].filter((o) => infos[o]).map((o) => [o, ALL[o].name]));
    const rule = JSON.stringify({ built: today, ...pickRule, names }).replace(/</g, "\\u003c");
    return `<script>(() => {
            const r = ${rule};
            const day = new Date().toISOString().slice(0, 10);
            if (day <= r.built) return;
            const n = Math.round((Date.parse(day) - Date.parse(r.dayOne)) / 864e5), k = r.turn.length;
            const id = r.picks[day] ?? r.turn[((n % k) + k) % k];
            const box = document.currentScript.closest(".potd");
            box.querySelector(".eyebrow").textContent = "Featured plugin";
            if (!r.names[id]) return;
            const p = document.createElement("p");
            p.className = "potd-today";
            const when = new Date(day).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
            p.append(\`Plugin of the day, \${when}: \`);
            const a = Object.assign(document.createElement("a"), { href: \`\${id}/\`, textContent: \`\${r.names[id]} →\` });
            a.dataset.spa = "";
            p.append(a);
            box.querySelector(".hero-actions").after(p);
          })();</script>`;
  }

  function homePage() {
    const up = "";
    const id = pickOf(today);
    const d = ALL[id];
    const recent = recentPicks(today, 6).filter((r) => infos[r.id]);
    const grid = (list) => list.map((o) => `          ${card(o, up)}`).join("\n");
    const ld = [
      { "@context": "https://schema.org", "@type": "WebSite", name: "a-plugins", url: `${ORIGIN}/`, description: HOME_LEDE, publisher: { "@type": "Organization", name: "Audiotool", url: `${AT}/` } },
      { "@context": "https://schema.org", "@type": "ItemList", name: "Featured free plugins", itemListElement: featured.map((o, i) => ({ "@type": "ListItem", position: i + 1, url: `${ORIGIN}/${o}/`, name: ALL[o].name })) },
    ];
    // Audiotool's sign-in returns here with ?code; open.js stores the tokens and moves on (to Studio, for an open).
    const returning = `\n  <script>if (/[?&](code|error)=/.test(location.search)) document.documentElement.classList.add("returning");</script>`;
    return page({
      head: { title: `${HOME_TITLE} | a-plugins by Audiotool`, description: HOME_LEDE, path: "", image: `${ORIGIN}/media/og/home.jpg`, ld, extra: returning },
      current: id,
      up,
      player: true,
      main: `      <div id="page-head" hidden></div>
      ${playerSection(id, up, { potd: true })}
      <div id="device-content">
      ${sideArrows(id, up)}
      <section class="home-intro">
        <h1 class="home-h1">${HOME_TITLE}</h1>
        <p class="home-lede">${esc(HOME_LEDE)}</p>
      </section>

      <section class="potd" aria-labelledby="potd-head">
        <div class="potd-text">
          <p class="eyebrow">Plugin of the day · <time datetime="${today}">${date(today)}</time></p>
          <h2 id="potd-head"><a href="${id}/" data-spa>${esc(d.name)}</a></h2>
          <p class="potd-kind">${esc(d.kind)} by ${esc(d.author)}</p>
          <p class="lede">${esc(d.lede)}</p>
          <div class="hero-actions">
            ${openButton(id)}
            ${hasTour(id) ? `<a class="btn ghost" href="${id}/#tour" data-tour-start>${tourLabel(id)}</a>` : `<a class="btn ghost" href="${id}/" data-spa>Details and specs</a>`}
            ${likeButton(id, "btn ghost like like-btn")}
          </div>
          ${repick()}
        </div>
        <img class="potd-cover" src="${cover(id, up)}" alt="${esc(d.name)} plugin icon" width="160" height="160" />
      </section>

      <section class="recent" aria-labelledby="recent-head">
        <div class="section-head"><h2 id="recent-head">Recent plugins of the day</h2></div>
        <div class="pgrid">
${recent.map((r) => `          ${card(r.id, up, { note: `<time datetime="${r.day}">${date(r.day)}</time>` })}`).join("\n")}
        </div>
      </section>

      <section class="packs-row" aria-labelledby="packs-head">
        <div class="section-head"><h2 id="packs-head">Plugin packs</h2><a class="section-more" href="packs/">All packs →</a></div>
        <div class="pack-grid">
${Object.keys(PACKS).map((k) => `          ${packCard(k, up)}`).join("\n")}
        </div>
      </section>

      <section aria-labelledby="inst-head">
        <div class="section-head"><h2 id="inst-head">Instruments</h2><a class="section-more" href="plugins/?type=instrument">All instruments →</a></div>
        <div class="pgrid">
${grid(instruments)}
        </div>
      </section>

      <section aria-labelledby="fx-head">
        <div class="section-head"><h2 id="fx-head">Effects</h2><a class="section-more" href="plugins/?type=effect">All effects →</a></div>
        <div class="pgrid">
${grid(effects)}
        </div>
      </section>

      <section aria-labelledby="learn-head">
        <div class="section-head"><h2 id="learn-head">Learn with a plugin you can play</h2><a class="section-more" href="learn/">All tutorials →</a></div>
        <div class="learn-grid">
${Object.entries(TUTORIALS).map(([k, t]) => `          <a class="learn-card" href="learn/${k}/"><img src="${cover(t.device, up)}" alt="" width="48" height="48" loading="lazy" /><span><b>${esc(t.title)}</b><span>${esc(ALL[t.device].name)}</span></span></a>`).join("\n")}
        </div>
      </section>

      ${buildTeaser(up)}
      </div>`,
    });
  }

  // --- every plugin ----------------------------------------------------------------------------------------------------

  function catalogPage() {
    const up = "../";
    const all = [...live];
    const ld = { "@context": "https://schema.org", "@type": "CollectionPage", name: "All plugins", url: `${ORIGIN}/plugins/`, mainEntity: { "@type": "ItemList", numberOfItems: all.length, itemListElement: all.map((o, i) => ({ "@type": "ListItem", position: i + 1, url: `${ORIGIN}/${o}/`, name: ALL[o].name })) } };
    const seg = (name, label, options) => `<div class="seg" role="group" aria-label="${label}">${options.map(([v, l], i) => `<button type="button" data-${name}="${v}" aria-pressed="${i === 0}">${l}</button>`).join("")}</div>`;
    const group = (type, label) => `<optgroup label="${label}">${categories.filter((c) => CATEGORIES[c].type === type).map((c) => `<option value="${c}" data-cat-type="${type}" data-plural="${esc(CATEGORIES[c].plural)}">${esc(catLabel(c))}</option>`).join("")}</optgroup>`;
    // The title and count follow the filters in site-ui.js; this is the default view, Featured.
    const shown = all.filter((o) => ALL[o].featured).length;
    return page({
      head: { title: "All free plugins: synths, drum machines and effects | a-plugins", description: `Browse all ${all.length} free plugins for Audiotool: synthesizers, drum machines, samplers and effects you can play in your browser. Sort by newest or most popular.`, path: "plugins/", image: `${ORIGIN}/media/og/home.jpg`, ld },
      up,
      main: `      <section class="catalog">
        <h1><span class="catalog-title">Featured plugins</span> <span class="catalog-count">${shown}</span></h1>
        <p class="lede">${all.length} free instruments and effects. Every one plays right here in your browser and opens in Audiotool with a click.</p>
        <div class="catalog-bar">
          ${seg("scope", "Show", [["featured", "Featured"], ["all", "All"], ["liked", 'Liked <span class="liked-n"></span>']])}
          ${seg("type", "Type", [["", "Everything"], ["instrument", "Instruments"], ["effect", "Effects"]])}
          <label class="sort">Kind <select data-cat aria-label="Kind"><option value="">Any</option>${group("instrument", "Instruments")}${group("effect", "Effects")}</select></label>
          <label class="sort">Sort <select data-sort aria-label="Sort"><option value="">Curated</option><option value="newest">Newest</option><option value="popular">Popular</option><option value="name">A to Z</option></select></label>
          <span class="visually-hidden" aria-live="polite" data-catalog-status></span>
        </div>
        <div class="pgrid catalog-grid">
${all.map((o) => `          ${card(o, up, { level: 2 })}`).join("\n")}
        </div>
        <p class="catalog-empty" data-empty="liked" hidden>Nothing liked yet. Press the heart on a plugin to find it here later. Likes are saved in this browser.</p>
        <p class="catalog-empty" data-empty="filter" hidden>No plugins match these filters. <a href="?scope=all">Show all plugins</a></p>
      </section>`,
    });
  }

  // --- packs -----------------------------------------------------------------------------------------------------------

  function packsPage() {
    const up = "../";
    const ld = { "@context": "https://schema.org", "@type": "CollectionPage", name: "Plugin packs", url: `${ORIGIN}/packs/`, hasPart: Object.keys(PACKS).map((k) => ({ "@type": "CollectionPage", name: PACKS[k].name, url: `${ORIGIN}/packs/${k}/` })) };
    return page({
      head: { title: "Plugin packs: families of free plugins | a-plugins", description: "Families of free plugins for Audiotool, presented like albums: Nitida, the DUCK family, Studio Classics, Vintage Instruments and more.", path: "packs/", image: `${ORIGIN}/media/og/home.jpg`, ld },
      up,
      main: `      <section class="packs">
        <h1>Plugin packs</h1>
        <p class="lede">Some makers build whole families of devices that belong together. Here they are like albums: one cover, one story, every device playable.</p>
        <div class="pack-grid pack-grid-lg">
${Object.keys(PACKS).map((k) => `          ${packCard(k, up, 2)}`).join("\n")}
        </div>
      </section>`,
    });
  }

  function packPage(k) {
    const p = PACKS[k];
    const up = "../../";
    const list = p.ids.filter((i) => infos[i]);
    const likes = list.reduce((s, i) => s + ALL[i].likes, 0);
    const ld = { "@context": "https://schema.org", "@type": "CollectionPage", name: `${p.name}: plugin pack`, description: p.lede, url: `${ORIGIN}/packs/${k}/`, author: { "@type": "Person", name: p.by, url: userUrl(p.by) }, mainEntity: { "@type": "ItemList", numberOfItems: list.length, itemListElement: list.map((o, i) => ({ "@type": "ListItem", position: i + 1, url: `${ORIGIN}/${o}/`, name: ALL[o].name })) } };
    return page({
      head: { title: `${p.name}: a pack of ${list.length} free plugins by ${p.by} | a-plugins`, description: p.lede, path: `packs/${k}/`, image: `${ORIGIN}/media/og/pack-${k}.jpg`, ld },
      up,
      main: `      <section class="album">
        ${packCover(k, up)}
        <div class="album-text">
          <nav class="crumbs" aria-label="Breadcrumb"><a href="${up}">a-plugins</a><span aria-hidden="true">/</span><a href="${up}packs/">Packs</a></nav>
          <p class="eyebrow">Plugin pack · by <a href="${utm(userUrl(p.by), `pack-${k}`)}" target="_blank" rel="noopener">${esc(p.by)}</a></p>
          <h1>${esc(p.name)}</h1>
          <p class="lede">${esc(p.lede)}</p>
          <p class="album-meta">${list.length} plugins · ${likes} likes</p>
          <div class="hero-actions"><a class="btn" href="${up}${list[0]}/">Play the first one</a></div>
        </div>
      </section>
      <section aria-labelledby="tracks-head">
        <h2 id="tracks-head" class="visually-hidden">Plugins in ${esc(p.name)}</h2>
        <ol class="tracklist">
${list
  .map(
    (o, i) => `          <li class="track"><span class="track-n">${i + 1}</span><a class="track-link" href="${up}${o}/"><img src="${cover(o, up)}" alt="${esc(ALL[o].name)} plugin icon" width="44" height="44" loading="lazy" /><span><b>${esc(ALL[o].name)}</b><span>${esc(ALL[o].kind)}</span></span></a><span class="track-lede">${esc(ALL[o].card ?? "")}</span>${likeButton(o, "like like-sm")}</li>`,
  )
  .join("\n")}
        </ol>
      </section>
      <section class="about" aria-labelledby="about-head">
        <h2 id="about-head">About ${esc(p.name)}</h2>
${p.about.map((t) => `        <p>${esc(t)}</p>`).join("\n")}
      </section>
      <section aria-labelledby="other-head">
        <div class="section-head"><h2 id="other-head">More packs</h2></div>
        <div class="pack-grid">
${Object.keys(PACKS).filter((o) => o !== k).map((o) => `          ${packCard(o, up)}`).join("\n")}
        </div>
      </section>`,
    });
  }

  // --- tutorials -------------------------------------------------------------------------------------------------------

  function learnIndex() {
    const up = "../";
    const ld = { "@context": "https://schema.org", "@type": "CollectionPage", name: "Tutorials", url: `${ORIGIN}/learn/`, hasPart: Object.keys(TUTORIALS).map((k) => ({ "@type": "HowTo", name: TUTORIALS[k].title, url: `${ORIGIN}/learn/${k}/` })) };
    return page({
      head: { title: "Music production tutorials with free plugins you can play | a-plugins", description: "Short tutorials on sound design and synths, each with a free plugin you can play right on the page.", path: "learn/", image: `${ORIGIN}/media/og/home.jpg`, ld },
      up,
      main: `      <section class="learn">
        <h1>Tutorials</h1>
        <p class="lede">Each one answers a question with a plugin you can play on the page, so you hear every step.</p>
        <div class="learn-grid learn-grid-lg">
${Object.entries(TUTORIALS).map(([k, t]) => `          <a class="learn-card" href="${k}/"><img src="${cover(t.device, up)}" alt="" width="64" height="64" loading="lazy" /><span><b>${esc(t.title)}</b><span>${esc(t.lede.split(". ")[0])}.</span></span></a>`).join("\n")}
        </div>
      </section>`,
    });
  }

  function tutorialPage(k) {
    const t = TUTORIALS[k];
    const id = t.device;
    const d = ALL[id];
    const up = "../../";
    const ld = { "@context": "https://schema.org", "@type": "HowTo", name: t.title, description: t.lede, url: `${ORIGIN}/learn/${k}/`, tool: { "@type": "HowToTool", name: d.name }, step: t.steps.map(([name, text], i) => ({ "@type": "HowToStep", position: i + 1, name, text: text.replace(/<[^>]+>/g, "") })) };
    // "Set it for me": each step's values on top of the steps before it, as [parameter id, plain value].
    const sound = {};
    const sets = t.steps.map(([name, , set]) => {
      if (!set) return null;
      for (const [param, v] of Object.entries(set)) {
        if (!(param in (t.params ?? {}))) throw new Error(`tutorial ${k}, "${name}": unknown parameter "${param}"`);
        sound[t.params[param]] = v;
      }
      return JSON.stringify(Object.entries(sound).map(([pid, v]) => [Number(pid), v]));
    });
    const [w, h] = infos[id].size;
    return page({
      head: { title: `${t.title}, with a free plugin in your browser | a-plugins`, description: t.lede, path: `learn/${k}/`, image: ogOf(id), ld, type: "article" },
      up,
      main: `      <article class="tutorial">
        <nav class="crumbs" aria-label="Breadcrumb"><a href="${up}">a-plugins</a><span aria-hidden="true">/</span><a href="${up}learn/">Tutorials</a></nav>
        <h1>${esc(t.title)}</h1>
        <p class="lede">${esc(t.lede)}</p>
        <div class="tutorial-body">
          <div class="tutorial-player">
            <iframe src="${up}embed/${id}/" title="${esc(d.name)}, playable" width="100%" height="${Math.min(720, Math.round((960 * h) / w) + 120)}" style="aspect-ratio: ${w} / ${h + Math.round(w / 5)}" allow="autoplay; midi; fullscreen"></iframe>
          </div>
          <ol class="tutorial-steps">
${t.steps.map(([name, text], i) => `            <li><h2>${esc(name)}</h2><p>${text}</p>${sets[i] ? `<button type="button" class="btn ghost tutorial-set" data-set="${esc(sets[i])}" data-done="Set. Now play it">Set it for me</button>` : ""}</li>`).join("\n")}
          </ol>
        </div>
        <div class="hero-actions">${openButton(id)}<a class="btn ghost" href="${up}${id}/">More about ${esc(d.name)}</a></div>
      </article>`,
    });
  }

  // --- the player alone, for the tutorials' frames -------------------------------------------------------------------------

  function embedPage(id) {
    const d = ALL[id];
    const up = "../../";
    return `${head({ title: `${d.name}, playable | a-plugins`, description: d.lede, path: `${id}/`, image: ogOf(id), ld: deviceLd(id)[0], up, noindex: true, extra: `\n  <link rel="stylesheet" href="${up}play/player.css?v=${versions.player}" />` })}
<body class="embedded">
  <main>
    ${playerSection(id, up).replace('id="play"', 'id="play" data-embed')}
    <p class="embed-credit"><a href="${up}${id}/" target="_blank" rel="noopener">${esc(d.name)}</a> · free on <a href="${up}" target="_blank" rel="noopener">a-plugins</a> · <a href="${utm(openUrl(id), `embed-${id}`)}" target="_blank" rel="noopener" data-cta="${id}">Open in Audiotool</a></p>
  </main>
  <script src="${up}site-ui.js?v=${versions.ui}" defer></script>
  <script src="${up}play/player.js?v=${versions.player}" defer></script>
</body>
</html>
`;
  }

  // --- every page --------------------------------------------------------------------------------------------------------

  const pages = { "index.html": homePage(), "plugins/index.html": catalogPage(), "packs/index.html": packsPage(), "learn/index.html": learnIndex() };
  for (const id of live) pages[`${id}/index.html`] = devicePage(id);
  for (const t of Object.values(TUTORIALS)) if (infos[t.device]) pages[`embed/${t.device}/index.html`] = embedPage(t.device);
  for (const k of Object.keys(PACKS)) pages[`packs/${k}/index.html`] = packPage(k);
  for (const k of Object.keys(TUTORIALS)) pages[`learn/${k}/index.html`] = tutorialPage(k);

  const urls = ["", "plugins/", "packs/", "learn/", ...live.map((id) => `${id}/`), ...Object.keys(PACKS).map((k) => `packs/${k}/`), ...Object.keys(TUTORIALS).map((k) => `learn/${k}/`)];
  pages["sitemap.xml"] = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${urls
  .map((u) => {
    const id = u.replace(/\/$/, "");
    const img = infos[id] ? `\n    <image:image><image:loc>${ORIGIN}/tours/${id}/0.webp</image:loc></image:image>` : "";
    return `  <url>\n    <loc>${ORIGIN}/${u}</loc>\n    <lastmod>${today}</lastmod>${img}\n  </url>`;
  })
  .join("\n")}
</urlset>
`;
  pages["search.json"] = searchJson;
  pages["robots.txt"] = `User-agent: *\nAllow: /\n\nSitemap: ${ORIGIN}/sitemap.xml\n`;
  return { pages, live };
}
