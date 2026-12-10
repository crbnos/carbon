# Method Change Approvals Research: Best Practices Survey

## Summary

This survey covers how 7 tools control a proposed change to a routing, a bill of materials (BOM) or a work instruction before release. The tools are SAP S/4HANA, Siemens Teamcenter, PTC Windchill, Arena, Propel, Tulip and GitHub. Odoo PLM is a secondary reference for concurrency. Every tool edits a copy and keeps the released version read-only until approval. Every tool records who approved, when, and with which decision. The tools differ most on 3 points. The first is how they pick approvers. The second is whether 2 open change orders can touch one object. The third is what happens to work in progress. PLM tools pick approvers from rules on the change order (type, product line, item category, lifecycle). GitHub picks approvers from the path of each changed file, and one owner per path is enough. Only Odoo and GitHub let 2 drafts run in parallel and reconcile them later with a rebase. The other tools block or warn on a second open change to one object.

Network note: help.sap.com, support.ptc.com and www.odoo.com did not resolve in this session. All claims come from search-result excerpts of those vendors' pages. This file marks a claim that no vendor page states as **[UNVERIFIED]**.

## Terms used in this file

| This file | SAP | Teamcenter | Windchill | Arena / Propel | Tulip | GitHub |
| --- | --- | --- | --- | --- | --- | --- |
| Change order (the record that holds the proposed edit) | Change record, change number, ECR/ECO | Change notice (ECN) | Change notice, change task | ECO | Published version pending approval | Pull request |
| Change request (the record that asks for a change, before the edit) | ECR | Problem report, change request | Problem report, change request | ECR | none | Issue |
| Affected object (one routing, BOM or instruction on the change order) | Object management record | Solution item | Affected or resulting object | Affected item | App | Changed file |
| Approval rule (the setting that picks approvers) | Status profile plus workflow | Workflow template, signoff team | Change Review Board, Change Implementation Board, promotion approver role | Approval routing (Arena), criteria-based approvers (Propel) | Approval type | CODEOWNERS plus branch protection |
| Release (the edit becomes the live version) | Release key, valid-from date | Release status | Promote to Released | Release | Last published version | Merge |

## Competitors Surveyed

- **SAP S/4HANA** — the enterprise reference. Change records, change numbers with valid-from dates, per-object status.
- **Siemens Teamcenter** — PLM reference for the problem report → change request → change notice chain.
- **PTC Windchill** — PLM reference for review boards, promotion requests and inventory disposition.
- **Arena (PTC) and Propel** — cloud PLM for mid-size manufacturers. Rule-based approver routing.
- **Tulip** — MES work-instruction apps with versioning, approval before publish and GxP e-signature.
- **GitHub** — software version control: CODEOWNERS, required reviews, merge queue, stacked pull requests (Graphite).
- **Odoo PLM** (secondary) — the only ERP found with a rebase between 2 parallel ECOs on one BOM.

## Research Questions

1. How does each tool assign and scope approvers (per item, per category, per work center, global fallback)? Is approval any-of or all-of? Can the author approve?
2. How does each tool handle 2 open change orders on one object: lock, or parallel drafts with a rebase? In what order do they release?
3. What is the unit of approval: the whole change order, one affected object, or one field?
4. What happens to jobs already in progress when a change releases?
5. What audit trail and e-signature does each tool keep, and what does 21 CFR Part 11 require?
6. Who gets a notification, and when?

## Key Consensus Patterns

### 1. Edit a copy; the released version stays read-only

- **SAP**: A change number records the new state of a BOM or routing with a valid-from date. The old state stays valid until that date.
- **Windchill**: A promotion request moves objects to a target state only if all approvers approve. If one approver rejects, the objects keep their original state.
- **Tulip**: An app has one development version. The published version runs on stations until approvers accept the next version.
- **GitHub**: The pull request branch holds the edit. The base branch changes only at merge.
- **Rationale**: Operators must always run one known, approved version. A draft must never leak to the shop floor.

### 2. Approval gates one transition, not every edit

