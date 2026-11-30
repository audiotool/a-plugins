// One public Audiotool template per device, built like the Nitida WT template: a project with the plugin in place of the
// WT device (player/studio-project.js), then the template made from that project with the WT template's Studio view:
// only the desktop open, the device in focus at 100 %. An effect gets its three loops (the ones its page plays) on an
// audio track, cabled into it; the loops are uploaded once as unlisted samples (scripts/samples.json). Audiotool's own
// devices go in as the native device, set as their page starts (run scripts/build.mjs first).
//
//   node scripts/templates.mjs                 templates for every device without one (scripts/templates.json)
//   node scripts/templates.mjs --only=cascade  just these (comma-separated); --force makes a new one even if listed
//
// Templates and sample uploads need a personal access token (developer.audiotool.com): AUDIOTOOL_TOKEN, or the macOS
// Keychain entry com.audiotool.a-plugins / pat (security add-generic-password -s com.audiotool.a-plugins -a pat -w).
// Without one the Nitida Stage login is used, which can build the projects but not the templates.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAudiotoolClient } from "@audiotool/nexus";
import { createDiskWasmLoader, createNodeTransport } from "@audiotool/nexus/node";
import { denormalize } from "../player/host.js";
import { placeDevice, WT_TEMPLATE } from "../player/studio-project.js";
import { DEVICES, LOOPS } from "./data.mjs";

const RPC = "https://rpc.audiotool.com";
const here = dirname(fileURLToPath(import.meta.url));
const listFile = join(here, "templates.json");
const samplesFile = join(here, "samples.json");
const loopsDir = join(here, "..", "site", "media", "loops");
const devicesDir = join(here, "..", "site", "play", "devices");
const log = (m) => console.log(`[templates] ${m}`);

const keychain = (service, account) => execFileSync("security", ["find-generic-password", "-s", service, "-a", account, "-w"], { encoding: "utf8" }).trim();

function token() {
  if (process.env.AUDIOTOOL_TOKEN) return process.env.AUDIOTOOL_TOKEN;
  try {
    return keychain("com.audiotool.a-plugins", "pat");
  } catch {}
  const raw = keychain("com.audiotool.lumen-stage.sync", "tokens");
  const t = JSON.parse(raw);
  if (t.expiresAt < Date.now() + 60_000) throw new Error("the Audiotool login has expired: sign in to Nitida Stage again or set AUDIOTOOL_TOKEN");
  return t.accessToken;
}

async function rpc(method, body, bearer) {
  const res = await fetch(`${RPC}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${method}: ${json.code ?? res.status} ${json.message ?? ""}`);
  return json;
}

/** A project from an earlier run that already holds the device (a failed template step leaves it behind). */
async function preparedProject(client, d, source) {
  const found = await client.projects.listProjects({ pageSize: 10, filter: `project.display_name == ${JSON.stringify(`${d.name} · template`)}` });
  if (found instanceof Error) throw found;
  const holds = source.native
    ? (e) => e.fields.audioOutput && e.fields.displayName?.value === d.name
    : (e) => e.entityType === "fmxDevice" && e.fields.pluginAssetName.value === source.assetName;
  for (const p of found.projects) {
    const doc = await client.open(p.name);
    await doc.start();
    const device = doc.queryEntities.get().find(holds);
    await doc.stop();
    if (device) return { project: p.name, deviceId: device.id };
  }
  return null;
}

