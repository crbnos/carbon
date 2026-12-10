# MES Andon Help Calls Research: Best Practices Survey

## Summary

This survey looks at how MES and connected-worker tools let a line-side operator ask for help in one or two taps. It covers SAP Digital Manufacturing, First Resonance ION, Manufacturo, Tulip, Redzone, MachineMetrics, Plex and Epicor Advanced MES. AVEVA MES, Factbird and andon-escalation vendors fill the gaps as reference points.

The consensus record is one "andon call" per problem. The call has a company-configured reason, and each reason routes to one responder group. The lifecycle is Open → Acknowledged → Resolved. The key timestamps are created, acknowledged and resolved. Dedicated andon tools escalate an unacknowledged call to the next tier after a set number of minutes. SAP DM and Tulip leave escalation to add-ons.

An andon call does not stop the line by default. Tulip keeps the andon call apart from the downtime event, and a stop is a separate choice. The standard metrics are time to acknowledge, time to resolve, and calls per reason and per station.

Note on evidence: this session could search the web but could not fetch vendor pages. Each finding below comes from search-result extracts of the named vendor pages. Findings marked "not found" are gaps, not proof that the feature is missing.

## Competitors Surveyed

- **SAP Digital Manufacturing (DM)** — the enterprise reference. It has a "Raise Alert" plugin on the Production Operator Dashboard (POD) and a "Manage Alerts" app.
- **SAP ME** — the older SAP MES. The search found no andon documentation for it.
- **First Resonance ION** — an MES for hardware builds. Its operators raise an "issue" from a run step.
- **Manufacturo** — an MES for regulated manufacturing. The search found no andon documentation for it.
- **Tulip** — the leading connected-worker platform. It ships andon apps in its Library: Andon Terminal, Andon Management and Andon Functional Example.
- **Redzone** — a frontline productivity tool. It has a "Call for Help" feature with admin-configured reasons and a Reliability module for maintenance requests.
- **MachineMetrics** — machine monitoring. It has a "Call for Help" button as an operator-triggered workflow.
- **Epicor Advanced MES** — it has "Next Gen Andon", an issue-tracking and messaging application.
- **Plex (Rockwell)** — the search found no andon documentation for it.
- **Reference points** — AVEVA MES (andon requestor and receiver loop), Factbird (andon call log) and andon-escalation vendors (Kissflow, iFactory, SG Systems) for escalation tiers.

## Key Consensus Patterns

### 1. One record per call, with a reason that the company configures

- **SAP DM**: The operator picks an alert type in the "Raise Alert" POD plugin. SAP ships predefined types: Supervisor Request, Material Request and Quality Request. The customer defines alert fields in "Manage Alert Data Schemas" and assigns them in "Manage Alert Types".
- **Redzone** (low confidence, see Competitor-Specific Details): The operator picks a predefined reason and can add a comment. Only an admin user can add reasons.
- **MachineMetrics**: The admin builds one button per need: "Call for Help", "Call Maintenance", "Need Material", "Quality Issue", "First Article Ready" and "Need Tooling".
- **AVEVA MES**: "Andon types" classify each request, for example production, maintenance and safety. The company can extend or reduce the list.
- **Rationale**: A fixed list never fits every plant. A short company list keeps the operator choice to one or two taps.

### 2. Each reason routes to one responder group

- **SAP DM**: The alert carries the operator's plant. Only users of that plant see it in "Manage Alerts".
- **MachineMetrics**: Each button or downtime category runs its own workflow. "Need Tooling" or "Tool Unavailable" notifies the tool crib. "Tool Break" notifies maintenance.
- **AVEVA MES**: Each andon type links to one role or user who handles that category.
- **Epicor Advanced MES**: An andon signal goes to one person, a few people, or everyone who must respond.
- **Rationale**: The operator chooses the problem, not the person. The reason decides who gets the call.

### 3. Open → Acknowledged → Resolved, with a separate cancel path

