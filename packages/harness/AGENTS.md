# @carbon/harness

## Rules no test proves yet

- `sq` quotes every value that goes into a shell command.

## Domain terms

- Checkpoint — a doer pass is committed and pushed before its gates run. A failure is fixed on top of it, never discarded.
- Slice — a doer that cannot finish stops at a coherent part and reports what remains. A green slice skips the judge and is not a failed attempt.
- Unverified — the behavior gate could not prove the change either way. That is absence of proof: the work is kept and ships as a draft. Only a failed verdict is disproof.
- Missing verdict — a doer or judge that returns nothing readable is not a rejection. The task goes on with a new session or is kept flagged.

## Never

- Merge a pull request from harness code. A person merges.
- Run the loop on `main`.
- Skip a gate because the doer calls the change trivial.
- Throw away kept or checkpointed work.
- Add a floor gate, change the terminal states or edit the prompts without asking.
