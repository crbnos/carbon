# Method flow view Research: Best Practices Survey

## Summary

This survey asks how ERP and MES products draw a routing as a diagram. It covers parallel operations, rework paths keyed to a result, return points, loop limits, outside processing and sub-assemblies. It also asks if any product uses IDEF0, IDEF3 or BPMN. ERP products (SAP PP, Epicor Kinetic, Plex, Oracle Fusion, PTC Windchill MPMLink) show a routing as a list or a tree. MES products draw it as a graph: SAP Digital Manufacturing, Critical Manufacturing and iBASEt Solumina. In the MES graphs, rework is a predefined path with an explicit return point. SAP also counts loops against a limit. No product uses IDEF0, IDEF3 or BPMN. Each product uses its own box-and-arrow notation. Most sources are text only, so the drawn shapes stay unconfirmed.

Builds on: `.ai/research/2026-11-10-conditional-corrections.md`.

## Competitors Surveyed

- **SAP S/4HANA (PP)**: the reference for routings, with parallel and alternative sequences and rework operations.
- **SAP Digital Manufacturing (and SAP ME)**: a routing designer canvas with return actions, nonconformance (NC) routings and a loop limit.
- **Critical Manufacturing**: a flow designer with child flows, alternate flows and rework paths.
- **iBASEt Solumina**: an operation flow diagram with decision and return nodes.
- **AVEVA MES**: dynamic routing for rework, keyed to a reason.
- **First Resonance ION**: rework as a redline on the running procedure, with an issue (NCR) for disposition.
- **Epicor Kinetic, Plex, Oracle Fusion Manufacturing, PTC Windchill MPMLink**: ERP and PLM routing displays.
- **Tulip, Siemens Opcenter, Manufacturo**: searched. The sources gave no routing graph detail.

## Key Consensus Patterns

### 1. ERP products list the routing. MES products draw it.

- **SAP PP**: the operation overview is a list of operations, work centers and short text. Assignment overviews list components, tools (PRTs) and inspection characteristics per operation. S/4HANA removes the Operation Graphic button from CA02 and CA03.
- **Epicor Kinetic**: Job Entry shows a tree of assemblies, operations and materials.
- **Oracle Fusion**: a work definition is a list by operation sequence. Parallel operations use predecessor and successor rows on a separate page.
- **SAP Digital Manufacturing**: the routing designer is a canvas. The author drags operations, nested routings and actions (Scrap, Return) onto it and joins them with arrows.
- **Critical Manufacturing**: the Edit Flow Structure view draws Steps and Flows as boxes and arrows.
- **iBASEt Solumina**: a white paper lists an "Operation Flow Diagram with Decisions and Return Nodes" in the Bill of Process.
- **Rationale**: a list is the fastest way to enter and edit operations. A graph is the clearest way to see branches and loops. MES products need branches and loops, so they draw them.

### 2. Rework is a predefined path with a return point

- **SAP Digital Manufacturing**: an NC routing holds the repair process for a nonconformance. A Return action sends the unit to a named operation, the original activity, or a previous activity.
- **Critical Manufacturing**: each Step carries Rework Paths. A path has a reason, a Go To flow path and a Return flow path. A child flow's paths apply in its parent flow.
- **AVEVA MES**: a reason and a routing code select a dynamic routing process. Re-entry codes set where the unit returns.
- **SAP PP**: a rework operation is a row the planner inserts into the order, by hand or from a reference operation set through a trigger point.
- **First Resonance ION**: a person adds a redline to the run, often from a standard rework procedure. An issue records the disposition: use as is, rework or scrap.
- **Rationale**: a predefined path makes rework repeatable and costed. An explicit return point tells the floor where the unit goes next.

### 3. A loop has a limit

- **SAP Digital Manufacturing**: "Maximum Loop Count" sets how many times a unit can pass a step again. 0 means no limit. Site, operation and routing step can each override it.
- **Other products**: the sources do not say.
- **Rationale**: a unit that fails again and again must stop and go to a person, not loop forever.

### 4. Parallel work runs between a branch point and a return point

- **SAP PP**: a parallel sequence starts at a branch operation and rejoins at a return operation.
- **SAP Digital Manufacturing**: a simultaneous group runs its activities at the same time. An any-order group runs them in any order, and all must finish before the unit leaves.
- **Epicor Kinetic**: each operation has a relation to the one before it: Start-to-Start, Finish-to-Start or Finish-to-Finish.
- **Critical Manufacturing**: a Non-Sequential Block holds Steps that run in any order.
- **Rationale**: parallel work needs a start point and a join point, or the schedule and the floor cannot tell when the unit moves on.

### 5. A routing step can hold a whole routing

- **SAP Digital Manufacturing**: a routing can include another routing as a step.
- **Critical Manufacturing**: a Flow can hold Child Flows.
- **Epicor Kinetic**: sub-assemblies are child assemblies in one job tree.
- **Rationale**: a deep product is readable only one level at a time.

