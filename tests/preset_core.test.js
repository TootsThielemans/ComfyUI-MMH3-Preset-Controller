import assert from "node:assert/strict";
import test from "node:test";

import {
  applyPreset,
  buildPresetMatrix,
  buildUpdatedPresetActions,
  captureNodeAction,
  parseMode,
  resolveTarget,
  sortedPresetNames,
} from "../web/preset_core.js";

function widget(name, value, callback = null) {
  return { name, value, type: "number", options: {}, callback };
}

function node(id, type, widgets = []) {
  return {
    id,
    type,
    comfyClass: type,
    title: type,
    mode: 0,
    properties: { "Node name for S&R": type },
    widgets,
    inputs: [],
    changeMode(value) {
      this.mode = value;
    },
  };
}

test("parses useful ComfyUI modes", () => {
  assert.equal(parseMode("active"), 0);
  assert.equal(parseMode("never"), 2);
  assert.equal(parseMode("bypass"), 4);
});

test("resolves exact IDs and rejects ambiguous type targets", () => {
  const graph = { _nodes: [node(1, "Loader"), node(2, "Loader")] };
  assert.equal(resolveTarget(graph, { id: 2 }).nodes[0].id, 2);
  assert.match(resolveTarget(graph, "Loader").error, /matched 2 nodes/);
});

test("applies defaults before preset overrides", () => {
  const strength = widget("strength_model", 1);
  const lora = node(10, "LoraLoader", [strength]);
  const graph = { _nodes: [lora] };
  const config = {
    presets: {
      Dareties: [
        { target: { id: 10 }, mode: "active", widgets: { strength_model: 0.7 } },
      ],
    },
    defaults: [{ target: { id: 10 }, mode: "bypass" }],
  };

  const result = applyPreset(config, "Dareties", { graph, canvas: {} });
  assert.equal(lora.mode, 0);
  assert.equal(strength.value, 0.7);
  assert.equal(result.changedModes, 0);
  assert.equal(result.changedWidgets, 1);
  assert.deepEqual(result.errors, []);
});

test("falls back to direct assignment when LiteGraph rejects bypass mode", () => {
  const lora = node(11, "LoraLoader");
  lora.changeMode = function (value) {
    if (value === 4) return false;
    this.mode = value;
    return true;
  };
  const graph = {
    _version: 0,
    _nodes: [lora],
    beforeChangeCalls: 0,
    afterChangeCalls: 0,
    changeCalls: 0,
    beforeChange() { this.beforeChangeCalls += 1; },
    afterChange() { this.afterChangeCalls += 1; },
    change() { this.changeCalls += 1; },
  };
  lora.graph = graph;

  const config = {
    presets: { Bypassed: [{ target: { id: 11 }, mode: "bypass" }] },
  };
  const result = applyPreset(config, "Bypassed", { graph, canvas: {} });

  assert.equal(lora.mode, 4);
  assert.equal(result.changedModes, 1);
  assert.equal(graph.beforeChangeCalls, 1);
  assert.equal(graph.afterChangeCalls, 1);
  assert.equal(graph.changeCalls, 1);
  assert.equal(graph._version, 1);
});

test("applies mode after widget callbacks and notifies the owning subgraph", () => {
  const internal = node(12, "InternalLora");
  const strength = widget("strength_model", 1, () => {
    internal.mode = 0;
  });
  internal.widgets = [strength];
  const subgraph = {
    id: "subgraph-mode-test",
    _version: 3,
    _nodes: [internal],
    beforeChangeCalls: 0,
    afterChangeCalls: 0,
    changeCalls: 0,
    beforeChange() { this.beforeChangeCalls += 1; },
    afterChange() { this.afterChangeCalls += 1; },
    change() { this.changeCalls += 1; },
  };
  internal.graph = subgraph;
  internal.changeMode = () => false;
  const wrapper = node(1, "SubgraphWrapper");
  wrapper.subgraph = subgraph;
  const root = {
    _version: 10,
    _nodes: [wrapper],
    changeCalls: 0,
    change() { this.changeCalls += 1; },
  };
  const config = {
    presets: {
      Nested: [{
        target: { graph_id: "subgraph-mode-test", id: 12 },
        mode: "bypass",
        widgets: { strength_model: 0.7 },
      }],
    },
  };

  const result = applyPreset(config, "Nested", { graph: root, canvas: {} });

  assert.equal(strength.value, 0.7);
  assert.equal(internal.mode, 4);
  assert.equal(subgraph.beforeChangeCalls, 1);
  assert.equal(subgraph.afterChangeCalls, 1);
  assert.equal(subgraph.changeCalls, 1);
  assert.equal(subgraph._version, 4);
  assert.equal(root.changeCalls, 1);
  assert.equal(root._version, 11);
  assert.deepEqual(result.errors, []);
});

