# Method Materials Consumption Research: Best Practices Survey

## Summary

This survey looks at how 10 tools show and model materials inside a routing. It covers which material a job consumes at which operation and step, and how each tool consumes it. The tools are 7 ERPs (SAP, Oracle, Dynamics 365, Epicor, Odoo, NetSuite, Infor SyteLine) and 3 MES tools (First Resonance ION, Tulip, Fulcrum).

Every ERP ties one material line to one operation. A split of one component across operations is always 2 or more lines, never a split quantity on one line. Each line has a consumption mode that decides when stock moves: manual issue, backflush at the operation, backflush at job completion, never (bulk or supplier), or explode (phantom). No tool backflushes a serial component without a person. Epicor, Odoo and SyteLine also force a manual step for a batch component.

ION makes a kit a reservation on the whole run, so several steps draw from it. Dynamics 365 stages a quantity at a production input location for the same purpose. No ERP models "made at operation 10, consumed at operation 30" as a material line. The part is a phantom, a separate subassembly job, or plain WIP.

## Competitors Surveyed

- **SAP S/4HANA** — the enterprise reference for component allocation and the backflush indicator.
- **Oracle E-Business Suite and Fusion Cloud Manufacturing** — the clearest named consumption modes (WIP supply types), and required, issued and open quantity on each operation item.
- **Microsoft Dynamics 365 SCM** — keeps where a job consumes a line (`Oper. No.`) apart from when (Flushing principle).
- **Epicor Kinetic** — job-shop ERP. Its Related Operation nests materials under operations in a tree.
- **Odoo** — open source. "Consumed in Operation", a Kit BOM type, and a hard block on untracked lot entry.
- **NetSuite** — "Components Per Operation" grid and backflush on completion.
- **Infor SyteLine (CloudSuite Industrial)** — Operation and Backflush on each job material. Evidence is low confidence: the docs site refused every fetch.
- **First Resonance ION** — modern MES with build requirements on steps, kits on runs, and an as-built record.
- **Tulip and Fulcrum** — modern MES and job-shop tools with kitting and lot history.
- **Manufacturo, Plex, Arena, MRPeasy, Siemens Opcenter** — searched. Public evidence is marketing text or release notes only. This file uses them only where noted.

## Key Consensus Patterns

### 1. One material line has one operation

- **SAP**: The routing allocates each BOM item to one operation (component allocation, table PLMZ). The production order copies the allocation, and a planner can reassign it on the order.
- **Oracle**: Each structure component has one Operation Sequence. A Fusion work order holds "operation items" under each operation.
- **Dynamics 365**: Each BOM line has one `Oper. No.`, which must match a route operation.
- **Epicor**: Each job material has one Related Operation.
- **Odoo**: Each BOM line has one "Consumed in Operation" (`operation_id`).
- **NetSuite**: The help says, "Each component line can be associated with only one operation."
- **Rationale**: One operation per line keeps backflush, picking dates and shortage checks simple. Each line has exactly one moment when it is due.

### 2. A component used at 2 operations is 2 lines

- **SAP**: SAP Learning shows item 10 at operation 20 and item 15 at operation 40, for the same material.
- **Oracle**: The help says to "assign the same component … to different operations … with different usage quantities for each assignment."
- **NetSuite**: "One component can be associated with multiple operations if the component is defined on multiple lines."
- **Epicor**: Practitioners add the same material twice, with a different quantity and operation on each line.
- **Rationale**: No tool has a split quantity on one line. A separate line keeps one required, issued and open quantity for each place of use.

### 3. A line with no operation goes to a default point

| Tool | Default for a line with no operation |
| --- | --- |
| SAP | The first operation, when the system creates the order |
| Oracle | Operation Sequence 1. EBS community text says the system flushes it only at final completion. |
| Dynamics 365 | The first operation (AX 2012 docs; not restated for Dynamics 365) |
| Epicor | Related Operation 0. The material is "unrelated", does not backflush, and shows under the first operation in the tree. |
| Odoo | The last work order of its BOM (source code; the docs do not say) |
| NetSuite | The start date of the routing |