- **SAP**: A workflow step connects to the status network of the change record. The approval step moves the change record to its next status.
- **Windchill**: The Change Review Board approves the change request. The Change Implementation Board approves the plan in the change notice.
- **Tulip**: The author clicks Publish. The version is then "Published pending approval" until every approval type signs.
- **Carbon today**: An approval rule gates the step from Engineering Complete to Implementation (`20261008164140_change-order-approvals.sql`).
- **Rationale**: Approvers review a finished proposal. Intermediate saves need no sign-off.

### 3. Approvers come from rules on the change order, with a fallback

- **SAP**: The change record type selects a status profile. The workflow then picks agents for each step.
- **Arena**: Arena automates approval routing from criteria such as change type, priority and product line.
- **Propel**: Propel assigns approvers from rules on item category, lifecycle phase, fields and ownership.
- **Oracle Agile** (secondary): A workflow adds a set of approvers when the Product Line field holds a given value.
- **Oracle JD Edwards** (secondary): A routing master applies per branch/plant and order type. An order-specific routing can replace it for one ECO.
- **GitHub**: CODEOWNERS maps file paths to owners. The last matching pattern wins.
- **Rationale**: Approvers depend on what the change touches. A default keeps a change order from having no approver.

### 4. A second open change order on one object blocks or must rebase

- **SAP**: Several change numbers can change one BOM in sequence. Each valid-from date ends the validity of the previous record. A KBA says only one change number can change a BOM on one day.
- **Windchill**: Windchill shows a pending-change flag on an object that is on an open change notice. Older releases blocked a revision from being the result of 2 change notices. Under Flexible Change, customers add a validator to block it. **[UNVERIFIED: secondary source, PTC Community]**
- **Tulip**: An author cannot edit a version with pending approvals. To change it, the author cancels the proposal and publishes again.
- **Odoo**: 2 ECOs can start from one BoM version. When the first ECO applies, the second ECO shows a "Previous Eco Bom Changes" tab and an "Apply Rebase" button.
- **GitHub**: Pull requests run in parallel. A merge queue tests each pull request on top of the base branch and the pull requests ahead of it.
- **Rationale**: 2 drafts from one base can silently overwrite each other. A tool must either block the second draft or show the conflict before release.

### 5. The audit trail records each decision

- **Windchill**: The promotion process records each approver's approve or deny decision.
- **Tulip**: The approver re-authenticates to accept a version. Each app completion logs the app version number.
- **GitHub**: The pull request timeline records each review and the reason for removal from the merge queue.
- **Carbon today**: `approvalRequest` stores `requestedBy`, `decisionBy`, `decisionAt` and `decisionNotes`.
- **Rationale**: Quality audits ask who approved which version, and when.

## Answers to Research Questions

1. **Approver assignment and scope.**
   - Scope keys: Arena uses change type, priority and product line. Propel uses item category, lifecycle phase and ownership. JD Edwards uses branch/plant and order type. GitHub uses file path. Tulip sets approvers per app and per approval type. No tool in this survey scopes approvers by work center. **[UNVERIFIED: no source checked a work-center criterion]**
   - Fallback: JD Edwards has a routing master and an order-specific override. GitHub's `*` pattern acts as a global default. Carbon's `approvalRule` already has `defaultApproverId` and `approverGroupIds`.
   - Any-of or all-of: GitHub needs one approval from any owner of a path. Every path with an owner needs its own owner, so the result is "all paths, any owner per path". Windchill promotion needs all approvers. Autodesk PLM needs all listed approvers. Odoo marks each approver as required, optional or comments-only; only required approvers block. Tulip docs conflict: one page says all approvers; the GxP model says one approver per approval type. Teamcenter documents a "quorum" setting; this survey did not read its detail. **[UNVERIFIED: Teamcenter quorum]**
   - Separation of duties: GitHub never lets an author approve their own pull request. GitHub can also require an approval from someone other than the last pusher. Carbon already refuses self-approval for force delete (`forceDeleteApprovalRefusal` in `apps/erp/app/modules/shared/shared.models.ts`). No Tulip, Arena or Propel source states a self-approval rule. **[UNVERIFIED]**