test("refuses to pretend a linked widget changed the effective input", () => {
  const steps = widget("steps", 8);
  const sampler = node(20, "Sampler", [steps]);
  sampler.inputs = [{ name: "steps", link: 99, widget: { name: "steps" } }];
  const config = { presets: { Test: [{ target: { id: 20 }, widgets: { steps: 10 } }] } };
  const result = applyPreset(config, "Test", { graph: { _nodes: [sampler] }, canvas: {} });
  assert.equal(steps.value, 8);
  assert.match(result.errors[0], /upstream Primitive/);
});

test("captures current serializable unlinked values and bypass state", () => {
  const strength = widget("strength_model", 0.7);
  const hidden = widget("hidden", 123);
  hidden.serialize = false;
  const lora = node(41, "LoraLoaderModelOnly", [strength, hidden]);
  lora.mode = 4;
  const captured = captureNodeAction(lora);

  assert.deepEqual(captured.action, {
    target: { id: 41, type: "LoraLoaderModelOnly" },
    mode: "bypass",
    widgets: { strength_model: 0.7 },
  });
});

test("targets a nested subgraph node by graph ID plus local node ID", () => {
  const nestedStrength = widget("strength_model", 1);
  const nestedLora = node(7, "NestedLora", [nestedStrength]);
  const subgraph = { id: "subgraph-a", _nodes: [nestedLora] };
  nestedLora.graph = subgraph;
  const wrapper = node(7, "SubgraphWrapper");
  wrapper.subgraph = subgraph;
  const root = { _nodes: [wrapper] };

  const config = {
    presets: {
      Nested: [
        {
          target: { graph_id: "subgraph-a", id: 7 },
          mode: "bypass",
          widgets: { strength_model: 0.65 },
        },
      ],
    },
  };
  const result = applyPreset(config, "Nested", { graph: root, canvas: {} });

  assert.equal(wrapper.mode, 0);
  assert.equal(nestedLora.mode, 4);
  assert.equal(nestedStrength.value, 0.65);
  assert.deepEqual(result.errors, []);
});

test("captures a graph-qualified target for an internal node", () => {
  const internal = node(9, "InternalSampler", [widget("steps", 8)]);
  internal.graph = { id: "nested-uuid" };
  const captured = captureNodeAction(internal);
  assert.deepEqual(captured.action.target, {
    graph_id: "nested-uuid",
    id: 9,
    type: "InternalSampler",
  });
});

test("new capture fingerprints prevent an ID from targeting a different node type", () => {
  const replacement = node(41, "DifferentNode", [widget("strength_model", 2)]);
  const config = {
    presets: {
      Test: [{ target: { id: 41, type: "LoraLoaderModelOnly" }, widgets: { strength_model: 0.7 } }],
    },
  };
  const result = applyPreset(config, "Test", { graph: { _nodes: [replacement] }, canvas: {} });
  assert.equal(result.aborted, true);
  assert.equal(replacement.widgets[0].value, 2);
  assert.match(result.errors[0], /matched no nodes/);
});

test("preflight aborts the whole preset instead of applying a valid subset", () => {
  const valid = node(1, "ValidNode", [widget("steps", 8)]);
  const graph = { _nodes: [valid] };
  const config = {
    presets: {
      Broken: [
        { target: { id: 1 }, widgets: { steps: 10 } },
        { target: { id: 999 }, mode: "bypass" },
      ],
    },
  };
  const result = applyPreset(config, "Broken", { graph, canvas: {} });
  assert.equal(result.aborted, true);
  assert.equal(valid.widgets[0].value, 8);
  assert.equal(result.changedWidgets, 0);
});

