import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import {
  applyPreset,
  buildPresetMatrix,
  buildUpdatedPresetActions,
  captureNodeAction,
  preparePortableTargets,
  sortedPresetNames,
  validateConfig,
} from "./preset_core.js";

const CONTROLLER_CLASS = "MMH3PresetController";
const EMPTY_PRESET_VALUE = "No presets saved";
const RELOAD_COMMAND = "↻ Reload presets.json + reapply";
const states = new WeakMap();
const captureBuffer = new Map();
let presetMatrixHost = null;

function toast(severity, summary, detail, life = 3500) {
  try {
    app.extensionManager?.toast?.add({ severity, summary, detail, life });
  } catch {
    console.log(`[MM H3 Presets] ${summary}: ${detail}`);
  }
}

function controllerWidget(node) {
  return (node.widgets ?? []).find((widget) => widget?.name === "preset");
}

function presetNameWidget(node) {
  return (node.widgets ?? []).find((widget) => widget?.name === "new_preset_name");
}

function setComboValues(widget, values) {
  widget.options ??= {};
  widget.options.values = values;
}

async function fetchConfig() {
  const url = new URL("./presets.json", import.meta.url);
  url.searchParams.set("_", String(Date.now()));
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status} while loading presets.json`);
  return validateConfig(await response.json());
}

function markGraphChanged(node) {
  app.graph?.change?.();
  app.graph?.setDirtyCanvas?.(true, true);
  node.setDirtyCanvas?.(true, true);
}

function resultDetail(result) {
  const changed = `${result.changedWidgets} widget value${result.changedWidgets === 1 ? "" : "s"}, ${result.changedModes} mode change${result.changedModes === 1 ? "" : "s"}`;
  if (result.aborted) {
    const first = result.errors.slice(0, 3).join("; ");
    const remaining = result.errors.length - Math.min(3, result.errors.length);
    return `No changes applied: preset preflight failed. ${first}${remaining > 0 ? `; plus ${remaining} more (see browser console)` : ""}`;
  }
  if (result.errors.length === 0 && result.warnings.length === 0) return changed;
  const first = [...result.errors, ...result.warnings].slice(0, 3).join("; ");
  const remaining = result.errors.length + result.warnings.length - Math.min(3, result.errors.length + result.warnings.length);
  return `${changed}. ${first}${remaining > 0 ? `; plus ${remaining} more (see browser console)` : ""}`;
}

function applySelected(node, presetName, { quiet = false } = {}) {
  const state = states.get(node);
  if (!state?.config) throw new Error("Preset configuration is not loaded");
  const result = applyPreset(state.config, presetName, {
    graph: app.graph,
    canvas: app.canvas,
  });
  state.lastPreset = presetName;
  markGraphChanged(node);

  if (result.errors.length || result.warnings.length) {
    console.group(`[MM H3 Presets] ${presetName}`);
    for (const message of result.errors) console.error(message);
    for (const message of result.warnings) console.warn(message);
    console.groupEnd();
  }

  if (!quiet) {
    const severity = result.errors.length ? "warn" : "success";
    toast(severity, `Applied: ${presetName}`, resultDetail(result), result.errors.length ? 6500 : 3000);
  }
  return result;
}

async function loadConfig(
  node,
  { reapply = false, initial = false, selectPreset = null } = {},
) {
  const state = states.get(node);
  const widget = controllerWidget(node);
  if (!state || !widget) return;

  const previous = selectPreset ?? state.lastPreset ?? widget.value;
  const config = await fetchConfig();
  const portability = preparePortableTargets(config, app.graph);
  if (portability.warnings.length) {
    console.group("[MM H3 Presets] Portable target preparation");
    for (const message of portability.warnings) console.warn(message);
    console.groupEnd();
  }
  const names = sortedPresetNames(config);
  state.config = config;
  setComboValues(widget, names.length ? [...names, RELOAD_COMMAND] : [EMPTY_PRESET_VALUE, RELOAD_COMMAND]);

  const selected = names.includes(previous) ? previous : (names[0] ?? EMPTY_PRESET_VALUE);
  const hasPreset = names.includes(selected);
  state.suppress = true;
  widget.value = selected;
  state.suppress = false;
  state.lastPreset = hasPreset ? selected : null;
  markGraphChanged(node);

  if (hasPreset && initial && config.options?.apply_on_load === true) {
    applySelected(node, selected, { quiet: true });
  } else if (hasPreset && reapply) {
    applySelected(node, selected);
  }
}

async function postCapturedPreset(name, actions, overwrite = false) {
  const response = await api.fetchApi("/mmh3_preset_controller/presets", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, actions, overwrite }),
  });
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    // The status message below still gives useful diagnostics.
  }
  if (response.status === 409) return { conflict: true, payload };
  if (!response.ok) {
    throw new Error(payload.detail ?? `Could not save preset (HTTP ${response.status})`);
  }
  return { conflict: false, payload };
}

async function confirmDialog(title, message) {
  const confirm = app.extensionManager?.dialog?.confirm;
  if (typeof confirm !== "function") {
    throw new Error("This ComfyUI frontend does not provide the confirmation dialog API");
  }
  return confirm.call(app.extensionManager.dialog, { title, message, type: "default" });
}

async function saveCaptureAsPreset(node) {
  const state = states.get(node);
  const nameWidget = presetNameWidget(node);
  if (!state || !nameWidget || state.saving) return;

  const name = String(nameWidget.value ?? "").trim();
  if (!name) {
    toast("warn", "Preset name required", "Enter a name in the controller's text box first.", 4500);
    return;
  }
  if (captureBuffer.size === 0) {
    toast("warn", "Preset draft is empty", "Add selected nodes to the preset draft first.", 4500);
    return;
  }

  state.saving = true;
  try {
    const actions = [...captureBuffer.values()].map((item) => item.action);
    let result = await postCapturedPreset(name, actions, false);
    if (result.conflict) {
      const overwrite = await confirmDialog(
        "Overwrite preset?",
        `A preset named "${name}" already exists. Overwrite it?`,
      );
      if (!overwrite) return;
      result = await postCapturedPreset(name, actions, true);
    }

    captureBuffer.clear();
    nameWidget.value = "";
    nameWidget.callback?.("");
    await loadConfig(node, { selectPreset: name });
    if (presetMatrixHost) void refreshPresetMatrix(presetMatrixHost);
    toast(
      "success",
      `Saved preset: ${name}`,
      `Saved settings for ${actions.length} node${actions.length === 1 ? "" : "s"}; preset draft cleared.`,
      4000,
    );
  } catch (error) {
    console.error("[MM H3 Presets]", error);
    toast("error", "Could not save preset", error?.message ?? String(error), 7000);
  } finally {
    state.saving = false;
  }
}


async function updateSelectedPreset(node) {
  const state = states.get(node);
  const widget = controllerWidget(node);
  if (!state || !widget || state.updating) return;

  const name = String(state.lastPreset ?? widget.value ?? "").trim();
  if (!name || name === RELOAD_COMMAND || !state.config?.presets?.[name]) {
    toast("warn", "No preset selected", "Select the preset to update first.", 4000);
    return;
  }

  state.updating = true;
  try {
    const draftActions = [...captureBuffer.values()].map((item) => item.action);
    const updated = buildUpdatedPresetActions(state.config, name, app.graph, draftActions);
    const draftText = updated.newDraftNodes > 0
      ? ` plus ${updated.newDraftNodes} new draft node${updated.newDraftNodes === 1 ? "" : "s"}`
      : "";
    const confirmed = await confirmDialog(
      "Update selected preset?",
      `Update "${name}" from ${updated.existingNodes} existing node${updated.existingNodes === 1 ? "" : "s"}${draftText}?`,
    );
    if (!confirmed) return;

    await postCapturedPreset(name, updated.actions, true);
    captureBuffer.clear();
    await loadConfig(node, { selectPreset: name });
    if (presetMatrixHost) void refreshPresetMatrix(presetMatrixHost);

    const skipped = updated.skippedConnected.length + updated.skippedUnserializable.length;
    toast(
      skipped ? "warn" : "success",
      `Updated preset: ${name}`,
      `Recaptured ${updated.existingNodes} existing node${updated.existingNodes === 1 ? "" : "s"}${draftText}; preset draft cleared.${skipped ? ` ${skipped} widget value${skipped === 1 ? " was" : "s were"} skipped.` : ""}`,
      skipped ? 6000 : 4000,
    );
  } catch (error) {
    console.error("[MM H3 Presets]", error);
    toast("error", "Could not update preset", error?.message ?? String(error), 7000);
  } finally {
    state.updating = false;
  }
}

async function deleteSelectedPreset(node) {
  const state = states.get(node);
  const widget = controllerWidget(node);
  if (!state || !widget || state.deleting) return;

  const name = String(state.lastPreset ?? widget.value ?? "").trim();
  if (!name || name === RELOAD_COMMAND || name === EMPTY_PRESET_VALUE || !state.config?.presets?.[name]) {
    toast("warn", "No preset selected", "Select the preset to delete first.", 4000);
    return;
  }

  state.deleting = true;
  try {
    const confirmed = await confirmDialog(
      "Delete preset?",
      `Delete the preset "${name}"? This removes it from presets.json.`,
    );
    if (!confirmed) return;

    const response = await api.fetchApi("/mmh3_preset_controller/presets", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    let payload = {};
    try {
      payload = await response.json();
    } catch {
      // The HTTP status below still gives a useful diagnostic.
    }
    if (!response.ok) {
      throw new Error(payload.detail ?? `Could not delete preset (HTTP ${response.status})`);
    }

    state.lastPreset = null;
    await loadConfig(node);
    if (presetMatrixHost) void refreshPresetMatrix(presetMatrixHost);
    toast("success", `Deleted preset: ${name}`, "The dropdown has been refreshed.", 3500);
  } catch (error) {
    console.error("[MM H3 Presets]", error);
    toast("error", "Could not delete preset", error?.message ?? String(error), 7000);
  } finally {
    state.deleting = false;
  }
}

function isController(node) {
  return node?.comfyClass === CONTROLLER_CLASS || node?.type === CONTROLLER_CLASS;
}

function selectedNodes(fallbackNode) {
  const selected = app.canvas?.selected_nodes;
  let nodes = [];
  if (selected instanceof Map) nodes = [...selected.values()];
  else if (Array.isArray(selected)) nodes = selected;
  else if (selected && typeof selected === "object") nodes = Object.values(selected);

  nodes = nodes.filter((node) => node && !isController(node));
  if (!nodes.includes(fallbackNode)) return isController(fallbackNode) ? nodes : [fallbackNode];
  return nodes.sort((a, b) => Number(a.id) - Number(b.id));
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  document.execCommand("copy");
  area.remove();
}

async function copyActions(nodes) {
  const captured = nodes.map((current) => captureNodeAction(current, app.graph));
  const actions = captured.map((item) => item.action);
  await copyText(JSON.stringify(actions, null, 2));

  const connected = captured.flatMap((item) => item.skippedConnected);
  const unserializable = captured.flatMap((item) => item.skippedUnserializable);
  const skipped = connected.length + unserializable.length;
  const detail = skipped
    ? `Copied settings for ${actions.length} node${actions.length === 1 ? "" : "s"}; skipped ${skipped} connected/non-JSON widget${skipped === 1 ? "" : "s"}. Select the upstream Primitive/value nodes for connected settings.`
    : `Copied preset settings for ${actions.length} node${actions.length === 1 ? "" : "s"} to the clipboard.`;
  toast(skipped ? "warn" : "success", "Copied preset settings", detail, skipped ? 6000 : 3000);
}

function captureKey(action) {
  const target = action.target ?? {};
  if (target.preset_id) return `portable:${target.preset_id}`;
  return `${target.graph_id ?? "root"}:${target.id}`;
}

function addActionsToBuffer(nodes) {
  const captured = nodes.map((current) => captureNodeAction(current, app.graph));
  for (const item of captured) {
    captureBuffer.set(captureKey(item.action), item);
  }
  const skipped = captured.reduce(
    (count, item) => count + item.skippedConnected.length + item.skippedUnserializable.length,
    0,
  );
  const detail = `Added/updated ${captured.length} node${captured.length === 1 ? "" : "s"}; preset draft now contains ${captureBuffer.size}.` +
    (skipped ? ` Skipped ${skipped} connected/non-JSON widget${skipped === 1 ? "" : "s"}.` : "");
  toast(skipped ? "warn" : "success", "Added to preset draft", detail, skipped ? 5500 : 3000);
}

async function copyCaptureBuffer() {
  if (captureBuffer.size === 0) {
    toast("warn", "Preset draft is empty", "Add selected nodes from one or more graph levels first.", 4000);
    return;
  }
  const items = [...captureBuffer.values()];
  await copyText(JSON.stringify(items.map((item) => item.action), null, 2));
  const skipped = items.reduce(
    (count, item) => count + item.skippedConnected.length + item.skippedUnserializable.length,
    0,
  );
  toast(
    skipped ? "warn" : "success",
    "Copied preset draft",
    `Copied settings for ${items.length} node${items.length === 1 ? "" : "s"} across graph levels.` +
      (skipped ? ` ${skipped} connected/non-JSON widget${skipped === 1 ? " was" : "s were"} skipped.` : ""),
    skipped ? 5500 : 3000,
  );
}

function matrixValue(value) {
  if (value === undefined) return "undefined";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function styledElement(tag, styles = {}) {
  const element = document.createElement(tag);
  Object.assign(element.style, styles);
  return element;
}

function matrixCell(cell) {
  const td = styledElement("td", {
    borderBottom: "1px solid var(--border-color, #444)",
    padding: "5px 8px",
    whiteSpace: "nowrap",
    maxWidth: "260px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    color: ["default", "implicit"].includes(cell?.source) ? "var(--fg-color-muted, #999)" : "inherit",
    fontStyle: ["default", "implicit"].includes(cell?.source) ? "italic" : "normal",
  });
  if (!cell) {
    td.textContent = "—";
    td.style.color = "var(--fg-color-muted, #777)";
    td.title = "Untouched by defaults and this preset; the live canvas value remains in effect.";
    return td;
  }
  td.textContent = matrixValue(cell.value);
  const sourceLabel = cell.source === "default"
    ? "inherited from defaults"
    : cell.source === "implicit"
      ? "implicit bypass: managed by another preset"
      : "preset override";
  td.title = `${td.textContent} (${sourceLabel})`;
  return td;
}

function renderMatrixTable(container, matrix, differencesOnly) {
  container.replaceChildren();
  const visibleRows = differencesOnly ? matrix.rows.filter((row) => row.different) : matrix.rows;
  if (visibleRows.length === 0) {
    const empty = styledElement("div", { padding: "16px", opacity: "0.75" });
    empty.textContent = matrix.rows.length
      ? "No differing preset fields. Turn off Differences only to show all touched fields."
      : "No saved preset settings resolve to nodes in the current workflow.";
    container.appendChild(empty);
    return;
  }

  const scroller = styledElement("div", { overflow: "auto", height: "100%" });
  const table = styledElement("table", {
    borderCollapse: "collapse",
    minWidth: "100%",
    width: "max-content",
    fontSize: "12px",
  });
  const thead = document.createElement("thead");
  const header = document.createElement("tr");
  for (const label of ["Node", "Field", "Defaults", ...matrix.presets]) {
    const th = styledElement("th", {
      position: "sticky",
      top: "0",
      zIndex: "2",
      background: "var(--comfy-menu-bg, #222)",
      borderBottom: "1px solid var(--border-color, #555)",
      padding: "6px 8px",
      textAlign: "left",
      whiteSpace: "nowrap",
    });
    th.textContent = label;
    header.appendChild(th);
  }
  thead.appendChild(header);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  let previousPath = null;
  for (const row of visibleRows) {
    if (row.graphPath !== previousPath) {
      previousPath = row.graphPath;
      const graphRow = document.createElement("tr");
      const graphCell = styledElement("td", {
        background: "var(--comfy-input-bg, #303030)",
        borderBottom: "1px solid var(--border-color, #555)",
        padding: "6px 8px",
        fontWeight: "600",
      });
      graphCell.colSpan = 3 + matrix.presets.length;
      graphCell.textContent = row.graphPath;
      graphRow.appendChild(graphCell);
      tbody.appendChild(graphRow);
    }

    const tr = document.createElement("tr");
    const nodeCell = matrixCell({ value: `${row.nodeLabel}  #${row.nodeId}`, source: "preset" });
    const fieldCell = matrixCell({ value: row.field, source: "preset" });
    tr.append(nodeCell, fieldCell, matrixCell(row.defaultCell));
    for (const presetName of matrix.presets) tr.appendChild(matrixCell(row.cells[presetName]));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  scroller.appendChild(table);
  container.appendChild(scroller);
}