- **SAP DM**: Alert statuses are New, In_Process, Closed and AutoArchived. In_Process is the acknowledged state.
- **Tulip**: The Action table holds andon events with the statuses New, In progress and Closed. The downtime log records Reported Date and Closed Date. Only one andon event per location can be open at a time.
- **Redzone**: A call stays active until a responder marks it Solved.
- **AVEVA MES**: The receiver acknowledges the call. The requestor marks it resolved. The receiver can acknowledge again with new notes until the requestor confirms.
- **Factbird**: Each call records when it started, who acknowledged it and when, how long it took to resolve, and comments.
- **Rationale**: The acknowledged state tells the operator that help is coming. It also splits the wait into two measured parts.

### 4. Escalate an unacknowledged call after N minutes

- **SAP DM**: The search found no native timed escalation. SAP lists a partner add-on (Andonix by Tripi) for it. That add-on escalates to the next level when the first responders do not fix the problem.
- **Tulip**: An automation sends an email or SMS when an andon event starts or gets an assignee. The search found no built-in escalation timer.
- **Andon-escalation vendors**: Each call type has a response target. If the target passes with no acknowledgement, the system moves the call to the next tier automatically. One published matrix uses team leader in seconds, supervisor at 1–2 minutes, maintenance at 5 minutes and plant manager at 15 minutes.
- **Rationale**: A clock escalates more reliably than a person who notices a light. The acknowledgement stops the escalation clock.

### 5. An andon call is not a line stop

- **Tulip**: An alert at a station does not change the station status. An andon event that the operator reports as downtime changes the station status to Down and creates a downtime event.
- **Toyota practice (Wikipedia, Vorne)**: The first pull asks for help and alerts the team leader without a stop. The line stops only if the problem stays open.
- **MachineMetrics and Factbird**: A machine stop and its downtime reason are one record. The help button is a separate trigger. A downtime category can start a help workflow.
- **Rationale**: The reasons "I don't know what to do" and "I need a tool" do not stop the machine. An automatic stop would corrupt OEE.

### 6. Show the call on the station, on a board and on the responder's phone

- **Tulip**: The Andon Management app shows a station map. A station with an open event shows red, and the user opens it for details. Digital Andon Monitoring sorts open calls by time, category and notes.
- **SAP DM**: Responders see the alert in "Manage Alerts". Community posts add email and Telegram messages through custom production processes.
- **Epicor Advanced MES**: Alerts go by text message, email or audible alarm.
- **Rationale**: The station shows the state to the operator. The board shows all open calls to the area. The phone reaches a responder who is away from the board.

### 7. Report time to acknowledge, time to resolve and call counts

- **Factbird**: It reports the call time, the acknowledgement time and person, and the time to resolve.
- **Shoplogix and Fabrico**: Digital andon measures the time to acknowledge and the time to resolve each call.
- **SG Systems glossary**: Time to acknowledge shows if people trust the system. Time to resolve shows if the system works.
- **Rationale**: The 2 durations plus a count per reason and per station give a Pareto of where help is needed.

## Answers to Research Questions

1. **Entity and lifecycle.** The common record is one call per problem: SAP DM "alert", AVEVA "andon request", Tulip andon event in an Action table. The common states are Open (SAP "New"), Acknowledged (SAP "In_Process", Tulip "In progress") and Resolved (SAP "Closed", Redzone "Solved"). SAP adds AutoArchived. The search found no product with a named Escalated state. Escalation is a tier number on an open call. The common timestamps are created, acknowledged (with the person) and resolved (Factbird, Tulip Reported Date and Closed Date). No surveyed product documents a Cancelled state, but Carbon's `materialRequest` already has Cancelled and Dismissed.
2. **Reasons and routing.** Every product with documentation uses a company-configured list: SAP alert types, Redzone admin reasons, MachineMetrics buttons, AVEVA andon types. SAP and AVEVA ship a starter list that the company can change. Routing is per reason: an AVEVA andon type links to a role, and a MachineMetrics workflow links to a notification target. SAP scopes visibility by plant. The search found no product that documents reason colours or a per-work-center reason list.
3. **Escalation.** Dedicated andon tools escalate an unacknowledged call to the next tier after a target time for each call type (Kissflow, iFactory, Andonix). SAP DM and Tulip leave escalation to partner add-ons or custom automations. The tiers usually run team leader, then supervisor, then specialist, then plant manager.
4. **Line stop and OEE.** An andon call does not stop the line by default. Tulip separates an alert (no status change) from a reported andon downtime (station goes Down). Lean practice uses a first pull for help and a stop only if the problem stays open. Machine monitoring tools start from the machine stop and use its downtime reason as the trigger.
5. **Display and acknowledgement.** Tulip shows a station map and a list of open calls. SAP shows calls in "Manage Alerts", and partner add-ons send email or messages. Epicor sends text, email and audible alarms. AVEVA and Factbird record the acknowledging person. The search found no documentation of how each product shows "acknowledged" on the operator's screen.
6. **Metrics.** Time to acknowledge, time to resolve, and the person who acknowledged (Factbird, Shoplogix, Fabrico). Calls per reason and per station come from the reason and location fields (Tulip, Factbird Pareto).
7. **Terminology.** "Andon" is the industry term for the system and the signal (Tulip, Epicor, AVEVA, Factbird, Redzone blog). The operator-facing button is most often "Call for Help" (Redzone, MachineMetrics). SAP DM uses "alert" and "Raise Alert". AVEVA uses "andon request". "Andon call" is common in lean and vendor writing.

