// A new Audiotool project with one plugin device, built like the Nitida WT template: a project from the WT template
// (mixer, master, send effects, groove and tempo of a fresh Studio project) with the WT device swapped for the plugin
// at the same spot, its note track (instruments) and its cable into the mixer channel. Used by the "Open in
// Audiotool" button (studio.js, with the sound the visitor made) and by scripts/templates.mjs.
//
// `source` is a plugin from the registry, or `{ native: id }` for one of Audiotool's own devices (native-device.js):
// that goes in as the native device, with a pattern track instead of a note track where it plays patterns.
import { createNative, createPatternTrack } from "./native-device.js";

export const WT_TEMPLATE = "project-templates/7bb31d7a-5776-4cb5-b107-79a2dfb5dcdb";

/** Studio opens a project made from a template with the template's view: only the desktop, the device at 100 %. */
export const studioUrl = (project) => `https://www.audiotool.com/studio?project=${project.split("/")[1]}&template=${WT_TEMPLATE.split("/")[1]}`;

/** The plugin's default slots with the given normalized values (parameter id → [0, 1]) on top. */
function parameterSlots(plugin, values) {
  const slots = plugin.defaultParameters();
  for (const [id, n] of Object.entries(values ?? {})) {
    const i = Number(id);
    if (Number.isInteger(i) && i >= 0 && i < slots.length && Number.isFinite(n)) slots[i] = Math.min(1, Math.max(0, n));
  }
  return slots;
}

/** The custom state as the device stores it: the JSON text the interface passed to vstSetCustomState. */
function stateBytes(state) {
  if (state === undefined || state === null) return null;
  return new TextEncoder().encode(typeof state === "string" ? state : JSON.stringify(state));
}

/** Left of the effect: room for the audio device that plays the loops into it. */
const LOOP_PLAYER_OFFSET = 400;

/**
 * The loops one after the other on one audio track (at 120 BPM), its audio device cabled into the effect instead of
 * into a mixer channel of its own. `loops` are Audiotool samples: `{ name: "samples/…", durationSeconds }`.
 */
function feedLoops(t, effect, loops) {
  let track = null;
  let position = 0;
  for (const loop of loops) {
    const region = t.insertSample(loop, { sample: { bpm: 120 }, region: { positionTicks: position }, ...(track ? { attachTo: track } : {}) });
    track ??= t.entities.getEntity(region.fields.track.value.entityId);
    position += region.fields.region.fields.durationTicks.value;
  }
  const player = t.entities.getEntity(track.fields.player.value.entityId);
  const cable = t.entities.ofTypes("desktopAudioCable").get().find((c) => c.fields.fromSocket.value.entityId === player.id);
  if (cable) t.removeWithDependencies(t.entities.getEntity(cable.fields.toSocket.value.entityId));
  t.update(player.fields.positionX, effect.fields.positionX.value - LOOP_PLAYER_OFFSET);
  t.update(player.fields.positionY, effect.fields.positionY.value);
  t.update(player.fields.displayName, "Loops");
  t.create("desktopAudioCable", { fromSocket: player.fields.audioOutput.location, toSocket: effect.fields.audioInput.location });
}

/**
 * The device in transaction `t` and the track it wants ("notes", "patterns" or null). A plugin takes normalized
 * `values` by slot, a native device its .fmx's plain values by param id.
 */
function createDevice(t, source, { name, positionX, positionY, values, state }) {
  if (source.native) return createNative(t, source.native, { name, positionX, positionY, values, state });
  const pluginState = stateBytes(state);
  const device = t.createDeviceFromPlugin(source, {
    displayName: name,
    positionX,
    positionY,
    parameters: parameterSlots(source, values),
    ...(pluginState ? { pluginState } : {}),
  });
  return { device, track: source.type !== "effect" ? "notes" : null };
}

/**
 * Swaps the WT device of a project made from the WT template for the device; returns the new device's entity id.
 * An effect gets `loops` (see feedLoops) to work on.
 */
