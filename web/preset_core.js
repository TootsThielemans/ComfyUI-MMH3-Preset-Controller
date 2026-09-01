const PORTABLE_TARGET_PROPERTY = "MMH3 Preset Target ID";
const LEGACY_TARGETS_PROPERTY = "MMH3 Legacy Preset Targets";

const MODE_NAMES = new Map([
  ["active", 0],
  ["always", 0],
  ["enable", 0],
  ["enabled", 0],
  ["on", 0],
  ["never", 2],
  ["mute", 2],
  ["muted", 2],
  ["bypass", 4],
  ["disable", 4],
  ["disabled", 4],
  ["off", 4],
]);

export function modeName(mode) {
  if (Number(mode) === 4) return "bypass";
  if (Number(mode) === 2) return "never";
  return "active";
}

export function parseMode(value) {
  if (value === undefined || value === null) return null;
  if ([0, 2, 4].includes(Number(value))) return Number(value);
  const parsed = MODE_NAMES.get(String(value).trim().toLowerCase());
  if (parsed === undefined) {
    throw new Error(`Unknown node mode: ${JSON.stringify(value)}`);
  }
  return parsed;
}

function graphNodes(graph) {
  if (Array.isArray(graph?.nodes)) return graph.nodes;
  if (Array.isArray(graph?._nodes)) return graph._nodes;
  return [];
}

function graphId(graph) {
  const value = graph?.id;
  return value === undefined || value === null || value === "" ? null : String(value);
}

function ownerGraph(node, rootGraph) {
  return node?.graph ?? rootGraph ?? null;
}

function qualifiedNodeKey(node, rootGraph) {
  return `${graphId(ownerGraph(node, rootGraph)) ?? "root"}:${node.id}`;
}

function graphEntries(rootGraph, recursive = false) {
  const entries = [];
  const visited = new Set();

  function walk(graph) {
    if (!graph || visited.has(graph)) return;
    visited.add(graph);
    for (const node of graphNodes(graph)) {
      entries.push({ node, graph });
      if (recursive && node?.subgraph) walk(node.subgraph);
    }
  }

  walk(rootGraph);
  return entries;
}

function byId(a, b) {
  const an = Number(a?.id);
  const bn = Number(b?.id);
  if (Number.isFinite(an) && Number.isFinite(bn)) return an - bn;
  return String(a?.id).localeCompare(String(b?.id));
}

function nodeType(node) {
  return node?.type ?? node?.comfyClass;
}

function searchName(node) {
  return node?.properties?.["Node name for S&R"];
}