- **Rationale**: Every tool needs a due point for scheduling and picking. The tools disagree on which point. Epicor users say the default hides where a material is really used.

### 4. A named consumption mode on each line decides when stock moves

| Meaning | Oracle supply type | SAP | Dynamics 365 Flushing principle | Epicor | Odoo | NetSuite / SyteLine |
| --- | --- | --- | --- | --- | --- | --- |
| A person issues it | Push | Manual goods issue (movement type 261) | Manual | Issue Material | Manual Consumption | Work order issue / Job Material Transaction |
| Backflush when its operation completes | Operation Pull | Backflush indicator, at the confirmation of its operation | Finish, on the operation set up to consume it | Backflush, on quantity reported at the Related Operation | Default: Odoo fills the BOM quantity when the work order closes | SyteLine: backflush on quantity reported at the operation |
| Backflush when the job completes | Assembly Pull | Backflush at final confirmation | Finish, at report as finished | Job closing (users report double issues) | Default at MO close | NetSuite: Backflush on Enter Completions |
| Backflush when the job starts | — | — | Start | — | — | — |
| Never issued to the job | Bulk; Supplier | Bulk material indicator; material provision indicator | — | Purchase Direct (bought for the job) | — | — |
| Replaced by its own components | Phantom | Special procurement key 50 | Line type Phantom | Phantom part | Kit BOM type | Mark Sub-Assemblies Phantom |

- **Oracle**: Based on Bill is the job default. If a job has no routing, Oracle changes Operation Pull to Assembly Pull.
- **SAP**: The backflush flag can come from the material master, the work center or the routing allocation. Community answers say the routing allocation always wins. SAP publishes no single precedence table.
- **Dynamics 365**: The released product holds the default (Start). The BOM line and the production BOM line can override it. The "Automatic BOM consumption" parameter can force Always or Never at each of 3 stages. A bad combination consumes twice or never.
- **SAP and Oracle**: A backflush quantity scales with the confirmed or completed quantity. A partial confirmation backflushes a partial quantity.
- **Rationale**: A planner must know when stock leaves the shelf before the job runs. A named mode on the line makes this explicit.

### 5. Tracked components need a person at consumption

- **SAP**: "Automatic goods movements are not permitted for materials that require serial numbers." If batch determination fails, the confirmation still posts. The failed goods movement goes to COGI for a person to fix.
- **Oracle EBS**: Lot components can backflush. If the Lot Selection Method is Manual, or stock is short, the user "must specify a valid lot number." "You must always manually enter serial numbers."
- **Dynamics 365**: Microsoft recommends Manual for traceability. "Tracked components" (10.0.40 and later) records which batch or serial number goes into each finished serial.
- **Epicor**: Practitioners quote: "Serial number controlled, lot controlled, or dimensionally controlled inventory CANNOT be backflushed."
- **Odoo**: Mark as Done fails with "You need to supply Lot/Serial Number for products and 'consume' them". It also blocks a serial that another order already consumed.
- **NetSuite**: Serial-controlled components block backflush.
- **ION**: The Complete button on a step stays disabled until every build requirement is met. A requirement can block even at 100% quantity if a serial or a reference designator has no install.
- **Rationale**: Genealogy needs a real lot or serial, not a guess. Tools that backflush lots either pick by a rule (FEFO, by date) or stop for a person.

### 6. Each line shows required, issued and open quantity

- **Oracle Fusion**: Each operation item shows Required, Issued, Open, Allocated, Picked and Adjusted Quantity.
- **SAP**: The order component holds the requirement and the withdrawn quantity. The Final issue indicator sets when the withdrawn quantity reaches the requirement.
- **ION**: Each step's "Part installs" rail shows Required and Installed for each requirement.
- **Fulcrum**: Each job material row expands to its pick history: lot, quantity, date and picker. A used-up lot shows "Consumed".
- **Rationale**: Partial consumption is only concrete when the screen shows how much is done and how much is left.