2. **Concurrent change orders on one object.**
   - Lock or block: Tulip (one development version, locked while pending). Windchill (flag, plus customer validators). SAP (sequence by valid-from date, one change number per BOM per day).
   - Parallel with rebase: Odoo ("Apply Rebase"). GitHub (merge queue, rebase).
   - Order of release: SAP orders by valid-from date. GitHub orders by queue position. Graphite merges a stack bottom-up and rebases the pull requests above each merge.
   - Conflict detection: Odoo compares the new production BoM with the BoM the ECO started from. GitHub detects a text conflict, and the merge queue drops a pull request that fails its checks.
3. **Granularity of approval.**
   - SAP sets a status per affected object: "Change possible", "Change unnecessary" or "Change impossible". SAP converts the ECR to an ECO if at least one object needs a change. The change order completes only when every object has "Complete change".
   - Windchill can require a review per change task. The planner sets this per task.
   - Tulip, GitHub and Odoo approve the whole version or pull request. GitHub reviewers can comment per line but approve the whole pull request.
   - No tool in this survey accepts part of one object's edit (one field) and rejects the rest. The author edits again and resubmits.
4. **Jobs in progress.**
   - SAP: An order explodes the BOM at its start date or a fixed explosion date. A change with a later valid-from date does not alter an existing order. **[UNVERIFIED: from KBA excerpts, not a full page]**
   - Windchill: Each affected object has 3 disposition columns: On Order, Work-in-Process and Finished. Values include Use Existing, Rework, Scrap, Convert and Retrofit.
   - Tulip: Stations run the latest published version by default. Each completion logs the version it ran.
   - Carbon today: Jobs copy the method at creation, so a release does not change an open job. **[UNVERIFIED: not traced in code for this survey]**
5. **Audit trail and e-signature.**
   - 21 CFR 11.50: A signed record shows the signer's printed name and the date and time. It also shows the meaning of the signature, for example approval or review.
   - 21 CFR 11.70: The signature links to its record. Nobody can copy it to another record.
   - 21 CFR 11.200: A non-biometric signature uses at least 2 components, such as an ID and a password.
   - Tulip meets this with re-authentication at accept and a GxP data model for app approvals.
6. **Notifications.**
   - Tulip emails every approver when an author publishes.
   - Windchill notifies change task assignees.
   - GitHub requests a review from each code owner when a pull request opens. GitHub uses the CODEOWNERS file of the base branch.
   - Carbon's change order broadcasts a team notification at Start, Implementation and Done (`20260716101500_change-orders.sql`).

## Competitor-Specific Details

### SAP S/4HANA

- The change record (S/4HANA) wraps a change number. The change record type sets the status profile.
- An object management record holds one affected object. Each one has its own status.
- A release key controls when a change is valid for costing, planning and production.
- Valid-from dates chain: the next change number's valid-from date is the previous record's valid-to date.
- Parameter effectivity lets a change apply by serial number or other parameter, not only by date.

### Siemens Teamcenter

- The chain is problem report → change request → change notice. Data common to the 3 objects propagates forward.
- One change request can absorb several problem reports.
- The workflow initiator often does the "select signoff team" task. Teamcenter then creates one "perform signoff" task per reviewer.
- A review board can approve a change order. Siemens material says a change order can also skip the board.

### PTC Windchill

- The Change Review Board approves the change request. The Change Implementation Board approves the change notice plan.
- Full-track changes must pass the Change Review Board. Fast-track changes skip it.
- A change notice holds 1 or more change tasks. Each change task has an assignee and an optional review.
- Promotion request: an "Approval Process" blocks on approvers. A "Review Process" collects comments and blocks nothing.
- Each affected object carries a disposition for On Order, Work-in-Process and Finished stock.

### Arena and Propel

- Arena routes approvals by change type, priority and product line. Arena lets suppliers review an ECO with read-only, edit or approval rights.
- Propel assigns approvers by item category, lifecycle phase, fields and ownership. Propel sets per item whether an edit is open, needs a new revision, needs a change order, or stays blocked.
- Propel contrasts its rules with Agile's approval matrix, which is often an external spreadsheet. This is a vendor claim.
- No Arena or Propel help page on concurrency or minimum approver count was found. **[UNVERIFIED]**

