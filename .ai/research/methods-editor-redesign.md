# Methods Editor Redesign Research: Best Practices Survey

## Summary

This survey covers 9 tools. Each lets an engineer edit a routing (operations, steps, tools, parameters) and the bill of materials (BOM) together. The survey also covers how each tool versions that edit. The tools put the operation list and the part list side by side. The user assigns a part to an operation by drag-and-drop or by a "reassign" action. Every tool that controls change makes the released version read-only and edits a copy. A comparison then shows added, removed and modified lines. Most ERP and PLM tools use a lock or a single owner for each change. Odoo and Onshape use an optimistic model: two drafts can exist, and the second draft must "rebase" or merge before it applies.

## Competitors Surveyed

- **SAP S/4HANA** — reference for routings, component allocation, Engineering Workbench (EWB) and change numbers.
- **Siemens Teamcenter Easy Plan** — reference for a bill of process (BOP) with consumed parts per operation.
- **Odoo MRP + PLM** — engineering change order (ECO) with a BoM and operation comparison, and a rebase.
- **First Resonance ION** — procedures with steps, step-level part assignment, redlines and versions.
- **Arena / Propel** — BOM redlines and revision control in PLM.
- **Tulip, Dozuki** — work-instruction authoring with publish, approval and version compare.
- **Onshape, Figma** — software patterns for branch, compare, merge and named versions.

Plex and Fusion Operations returned no public documentation on this topic. This question stays open.

## Key Consensus Patterns

### 1. Operation list and part list side by side

- **SAP**: The operation overview has a components tab. The user selects a number of items and assigns them to one operation in one action.
- **Easy Plan**: The user selects an operation in the Operations table. Then the user drags parts from the Parts tab (MBOM tree) to the Consumed Parts tab.
- **ION**: Each mBOM line has an "Assign to step" action. A line with no step shows "Not assigned to a step".
- **Rationale**: In one view, the engineer can check that each part has a place in the process.

### 2. The released version is read-only

- **SAP**: A change number records the old and new state of the header and the operations. The change has a valid-from date.
- **Odoo**: "Start Revision" copies the production BoM into an archived draft with the next version number (V2, V3).
- **ION**: "Create New Version" opens a Draft. Runs that started on the earlier version keep it.
- **Teamcenter**: A released revision cannot change. The user creates a new revision.
- **Rationale**: Jobs in progress need a stable process. An audit needs the exact state that a job used.

### 3. Review by a comparison of two versions

- **Odoo**: The comparison lists each line as Add, Remove or Update. It shows red for removed lines and blue for modified lines. It also shows the cost change.
- **Tulip**: "Compare versions" compares a selected base version with a later version.
- **Dozuki**: The reviewer sees each change inline in the guide and approves each change separately.
- **Rationale**: The reviewer approves a delta, not the full document.

## Answers to Research Questions

1. **Layout and "where used" matrix** — Easy Plan comes closest to a matrix. "Show Consumption Indication" marks each part as consumed at this station, at another station, or more than one time. ION and Arena show "where used" for parts. No tool in this survey shows a full parts-by-operations grid.
2. **Move work between operations** — SAP has a "reassign" action that asks for the target operation number. Easy Plan uses drag-and-drop and "Unassign", and it has cut and paste. A Siemens release note says Easy Plan can auto-complete consumed parts and resources. No source says whether parts follow a moved step. ION gives one related rule: if an mBOM change reduces a quantity, ION unassigns the part from all steps. Then the user must assign it again.
3. **Change control** — Odoo uses ECO versions (V2, V3) and a colored line comparison. ION separates a redline, which changes one run, from a procedure revision, which changes future runs. If the procedure is not in Draft, a merged redline creates a new Draft. Tulip has the states Development, Published pending approval, Published and Rejected. Tulip does not keep history inside a development version; a snapshot is a checkpoint. SAP keeps the old and new state for each object under a change number. Propel shows what changed, when, by whom and why. No source shows a "Rev B.2" minor revision scheme.
4. **Concurrency** — SAP EWB has 2 lock modes. One mode locks each open object until the save. The other mode locks one object for each user and session. The standard SAP transactions allow one editor for each object. Teamcenter uses check-out and check-in. Odoo allows 2 open ECOs on one BoM. If one ECO applies first, the other ECO shows a "Previous Eco Bom Changes" tab and an "Apply Rebase" button. Onshape merges a branch into a workspace with Merge, Keep or Replace. Onshape shows conflicts in red.
5. **Edit a released version** — No. SAP, Odoo, ION, Teamcenter and Tulip make a new version or a change record. SAP allows a change without a change number if the routing has no history requirement. Propel lets each lifecycle phase choose: edit freely, new revision, change order, or blocked.

