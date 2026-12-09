# OEE Providers (machine monitoring)

## The rules are the test titles

- Load and unload, and the load retention: `tests/integration/sql/work-center-loaded-operation.test.sql`. It is run by hand with psql; its header has the command.

## Rules no test proves yet

- Assign refuses a running row, a Done or Canceled operation and a locked job, checked under row locks in its transaction (`assignUnattributedMachineTime`).
- Unmapping or remapping a device first ends the sensor's open time on the old work center, then posts it (`deleteWorkCenterDevice`, `upsertWorkCenterDevice`).
- Uninstalling Sense ends the sensor time of every Sense device and keeps the mappings, so a reconnect resumes from each cursor (`senseOnUninstall`).
- A repeated End never moves an end time or ends a newer event (`endMachineProductionEvent`, `endProductionEvent`).
- Two concurrent posts of one event: the second is refused with 409 (`PRODUCTION_EVENT_POSTED_CONCURRENTLY_ERROR`).

## Domain terms

- Attribution rules — the sensor decides whether the machine ran; the owner of each moment decides who gets it. A moment while maintenance blocks the work center goes to the queue. A moment after an operator press in the same run goes to the queue. Else it goes to the operation loaded then, if `machineTimeRefusal` allows it. Else the queue. The queue is `unattributedMachineTime`, a review list with no status; assigning a row turns it into a Machine event. The order in which reports and presses arrive does not change the owner.
- Loaded operation — the open `workCenterLoad` row. Any event inserted with no `endTime` loads its operation; Done, Canceled, delete or a move unloads it; a Pause does not. `jobOperationId` has no foreign key: a second `jobOperation`↔`workCenter` relationship makes PostgREST refuse existing embeds (PGRST201).
- Press — an operator's Machine Start or Pause. A machine has one machine time, shared by operators, so a press ends every open Machine event on the work center.
- Blocked — a Down dispatch blocks from its creation until Completed or Cancelled. This is broader than the view `workCentersWithBlockingStatus`, which counts In Progress only.
- Sense paging — Sense ignores `offset` and answers 400 for `offset=0`, so `listStateChanges` pages by time and drops repeated event ids.
- The Sense webhook — a Sense company has at most one, and it may belong to another system; only a settings save takes over one that points elsewhere. Sense disables a failing webhook (`disabled_reason`). PATCH never re-enables it; `POST …/enable` does. Only create and rotate return the secret, and a rotate stops the old one at once. A delivery is a nudge to sync one station, never the data. The route answers 410 while Sense is not installed, so Sense disables it until the next install.

## Never

- Infer a job from the schedule. Only a load attributes time.
- Trim or replan a closed Machine event: it may be posted. A stored change at or before `appliedThrough` is logged, not replanned.
- Register the Sense webhook on an origin Sense cannot reach (`webhookOrigin`). The sweep alone syncs those installs.

## How it connects

- production — a Machine event posts when it ends through `post-production-event`. Operation finish and `complete_job_to_inventory` post what a failed post left.
- backups — `ID_REF_COLUMNS` remaps `workCenterLoad.jobOperationId`.