async function refreshPresetMatrix(host) {
  host.replaceChildren();
  const shell = styledElement("div", {
    height: "100%",
    minHeight: "180px",
    display: "flex",
    flexDirection: "column",
    color: "var(--fg-color, inherit)",
  });
  const toolbar = styledElement("div", {
    display: "flex",
    alignItems: "center",
    gap: "12px",
    padding: "7px 10px",
    borderBottom: "1px solid var(--border-color, #444)",
    flex: "0 0 auto",
  });
  const title = styledElement("strong");
  title.textContent = "Preset Matrix";
  const refresh = document.createElement("button");
  refresh.textContent = "Refresh";
  const differenceLabel = styledElement("label", {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
  });
  const differences = document.createElement("input");
  differences.type = "checkbox";
  differences.checked = true;
  differenceLabel.append(differences, document.createTextNode("Differences only"));
  const status = styledElement("span", { opacity: "0.72", marginLeft: "auto" });
  toolbar.append(title, refresh, differenceLabel, status);
  const content = styledElement("div", { flex: "1 1 auto", minHeight: "0" });
  shell.append(toolbar, content);
  host.appendChild(shell);

  try {
    const config = await fetchConfig();
    const matrix = buildPresetMatrix(config, app.graph);
    status.textContent = `${matrix.presets.length} preset${matrix.presets.length === 1 ? "" : "s"}, ${matrix.rows.length} touched field${matrix.rows.length === 1 ? "" : "s"}`;
    const draw = () => renderMatrixTable(content, matrix, differences.checked);
    differences.addEventListener("change", draw);
    refresh.addEventListener("click", () => refreshPresetMatrix(host));
    draw();

    if (matrix.warnings.length) {
      const warning = styledElement("details", {
        padding: "5px 10px",
        borderTop: "1px solid var(--border-color, #444)",
        color: "var(--error-text, #e0a050)",
        flex: "0 0 auto",
      });
      const summary = document.createElement("summary");
      summary.textContent = `${matrix.warnings.length} unresolved or invalid target warning${matrix.warnings.length === 1 ? "" : "s"}`;
      const list = document.createElement("ul");
      for (const message of matrix.warnings) {
        const item = document.createElement("li");
        item.textContent = message;
        list.appendChild(item);
      }
      warning.append(summary, list);
      shell.appendChild(warning);
    }
  } catch (error) {
    console.error("[MM H3 Presets] Could not build preset matrix", error);
    content.textContent = `Could not build preset matrix: ${error?.message ?? error}`;
    content.style.padding = "16px";
  }
}