export async function placeDevice(client, project, source, { name, values, state, loops }) {
  const doc = await client.open(project);
  await doc.start();
  let deviceId = null;
  try {
    await doc.modify((t) => {
      const old = t.entities.ofTypes("fmxDevice").getOne();
      if (!old) throw new Error("the WT template has no device");
      const track = t.entities.ofTypes("noteTrack").get().find((n) => n.fields.player.value.entityId === old.id);
      const cable = t.entities.ofTypes("desktopAudioCable").get().find((c) => c.fields.fromSocket.value.entityId === old.id);
      const channel = cable && t.entities.ofTypes("mixerChannel").getEntity(cable.fields.toSocket.value.entityId);
      if (!track || !channel) throw new Error("the WT template has no note track or channel for its device");
      const order = track.fields.orderAmongTracks.value;
      const groove = track.fields.groove.value;
      const positionX = old.fields.positionX.value;
      const positionY = old.fields.positionY.value;
      t.removeWithDependencies(old);
      const { device, track: wants } = createDevice(t, source, { name, positionX, positionY, values, state });
      if (wants === "notes") t.create("noteTrack", { player: device.location, orderAmongTracks: order, ...(groove?.entityId ? { groove: t.entities.getEntity(groove.entityId).location } : {}) });
      if (wants === "patterns") createPatternTrack(t, device, order);
      t.create("desktopAudioCable", { fromSocket: device.fields.audioOutput.location, toSocket: channel.fields.audioInput.location });
      t.update(channel.fields.displayParameters.fields.displayName, name);
      if (!wants && loops?.length) feedLoops(t, device, loops);
      deviceId = device.id;
    });
  } finally {
    await doc.stop();
  }
  return deviceId;
}

/** Below the top edge of the lowest device on the desktop: taller than any NXS interface, so nothing is covered. */
const BELOW_LOWEST = 1300;

const highest = (values, fallback) => (values.length ? Math.max(...values) : fallback);

/**
 * Adds the device to an existing project: below everything on the desktop, with its own mixer channel (last strip)
 * and, for instruments, its own note or pattern track (last track). Returns the new device's entity id.
 */
export async function addDevice(client, project, source, { name, values, state }) {
  const doc = await client.open(project);
  await doc.start();
  let deviceId = null;
  try {
    await doc.modify((t) => {
      const all = t.entities.get();
      const placed = all.filter((e) => typeof e.fields.positionX?.value === "number" && typeof e.fields.positionY?.value === "number");
      const strips = all.map((e) => e.fields.displayParameters?.fields?.orderAmongStrips?.value).filter((v) => typeof v === "number");
      const tracks = all.map((e) => e.fields.orderAmongTracks?.value).filter((v) => typeof v === "number");
      const groove = t.entities.ofTypes("groove").get()[0];
      const { device, track: wants } = createDevice(t, source, {
        name,
        positionX: placed.length ? Math.min(...placed.map((e) => e.fields.positionX.value)) : 0,
        positionY: placed.length ? highest(placed.map((e) => e.fields.positionY.value), 0) + BELOW_LOWEST : 0,
        values,
        state,
      });
      const channel = t.create("mixerChannel", { displayParameters: { orderAmongStrips: highest(strips, -1) + 1, displayName: name } });
      t.create("desktopAudioCable", { fromSocket: device.fields.audioOutput.location, toSocket: channel.fields.audioInput.location });
      if (wants === "notes") t.create("noteTrack", { player: device.location, orderAmongTracks: highest(tracks, -1) + 1, ...(groove ? { groove: groove.location } : {}) });
      if (wants === "patterns") createPatternTrack(t, device, highest(tracks, -1) + 1);
      deviceId = device.id;
    });
  } finally {
    await doc.stop();
  }
  return deviceId;
}

/** The signed-in user's projects, last edited first. */
export async function recentProjects(client, pageSize = 30) {
  const res = await client.projects.listProjects({ pageSize, orderBy: "project.update_time desc" });
  if (res instanceof Error) throw res;
  return res.projects.map((p) => ({ name: p.name, displayName: p.displayName || "Untitled", updated: p.updateTime ? new Date(Number(p.updateTime.seconds) * 1000) : null }));
}

/** Studio with an existing project. */
export const projectUrl = (project) => `https://www.audiotool.com/studio?project=${project.split("/")[1]}`;

/** A new project of the signed-in user with the device in it; returns the project's name (`projects/{uuid}`). */
export async function createDeviceProject(client, source, { name, values, state, loops, displayName = name }) {
  const created = await client.projects.createProject({ project: { displayName, projectTemplateName: WT_TEMPLATE, copyAllowed: true } });
  if (created instanceof Error) throw created;
  const project = created.project.name;
  await placeDevice(client, project, source, { name, values, state, loops });
  return project;
}