## Competitor-Specific Details

### SAP S/4HANA

The Engineering Workbench (CEWB) is the tool for mass component allocation. If a routing already has a change number, CEWB requires a change number for a new allocation. If the routing has no allocation, the production order puts every component on the first operation.

### First Resonance ION

The setting "Enforce mBOM parts assigned to steps" blocks a new version while a part has no step. "Exclude from Kit" keeps a lineside consumable out of the kit. A redline needs review and a submit before it merges.

### Odoo

An ECO draft has an "Archived" flag until "Apply Changes". The old BoM stays as an archived record.

### Onshape and Figma

Onshape compares any 2 workspaces, versions or history entries. A protected branch requires an up-to-date working branch before a merge. Figma lets the user name a version. A Figma restore adds checkpoints and keeps the history.

## Recommended Approach for Carbon

Carbon already has `makeMethod` with `version`, `status` (`Draft`, `Active`, `Archived`) and `changeOrderId`. `methodMaterial.methodOperationId` links a part to an operation.

1. Keep the `Active` method read-only. Edit a `Draft` copy, as Odoo and ION do.
2. Show the operation list beside the BOM, as Easy Plan does. Mark each part as "on this operation", "on another operation" or "not assigned", as ION does.
3. Give one "Move to operation" action for a step, a tool and a part, as SAP "reassign" does. Add drag-and-drop as a second path.
4. If a moved step consumes a part, ask the user to move the part too. No source defines this rule, so the spec must decide it.
5. Show the review as a line comparison with Add, Remove and Update, as Odoo does. Include the cost change.
6. Use optimistic concurrency, as Odoo does. Store the base `version` on the draft. If the `Active` version changed, show the upstream changes and offer a rebase before activation.
7. Record field-level history for each change, as SAP change numbers do. Link it to `changeOrderId` where one exists.

## Sources

- https://www.odoo.com/documentation/18.0/applications/inventory_and_mrp/plm/manage_changes/engineering_change_orders.html
- https://www.odoo.com/documentation/19.0/applications/inventory_and_mrp/plm/manage_changes/version_control.html
- https://docs.firstresonance.io/build-hardware/runs-and-execution/redlines-and-deviations
- https://docs.firstresonance.io/build-hardware/procedures/create-and-release-a-procedure
- https://docs.firstresonance.io/administration/production-settings/enforce-mbom-parts-assigned-to-steps
- https://docs.firstresonance.io/build-hardware/bills-of-materials/manufacturing-bom
- https://docs.plm.automation.siemens.com/content/easyplan/2.11/EP_PPP/en_US/easy_plan_211_production_process_planning/plant_bop_process_area_planning/assign_product_to_an_operation.html
- https://docs.plm.automation.siemens.com/content/easyplan/2.11/EP_PPP/en_US/easy_plan_211_production_process_planning/plant_bop_process_area_planning/determine_part_and_assembly_consumption_from_the_mbom.html
- https://blogs.sw.siemens.com/teamcenter-manufacturing/?p=28
- https://blogs.sw.siemens.com/designcenter/nx-tips-and-tricks-data-release/
- https://learning.sap.com/courses/exploring-basic-data-for-manufacturing-and-product-management-in-sap-s-4hana/change-routings-with-engineering-change-management
- https://help.sap.com/erp2005_ehp_07/helpdata/en/1b/15b753128eb44ce10000000a174cb4/content.htm
- https://help.sap.com/saphelp_46c/helpdata/EN/92/91a818a9d511d189090000e8323492/content.htm
- https://help.sap.com/saphelp_46C/helpdata/EN/b1/c04469439a11d189410000e829fbbd/content.htm
- https://blogs.sap.com/t5/enterprise-resource-planning-q-a/cewb-for-component-allocation-change-number-is-required/qaq-p/13683725
- https://blogs.sap.com/2016/04/06/why-components-are-always-allocated-to-the-first-operation-when-creating-a-order/
- https://www.propelsoftware.com/solutions/use-case/change-management
- https://www.propelsoftware.com/solutions/use-case/bom-management
- https://www.g2.com/discussions/which-plm-software-keeps-the-bill-of-materials-accurate-across-multiple-design-revisions-without-engineers-having-to-manually-reconcile-changes
- https://support.tulip.co/docs/compare-app-versions
- https://support.tulip.co/r230/docs/app-publication-overview
- https://support.tulip.co/docs/create-and-manage-app-versions
- https://help.dozuki.com/c/Guide_History
- https://www.dozuki.com/blog/version-control-upgrade-122019
- https://cad.onshape.com/help/Content/Document/versions_and_history.htm
- https://cad.onshape.com/help/Content/Document/merging.htm
- https://help.figma.com/hc/en-us/articles/360038006754
