# ComfyUI MM-H3 Preset Controller

I built this after pulling my hair out trying to compare MiniMax H3 Turbo LoRA
setups. Changing LoRAs was rarely just a matter of changing one strength: I was
also juggling loader branches, bypass states, attention patches, shift and
spectrum settings, samplers, schedulers, step splits, and upscaler choices.

This gives all of those permutations one name and one dropdown.

Select the nodes that matter, add their current settings to a preset draft, and
save it from the controller node. Choosing that preset later restores the saved
widget values and the real ComfyUI node modes (`active`, `bypass`, or `never`).
The draft can include nodes from the outer workflow and from multiple nested
subgraphs.

I made it for MM H3, but the preset machinery is not model-specific. It can be a
useful starting point anywhere one configuration needs to change several
unrelated nodes at once.

## What it includes

- one controller node with a preset dropdown;
- save, overwrite, reload, and delete controls on the node itself;
- arbitrary widget values plus actual active/bypass/never node states;
- one preset assembled across the root graph and multiple subgraphs;
- a read-only **Preset Matrix** for comparing every saved permutation;
- optional defaults that run before every preset;
- all-or-nothing validation before the graph is changed; and
- no extra Python packages.

## Installation

From your ComfyUI `custom_nodes` directory:

```bash
git clone https://github.com/TootsThielemans/ComfyUI-MMH3-Preset-Controller.git
```

Or use **Code > Download ZIP** on GitHub and extract the repository folder into:

```text
ComfyUI/custom_nodes/
```

Restart ComfyUI, then add **MiniMax H3 > H3 Preset Controller**.

## Quick start

1. Put the workflow into the exact configuration you want to remember.
2. Ctrl-click the nodes whose values or bypass states belong to that setup.
3. Right-click one selected node and choose **MM H3 presets > Add selected nodes
   to preset draft**.
4. If the setup includes nodes inside subgraphs, enter each subgraph, select its
   relevant nodes, and use the same command. They are added to the same draft.
5. Return to the **H3 Preset Controller**, enter a **New preset name**, and click
   **Save draft as preset**.
6. Choose the new name from the **Preset** dropdown whenever you want to restore
   that configuration.

Saving through the controller writes the preset, clears the draft and name
field, refreshes the dropdown, and selects the new preset. No hand-editing JSON
or restarting ComfyUI is required. If the name already exists, the controller
asks before replacing it.

To remove a preset, select it and click **Delete selected preset**.

> **Copy preset draft (N nodes)** only exports the draft to the clipboard for
> backup or manual editing. You do not need to copy it before using **Save draft
> as preset**.

## Presets across subgraphs

ComfyUI only lets you select nodes in the graph level currently open on the
canvas. The preset draft works around that without requiring cross-level
selection:

1. add the relevant nodes from the root graph;
2. enter a subgraph and add the relevant internal nodes;
3. repeat for any other subgraphs; and
4. save the combined draft from the controller.

Internally, subgraph nodes are identified by both the subgraph UUID and their
local node ID, because the same local ID can exist in two different subgraphs.

## Preset Matrix

The extension adds a collapsible **Preset Matrix** tab to ComfyUI's normal bottom
panel. It is generated from the current workflow and `presets.json`; there is no
second config file and nothing extra to install.

The matrix:

- groups fields under `Root` and readable nested-subgraph paths;
- shows node modes and widget values as separate rows;
- shows inherited defaults separately from explicit preset overrides;
- sorts preset names naturally, so `6 step` comes before `10 step`;
- defaults to differences-only, with an option to show every touched field; and
- reports missing or invalid targets without changing the graph.

Use the panel's **Refresh** button after changing graph titles, subgraphs, or
preset mappings while it is open.

## What is actually saved

For each selected node, the helper records:

- its workflow node ID and node type;
- its current serializable widget values; and
- whether it is active, bypassed, or set to never execute.

Moving or renaming the same node is safe because its ID does not change. Cloning
or replacing a node creates a new ID, so add the replacement node and save the
preset again. The saved node type acts as a fingerprint so an accidentally
reused ID cannot silently change the wrong kind of node.