app.registerExtension({
  name: "mmh3.preset_controller",

  bottomPanelTabs: [
    {
      id: "mmh3-preset-matrix",
      title: "Preset Matrix",
      icon: "pi pi-table",
      type: "custom",
      render: (element) => {
        presetMatrixHost = element;
        void refreshPresetMatrix(element);
        return () => {
          if (presetMatrixHost === element) presetMatrixHost = null;
        };
      },
    },
  ],

  async nodeCreated(node) {
    if (!isController(node)) return;
    const widget = controllerWidget(node);
    if (!widget || states.has(node)) return;
    widget.label = "Preset";
    const nameWidget = presetNameWidget(node);
    if (nameWidget) nameWidget.label = "New preset name";

    const state = {
      config: null,
      lastPreset: widget.value,
      suppress: false,
      saving: false,
      updating: false,
      deleting: false,
      originalCallback: widget.callback,
    };
    states.set(node, state);

    const saveButton = node.addWidget(
      "button",
      "Save draft as preset",
      null,
      async () => saveCaptureAsPreset(node),
      { serialize: false },
    );
    saveButton.serialize = false;
    const updateButton = node.addWidget(
      "button",
      "Update selected preset",
      null,
      async () => updateSelectedPreset(node),
      { serialize: false },
    );
    updateButton.serialize = false;
    const deleteButton = node.addWidget(
      "button",
      "Delete selected preset",
      null,
      async () => deleteSelectedPreset(node),
      { serialize: false },
    );
    deleteButton.serialize = false;
    const computedSize = node.computeSize?.();
    if (computedSize && node.setSize) {
      node.setSize([
        Math.max(node.size?.[0] ?? 0, computedSize[0]),
        Math.max(node.size?.[1] ?? 0, computedSize[1]),
      ]);
    }

    widget.callback = async function (value) {
      state.originalCallback?.apply(this, arguments);
      if (state.suppress) return;
      try {
        if (value === RELOAD_COMMAND) {
          await loadConfig(node, { reapply: true });
          if (presetMatrixHost) void refreshPresetMatrix(presetMatrixHost);
          return;
        }
        if (value === EMPTY_PRESET_VALUE) {
          state.lastPreset = null;
          return;
        }
        applySelected(node, value);
      } catch (error) {
        console.error("[MM H3 Presets]", error);
        toast("error", "MM H3 preset error", error?.message ?? String(error), 7000);
      }
    };

    try {
      await loadConfig(node, { initial: true });
    } catch (error) {
      console.error("[MM H3 Presets]", error);
      toast("error", "Could not load MM H3 presets", error?.message ?? String(error), 7000);
    }
  },

  getNodeMenuItems(node) {
    if (!node || isController(node)) return [];
    return [
      null,
      {
        content: "MM H3 presets",
        submenu: {
          options: [
            {
              content: "Copy this node's preset settings",
              callback: async () => copyActions([node]),
            },
            {
              content: "Copy selected nodes' preset settings",
              callback: async () => copyActions(selectedNodes(node)),
            },
            null,
            {
              content: "Add selected nodes to preset draft",
              callback: async () => addActionsToBuffer(selectedNodes(node)),
            },
            {
              content: `Copy preset draft (${captureBuffer.size} nodes)`,
              callback: async () => copyCaptureBuffer(),
            },
            {
              content: "Clear preset draft",
              callback: async () => {
                captureBuffer.clear();
                toast("info", "Preset draft cleared", "The preset draft is empty.", 2500);
              },
            },
          ],
        },
      },
    ];
  },
});