test("advanced config can retain legacy partial-application behavior", () => {
  const valid = node(1, "ValidNode", [widget("steps", 8)]);
  const graph = { _nodes: [valid] };
  const config = {
    options: { abort_on_error: false },
    presets: {
      Partial: [
        { target: { id: 1 }, widgets: { steps: 10 } },
        { target: { id: 999 }, mode: "bypass" },
      ],
    },
  };
  const result = applyPreset(config, "Partial", { graph, canvas: {} });
  assert.equal(result.aborted, false);
  assert.equal(valid.widgets[0].value, 10);
  assert.equal(result.changedWidgets, 1);
});

test("sorts preset names alphabetically with natural numbers", () => {
  const config = {
    presets: {
      "Turbo/10 step": [],
      Baseline: [],
      "Turbo/6 step": [],
      Dareties: [],
    },
  };
  assert.deepEqual(sortedPresetNames(config), [
    "Baseline",
    "Dareties",
    "Turbo/6 step",
    "Turbo/10 step",
  ]);
});

test("builds an effective matrix grouped by root and subgraph paths", () => {
  const rootLora = node(10, "RootLora", [widget("strength_model", 1)]);
  rootLora.title = "Turbo LoRA";
  const nestedSampler = node(7, "Sampler", [widget("steps", 8)]);
  nestedSampler.title = "Stage Sampler";
  const subgraph = { id: "stage-one", _nodes: [nestedSampler] };
  nestedSampler.graph = subgraph;
  const wrapper = node(2, "SubgraphWrapper");
  wrapper.title = "Stage 1";
  wrapper.subgraph = subgraph;
  const root = { _nodes: [rootLora, wrapper] };
  rootLora.graph = root;
  wrapper.graph = root;

  const config = {
    defaults: [{ target: { id: 10 }, mode: "bypass" }],
    presets: {
      "Turbo/10 step": [
        { target: { id: 10 }, mode: "active", widgets: { strength_model: 1 } },
        { target: { graph_id: "stage-one", id: 7 }, widgets: { steps: 10 } },
      ],
      "Dareties/8 step": [
        { target: { graph_id: "stage-one", id: 7 }, widgets: { steps: 8 } },
      ],
    },
  };

  const matrix = buildPresetMatrix(config, root);
  assert.deepEqual(matrix.presets, ["Dareties/8 step", "Turbo/10 step"]);
  const modeRow = matrix.rows.find((row) => row.nodeLabel.startsWith("Turbo LoRA") && row.field === "mode");
  assert.equal(modeRow.defaultCell.value, "bypass");
  assert.equal(modeRow.cells["Dareties/8 step"].value, "bypass");
  assert.equal(modeRow.cells["Dareties/8 step"].source, "implicit");
  assert.equal(modeRow.cells["Turbo/10 step"].value, "active");

  const stepsRow = matrix.rows.find((row) => row.field === "steps");
  assert.equal(stepsRow.graphPath, "Root › Stage 1");
  assert.equal(stepsRow.cells["Dareties/8 step"].value, 8);
  assert.equal(stepsRow.cells["Turbo/10 step"].value, 10);
  assert.equal(stepsRow.different, true);
  assert.deepEqual(matrix.warnings, []);
});


test("empty preset config is valid before the first preset is saved", () => {
  const config = { defaults: [], presets: {} };
  assert.deepEqual(sortedPresetNames(config), []);
  const matrix = buildPresetMatrix(config, { _nodes: [] });
  assert.deepEqual(matrix.presets, []);
  assert.deepEqual(matrix.rows, []);
});

test("implicitly bypasses nodes managed by other presets while leaving unmanaged nodes untouched", () => {
  const oldNode = node(1, "OldNode", [widget("value", 1)]);
  const laterManaged = node(2, "OptionalPatch", [widget("strength", 0.8)]);
  const neverManaged = node(3, "Unmanaged", [widget("value", 9)]);
  const graph = { _nodes: [oldNode, laterManaged, neverManaged] };
  const config = {
    presets: {
      A: [{ target: { id: 1, type: "OldNode" }, mode: "active" }],
      B: [{ target: { id: 2, type: "OptionalPatch" }, mode: "active" }],
    },
  };

  const result = applyPreset(config, "A", { graph, canvas: {} });
  assert.equal(result.aborted, false);
  assert.equal(oldNode.mode, 0);
  assert.equal(laterManaged.mode, 4);
  assert.equal(neverManaged.mode, 0);
  assert.deepEqual(result.errors, []);
});