### 7. A phantom passes its operation down to its components

- **Oracle EBS**: The parameter Inherit Phantom OP Seq decides if the components take the parent's operation.
- **Oracle Fusion**: The plant parameter Phantom Operation Inheritance has 4 values: Material Only; Material and Resources; Materials and Operations; Materials, Resources and Operations. The last 2 came in 26B.
- **Odoo**: An exploded component uses `bom_line.operation_id or parent_line.operation_id`. Odoo also adds the kit's own operations as work orders, unless they equal the parent's.
- **NetSuite**: "The same operation association is applied to the sub-assembly components."
- **Dynamics 365**: Explosion merges the phantom's route into the parent route. The phantom's components keep their links to the merged operations.
- **Rationale**: A phantom is an engineering grouping, not a stock item. Its parts still need a place of use in the parent routing.

## Answers to Research Questions

1. **How does a tool tie a material to an operation and a step?** — Every ERP uses one operation field on the line (Pattern 1). None of the ERPs surveyed ties a material to a step inside an operation. ION ties "build requirements" to run steps. Siemens Easy Plan lets a planner drag MBOM parts onto an operation's "Consumed Parts" tab.
2. **What consumption modes exist, and what are they called?** — See the table in Pattern 4. Oracle's supply types are the most complete set of names. Dynamics 365 keeps where and when apart.
3. **How do tools show and enforce lot and serial capture?** — See Pattern 5. The firm rule is "no serial backflush". Odoo and ION block completion. SAP lets the confirmation post and queues the failure in COGI.
4. **How do tools handle phantoms, kits and subassemblies, including pass-through?**
   - A phantom explodes and passes its operation to its components (Pattern 7).
   - A subassembly is a separate order in SAP, Oracle, Odoo and NetSuite. Epicor "Pull as Assembly" and ION "Made on Assembly" build it inside the parent job.
   - A kit that several operations draw from is a run-level reservation in ION, and staged stock at the production input location in Dynamics 365.
   - No ERP models "made at operation 10, consumed at operation 30" as a material line. SAP and Oracle treat it as WIP that moves between operations.
5. **How do tools split one component across operations?** — With 2 or more lines (Pattern 2). No tool splits one line's quantity.
6. **Which UI patterns make material flow concrete?**
   - A per-operation material list: Oracle Fusion Operation Items, Epicor's tree, ION's step rail.
   - A BOM-to-routing allocation table: SAP's Material Component Overview, NetSuite's Components Per Operation grid.
   - Drag a BOM line onto an operation: the AX 2012 BOM designer, Siemens Easy Plan.
   - An as-built tree: ION's aBOM dialog, Tulip's Genealogy review.
   - Open question: this survey found no tool that draws material lanes inside a process diagram.

## Competitor-Specific Details

### SAP S/4HANA

- Component allocation lives in routing maintenance (CA01/CA02). The screen is a table of BOM items with an operation column. The planner selects an operation and BOM items, then uses New Assignment or Reassign. This survey found no drag-and-drop allocation in standard PP.
- The phantom BOM shows already exploded in the allocation screen. The planner allocates its components directly.
- 3 kinds of scrap: assembly scrap raises all component quantities. Component scrap raises one component. Operation scrap lowers the quantity for later operations and needs the Net ID flag.
- CORUPROC posts stored goods movements from confirmations later.
- KBA 2086778 reports wrong allocations from collective conversion of planned orders.

### Oracle E-Business Suite and Fusion

- Bulk: the requirement shows on reports and pick lists, but "issue all" skips it. The system does not backflush it.
- Supplier: the supplier provides the item. The system does not backflush it.
- Fusion Basis is Fixed (a quantity for each work order) or Variable (a quantity for each unit).
- Fusion 24D added lot and serial backflush for Operation Pull and Assembly Pull through REST and FBDI.
- Failed backflushes wait in Pending Transactions.
- The work definition shows the item structure next to the operations. The UI expands phantoms down to the first real component.

### Microsoft Dynamics 365 SCM

