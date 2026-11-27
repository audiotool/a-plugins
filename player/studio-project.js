// A new Audiotool project with one plugin device, built like the Nitida WT template: a project from the WT template
// (mixer, master, send effects, groove and tempo of a fresh Studio project) with the WT device swapped for the plugin
// at the same spot, its note track (instruments) and its cable into the mixer channel. Used by the "Open in
// Audiotool" button (studio.js, with the sound the visitor made) and by scripts/templates.mjs.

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

/** Swaps the WT device of a project made from the WT template for the plugin; returns the new device's entity id. */
export async function placeDevice(client, project, plugin, { name, values, state }) {
  const doc = await client.open(project);
  await doc.start();
  const instrument = plugin.type !== "effect";
  const pluginState = stateBytes(state);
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
      const device = t.createDeviceFromPlugin(plugin, {
        displayName: name,
        positionX,
        positionY,
        parameters: parameterSlots(plugin, values),
        ...(pluginState ? { pluginState } : {}),
      });
      if (instrument) t.create("noteTrack", { player: device.location, orderAmongTracks: order, ...(groove?.entityId ? { groove: t.entities.getEntity(groove.entityId).location } : {}) });
      t.create("desktopAudioCable", { fromSocket: device.fields.audioOutput.location, toSocket: channel.fields.audioInput.location });
      t.update(channel.fields.displayParameters.fields.displayName, name);
      deviceId = device.id;
    });
  } finally {
    await doc.stop();
  }
  return deviceId;
}

/** A new project of the signed-in user with the plugin in it; returns the project's name (`projects/{uuid}`). */
export async function createDeviceProject(client, plugin, { name, values, state, displayName = name }) {
  const created = await client.projects.createProject({ project: { displayName, projectTemplateName: WT_TEMPLATE, copyAllowed: true } });
  if (created instanceof Error) throw created;
  const project = created.project.name;
  await placeDevice(client, project, plugin, { name, values, state });
  return project;
}