function storedPortableTargetId(node) {
  const value = node?.properties?.[PORTABLE_TARGET_PROPERTY];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function storedLegacyTargetAliases(node) {
  const value = node?.properties?.[LEGACY_TARGETS_PROPERTY];
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string" && value) return [value];
  return [];
}

function newPortableTargetId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `mmh3-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

function markPropertyChange(node, rootGraph = null) {
  const graph = ownerGraph(node, rootGraph);
  graph?.change?.();
  graph?.setDirtyCanvas?.(true, true);
  if (rootGraph && graph && rootGraph !== graph) {
    rootGraph.change?.();
    rootGraph.setDirtyCanvas?.(true, true);
  }
  node?.setDirtyCanvas?.(true, true);
}

function ensurePortableTargetId(node, rootGraph = null) {
  const existing = storedPortableTargetId(node);
  if (existing) return existing;
  node.properties ??= {};
  const created = newPortableTargetId();
  node.properties[PORTABLE_TARGET_PROPERTY] = created;
  markPropertyChange(node, rootGraph);
  return created;
}

function legacyTargetAlias(selector) {
  if (!selector || typeof selector !== "object" || Array.isArray(selector)) return null;
  if (selector.id === undefined) return null;
  const graph = selector.graph_id ?? selector.graph;
  if (graph === "*") return null;
  const unsupported = ["locator", "title", "search_name", "properties", "index", "all", "recursive"]
    .some((key) => selector[key] !== undefined);
  if (unsupported) return null;
  return `legacy:${JSON.stringify({
    graph_id: graph === undefined || graph === null || graph === "" ? null : String(graph),
    id: String(selector.id),
    type: selector.type === undefined ? null : String(selector.type),
  })}`;
}

function addLegacyTargetAlias(node, alias, rootGraph = null) {
  if (!alias) return false;
  const current = storedLegacyTargetAliases(node);
  if (current.includes(alias)) return false;
  node.properties ??= {};
  node.properties[LEGACY_TARGETS_PROPERTY] = [...current, alias];
  markPropertyChange(node, rootGraph);
  return true;
}

function propertyMatches(node, expected) {
  if (!expected || typeof expected !== "object" || Array.isArray(expected)) {
    return true;
  }
  return Object.entries(expected).every(
    ([key, value]) => node?.properties?.[key] === value,
  );
}

function selectObjectTarget(rootGraph, selector) {
  const requestedPortableId = selector.preset_id;
  if (requestedPortableId !== undefined) {
    let matches = graphEntries(rootGraph, true)
      .map(({ node }) => node)
      .filter((node) => storedPortableTargetId(node) === String(requestedPortableId))
      .filter((node) => {
        if (
          selector.type !== undefined &&
          nodeType(node) !== selector.type &&
          node.comfyClass !== selector.type
        ) return false;
        return true;
      });
    matches.sort(byId);
    if (matches.length > 1) {
      return {
        nodes: [],
        error: `Portable preset target ${JSON.stringify(requestedPortableId)} matched ${matches.length} nodes; the block was probably duplicated in the same workflow`,
      };
    }
    if (matches.length === 0) {
      return { nodes: [], error: `Portable preset target ${JSON.stringify(requestedPortableId)} matched no nodes` };
    }
    return { nodes: matches, error: null };
  }

  const alias = legacyTargetAlias(selector);
  if (alias) {
    let portableMatches = graphEntries(rootGraph, true)
      .map(({ node }) => node)
      .filter((node) => storedLegacyTargetAliases(node).includes(alias));
    portableMatches.sort(byId);
    if (portableMatches.length > 1) {
      return {
        nodes: [],
        error: `Legacy preset target ${JSON.stringify(selector)} matched ${portableMatches.length} copied nodes; the same preset block appears more than once`,
      };
    }
    if (portableMatches.length === 1) return { nodes: portableMatches, error: null };
  }

  const requestedGraphId = selector.graph_id ?? selector.graph;
  const recursive = selector.recursive === true || requestedGraphId !== undefined;
  let entries = graphEntries(rootGraph, recursive);

  if (selector.locator !== undefined) {
    const locator = String(selector.locator);
    entries = entries.filter(({ node, graph }) => {
      const owner = graphId(graph);
      const nodeLocator = owner ? `${owner}:${node.id}` : String(node.id);
      return nodeLocator === locator;
    });
  }

  if (requestedGraphId !== undefined && requestedGraphId !== "*") {
    entries = entries.filter(({ graph }) => graphId(graph) === String(requestedGraphId));
  }

  let matches = entries.map(({ node }) => node).filter((node) => {
    if (selector.id !== undefined && String(node.id) !== String(selector.id)) return false;
    if (selector.title !== undefined && node.title !== selector.title) return false;
    if (selector.search_name !== undefined && searchName(node) !== selector.search_name) return false;
    if (
      selector.type !== undefined &&
      nodeType(node) !== selector.type &&
      node.comfyClass !== selector.type
    ) {
      return false;
    }
    if (!propertyMatches(node, selector.properties)) return false;
    return true;
  });

  matches.sort(byId);
  if (selector.index !== undefined) {
    const selected = matches[Number(selector.index)];
    matches = selected ? [selected] : [];
  }

  if (!selector.all && matches.length > 1) {
    return {
      nodes: [],
      error: `Target ${JSON.stringify(selector)} matched ${matches.length} nodes; add an id, index, or all:true`,
    };
  }
  if (matches.length === 0) {
    return { nodes: [], error: `Target ${JSON.stringify(selector)} matched no nodes` };
  }
  return { nodes: matches, error: null };
}

export function resolveTarget(graph, target) {
  const nodes = graphNodes(graph);

  if (typeof target === "number") {
    return selectObjectTarget(graph, { id: target });
  }

  if (target && typeof target === "object" && !Array.isArray(target)) {
    return selectObjectTarget(graph, target);
  }

  if (typeof target !== "string" || !target.trim()) {
    return { nodes: [], error: `Invalid target: ${JSON.stringify(target)}` };
  }

  const key = target.trim();
  const tiers = [
    nodes.filter((node) => node.title === key),
    nodes.filter((node) => searchName(node) === key),
    nodes.filter((node) => nodeType(node) === key || node.comfyClass === key),
  ];
  const matches = tiers.find((tier) => tier.length > 0) ?? [];

  if (matches.length === 0) {
    return { nodes: [], error: `Target ${JSON.stringify(key)} matched no nodes` };
  }
  if (matches.length > 1) {
    return {
      nodes: [],
      error: `Target ${JSON.stringify(key)} matched ${matches.length} nodes; use {"id": ...} for an exact target`,
    };
  }
  return { nodes: matches, error: null };
}

function connectedWidgetNames(node) {
  const names = new Set();
  for (const input of node?.inputs ?? []) {
    if (input?.link === null || input?.link === undefined) continue;
    const name = input?.widget?.name ?? input?.name;
    if (name) names.add(name);
  }
  return names;
}

function sameValue(left, right) {
  if (Object.is(left, right)) return true;
  if (left && right && typeof left === "object" && typeof right === "object") {
    try {
      return JSON.stringify(left) === JSON.stringify(right);
    } catch {
      return false;
    }
  }
  return false;
}

function beginGraphChange(node, context, result) {
  const graph = ownerGraph(node, context.graph);
  if (!graph || result.changedGraphs.has(graph)) return;
  graph.beforeChange?.(node);
  result.changedGraphs.add(graph);
}

function setWidgetValue(node, widget, value, context, result) {
  if (!widget) return;
  if (connectedWidgetNames(node).has(widget.name)) {
    result.errors.push(
      `Node ${node.id} widget ${JSON.stringify(widget.name)} is connected; target its upstream Primitive/value node instead`,
    );
    return;
  }
  if (sameValue(widget.value, value)) return;

  beginGraphChange(node, context, result);
  widget.value = value;
  result.changedWidgets += 1;
  result.changedNodeIds.add(qualifiedNodeKey(node, context.graph));

  if (typeof widget.callback === "function") {
    try {
      widget.callback.call(
        widget,
        value,
        context.canvas,
        node,
        context.canvas?.graph_mouse,
        undefined,
      );
    } catch (error) {
      result.warnings.push(
        `Node ${node.id} widget ${JSON.stringify(widget.name)} changed, but its callback failed: ${error?.message ?? error}`,
      );
    }
  }
}

function resolveActionNodes(graph, action, result) {
  const selectors = Array.isArray(action.targets) ? action.targets : [action.target];
  const found = [];
  const seen = new Set();

  for (const selector of selectors) {
    const resolved = resolveTarget(graph, selector);
    if (resolved.error) {
      result.errors.push(resolved.error);
      continue;
    }
    for (const node of resolved.nodes) {
      const key = qualifiedNodeKey(node, graph);
      if (!seen.has(key)) {
        seen.add(key);
        found.push(node);
      }
    }
  }
  return found;
}

function applyNodeMode(node, mode, context, result) {
  if (Number(node.mode ?? 0) === mode) return;

  beginGraphChange(node, context, result);
  let changeModeError = null;
  if (typeof node.changeMode === "function") {
    try {
      node.changeMode(mode);
    } catch (error) {
      changeModeError = error;
    }
  }

  // Current LiteGraph rejects BYPASS (4) in changeMode(), even though ComfyUI
  // serializes and executes mode 4. Verify the result and assign the mode
  // directly when that API leaves it unchanged.
  if (Number(node.mode ?? 0) !== mode) {
    try {
      node.mode = mode;
    } catch (error) {
      result.errors.push(
        `Node ${node.id}: could not set mode ${mode}: ${error?.message ?? error}`,
      );
      return;
    }
  }

  if (Number(node.mode ?? 0) !== mode) {
    result.errors.push(`Node ${node.id}: requested mode ${mode} did not stick`);
    return;
  }
  if (changeModeError) {
    result.warnings.push(
      `Node ${node.id}: changeMode failed, so the mode was assigned directly: ${changeModeError?.message ?? changeModeError}`,
    );
  }
  result.changedModes += 1;
  result.changedNodeIds.add(qualifiedNodeKey(node, context.graph));
}

function finishGraphChanges(context, result) {
  for (const graph of result.changedGraphs) {
    if (Number.isFinite(graph?._version)) graph._version += 1;
    graph.afterChange?.();
    graph.change?.();
    graph.setDirtyCanvas?.(true, true);
  }

  // An internal graph owns its nodes, but the root graph owns prompt
  // serialization. Make sure both layers observe an internal change.
  if (result.changedGraphs.size > 0 && context.graph && !result.changedGraphs.has(context.graph)) {
    if (Number.isFinite(context.graph._version)) context.graph._version += 1;
    context.graph.change?.();
    context.graph.setDirtyCanvas?.(true, true);
  }
  context.canvas?.setDirty?.(true, true);
}

function actionsFrom(value) {
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value.actions)) return value.actions;
  return [];
}


function nodeKey(node, rootGraph) {
  return qualifiedNodeKey(node, rootGraph);
}

function resolvedNodesForActions(rootGraph, actions, warnings = null) {
  const byKey = new Map();
  for (const action of actionsFrom(actions)) {
    if (!action || typeof action !== "object" || Array.isArray(action)) continue;
    const selectors = Array.isArray(action.targets) ? action.targets : [action.target];
    for (const selector of selectors) {
      if (selector === undefined) continue;
      const resolved = resolveTarget(rootGraph, selector);
      if (resolved.error) {
        if (warnings) warnings.push(resolved.error);
        continue;
      }
      for (const current of resolved.nodes) {
        byKey.set(nodeKey(current, rootGraph), current);
      }
    }
  }
  return byKey;
}

export function buildUpdatedPresetActions(config, presetName, rootGraph, draftActions = []) {
  validateConfig(config);
  if (!(presetName in config.presets)) {
    throw new Error(`Preset ${JSON.stringify(presetName)} does not exist`);
  }

  const existingNodes = new Map();
  const errors = [];
  for (const action of actionsFrom(config.presets[presetName])) {
    if (!action || typeof action !== "object" || Array.isArray(action)) {
      errors.push("Stored preset contains an invalid action");
      continue;
    }
    const selectors = Array.isArray(action.targets) ? action.targets : [action.target];
    if (selectors.length === 0 || selectors[0] === undefined) {
      errors.push("Stored preset action has no target or targets");
      continue;
    }
    for (const selector of selectors) {
      const resolved = resolveTarget(rootGraph, selector);
      if (resolved.error) {
        errors.push(resolved.error);
        continue;
      }
      for (const current of resolved.nodes) existingNodes.set(nodeKey(current, rootGraph), current);
    }
  }
  if (errors.length) {
    throw new Error(`Cannot update ${JSON.stringify(presetName)} because stored targets no longer resolve: ${errors.join("; ")}`);
  }

  const merged = new Map();
  const skippedConnected = [];
  const skippedUnserializable = [];
  for (const [key, current] of existingNodes) {
    const captured = captureNodeAction(current, rootGraph);
    merged.set(key, captured.action);
    skippedConnected.push(...captured.skippedConnected.map((name) => `${key}:${name}`));
    skippedUnserializable.push(...captured.skippedUnserializable.map((name) => `${key}:${name}`));
  }

  let newDraftNodes = 0;
  for (const draft of actionsFrom(draftActions)) {
    if (!draft || typeof draft !== "object" || Array.isArray(draft)) continue;
    const selectors = Array.isArray(draft.targets) ? draft.targets : [draft.target];
    for (const selector of selectors) {
      if (selector === undefined) continue;
      const resolved = resolveTarget(rootGraph, selector);
      if (resolved.error) throw new Error(`Cannot merge preset draft: ${resolved.error}`);
      for (const current of resolved.nodes) {
        const key = nodeKey(current, rootGraph);
        if (!merged.has(key)) newDraftNodes += 1;
        const captured = captureNodeAction(current, rootGraph);
        merged.set(key, captured.action);
        skippedConnected.push(...captured.skippedConnected.map((name) => `${key}:${name}`));
        skippedUnserializable.push(...captured.skippedUnserializable.map((name) => `${key}:${name}`));
      }
    }
  }

  return {
    actions: [...merged.values()],
    existingNodes: existingNodes.size,
    newDraftNodes,
    skippedConnected,
    skippedUnserializable,
  };
}

export function preparePortableTargets(config, rootGraph) {
  validateConfig(config);
  let taggedNodes = 0;
  const warnings = [];
  const seen = new Set();
  const collections = [actionsFrom(config.defaults), ...Object.values(config.presets).map(actionsFrom)];

  for (const actions of collections) {
    for (const action of actions) {
      if (!action || typeof action !== "object" || Array.isArray(action)) continue;
      const selectors = Array.isArray(action.targets) ? action.targets : [action.target];
      for (const selector of selectors) {
        const alias = legacyTargetAlias(selector);
        if (!alias) continue;
        const resolved = selectObjectTarget(rootGraph, selector);
        if (resolved.error) {
          warnings.push(resolved.error);
          continue;
        }
        for (const current of resolved.nodes) {
          const key = nodeKey(current, rootGraph);
          const stampKey = `${key}:${alias}`;
          if (seen.has(stampKey)) continue;
          seen.add(stampKey);
          if (addLegacyTargetAlias(current, alias, rootGraph)) taggedNodes += 1;
        }
      }
    }
  }

  return { taggedNodes, warnings: [...new Set(warnings)] };
}

export function sortedPresetNames(config) {
  validateConfig(config);
  return Object.keys(config.presets).sort((left, right) =>
    left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" }),
  );
}

function graphBreadcrumbMap(rootGraph) {
  const paths = new Map();
  const visited = new Set();

  function walk(graph, path) {
    if (!graph || visited.has(graph)) return;
    visited.add(graph);
    paths.set(graph, path);
    for (const current of graphNodes(graph)) {
      if (!current?.subgraph) continue;
      const label = String(
        current.title ?? searchName(current) ?? nodeType(current) ?? `Node ${current.id}`,
      );
      walk(current.subgraph, [...path, label]);
    }
  }

  walk(rootGraph, ["Root"]);
  return paths;
}

function summaryNodeLabel(node) {
  const title = String(node?.title ?? "").trim();
  const type = String(nodeType(node) ?? "").trim();
  if (title && title !== type) return `${title} (${type || `#${node.id}`})`;
  return title || type || `Node ${node?.id ?? "?"}`;
}

function assignmentKey(graphPath, node, fieldKey) {
  return `${graphPath}\u0000${node?.id}\u0000${fieldKey}`;
}

function collectSummaryAssignments(rootGraph, actions, source, warnings, pathByGraph) {
  const assignments = new Map();

  for (const action of actionsFrom(actions)) {
    const selectors = Array.isArray(action?.targets) ? action.targets : [action?.target];
    const matched = [];
    const seen = new Set();

    for (const selector of selectors) {
      const resolved = resolveTarget(rootGraph, selector);
      if (resolved.error) {
        warnings.push(resolved.error);
        continue;
      }
      for (const current of resolved.nodes) {
        const graph = ownerGraph(current, rootGraph);
        const key = `${graphId(graph) ?? "root"}:${current.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        matched.push(current);
      }
    }

    for (const current of matched) {
      const graph = ownerGraph(current, rootGraph);
      const graphPath = (pathByGraph.get(graph) ?? [graphId(graph) ?? "Root"]).join(" › ");
      const base = {
        graphPath,
        nodeLabel: summaryNodeLabel(current),
        nodeId: current.id,
      };

      if (action.mode !== undefined && action.mode !== null) {
        try {
          const value = modeName(parseMode(action.mode));
          const fieldKey = "mode";
          assignments.set(assignmentKey(graphPath, current, fieldKey), {
            ...base,
            field: "mode",
            fieldKey,
            value,
            source,
          });
        } catch (error) {
          warnings.push(`Node ${current.id}: ${error?.message ?? error}`);
        }
      }

      if (action.widgets && typeof action.widgets === "object" && !Array.isArray(action.widgets)) {
        for (const [name, value] of Object.entries(action.widgets)) {
          const fieldKey = `widget:${name}`;
          assignments.set(assignmentKey(graphPath, current, fieldKey), {
            ...base,
            field: name,
            fieldKey,
            value,
            source,
          });
        }
      }

      if (
        action.widget_indices &&
        typeof action.widget_indices === "object" &&
        !Array.isArray(action.widget_indices)
      ) {
        for (const [indexText, value] of Object.entries(action.widget_indices)) {
          const index = Number(indexText);
          const widgetName = current?.widgets?.[index]?.name;
          const fieldKey = `widget-index:${indexText}`;
          assignments.set(assignmentKey(graphPath, current, fieldKey), {
            ...base,
            field: widgetName ? `${widgetName} [${indexText}]` : `widget [${indexText}]`,
            fieldKey,
            value,
            source,
          });
        }
      }
    }
  }

  return assignments;
}