- Flushing principle values: Manual, Start, Finish, Available at location (WMS items only), and blank.
- Line type values: Item, Phantom, Pegged supply, Vendor. Pegged supply always makes a sub-order or a purchase order.
- "Consumption is" Variable or Constant. Rounding up with Multiples handles stock lengths (2 m of tube from 4.5 m bars).
- "Release to warehouse" takes a From Oper. No. and a To Oper. No. It stages material for an operation range.
- With the staging policy, Dynamics 365 allocates only the estimated quantity. One staged pallet can feed several operations.

### Epicor Kinetic

- Backflush is set on the part or site. The job material can override it. The Engineering Workbench cannot set it.
- Backflush happens when someone reports quantity on the Related Operation. Receipt to inventory alone does not backflush.
- The Engineering Workbench and Job Tracker trees nest each material under its Related Operation.
- Pull as Assembly builds a subassembly inside the parent job. View as Assembly shows a stock part as an assembly.
- Serial Matching links child serials to the parent serial. Serial material stays in WIP until the match is done.
- Practitioners found no feature that stages a kit and consumes part of it at each of several operations. They model it as separate material lines.

### Odoo

- The BOM field `consumption` has 3 values: Allowed, Allowed with warning (default), Blocked. With Blocked, only a manager can close an order whose consumption differs from the BOM.
- "Manual Consumption" (label "Highlight Consumption" in the 18.0 source) makes the operator enter the quantity. If an operator edits any quantity by hand, Odoo treats the line as manual.
- The BoM Overview report shows the component tree and an Operations section, with status, lead time and cost.

### NetSuite

- Components Per Operation is a subtab grid on the item. It appears only after the item has a Manufacturing Routing.
- Changing or deleting an operation number breaks all its component links. The links apply only to new work orders.
- Manufacturing Mobile picks lot components FEFO. Its help says "Backflush occurs at a work order level, not at a component level."

### Infor SyteLine (low confidence)

- Each job material has an Operation and a Backflush flag. Per Unit or Per Lot sets the quantity basis.
- Backflush location comes from the Materials record, then the work center item location, then the Items form.
- FactoryTrack has Backflush Lots and Backflush Serials forms. The lot total must equal the backflush quantity.

### First Resonance ION

- Build requirements sit on run steps. They come from the mBOM, or a user adds them by hand.
- "Install" is the only consumption mode found. Each install checks the part, links it to the aBOM, moves it to the assembly location and lowers the open quantity.
- A requirement with quantity 0 shows "As required" and never blocks.
- Kits belong to the run, not to one step. Auto-fill calculates required minus installed, less what other kits hold. Kit statuses are Draft, In Progress, Delivered and Complete. "Split off remaining" moves a shortfall to a new kit. "Remove from Kit" returns stock to its source.
- A step installs only against its own open requirements. Remaining kitted stock stays reserved for later steps. This is a kit that one operation uses only in part.
- A step banner reads "N parts kitted for this step", with "Install all from kit". The stock picker groups "From kit" and "Other inventory".
- "Made on Assembly" creates the subassembly in place. The operator installs only its child parts. A user can move those children to later steps in Redline.

### Tulip and Fulcrum

- Tulip's Material Definition types are Serialized, Bulk, Intra-product (subassembly) and Finished Product. Kitting moves stock from available to reserved. "Finish" at the end of the app logs the consumption.
- Fulcrum ties materials to the job BOM, not to an operation. "Auto-pick material on job completion" skips a material that already has a pick, because it treats an under-pick as intentional.

## Recommended Approach for Carbon