### 6. No product uses a formal notation

- **IDEF0** (FIPS 183, 1993): a box is a function. Inputs enter on the left, controls on the top, outputs leave on the right, and mechanisms enter on the bottom. A diagram decomposes into child diagrams of 3 to 6 boxes. The standard says it does not model sequence.
- **IDEF3**: units of behavior join by precedence links. Junctions set the branch logic: AND, OR and XOR. Only a secondary source confirms the junction symbols.
- **BPMN**: one paper says BPMN needs extensions for manufacturing. No source shows a product that draws routings in BPMN.
- **All surveyed products**: they use their own box-and-arrow notation.
- **Rationale**: shop staff read operations, work centers and results, not a modelling standard.

## Answers to Research Questions

1. Do products draw the routing as a graph? ERP products use a list or a tree (SAP PP, Epicor, Plex, Oracle, Windchill). MES products draw a graph (SAP Digital Manufacturing, Critical Manufacturing, Solumina).
2. Who uses the graph: author, reviewer or operator? SAP Digital Manufacturing and Critical Manufacturing author on the graph. SAP PP gives the planner lists. No source shows an operator who reads a routing graph.
3. How does a graph show rework and its trigger? As a predefined path from a step to a correction, with a return point (SAP Digital Manufacturing, Critical Manufacturing, AVEVA). The trigger is a nonconformance code, a reason code or a person's choice. Only SAP routes on an out-of-limit measurement, from the earlier survey.
4. How does it show a loop limit? SAP stores a Maximum Loop Count. No source says how the canvas draws it.
5. How does it show outside processing and sub-assemblies? Sub-assemblies are nested routings or child flows (SAP Digital Manufacturing, Critical Manufacturing). Epicor runs outside processing as a subcontract operation with a PO out and a receipt back. No source shows how a graph draws it.
6. Does any product use IDEF0, IDEF3 or BPMN? No. **Unanswered**: the exact shapes each canvas draws. No source showed the images.

## Competitor-Specific Details

### SAP

| Concept | SAP PP term | SAP Digital Manufacturing term |
|---|---|---|
| Parallel path | Parallel sequence | Simultaneous group, any-order group |
| Alternate path | Alternative sequence, chosen by lot size | Not covered |
| Branch point | Branch operation | Not covered |
| Return point | Return operation | Return action with a target |
| Rework | Rework operation (control key), reference operation set | NC routing, disposition routing |
| Loop limit | Not covered | Maximum Loop Count |

### Critical Manufacturing

A Rework Path can apply only to queued or only to processed material. From version 11, the return point can be any Step in the top flow. A Temporary Off-Flow sends material to any flow, then back to the Step it came from.

### First Resonance ION

Reviewers approve redlines, one at a time or in bulk. A redline that recurs must become a new procedure revision. Run review checks open redlines, open issues and approvals before the run completes.

### Oracle Fusion Manufacturing

The planner sets the "Enable Parallel Operations" flag when they create the work definition. The flag cannot change later. Alternates are whole work definitions, ranked by production priority.

## Recommended Approach for Carbon

1. Keep the operations list as the authoring surface, and add a graph beside it. This follows the ERP list for entry and the MES graph for branches.
2. Use Carbon's own box-and-arrow notation. No surveyed product uses IDEF0, IDEF3 or BPMN.
3. Use IDEF0 only for the content of a box: parts in, steps and parameters that control, work center and tools that do the work, the part out. Lay the boxes out by sequence, which IDEF0 does not model.
4. Draw a correction as a path off the main line, with an arrow back to its return point. This follows Critical Manufacturing's Go To and Return paths and SAP's Return action.
5. Show the attempt limit on the return arrow, and an exit to Scrap or a quality issue past it. This follows SAP's Maximum Loop Count.
6. Draw `With Previous` operations as a parallel lane that starts at the operation before and joins at the next `After Previous` operation. This follows SAP's branch and return operations.
7. Open a sub-assembly's own flow from its box, one level at a time. This follows SAP's nested routings and Critical Manufacturing's child flows.

## Sources