test("explicit selected preset state wins over defaults and implicit bypass", () => {
  const patch = node(2, "OptionalPatch");
  patch.mode = 4;
  const graph = { _nodes: [patch] };
  const config = {
    defaults: [{ target: { id: 2 }, mode: "never" }],
    presets: {
      A: [],
      B: [{ target: { id: 2, type: "OptionalPatch" }, mode: "active" }],
    },
  };

  applyPreset(config, "A", { graph, canvas: {} });
  assert.equal(patch.mode, 4, "implicit bypass must override the shared default for an absent managed node");
  applyPreset(config, "B", { graph, canvas: {} });
  assert.equal(patch.mode, 0, "explicit selected preset mode must win last");
});

test("implicit bypass works for graph-qualified subgraph targets", () => {
  const internal = node(7, "InternalPatch");
  const subgraph = { id: "nested-a", _nodes: [internal] };
  internal.graph = subgraph;
  const wrapper = node(10, "SubgraphWrapper");
  wrapper.subgraph = subgraph;
  const rootNode = node(1, "RootNode");
  const root = { _nodes: [rootNode, wrapper] };
  const config = {
    presets: {
      Old: [{ target: { id: 1, type: "RootNode" }, mode: "active" }],
      New: [{ target: { graph_id: "nested-a", id: 7, type: "InternalPatch" }, mode: "active" }],
    },
  };

  const result = applyPreset(config, "Old", { graph: root, canvas: {} });
  assert.equal(result.aborted, false);
  assert.equal(internal.mode, 4);
  assert.equal(wrapper.mode, 0);
});

test("stale target in an unselected preset is a warning, not an apply blocker", () => {
  const current = node(1, "Current");
  const graph = { _nodes: [current] };
  const config = {
    presets: {
      Current: [{ target: { id: 1, type: "Current" }, mode: "active" }],
      Stale: [{ target: { id: 999, type: "Gone" }, mode: "active" }],
    },
  };
  const result = applyPreset(config, "Current", { graph, canvas: {} });
  assert.equal(result.aborted, false);
  assert.equal(result.errors.length, 0);
  assert.match(result.warnings[0], /matched no nodes/);
});

test("updates a selected preset by recapturing existing members and merging new draft nodes", () => {
  const existing = node(1, "Sampler", [widget("steps", 12)]);
  existing.mode = 0;
  const added = node(2, "Patch", [widget("strength", 0.65)]);
  added.mode = 4;
  const graph = { _nodes: [existing, added] };
  const config = {
    presets: {
      Turbo: [{ target: { id: 1, type: "Sampler" }, mode: "active", widgets: { steps: 10 } }],
    },
  };
  const draft = [captureNodeAction(added).action, captureNodeAction(existing).action];

  const updated = buildUpdatedPresetActions(config, "Turbo", graph, draft);
  assert.equal(updated.existingNodes, 1);
  assert.equal(updated.newDraftNodes, 1);
  assert.equal(updated.actions.length, 2, "duplicate existing draft target must replace, not duplicate");
  const sampler = updated.actions.find((action) => action.target.id === 1);
  const patch = updated.actions.find((action) => action.target.id === 2);
  assert.equal(sampler.widgets.steps, 12);
  assert.equal(patch.mode, "bypass");
});

test("updating preserves existing members even when the draft is empty", () => {
  const first = node(1, "First", [widget("value", "now")]);
  const second = node(2, "Second", [widget("value", 3)]);
  const graph = { _nodes: [first, second] };
  const config = {
    presets: {
      Saved: [
        { target: { id: 1, type: "First" }, widgets: { value: "old" } },
        { target: { id: 2, type: "Second" }, widgets: { value: 2 } },
      ],
    },
  };
  const updated = buildUpdatedPresetActions(config, "Saved", graph, []);
  assert.equal(updated.actions.length, 2);
  assert.equal(updated.actions.find((action) => action.target.id === 1).widgets.value, "now");
  assert.equal(updated.actions.find((action) => action.target.id === 2).widgets.value, 3);
});

test("updating refuses to silently drop a deleted or replaced stored target", () => {
  const graph = { _nodes: [node(1, "ReplacementType")] };
  const config = {
    presets: {
      Saved: [{ target: { id: 1, type: "OriginalType" }, mode: "active" }],
    },
  };
  assert.throws(
    () => buildUpdatedPresetActions(config, "Saved", graph, []),
    /stored targets no longer resolve/,
  );
});