### Values supplied through links

When a widget is converted to an input and connected, the incoming link—not the
hidden widget value—controls the node. The preset helper therefore skips that
widget. Add the upstream `Primitive`, dropdown, or other value-producing node to
the preset instead.

For example, if sampler `steps` comes from a Primitive INT, add the Primitive INT
rather than the sampler's hidden `steps` widget.

## Avoiding settings leaking between LoRAs

The optional `defaults` list runs before every selected preset. A useful pattern
is to bypass every mutually exclusive LoRA or patch branch in `defaults`, then
let each named preset activate only the branch it needs.

```json
{
  "version": 1,
  "options": {
    "apply_on_load": false,
    "abort_on_error": true
  },
  "defaults": [
    { "target": { "id": 201 }, "mode": "bypass" },
    { "target": { "id": 202 }, "mode": "bypass" }
  ],
  "presets": {
    "Turbo/10 step": [
      {
        "target": { "id": 201 },
        "mode": "active",
        "widgets": { "strength_model": 1.0 }
      },
      {
        "target": { "id": 210 },
        "widgets": { "scheduler": "simple", "steps": 10 }
      }
    ]
  }
}
```

You normally do not need to write these entries yourself—the right-click helper
uses the real IDs, types, and widget names from your workflow.

Preset names use case-insensitive natural sorting. You can simulate simple
folders with names such as `Turbo/6 step`, `Turbo/10 step`, and `Quality/12 step`.
The `/` is just part of the name; there is no folder structure to maintain.

## Advanced targets

The normal right-click workflow stores a node ID plus type and is the most
reliable option for one master workflow:

```json
{ "target": { "id": 41, "type": "LoraLoaderModelOnly" } }
```

An internal subgraph node also includes its graph ID:

```json
{
  "target": {
    "graph_id": "3d534d5b-6861-49db-ae31-a057cba1862d",
    "id": 41,
    "type": "LoraLoaderModelOnly"
  }
}
```

Manual configs can instead use a unique visible title, `Node name for S&R`, node
type, or recursive type selector:

```json
{ "target": { "title": "Stage 1 Scheduler" } }
{ "target": { "search_name": "H3_STAGE_1_STEPS" } }
{ "target": { "type": "LoraLoaderModelOnly", "index": 0 } }
{ "target": { "type": "SomePatchNode", "recursive": true, "all": true } }
```

Ambiguous matches are rejected instead of guessed.

## Preset storage and updates

On first startup, the extension creates `web/presets.json` from
`web/presets.default.json`. Your live `presets.json` is ignored by Git and is not
included in release ZIPs, so an ordinary `git pull` will not overwrite it.

The presets target node IDs in a particular workflow, so back up both that
workflow and `presets.json` if you move the setup to another machine.

## Troubleshooting

- **A preset does not change anything:** it was probably saved from another
  workflow, or the target node was replaced and now has a different ID.
- **A linked value does not change:** add the upstream value-producing node to
  the preset.
- **Application aborts before changing the graph:** this is intentional. With
  `abort_on_error: true`, one missing node, wrong type, missing/linked widget, or
  invalid mode cancels the whole preset instead of leaving a half-applied setup.
- **The JSON will not reload:** `presets.json` must use double quotes and cannot
  contain comments or trailing commas.
- **A job uses the old settings:** already-queued jobs keep the graph snapshot
  they were queued with. Apply the preset before adding the next job.

## Why this uses a frontend extension

ComfyUI bypass is live graph/UI state. A normal backend node can output numbers
and strings, but it cannot make another graph node truly bypass itself for the
same queued prompt. This extension changes the live node mode and widget values;
the normal queue process then serializes that graph.

## Development

Frontend tests:

```bash
npm test
```

Backend tests:

```bash
python -m unittest discover -s tests -p "test_*.py"
```

Released under the [MIT License](LICENSE). If this is useful, feel free to fork
it and take the idea further. I do not have unlimited development time, but I am
happy to look at clear bug reports and practical improvements.