/** The loop as an Audiotool sample, uploaded on first use: `{ name, durationSeconds }`. */
async function loopSample(client, id) {
  const known = existsSync(samplesFile) ? JSON.parse(readFileSync(samplesFile, "utf8")) : {};
  if (known[id]) return known[id];
  const wav = join(tmpdir(), `a-plugins-loop-${id}.wav`);
  execFileSync("afconvert", ["-f", "WAVE", "-d", "LEI16", join(loopsDir, `${id}.m4a`), wav]);
  const file = new Blob([readFileSync(wav)], { type: "audio/wav" });
  const upload = await client.samples.upload({ file, displayName: `a-plugins: ${LOOPS[id]}`, bpm: 120, kind: "loop", visibility: "unlisted", tags: ["a-plugins"] });
  if (upload instanceof Error) throw upload;
  const ready = await upload.ready;
  if (ready instanceof Error) throw ready;
  known[id] = { name: ready.name, durationSeconds: ready.durationSeconds };
  writeFileSync(samplesFile, JSON.stringify(known, null, 2) + "\n");
  log(`loop ${id}: sample ${ready.name}`);
  return known[id];
}

/**
 * How Audiotool's own device starts on its page (site/play/devices/<id>.json, written by build.mjs): plain values by
 * param id and the custom state, as native-device.js takes them.
 */
function nativeStart(id) {
  const m = JSON.parse(readFileSync(join(devicesDir, `${id}.json`), "utf8"));
  const values = Object.fromEntries(m.params.map((p) => [p.id, m.start?.[p.id] !== undefined ? denormalize(p, m.start[p.id]) : p.default]));
  return { values, state: m.customState };
}

/** The project with the device in place of the WT device; returns the new device's entity id. */
async function buildProject(client, id, d, source) {
  const prepared = await preparedProject(client, d, source);
  if (prepared) return prepared;
  const created = await client.projects.createProject({ project: { displayName: `${d.name} · template`, projectTemplateName: WT_TEMPLATE } });
  if (created instanceof Error) throw created;
  const project = created.project.name;
  const loops = [];
  for (const loop of d.loops ?? []) loops.push(await loopSample(client, loop));
  const deviceId = await placeDevice(client, project, source, { name: d.name, loops, ...(source.native ? nativeStart(id) : {}) });
  return { project, deviceId };
}

const list = existsSync(listFile) ? JSON.parse(readFileSync(listFile, "utf8")) : {};
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7).split(",");
const force = process.argv.includes("--force");
const bearer = token();
const client = await createAudiotoolClient({ auth: { getToken: async () => `Bearer ${bearer}` }, transport: createNodeTransport(), wasm: createDiskWasmLoader() });
const { projectTemplate: wt } = await rpc("audiotool.projecttemplate.v1.ProjectTemplateService/GetProjectTemplate", { name: WT_TEMPLATE });

for (const [id, d] of Object.entries(DEVICES)) {
  if (only && !only.includes(id)) continue;
  if (d.template) {
    list[id] = d.template;
    continue;
  }
  if (list[id] && !force) continue;
  const source = d.local ? { native: id } : await client.plugins.get(`plugins/${d.plugin}`);
  if (source instanceof Error) throw source;
  const { project, deviceId } = await buildProject(client, id, d, source);
  const ui = structuredClone(wt.templateUiState);
  ui.viewState.focusedEntityId = deviceId;
  const { projectTemplate } = await rpc(
    "audiotool.projecttemplate.v1.ProjectTemplateService/CreateProjectTemplate",
    {
      projectTemplate: { copyOfProjectName: project, displayName: d.name, description: d.kind, usage: "PROJECT_TEMPLATE_USAGE_PUBLIC", tags: d.local ? ["device", id] : ["nxs", "plugin", id], templateUiState: ui },
      visualState: { "@type": "type.googleapis.com/google.protobuf.StringValue", value: "{}" },
    },
    bearer,
  );
  list[id] = projectTemplate.name.split("/")[1];
  writeFileSync(listFile, JSON.stringify(list, null, 2) + "\n");
  log(`${id}: template ${list[id]} from ${project} (device ${deviceId}); focus kept: ${projectTemplate.templateUiState?.viewState?.focusedEntityId === deviceId}`);
}
writeFileSync(listFile, JSON.stringify(list, null, 2) + "\n");
process.exit(0);
