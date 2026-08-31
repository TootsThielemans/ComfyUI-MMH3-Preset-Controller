import assert from "node:assert/strict";
import test from "node:test";

import {
  applyPreset,
  buildPresetMatrix,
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
  assert.equal(modeRow.cells["Dareties/8 step"].source, "default");
  assert.equal(modeRow.cells["Turbo/10 step"].value, "active");

  const stepsRow = matrix.rows.find((row) => row.field === "steps");
  assert.equal(stepsRow.graphPath, "Root › Stage 1");
  assert.equal(stepsRow.cells["Dareties/8 step"].value, 8);
  assert.equal(stepsRow.cells["Turbo/10 step"].value, 10);
  assert.equal(stepsRow.different, true);
  assert.deepEqual(matrix.warnings, []);
});