### Tulip

- An app has one development version. Publish creates a version "pending approval".
- 3 default approval types: Compliance, Quality Assurance, Manufacturing Best Practices.
- The accepted version becomes the "Last published version". Stations run it by default.
- The author must cancel a pending proposal to edit it.
- Tulip shows a compare view between app versions.

### GitHub

- CODEOWNERS: the last matching pattern wins. One owner's approval satisfies a pattern.
- Branch protection or rulesets can require a code owner review and a count of approvals.
- "Dismiss stale approvals" removes approvals when new commits arrive. "Require approval of the most recent reviewable push" needs an approver who is not the last pusher.
- The merge queue builds a `merge_group` from the base branch plus the pull requests ahead. Build concurrency is 1 to 100. A failing pull request leaves the queue, and GitHub rebuilds the groups behind it.
- Stacked pull requests (Graphite): each pull request builds on its parent. Merge bottom-up. Graphite rebases the pull requests above each merge.

## Recommended Approach for Carbon

Carbon already has a change order module with draft `makeMethod` rows, an approval rule on `changeOrder` and an `approvalRequest` audit table. These recommendations extend it.

1. **Approve the whole change order once, at one gate.** Keep the existing gate from Engineering Complete to Implementation. This follows SAP, Tulip and GitHub. Per-field approval exists in no surveyed tool.
2. **Pick approvers from rules, with a global fallback.** Add 1 optional scope to `approvalRule`: item group (category). If no scoped rule matches an affected item, use the company default rule. Require one approver per matched rule ("any approver within a rule, every matched rule"). This follows Propel's category rules and GitHub's CODEOWNERS. Leave work-center scope out of v1, because no surveyed tool shows it.
3. **Never let the author approve.** Refuse approval when the user is the change order's creator or the last editor of a draft method. Reuse the self-approval check pattern from `forceDeleteApprovalRefusal`. Reset approvals when the draft changes after a request. This follows GitHub's last-pusher rule and stale-approval dismissal.
4. **Block a second open change order on one item in v1.** If another open change order holds an item, refuse to add the item. Show the blocking change order's ID. Add Odoo-style rebase only when customers ask for parallel drafts. This follows Tulip, SAP sequencing and Windchill's validators, and avoids silent overwrite.
5. **Keep open jobs on their method, and record the decision with a Part 11 manifestation.** A release must not change a job in progress. Add a per-item note for open jobs (Use Existing, Rework, Scrap), following Windchill's disposition. On approve, re-authenticate the approver. Store name, time and meaning ("Approved") in `approvalRequest`. Notify approvers by email when the change order reaches the gate, following Tulip.

## Sources