1. **Keep one operation per material line. Make a split 2 lines.** All 6 ERPs do this (Pattern 2). Phase 2 cross-operation splits should add lines, not a quantity share on one line.
2. **Show the default point for a line with no operation.** Carbon backflushes untracked lines with no operation at job completion. Say so on the line, for example "At job completion". This avoids Epicor's problem, where every unlinked material hides under the first operation.
3. **Put a consumption badge on every line, derived from current data in phase 1.** Use the vocabulary below. Derive it from `methodType`, item tracking and the operation link. Phase 2 can add an explicit per-line override, as in Dynamics 365.
4. **Show each operation's materials as a list under that operation.** Oracle Fusion, Epicor and ION all do this. Add a BOM-to-operation table as a second view, as in SAP and NetSuite.
5. **State the tracked-component rule as a blocking rule.** A Serial or Batch line needs a scan at its operation. It never backflushes. This is the consensus in Pattern 5, and it matches Carbon today.
6. **Model a kit that several operations draw from as a reservation on the job.** Show, at each operation, the part of the kit it uses and the remainder that passes through. This follows ION's run-level kit.
7. **Show required, issued and open quantity on job materials.** Oracle Fusion and ION do this. It is the only way to make partial consumption concrete.

## Implications for Carbon

### What to copy

| Copy | From | Carbon form |
| --- | --- | --- |
| One operation per line; a split is more lines | SAP, Oracle, NetSuite, Epicor | Keep `operation` single. Phase 2 "split" duplicates the line. |
| A named consumption mode on each line | Oracle supply types, Dynamics 365 Flushing principle | A badge in phase 1, a field in phase 2 |
| Where and when are separate facts | Dynamics 365 | Operation link = where. Consumption mode = when. |
| Per-operation material list with Required / Issued / Open | Oracle Fusion, ION | Method editor: Required only. Job view: all 3. |
| Kit as a job-level reservation used by several operations | ION | "Kit: 4 of 10 parts used here, 6 pass through" |
| Phantom passes its operation to its parts | Odoo, NetSuite, Oracle | A loose kit's parts inherit the kit line's operation unless they have their own |
| Hard block on missing lot or serial | Odoo, ION, Epicor | Keep the scan requirement. Show it as a lock icon on the line. |

### Vocabulary for consumption modes

Use these 5 labels. Each maps to existing Carbon behavior and to an industry term.

| Carbon label | When stock moves | Carbon today | Industry term |
| --- | --- | --- | --- |
| Scan at operation | A person issues it at its operation with a lot or serial | Serial and Batch lines | Push / Manual |
| Backflush at operation | Carbon issues it when a step on its operation records quantity | Untracked lines with an operation and step | Operation Pull / Finish on operation |
| Backflush at completion | Carbon issues it when the job completes | Untracked lines with no operation | Assembly Pull / Finish |
| Made in this job | Never issued from stock. A child job or the kit supplies it. | Make to Order lines | Phantom / Pull as Assembly / Made on Assembly |
| Not issued | Never issued. Nothing tracks the quantity. | Non-Inventory lines | Bulk |

Use the glossary terms Backflush, Issue, Kit, Subassembly and Make to Order unchanged. Do not use "flush", "pull" or "supply type" in the UI. They are vendor words, and Carbon already has Backflush.

### What to avoid

- **Avoid a split quantity on one line.** No surveyed tool does it, and it hides the open quantity at each operation.
- **Avoid a silent default point.** Epicor puts unlinked materials under the first operation, and users say this hides the truth.
- **Avoid 2 places that decide the mode.** The SAP backflush flag has 3 sources and no published precedence. The Dynamics 365 three-stage parameter can consume twice or never. Keep one source on the line.
- **Avoid serial backflush and a silent post of a failed lot.** SAP's COGI queue lets a bad record post first and get fixed later. Block at the step instead.
- **Avoid a WIP item for pass-through.** No ERP uses a material line for "made at operation 10, consumed at operation 30". Use a kit or a subassembly with a place of use instead.

## Sources