## Competitor-Specific Details

### SAP Digital Manufacturing

- The "Raise Alert" POD plugin creates an alert of an alert type. A production process can also create an alert through the "Create Alert" service.
- Predefined alert types include Supervisor Request, Material Request and Quality Request.
- The customer defines alert fields in "Manage Alert Data Schemas" and links them to types in "Manage Alert Types".
- Alert statuses are New (1), In_Process (10), Closed (15) and AutoArchived (20).
- Since release 2411, the plugin writes the operator's current plant to the alert. "Manage Alerts" shows a user only the alerts of the current plant.
- The search found no native timed escalation. SAP's partner catalogue lists Andonix for andon escalation.

### SAP ME

- The search found no andon or andon call documentation.

### First Resonance ION

- An operator raises an "issue" from a run step, an inspection or a CAPA workflow. An issue is a quality record (NCR), not an andon call.
- Issue statuses are Pending, In Progress, In Review and Resolved.
- A "Must Close By" field can block run progress until the issue reaches a status.
- The search found no andon or andon call feature.

### Manufacturo

- The search found no andon or andon call documentation.

### Tulip

- Andon Terminal: the operator reports downtime or raises an alert. A reported andon creates a downtime event and an action item.
- Andon Management: a station map. An alert does not change the station status. An andon event does.
- Andon Functional Example: one "(Log) Downtime Events" table. Its required fields are ID, Location, Reported Date and Closed Date. Its optional fields are Title and Assignee. Only one andon event per location can be open.
- The Action table holds andon, quality and safety events, with Status (New, In progress, Closed), Location and Severity.
- "Andon Alerting for Station Down" is an automation that emails a supervisor when an event has the station-down status.

### Redzone

- Confidence is low: a public Notion guide describes "Call for Help", but the guide does not name Redzone.
- "Call for Help": the operator picks a reason, adds an optional comment and sends it. The notification names the workstation. The call stays active until a responder marks it Solved.
- Only an admin can add reasons.
- The Reliability module lets operators send a maintenance request. A "Maintenance Action" can open a MaintainX work order.

### MachineMetrics

- An "operator-triggered workflow" adds a button to the operator dashboard. "Call for Help" is the standard example.
- Other buttons: "Call Maintenance", "Need Material", "Quality Issue", "First Article Ready", "Need Tooling".
- A downtime category can also start a workflow, for example "Tool Unavailable" notifies the tool crib.
- The search found no acknowledge or escalate step.

### Epicor Advanced MES

- "Next Gen Andon" is an issue-tracking and messaging application with a workflow for issue resolution.
- Alerts go by text message, email or audible alarm, to one, a few or all responders.
- The search found no documentation of escalation timers.

### Plex

- The search found no andon or "call for assistance" documentation.

### Reference: AVEVA MES

- A requestor raises an andon request. A receiver acknowledges it. The requestor marks it resolved. The receiver can acknowledge again with new notes.
- Andon types link to the role or user who handles them.

