// Tribe's icons that the player uses: copies of these symbols of Audiotool's sprite (tribe:
// src/lib/assets/svg/icons.svg; Tribe's components/icon.svelte injects the whole sprite the same way, as browsers don't
// resolve cross-origin <use>). Ids get a "tribe-" prefix. Add a symbol here (copied unchanged) before using its id.
const SYMBOLS = [
  `<symbol id="tribe-play-filled" fill="currentColor" viewBox="0 0 24 24"><path d="M22 12 6 1v22l16-11Z"/></symbol>`,
  `<symbol id="tribe-stop-filled" fill="currentColor" viewBox="0 0 24 24"><path d="M2 5.2c0-1.12 0-1.68.218-2.108a2 2 0 0 1 .874-.874C3.52 2 4.08 2 5.2 2h13.6c1.12 0 1.68 0 2.108.218a2 2 0 0 1 .874.874C22 3.52 22 4.08 22 5.2v13.6c0 1.12 0 1.68-.218 2.108a2 2 0 0 1-.874.874C20.48 22 19.92 22 18.8 22H5.2c-1.12 0-1.68 0-2.108-.218a2 2 0 0 1-.874-.874C2 20.48 2 19.92 2 18.8V5.2Z"/></symbol>`,
  `<symbol id="tribe-instrument-fx" fill="currentColor" viewBox="0 0 24 24"> <path d="M23 23H1v-2h22v2ZM11.957 7.897l5.776-6.738-1.787 9.83 7.499-1.873L17.56 15l2.47 2.47-1.061 1.06L15.44 15l3.114-3.116-4.5 1.125 1.211-6.668-3.223 3.762-3.714-3.715 2.004 6.646-4.92-1.183L8.56 15l-3.53 3.53-1.061-1.06L6.44 15 .586 9.148l7.553 1.816L5.17 1.11l6.787 6.787Z"/> </symbol>`,
  `<symbol id="tribe-more-vertical" fill="currentColor" viewBox="0 0 24 24"><path d="M12 17a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm0-7a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm0-7a2 2 0 1 1 0 4 2 2 0 0 1 0-4Z"/></symbol>`,
  `<symbol id="tribe-midi" fill="currentColor" viewBox="0 0 24 24"><path d="M21.775 7.5H24v8.999h-2.225V7.5Zm-8.562 0h6.506c.66 0 1.045.572 1.045 1.252v6.63c0 .844-.35 1.117-1.112 1.117h-6.439v-5.717h2.225V14.3h3.135V9.53h-5.36V7.5Zm-3.235 0h2.19v8.999h-2.19V7.5ZM0 7.5h7.854c.66 0 1.045.572 1.045 1.252V16.5H6.708V9.765H5.427v6.733H3.438V9.766H2.191V16.5H0v-9Z"/></symbol>`,
  `<symbol id="tribe-fullscreen" fill="currentColor" viewBox="0 0 16 16"><path d="M10.172 5.828a.5.5 0 0 0 .707 0l4.096-4.096V4.5a.5.5 0 1 0 1 0V.525a.5.5 0 0 0-.5-.5H11.5a.5.5 0 0 0 0 1h2.768l-4.096 4.096a.5.5 0 0 0 0 .707Zm-5.051 4.344a.5.5 0 0 1 .707.707l-4.096 4.096H4.5a.5.5 0 0 1 0 1H.525a.5.5 0 0 1-.5-.5V11.5a.5.5 0 0 1 1 0v2.768l4.096-4.096Zm5.758 0a.5.5 0 0 0-.707.707l4.096 4.096H11.5a.5.5 0 0 0 0 1h3.975a.5.5 0 0 0 .5-.5V11.5a.5.5 0 0 0-1 0v2.768l-4.096-4.096ZM5.121 5.828a.5.5 0 0 0 .707-.707L1.732 1.025H4.5a.5.5 0 0 0 0-1H.525a.5.5 0 0 0-.5.5V4.5a.5.5 0 0 0 1 0V1.732l4.096 4.096Z"/></symbol>`,
  `<symbol id="tribe-minus" fill="currentColor" viewBox="0 0 24 24"><path d="M20.415 11a1 1 0 1 1 0 2H3.586a1 1 0 1 1 0-2h16.829Z"/></symbol>`,
  `<symbol id="tribe-plus" fill="currentColor" viewBox="0 0 24 24"><path d="M11 3.586a1 1 0 1 1 2 0V9a2 2 0 0 0 2 2h5.415a1 1 0 1 1 0 2H15a2 2 0 0 0-2 2v5.415a1 1 0 0 1-2 0V15a2 2 0 0 0-2-2H3.586a1 1 0 1 1 0-2H9a2 2 0 0 0 2-2V3.587Z"/></symbol>`,
];

const SVG = "http://www.w3.org/2000/svg";

/** Puts the symbols into the page once, so <use href="#tribe-…"> resolves. */
export function injectIcons(doc = document) {
  if (doc.getElementById("tribe-icons")) return;
  const host = doc.createElement("div");
  host.id = "tribe-icons";
  host.hidden = true;
  host.innerHTML = `<svg xmlns="${SVG}">${SYMBOLS.join("")}</svg>`;
  doc.body.prepend(host);
}

/** An icon: an <svg> using a symbol by its Tribe id ("play-filled"), sized by CSS (.icon, 16 px). */
export function icon(id) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(SVG, "use");
  use.setAttribute("href", `#tribe-${id}`);
  svg.append(use);
  return svg;
}