function summaryValueKey(cell) {
  if (!cell) return "__untouched__";
  try {
    return JSON.stringify(cell.value);
  } catch {
    return String(cell.value);
  }
}

export function buildPresetMatrix(config, rootGraph) {
  validateConfig(config);
  const presets = sortedPresetNames(config);
  const warnings = [];
  const pathByGraph = graphBreadcrumbMap(rootGraph);
  const defaults = collectSummaryAssignments(
    rootGraph,
    config.defaults,
    "default",
    warnings,
    pathByGraph,
  );
  const effectiveByPreset = new Map();
  const rowMetadata = new Map(defaults);
  const managedNodes = new Map();
  const explicitNodesByPreset = new Map();

  for (const presetName of presets) {
    const explicit = resolvedNodesForActions(rootGraph, config.presets[presetName], warnings);
    explicitNodesByPreset.set(presetName, explicit);
    for (const [key, current] of explicit) managedNodes.set(key, current);
  }

  for (const presetName of presets) {
    const effective = new Map();
    for (const [key, cell] of defaults) effective.set(key, { ...cell });

    const explicitNodes = explicitNodesByPreset.get(presetName) ?? new Map();
    for (const [managedKey, current] of managedNodes) {
      if (explicitNodes.has(managedKey)) continue;
      const graph = ownerGraph(current, rootGraph);
      const graphPath = (pathByGraph.get(graph) ?? [graphId(graph) ?? "Root"]).join(" › ");
      const fieldKey = "mode";
      const key = assignmentKey(graphPath, current, fieldKey);
      const cell = {
        graphPath,
        nodeLabel: summaryNodeLabel(current),
        nodeId: current.id,
        field: "mode",
        fieldKey,
        value: "bypass",
        source: "implicit",
      };
      effective.set(key, cell);
      rowMetadata.set(key, cell);
    }

    const overrides = collectSummaryAssignments(
      rootGraph,
      config.presets[presetName],
      "preset",
      warnings,
      pathByGraph,
    );
    for (const [key, cell] of overrides) {
      effective.set(key, cell);
      rowMetadata.set(key, cell);
    }
    effectiveByPreset.set(presetName, effective);
  }

  const rows = [...rowMetadata.entries()].map(([key, metadata]) => {
    const cells = Object.fromEntries(
      presets.map((presetName) => [presetName, effectiveByPreset.get(presetName)?.get(key) ?? null]),
    );
    const values = [defaults.get(key) ?? null, ...presets.map((name) => cells[name])];
    return {
      key,
      graphPath: metadata.graphPath,
      nodeLabel: metadata.nodeLabel,
      nodeId: metadata.nodeId,
      field: metadata.field,
      defaultCell: defaults.get(key) ?? null,
      cells,
      different: new Set(values.map(summaryValueKey)).size > 1,
    };
  });

  rows.sort((left, right) =>
    left.graphPath.localeCompare(right.graphPath, undefined, { numeric: true, sensitivity: "base" }) ||
    left.nodeLabel.localeCompare(right.nodeLabel, undefined, { numeric: true, sensitivity: "base" }) ||
    left.field.localeCompare(right.field, undefined, { numeric: true, sensitivity: "base" }),
  );

  return {
    presets,
    rows,
    warnings: [...new Set(warnings)],
  };
}