- https://help.sap.com/saphelp_46C/helpdata/EN/b1/c04469439a11d189410000e829fbbd/content.htm
- https://blogs.sap.com/2016/04/06/why-components-are-always-allocated-to-the-first-operation-when-creating-a-order/
- https://userapps.support.sap.com/sap/support/knowledge/en/2086778
- https://help.sap.com/saphelp_46C/helpdata/EN/b1/c04401439a11d189410000e829fbbd/content.htm
- https://help.sap.com/saphelp_470/helpdata/en/b1/c04d01439a11d189410000e829fbbd/content.htm
- https://help.sap.com/saphelp_470/helpdata/EN/ea/e9b4e24c7211d189520000e829fbbd/content.htm
- https://userapps.support.sap.com/sap/support/knowledge/en/3157483
- https://learning.sap.com/courses/exploring-business-processes-in-sap-s4-hana-discrete-shopfloor-control/posting-goods-issues-for-production-orders_f5cc56c2-9b3f-42e8-a745-a4cf185e612b
- https://blogs.sap.com/2013/01/23/common-cogi-errors-resolutions/
- https://help.sap.com/SAPHelp_46c/helpdata/EN/f4/7d2b5f44af11d182b40000e829fbfe/content.htm
- https://scn.sap.com/docs/DOC-46110
- https://answers.sap.com/questions/8067434/assignment-of-single-component-of-bom-on-two-opera.html
- https://community.sap.com/t5/enterprise-resource-planning-blog-posts-by-members/summary-different-types-of-scrap-in-sap-pp-net-scrap-indicator/ba-p/13507559
- https://help.sap.com/saphelp_46c/helpdata/en/f4/7d28fc44af11d182b40000e829fbfe/content.htm
- https://help.sap.com/saphelp_46C/helpdata/EN/a5/6336ec43a211d189410000e829fbbd/content.htm
- https://userapps.support.sap.com/sap/support/knowledge/en/3590817
- https://docs.oracle.com/en/cloud/saas/supply-chain-and-manufacturing/25d/fapim/item-and-operation-sequence.html
- https://docs.oracle.com/en/cloud/saas/supply-chain-and-manufacturing/26b/faumf/how-you-manage-work-order-operation-items.html
- https://docs.oracle.com/en/cloud/saas/supply-chain-and-manufacturing/26c/faumm/how-you-add-and-edit-operation-items.html
- https://docs.oracle.com/cd/E26401_01/doc.122/e48905/T228107T228127.htm
- https://docs.oracle.com/cd/A60725_05/html/comnls/us/wip/ovbkop02.htm
- https://docs.oracle.com/cd/A60725_05/html/comnls/us/wip/bckfls01.htm
- https://docs.oracle.com/en/cloud/saas/readiness/scm/24d/mfg24d/24D-mfg-wn-F34299.htm
- https://docs.oracle.com/cd/E18727-01/doc.121/e13678/T228107T228110.htm
- https://docs.oracle.com/en/cloud/saas/supply-chain-and-manufacturing/25a/faumf/overview-of-phantom-explosion-in-work-orders.html
- https://docs.oracle.com/en/cloud/saas/readiness/scm/26b/mfg26b/26B-mfg-wn-f43080.htm
- https://docs.oracle.com/en/cloud/saas/supply-chain-and-manufacturing/24b/faumf/how-you-create-an-assemble-to-order-ato-model-work-definition.html
- https://learn.microsoft.com/en-us/previous-versions/dynamicsax-2012/appuser-itpro/about-linking-bom-lines-to-route-operations
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/master-planning/scrap-calculations
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/releasing-bom-and-formula-lines-to-warehouse
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/flushing-principles
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/production-parameters-manufacturing-execution
- https://learn.microsoft.com/en-us/troubleshoot/dynamics-365/supply-chain/production/flushing-principle-not-respected-bom-lines
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/bill-of-material-bom
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/consumption
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/tracked-components
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/phantom-items
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/warehousing/over-pick-materials-for-production-and-batch-orders
- https://www.dynamicsuser.net/t/production-order-picking-journal-lines-generated-with-empty-batch-column/88667
- https://learn.microsoft.com/en-us/dynamics-nav-app/production-how-to-flush-components-according-to-operation-output
- https://www.epiusers.help/t/operations-in-boms/103930
- https://www.epiusers.help/t/in-job-tracker-tree-why-does-the-first-operation-include-all-the-subassemblies-and-materials/112045
- https://www.epiusers.help/t/backflushing-materials-sometimes/125700
- https://www.epiusers.help/t/purchased-direct-checkbox-on-jobs/67329
- https://www.epiusers.help/t/mrp-and-scrap-qty/52516
- https://epiusers.help/t/backflush-with-lot-controlled-part/100617
- https://epiusers.help/t/should-serial-tracked-material-still-be-in-wip/92140
- https://epiusers.help/t/serial-matching/52253
- https://www.epiusers.help/t/view-as-assembly-why-not-always-have-this-set-on-all-subassemblies/74788
- https://www.epiusers.help/t/e10-pull-as-assembly/38370
- https://www.epiusers.help/t/creating-a-kit-for-purchase/76819
- https://www.epiusers.help/t/same-material-for-multiple-operations/53999
- https://www.odoo.com/documentation/17.0/applications/inventory_and_mrp/manufacturing/basic_setup/bill_configuration.html
- https://www.odoo.com/documentation/18.0/applications/inventory_and_mrp/manufacturing/basic_setup/bill_configuration.html
- https://www.odoo.com/documentation/19.0/applications/inventory_and_mrp/manufacturing/basic_setup/bill_configuration.html
- https://raw.githubusercontent.com/odoo/odoo/18.0/addons/mrp/models/mrp_bom.py
- https://raw.githubusercontent.com/odoo/odoo/18.0/addons/mrp/models/mrp_production.py
- https://www.odoo.com/documentation/18.0/applications/inventory_and_mrp/manufacturing/shop_floor/shop_floor_overview.html
- https://www.odoo.com/documentation/17.0/applications/inventory_and_mrp/manufacturing/management/kit_shipping.html
- https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/section_4165324435.html
- https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/article_161607563571.html
- https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/article_164251905118.html
- https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/article_0208122806.html
- https://www.netsuite.com/help/helpcenter/en_US/srbrowser/Browser2018_1/script/record/bomrevision.html
- https://docs.infor.com/csi/10.x/en-us/csbiolh/inventory_user_cl_sl/lsm1454144447509.html
- https://docs.infor.com/csi/9.01.x/en-us/useradminlist/csbi_9.01.x_manufacturing_user_op_sl_en-us_50333.pdf
- https://docs.infor.com/factorytrack/2025.x/en-us/useradminlist/ftslmesug/lsm1455964705943.html
- https://erp.smcusa.com/SyteLine/Language/en-US/mergedProjects/tlc_st/overviews/backflushing/backflush_lots_serials_ovw.htm
- https://docs.firstresonance.io/manage-supply-chain/kitting/kit-parts-to-a-run.md
- https://docs.firstresonance.io/build-hardware/runs-and-execution/step-execution.md
- https://docs.firstresonance.io/manage-supply-chain/kitting/create-and-fulfill-kits
- https://docs.firstresonance.io/build-hardware/bills-of-materials/made-on-assembly
- https://manual.firstresonance.io/features/parts-and-trace/inventory/issue-inventory-to-runs-kitting
- https://support.tulip.co/docs/kitting
- https://support.tulip.co/docs/traceability
- https://fulcrumpro.com/product-update/material-lot-traceability-on-the-job
- https://fulcrumpro.com/product-update/autopick-job-materials
- https://fulcrumpro.com/product-update/materials-workflow-improvements-on-the-bom-routing
- https://fulcrumpro.com/product-update/job-tracking-complete-tab
- https://blogs.sw.siemens.com/opcenter/whats-new-in-opcenter-execution-discrete-2407-0001-version-update/
- https://blogs.sw.siemens.com/opcenter/whats-new-in-opcenter-execution-electronics-2504/
- https://docs.plm.automation.siemens.com/content/easyplan/2.11/EP_PPP/en_US/easy_plan_211_production_process_planning/plant_bop_process_area_planning/assign_product_to_an_operation.html
- https://www.ge.com/digital/documentation/proficy-plant-applications/version2022/t_wq_consume_bom.html