- SAP Help, parallel and alternative sequences: https://help.sap.com/saphelp_46C/helpdata/EN/b1/c042f8439a11d189410000e829fbbd/content.htm
- SAP Help, sequences: https://help.sap.com/saphelp_470/helpdata/en/45/a91b52ab7311d189090000e8323492/content.htm
- SAP Help, routing screens: https://help.sap.com/saphelp_me60/helpdata/en/43/4cbf53f106b44ce10000000a174cb4/content.htm
- SAP note, Operation Graphic button missing in S/4HANA: https://userapps.support.sap.com/sap/support/knowledge/en/3325837
- SAP Community, missing graphical operation function: https://answers.sap.com/t5/enterprise-resource-planning-q-a/sap-s-4-missing-graphical-operation-function-in-routing/qaq-p/12393991
- SAP Help, rework operations: https://help.sap.com/saphelp_470/helpdata/en/90/ba69a9446711d189420000e829fbbd/content.htm
- SAP Community, rework operation set by trigger point: https://groups.community.sap.com/t5/enterprise-resource-planning-blogs-by-members/rework-operation-of-ros-assign-to-production-order-using-trigger-point/ba-p/13552878
- SAP blog, rework order without material: https://blogs.sap.com/2017/09/28/create-production-order-without-material-for-rework/
- SAP Learning, creating routings: https://learning.sap.com/courses/configuring-sap-digital-manufacturing-for-execution-basic-data-and-configuration/creating-routings
- SAP Learning, creating nonconformance routings: https://learning.sap.com/courses/configuring-sap-digital-manufacturing-for-execution-basic-data-and-configuration/creating-nonconformance-routings
- SAP ME Help, Return action: https://help.sap.com/saphelp_me61/helpdata/EN/8d/911acd30d34a6282dc78ef5defca39/content.htm
- SAP Community, Maximum Loop Count: https://answers.sap.com/questions/10895430/re-max-loop-count-in-routing.html
- SAP note, loop count override: https://userapps.support.sap.com/sap/support/knowledge/en/3558769
- Critical Manufacturing, flow modeling: https://help.criticalmanufacturing.com/tutorials/modules/routing-and-dispatching/flow-modeling/flowmodeling/
- Critical Manufacturing, rework: https://help.criticalmanufacturing.com/tutorials/modules/routing-and-dispatching/rework/
- Critical Manufacturing, routing on defect class: https://devblog.criticalmanufacturing.com/blog/20250604_smart_routing_for_defect_classification/
- AVEVA MES, dynamic routing usage: https://docs.aveva.com/bundle/manufacturing-execution-system/page/74922.html
- AVEVA MES, dynamic routing settings: https://docs.aveva.com/bundle/manufacturing-execution-system/page/74936.html
- iBASEt, Solumina brochure: https://ibaset.com/resource/solumina-mes-brochure
- iBASEt, white paper on model-based process definitions: https://www.ibaset.com/wp-content/uploads/iBase-t-Whitepaper_Authoring-Process-Definitions-in-a-Model-based-Environment.pdf
- First Resonance, redlines and deviations: https://docs.firstresonance.io/build-hardware/runs-and-execution/redlines-and-deviations
- First Resonance, issues: https://docs.firstresonance.io/track-quality/issues/overview.md
- First Resonance, completion and review: https://docs.firstresonance.io/build-hardware/runs-and-execution/completion-and-review
- Siemens, Opcenter Execution Discrete 3.0: https://blogs.sw.siemens.com/opcenter/the-chief-innovations-in-siemens-opcenter-execution-discrete-3-0/
- Tulip, conditional trigger logic: https://support.tulip.co/docs/conditional-trigger-logic
- Epicor users, scheduling operations: https://www.epiusers.help/t/job-scheduling-board-scheduling-operations/100994
- Epicor users, sub-assembly scheduling: https://www.epiusers.help/t/scheduling-subassemblies-on-a-job/106369
- Epicor users, alternate methods: https://www.epiusers.help/t/using-alternate-methods-effectively/95519
- Epicor users, subcontract operations: https://epiusers.help/t/subcontract-operations-complete/62481
- Epicor users, subcontract workflow: https://www.epiusers.help/t/correct-sub-contract-workflow/91137
- Plex, process routings datasheet: https://datasheets.globalspec.com/ds/plex-systems/process-routings/996f8095-5306-4675-b373-58affa78e5f5
- PTC Windchill, process plans: https://support.ptc.com/help/windchill/r13.1.2.0/en/Windchill_Help_Center/mpmlink/ExpMPM_PPCreate.html
- PTC Windchill, routing plans: https://support.ptc.com/help/windchill/r13.1.2.0/en/Windchill_Help_Center/mpmlink/ExpMPM_RPCreate.html
- Oracle, work definitions: https://docs.oracle.com/en/cloud/saas/supply-chain-and-manufacturing/24c/faumf/overview-of-work-definitions.html
- Oracle, parallel operations: https://docs.oracle.com/en/cloud/saas/readiness/scm/26b/inv26b/26B-inventory-wn-f43586.htm
- IDEF0 specification (FIPS 183): https://www.idef.com/wp-content/uploads/2016/02/idef0.pdf
- IDEF0 overview: https://en.wikipedia.org/wiki/IDEF0
- IDEF0 box count: https://idef.com/?p=6
- IDEF3 overview: https://en.wikipedia.org/wiki/IDEF3
- BPMN extensions for manufacturing: https://www.iaas.uni-stuttgart.de/publications/INPROC-2011-18-A-Proposal-for-BPMN-Extensions-for-the-Manufacturing-Domain.pdf
