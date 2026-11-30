// Files for search engines and link previews, from the built site:
// - site/sitemap.xml: the start page and every device page (not the forwarding pages of MOVED). Crawlers only read a
//   robots.txt at the host's root, which a project site on github.io can't serve, so the sitemap has to be submitted
//   in Search Console for the site's address.
// - site/media/share/<id>.jpg: a 1200×630 card for og:image, the panel from the first tour shot on the page colour.
//   The covers are 256 px squares, too small for large previews on X, Discord or in messengers.
//
//   node scripts/seo.mjs   (build.mjs runs it at the end; on its own it refreshes both from the committed site)
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { EFFECTS, INSTRUMENTS, ORIGIN } from "./data.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const site = join(root, "site");
export const SHARE_SIZE = [1200, 630];
const SHARE_BG = "0x121116";

export const shareImage = (id) => `media/share/${id}.jpg`;

function writeShareImages(ids) {
  const [w, h] = SHARE_SIZE;
  mkdirSync(join(site, "media", "share"), { recursive: true });
  for (const id of ids) {
    const tour = JSON.parse(readFileSync(join(site, "tours", `${id}.json`), "utf8"));
    const shot = (tour.steps.find((s) => !s.hole) ?? tour.steps[0]).image;
    const fit = `scale=${w - 80}:${h - 70}:force_original_aspect_ratio=decrease`;
    execFileSync("ffmpeg", ["-v", "error", "-y", "-i", join(site, "tours", shot), "-vf", `${fit},pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=${SHARE_BG}`, "-q:v", "3", join(site, shareImage(id))]);
  }
}

function writeSitemap(ids) {
  const today = new Date().toISOString().slice(0, 10);
  const urls = [`${ORIGIN}/`, ...ids.map((id) => `${ORIGIN}/${id}/`)];
  const entries = urls.map((u) => `  <url>\n    <loc>${u}</loc>\n    <lastmod>${today}</lastmod>\n  </url>`).join("\n");
  writeFileSync(join(site, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`);
}

export function writeSeo(ids) {
  writeShareImages(ids);
  writeSitemap(ids);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const ids = [...INSTRUMENTS, ...EFFECTS];
  writeSeo(ids);
  console.log(`seo: sitemap with ${ids.length + 1} pages, ${ids.length} share images`);
}