- https://learning.sap.com/courses/implementing-engineering-change-management-in-sap-s-4hana/working-with-a-status-network_c7e2e3ee-8d7b-4d70-9ea1-3c1972b2fa6f
- https://learning.sap.com/courses/implementing-engineering-change-management-in-sap-s-4hana/using-a-change-record-workflow_f042bfb3-09e1-4d3a-a0e5-a2a918d9d3f1
- https://learning.sap.com/courses/implementing-engineering-change-management-in-sap-s-4hana-cloud-private-edition/working-with-a-parameter-effectivity
- https://learning.sap.com/courses/implementing-product-lifecycle-management-in-sap-s-4hana-cloud-public-edition/material-bom-changes-with-a-change-record_bff134c5-72c9-4e46-aaf4-e6e9c089c425
- https://help.sap.com/saphelp_46C/helpdata/EN/89/a42032461e11d182b50000e829fbfe/content.htm
- https://help.sap.com/saphelp_globext607_10/helpdata/en/d8/7323914b7511d1894b0000e8323c4f/content.htm
- https://help.sap.com/saphelp_globext607_10/helpdata/en/d8/7322a74b7511d1894b0000e8323c4f/content.htm
- https://help.sap.com/SAPHelp_46c/helpdata/EN/f4/7d26ee44af11d182b40000e829fbfe/content.htm
- https://userapps.support.sap.com/sap/support/knowledge/en/3710498
- https://userapps.support.sap.com/sap/support/knowledge/en/3789485
- https://community.sap.com/t5/enterprise-resource-planning-blog-posts-by-members/change-record-in-s4hana-a-new-look-to-ecr-eco-in-s4hana/ba-p/13543240
- https://www.mayahtt.com/wp-content/uploads/2013/03/Teamcenter-Change-Management.pdf
- https://blogs.sw.siemens.com/teamcenter/engineering-change-workflow/
- https://docs.plm.automation.siemens.com/data_services/resources/rapid_start/11.6/rapid_start_help_pdf_412/tdoc/en_US/pdf/rs_managing_product_changes_aw.pdf
- https://support.ptc.com/help/wnc/r12.1.0.0/en/Windchill_Help_Center/ccm_oview/CCMOviewChangeMgmtIntro.html
- https://support.ptc.com/help/wnc/r12.1.0.0/en/Windchill_Help_Center/promotionrequest/ProdMatProcessAbout.html
- https://support.ptc.com/help/wnc/r12.1.0.0/en/Windchill_Help_Center/changemanagement/ChgMgmtDispositionUpdate.html
- https://support.ptc.com/help/wnc/r12.1.0.0/en/Windchill_Help_Center/workflow_chp/WFChp_ChangeActivityChangeNotice.html
- https://www.ptc.com/en/support/article/CS420498
- https://community.ptc.com/t5/Windchill/when-add-Windchill-doc-to-a-CN-if-already-exist-on-another-CN/td-p/535664
- https://community.ptc.com/t5/Windchill/OOTB-to-disable-creating-CN-on-an-object-which-is-present-in-the/m-p/987453
- https://arenasolutions.com/products/plm/features/change-management
- https://www.arenasolutions.com/white-papers/product-innovation-barriers/engineering-processes/
- https://www.propelsoftware.com/solutions/use-case/change-management
- https://www.propelsoftware.com/solutions/use-case/design-controls
- https://converged.propelsoftware.com/blogs/two-common-agile-plm-process-extensions-holding-back-your-business
- https://docs.oracle.com/cd/E50306_29/otn/pdf/user/html_agaae/output/chapter_9.htm
- https://docs.oracle.com/en/applications/jd-edwards/supply-chain-manufacturing/9.2/eoapd/approval-routings.html
- https://help.autodesk.com/cloudhelp/ENU/PLM-360-AppStore/files/FLC-APPSTORE-CHANGE-APPROVAL-TEMPLATE.htm
- https://www.odoo.com/documentation/18.0/applications/inventory_and_mrp/plm/management/approvals.html
- https://www.odoo.com/documentation/18.0/applications/inventory_and_mrp/plm/manage_changes/version_control.html
- https://support.tulip.co/docs/app-approvals
- https://support.tulip.co/docs/app-publication-overview
- https://support.tulip.co/docs/creating-and-managing-app-versions
- https://support.tulip.co/docs/compare-app-versions
- https://support.tulip.co/docs/tulip-gxp-capabilities
- https://gxp-docs.tulip.co/lts12-rev4/models/M_APP_APPR.html
- https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners
- https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/approving-a-pull-request-with-required-reviews
- https://github.blog/changelog/2023-06-06-security-enhancements-to-required-approvals-on-pull-requests/
- https://github.com/orgs/community/discussions/77578
- https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/merging-a-pull-request-with-a-merge-queue
- https://docs.github.com/en/enterprise-server@3.20/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue
- https://graphite.dev/docs/merge-pull-requests
- https://graphite.dev/docs/merge-stack-prs-github
- https://www.law.cornell.edu/cfr/text/21/11.50
- https://www.law.cornell.edu/cfr/text/21/11.70
- https://www.govinfo.gov/content/pkg/CFR-2025-title21-vol1/pdf/CFR-2025-title21-vol1-sec11-200.pdf
