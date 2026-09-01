# ComfyUI MM-H3 Preset Controller

Save a group of ComfyUI node settings under one name and switch the whole group from one controller node.

A preset can store widget values and real ComfyUI node modes (`active`, `bypass`, or `never`). Presets can include nodes from the root workflow and nested subgraphs.

The node was built for MiniMax H3 workflows, but the preset system is not model-specific.

## Main controls

- **Preset** — select and apply a saved preset.
- **Save draft as preset** — create a new preset from the current draft.
- **Update selected preset** — recapture the current state of the selected preset and add any new draft nodes.
- **Delete selected preset** — remove the selected preset.
- **Preset Matrix** — compare saved settings across presets in the bottom panel.

If no presets exist, the dropdown shows **No presets saved**. That entry does nothing to the workflow and disappears after the first preset is created.

## Installation

From your ComfyUI `custom_nodes` directory:

```bash
git clone https://github.com/TootsThielemans/ComfyUI-MMH3-Preset-Controller.git
```

Or download the repository ZIP and extract it into:

```text
ComfyUI/custom_nodes/
```

Restart ComfyUI, then add **MiniMax H3 > H3 Preset Controller**.

## Create a preset

1. Put the workflow into the state you want to save.
2. Select the nodes that belong to the preset.
3. Right-click a selected node and choose **MM H3 presets > Add selected nodes to preset draft**.
4. Repeat inside any subgraphs that contain nodes for the same preset.
5. Enter a **New preset name** on the controller.
6. Click **Save draft as preset**.

The preset is saved immediately, selected in the dropdown, and the draft is cleared.

Selecting a preset later applies its saved widget values and node modes to the live workflow.

## Update a preset

The dropdown also shows which preset is currently selected or was last applied. It does not mean the live graph still exactly matches the saved state after you edit it.

To update a preset:

1. Select the preset.
2. Change any nodes already in that preset.
3. If needed, add new nodes to the draft with **Add selected nodes to preset draft**.
4. Click **Update selected preset**.
5. Confirm the update.

The update:

- recaptures every node already stored in the preset;
- adds new draft nodes;
- replaces duplicate targets instead of creating duplicates;
- keeps existing preset members;
- saves the result; and
- clears the draft after success.

You do not need to rebuild the preset from memory.

If an existing stored node was deleted or replaced and no longer resolves, the update stops instead of silently removing it. Removing individual nodes from a preset is not currently supported.

## How older presets handle new nodes

A node becomes **preset-managed** after it appears in any preset.

When you apply a preset:

- nodes stored in that preset get their saved values and modes;
- preset-managed nodes missing from that preset are automatically bypassed;
- nodes that have never appeared in any preset are left alone.

Example:

- Preset A is created.
- Later, node X is added to the workflow and saved in Preset B.
- Node Y is also added, but is never saved in any preset.

Applying Preset A now bypasses X automatically. Y is untouched.

This keeps older presets safe as the workflow grows without rewriting their saved JSON.

## Copy a preset block into another workflow

Preset-managed nodes now carry a stable preset ID with the node itself. If you copy/paste a LoRA or patch block into another workflow, the presets follow those copied nodes even though ComfyUI gives them new numeric node IDs.

Nodes in the new workflow that were never part of those presets are left alone. Connecting the copied block to an existing sampler, guider, upscaler, or other pipeline does not make those surrounding nodes preset-managed.

Existing presets created by older versions are tagged for copy/paste compatibility when the controller loads them in the original workflow. After opening the source workflow with the updated extension, you can copy the block normally. Updating an older preset also converts its stored targets to the new portable IDs.

Do not paste the same preset-managed block twice into one workflow. The duplicated stable IDs are treated as ambiguous and preset application stops rather than guessing which copy to change.

## Subgraphs

A preset draft can collect nodes from multiple graph levels.

Add the root-level nodes first, enter a subgraph and add its nodes, then repeat for other subgraphs before saving.

New captures use the same stable preset target IDs inside subgraphs, so copied subgraphs can keep their presets even when ComfyUI gives the copied graph and its nodes new IDs. Older graph-qualified targets remain supported.

## Preset Matrix

Open **Preset Matrix** from ComfyUI's bottom panel to compare presets.

The matrix shows:

- root and subgraph paths;
- node modes and widget values;
- shared defaults;
- implicit bypasses;
- explicit preset values; and
- unresolved target warnings.

It defaults to showing differences only. Use **Refresh** after changing graph titles, subgraphs, or preset mappings while the panel is open.

## What is saved

For each selected node, the extension stores:

- a stable preset target ID;
- node type;
- serializable widget values; and
- node mode.

Moving, renaming, or copying the node to another workflow keeps the preset target ID. Replacing a node creates a new target when you add it to a preset.

### Linked widget values

If a widget has been converted to an input and is controlled by a link, the upstream node controls the value. The preset helper skips the hidden widget value.

Add the upstream Primitive, dropdown, or other value-producing node to the preset instead.

## Shared defaults

`defaults` are optional settings applied before every preset. They remain useful for values that should always be reset before a preset is applied.

For node modes, the order is:

1. shared defaults;
2. implicit bypass for managed nodes missing from the selected preset;
3. explicit settings from the selected preset.

The selected preset therefore wins last.

Most users do not need to edit `presets.json` manually.

## Preset storage

The live preset file is:

```text
web/presets.json
```

It is created from `web/presets.default.json` on first startup and is ignored by Git, so `git pull` does not overwrite your presets.

Older releases created an empty preset named `None`. This version removes that legacy empty entry on startup. It is not treated as a preset and does not bypass managed nodes.

Preset blocks can be copied between workflows on the same ComfyUI install. If you move the setup to another machine, copy `presets.json` as well as the workflow.

## Troubleshooting

- **A preset does not change anything** — the target node may have been replaced, or the preset may belong to another workflow.
- **A linked value does not change** — add the upstream value-producing node to the preset.
- **Preset application aborts** — with `abort_on_error: true`, a missing target, wrong node type, missing or linked widget, or invalid mode stops the whole apply before graph changes are made.
- **A queued job uses old settings** — queued jobs keep the graph snapshot from when they were queued. Apply the preset before adding the next job.
- **`presets.json` will not reload** — it must be valid JSON with double quotes and no comments or trailing commas.

## Technical details

Newly captured nodes receive a stable preset ID stored in the node's serialized properties. That ID survives normal ComfyUI copy/paste, including nodes inside copied subgraphs. Older exact-ID targets are given a compatibility tag when they resolve in the source workflow.

Preset-managed targets are calculated dynamically as the union of targets used across saved presets.

For selected preset `P`:

```text
implicit bypass targets = all managed targets - targets explicitly stored in P
```

Historical presets are not expanded when a new managed node appears.

Target matching prefers the portable preset ID for new captures. Legacy exact node IDs and graph-qualified subgraph IDs remain supported. Manual configs can also use titles, `Node name for S&R`, types, indices, and recursive selectors. Ambiguous matches are rejected instead of guessed.

ComfyUI bypass is frontend graph state, so the extension applies modes and widget values in the browser before the normal queue process serializes the workflow.

## Development

Frontend tests:

```bash
npm test
```

Backend tests:

```bash
python -m unittest discover -s tests -p "test_*.py"
```

Released under the [MIT License](LICENSE).