export function validateConfig(config) {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("presets.json must contain one JSON object");
  }
  if (!config.presets || typeof config.presets !== "object" || Array.isArray(config.presets)) {
    throw new Error('presets.json needs a "presets" object');
  }
  const names = Object.keys(config.presets);
  for (const name of names) {
    const spec = config.presets[name];
    if (!Array.isArray(spec) && !Array.isArray(spec?.actions)) {
      throw new Error(`Preset ${JSON.stringify(name)} must be an action array or an object with an actions array`);
    }
  }
  return config;
}

export function applyPreset(config, presetName, context) {
  validateConfig(config);
  if (!(presetName in config.presets)) {
    throw new Error(`Preset ${JSON.stringify(presetName)} does not exist`);
  }

  const result = {
    preset: presetName,
    changedWidgets: 0,
    changedModes: 0,
    changedNodeIds: new Set(),
    changedGraphs: new Set(),
    errors: [],
    warnings: [],
    aborted: false,
  };
  const defaultActions = actionsFrom(config.defaults);
  const selectedActions = actionsFrom(config.presets[presetName]);
  const pendingWidgets = [];
  const pendingModes = new Map();

  const selectedNodes = resolvedNodesForActions(context.graph, selectedActions);
  const managedNodes = new Map();
  for (const [name, spec] of Object.entries(config.presets)) {
    const warnings = name === presetName ? null : result.warnings;
    const resolved = resolvedNodesForActions(context.graph, spec, warnings);
    for (const [key, current] of resolved) managedNodes.set(key, current);
  }

  let actionNumber = 0;
  function preflightActions(actions) {
    for (const action of actions) {
      actionNumber += 1;
      if (!action || typeof action !== "object" || Array.isArray(action)) {
        result.errors.push(`Action ${actionNumber} is not an object`);
        continue;
      }
      if (action.target === undefined && !Array.isArray(action.targets)) {
        result.errors.push(`Action ${actionNumber} has no target or targets`);
        continue;
      }

      const nodes = resolveActionNodes(context.graph, action, result);
      for (const node of nodes) {
        let requestedMode = action.mode;
        if (requestedMode === undefined && action.bypass !== undefined) {
          requestedMode = action.bypass ? "bypass" : "active";
        }
        if (requestedMode !== undefined) {
          try {
            pendingModes.set(node, parseMode(requestedMode));
          } catch (error) {
            result.errors.push(`Node ${node.id}: ${error?.message ?? error}`);
          }
        }

        if (action.widgets && typeof action.widgets === "object") {
          for (const [name, value] of Object.entries(action.widgets)) {
            const widget = (node.widgets ?? []).find((candidate) => candidate?.name === name);
            if (!widget) {
              result.errors.push(`Node ${node.id} has no widget named ${JSON.stringify(name)}`);
              continue;
            }
            if (connectedWidgetNames(node).has(widget.name)) {
              result.errors.push(
                `Node ${node.id} widget ${JSON.stringify(widget.name)} is connected; target its upstream Primitive/value node instead`,
              );
              continue;
            }
            pendingWidgets.push({ node, widget, value });
          }
        }

        if (action.widget_indices && typeof action.widget_indices === "object") {
          for (const [rawIndex, value] of Object.entries(action.widget_indices)) {
            const widgetIndex = Number(rawIndex);
            const widget = (node.widgets ?? [])[widgetIndex];
            if (!widget) {
              result.errors.push(`Node ${node.id} has no widget at index ${rawIndex}`);
              continue;
            }
            if (connectedWidgetNames(node).has(widget.name)) {
              result.errors.push(
                `Node ${node.id} widget ${JSON.stringify(widget.name)} is connected; target its upstream Primitive/value node instead`,
              );
              continue;
            }
            pendingWidgets.push({ node, widget, value });
          }
        }
      }
    }
  }

  // Deterministic mode precedence:
  // 1. shared defaults
  // 2. implicit bypass for preset-managed nodes absent from the selected preset
  // 3. explicit selected-preset modes
  preflightActions(defaultActions);
  for (const [key, current] of managedNodes) {
    if (!selectedNodes.has(key)) pendingModes.set(current, 4);
  }
  preflightActions(selectedActions);

  if (result.errors.length > 0 && config.options?.abort_on_error !== false) {
    result.aborted = true;
    return result;
  }

  for (const { node, widget, value } of pendingWidgets) {
    setWidgetValue(node, widget, value, context, result);
  }

  // Widget callbacks can rebuild or synchronize node state. Modes are therefore
  // the final mutation, with the precedence above already collapsed into the
  // pendingModes map.
  for (const [node, mode] of pendingModes) {
    applyNodeMode(node, mode, context, result);
  }

  finishGraphChanges(context, result);
  return result;
}

function jsonClone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function isCapturableWidget(widget) {
  if (!widget?.name) return false;
  if (widget.type === "button") return false;
  if (widget.serialize === false) return false;
  if (widget.options?.serialize === false) return false;
  return true;
}

export function captureNodeAction(node, rootGraph = null) {
  const linked = connectedWidgetNames(node);
  const widgets = {};
  const skippedConnected = [];
  const skippedUnserializable = [];

  for (const widget of node?.widgets ?? []) {
    if (!isCapturableWidget(widget)) continue;
    if (linked.has(widget.name)) {
      skippedConnected.push(widget.name);
      continue;
    }
    try {
      const value = jsonClone(widget.value);
      if (value !== undefined) widgets[widget.name] = value;
    } catch {
      skippedUnserializable.push(widget.name);
    }
  }

  const capturedType = node?.comfyClass ?? nodeType(node);
  const targetId = ensurePortableTargetId(node, rootGraph);
  const target = { preset_id: targetId, ...(capturedType ? { type: capturedType } : {}) };
  const action = {
    target,
    mode: modeName(node.mode),
  };
  if (Object.keys(widgets).length > 0) action.widgets = widgets;

  return { action, skippedConnected, skippedUnserializable };
}
