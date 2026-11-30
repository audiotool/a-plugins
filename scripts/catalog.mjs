// Every public NXS plugin on Audiotool, from the plugin registry, into scripts/catalog.json: the build makes a page for
// each one. Curated devices (data.mjs) keep their ids; every other plugin gets an id from its name once, and keeps it
// on later runs, so its address never changes.
//
//   node scripts/catalog.mjs
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEVICES, MOVED } from "./data.mjs";

const file = join(dirname(fileURLToPath(import.meta.url)), "catalog.json");
const RPC = "https://rpc.audiotool.com/audiotool.plugin.v1.PluginService/ListPlugins";

async function list(orderBy) {
  const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pageSize: 100, orderBy }) });
  if (!res.ok) throw new Error(`ListPlugins: HTTP ${res.status}`);
  return (await res.json()).plugins ?? [];
}

// The registry pages by neither token nor filter; both orders together cover more than one page would.
const seen = new Map();
for (const order of ["plugin.create_time desc", "plugin.create_time asc", "plugin.num_favorites desc"]) for (const p of await list(order)) seen.set(p.name, p);

const old = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { plugins: [] };
const oldIds = new Map(old.plugins.map((p) => [p.plugin, p.id]));
const curated = new Map(Object.entries(DEVICES).map(([id, d]) => [d.plugin, id]));
const taken = new Set([...Object.keys(DEVICES), ...Object.keys(MOVED), ...oldIds.values()]);
const slug = (s) =>
  s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/ø/g, "o")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "plugin";

const plugins = [...seen.values()]
  .sort((a, b) => a.createTime.localeCompare(b.createTime))
  .map((p) => {
    const plugin = p.name.split("/")[1];
    let id = curated.get(plugin) ?? oldIds.get(plugin);
    if (!id) {
      const base = slug(p.displayName);
      id = base;
      for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
      taken.add(id);
    }
    return {
      id,
      plugin,
      asset: p.currentAsset?.split("/")[1] ?? null,
      name: p.displayName.trim(),
      author: (p.ownerName ?? "").replace(/^users\//, ""),
      type: p.type === "PLUGIN_TYPE_INSTRUMENT" ? "instrument" : "effect",
      description: (p.description ?? "").trim(),
      tags: p.tags ?? [],
      likes: p.numFavorites ?? 0,
      uses: p.numUsages ?? 0,
      created: p.createTime,
      updated: p.updateTime,
      image: p.imageUrl,
    };
  });

writeFileSync(file, JSON.stringify({ note: "Written by scripts/catalog.mjs; ids are kept on later runs.", fetched: new Date().toISOString(), plugins }, null, 2) + "\n");
const byType = plugins.reduce((a, p) => ((a[p.type] = (a[p.type] ?? 0) + 1), a), {});
console.log(`catalog: ${plugins.length} plugins (${byType.instrument ?? 0} instruments, ${byType.effect ?? 0} effects), ${plugins.filter((p) => curated.has(p.plugin)).length} curated`);