### Reference: Factbird

- The andon log records the call time, who acknowledged it and when, the time to resolve, and comments.

## Recommended Approach for Carbon

1. **Use "andon call" as the entity term and "Call for Help" as the operator button.** This follows Tulip, Epicor and AVEVA for the system, and Redzone and MachineMetrics for the button.
2. **Use a company-configured reason list with a seeded starter set.** This follows SAP's predefined alert types and Redzone's admin reasons. Seed 3 reasons: "Need a tool", "Need instructions" and "Need a supervisor".
3. **Route each reason to one responder group.** This follows AVEVA andon types and MachineMetrics workflows. Reuse the notification-group pattern of maintenance dispatches.
4. **Use the lifecycle Open → Acknowledged → Resolved, plus Cancelled.** This follows SAP DM, Tulip and AVEVA. Record `acknowledgedAt`, `acknowledgedBy`, `resolvedAt` and `resolvedBy`. Keep escalation as a tier number on an Open call, not as a status.
5. **Do not stop the line or change OEE on an andon call.** This follows Tulip and the lean first-pull practice. If the operator must stop, keep the maintenance dispatch and its OEE impact as the separate choice.
6. **Do not duplicate the existing records.** A "Need material" or "Need a tool listed on the operation" tap should create a `materialRequest`. A machine problem should create a maintenance dispatch. A quality problem should create a quality issue. Only the reasons without a record type become andon calls.
7. **Add timed escalation later, as a second phase.** SAP DM and Tulip ship without it, and dedicated andon tools add it. Escalate an Open call after N minutes per reason, to the next responder group.
8. **Show the call state on the station and to responders.** Show "Acknowledged by {person}" on the operator's screen. Report time to acknowledge, time to resolve and calls per reason and per work center.

## Sources

- https://community.sap.com/t5/supply-chain-management-blog-posts-by-sap/use-the-alert-service-now-across-multiple-plants/ba-p/13901156
- https://help.sap.com/doc/3204cf665a724c7a8ed4b3c1160fc2d7/Cloud/en-US/index.html
- https://www.sap.com/products/erp/partners/tripi-connected-tech-inc-andonix.html
- https://community.sap.com/t5/supply-chain-management-blog-posts-by-members/connect-dm-to-telegram-amp-email-real-time-nc-scrap-alert-notifications/ba-p/14067706
- https://docs.firstresonance.io/track-quality/issues/overview.md
- https://docs.firstresonance.io/track-quality/issues-and-ncrs/states-dispositions-and-resolutions
- https://support.tulip.co/docs/andon-management
- https://support.tulip.co/docs/andon-terminal
- https://support.tulip.co/docs/andon-functional-example
- https://support.tulip.co/docs/andon-alerting-for-station-down
- https://support.tulip.co/docs/common-tulip-tables
- https://www.rzsoftware.com/blog/andon-meaning
- https://www.rzsoftware.com/integrations/maintainx
- https://globalreader.notion.site/How-to-use-Call-for-Help-1e3107edbcf14d068f7d2674259f8c23
- https://www.machinemetrics.com/blog/introducing-operator-triggered-workflows
- https://docs.machinemetrics.com/docs/product-guides/automations-workflows-guide
- https://epicor.com/en/products/manufacturing-execution-software-mes/advanced-mes/andon
- https://www.epicor.com/en/products/manufacturing-execution-software-mes/advanced-mes/ptw-alerts/
- https://docs.aveva.com/bundle/composable-and-model-driven-mes/page/1537500.html
- https://www.factbird.com/academy-lessons/an-overview-of-factbird-andon-tool
- https://kissflow.com/appstore/andon-line-stop-escalation-software
- https://ifactoryapp.com/analytics-reporting/andon-escalation-matrix-template
- https://sgsystemsglobal.com/glossary/andon/
- https://shoplogix.com/digital-andon-cord-systems/
- https://www.fabrico.io/blog/digital-andon-with-mes-and-oee-platforms-escalation-response-times-data-trail/
- https://en.wikipedia.org/wiki/Andon_(manufacturing)
- https://vorne.com/learn/key-concepts/andon
