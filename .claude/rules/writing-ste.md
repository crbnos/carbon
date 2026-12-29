---
paths:
  - ".claude/skills/spec-writing/**"
  - ".claude/skills/plan/**"
  - ".claude/skills/research/**"
  - ".claude/skills/explain/**"
---

# Writing style for specs, plans and explainers — "STE-80"

Applies to every spec, plan, research note and run log you write under `.ai/` (git-ignored), every `/explain` page, and the hand-off message that presents any of them. STE-80 is about 80% of ASD-STE100 Simplified Technical English. Code, SQL, identifiers, commands and quoted error text stay exact.

## Do

- Keep an instruction to 20 words or fewer.
- Keep a descriptive sentence (a fact, a reason) to 25 words or fewer. A rationale may go to 30.
- Give one instruction per sentence. Split "do X and then do Y" into two steps.
- Write instructions in the imperative: "Run the migration.", not "The migration should be run."
- Use the active voice and name the actor: "The trigger sets `status`", not "`status` is set".
- Keep a paragraph to 6 sentences or fewer, on one topic.
- Write a sequence of actions as a numbered list, one action per item.
- Put the condition before the action: "If the job is Paused, skip it."
- Put a warning before the step it guards.
- Give each concept one word and keep it. Never alternate synonyms for variety.
- Use the simple word: use, start, end, help, show, about. Not utilize, commence, terminate, facilitate, demonstrate, approximately.
- Keep noun clusters to 3 words: "the date the supplier confirms the order", not "supplier order confirmation date value".
- Keep the articles "the" and "a". Telegraphic text is allowed only inside numbered Steps lists and task `<summary>` lines.
- Use simple tenses: present for facts, imperative for instructions, future only for planned behavior.
- Write a number, a column name or a named state. Never "some", "various", "etc." or "as appropriate".
- Use the canonical domain term from `docs/content/src/glossary/terms.ts` (Make to Order, Backflush, Lineside, Supersession). Never replace a domain term with a "simpler" word.
- Count an identifier in code font (`jobMaterial`, `companyId`) as one word.
- Use an `-ing` form or a phrasal verb ("set up", "picking list") when the alternative reads worse.
- Prefer a table to prose for a comparison, a decision or a mapping. A table cell need not be a full sentence.

Before and after: "Utilize the existing service function to facilitate retrieval of the data." becomes "Use `getJobMaterialItemIds` to read the item ids." "Various edge cases etc. should be handled appropriately." becomes "Handle 3 cases: quantity 0, a deleted item, and a cancelled job."

## Enforcement

STE-80 is a gate, not a guideline. It applies to every research note, spec, plan and run log you write or change under `.ai/`, and to the message that hands any of them to the human. It applies in every mode: supervised, autonomous `/conductor` and headless runs. STE-80 is the author's job. The human reviews the decisions in a document, never its style.

### Write-time habits

Use these as you write each sentence, not afterwards:

1. Start with the actor: "The route action saves the row".
2. Put one fact or one instruction in each sentence. Put a full stop where you would write "and".
3. Put the condition first: "If X, do Y."
4. Turn every sequence into a numbered list as you write it.
5. Use the term you used before. Do not switch to a synonym.
6. Write a number or a name, never "some", "various" or "etc.".

### The review pass

Do the STE-80 review pass on each such file before you hand it off or mark a phase done. Do it again after every later edit to the file.

1. Read the whole file, one paragraph at a time. Skip code blocks, SQL, tables, headings and the Sources list.
2. For each sentence that runs past about two lines, count its words. A word in code font counts as one word.
3. Split each instruction over 20 words and each descriptive sentence over 25 words (30 for a rationale).
4. Find each "is / are / was / were / be / been" plus a past participle. If it hides the actor, make the actor the subject.
5. Split each paragraph that has more than 6 sentences.
6. Search for "etc.", "various", "some", "as appropriate", "TBD", "utilize", "facilitate", "approximately". Replace each with a number, a name or a simpler word.
7. List the key terms of the document. Make sure each concept has one name only.
8. Tick every box of the self-check below before you continue.

### Subagent output is raw material

1. In every subagent prompt that returns prose for a document, add: "Write your report in STE-80 (`.claude/rules/writing-ste.md`)."
2. Never paste a subagent's result into the document as it is. Rewrite each part in STE-80 and in the document's own terms.
3. After you merge a subagent's result into a document, do the review pass on that document again, before any other step.
4. If a subagent edits a document directly, do the review pass yourself when it reports back.
5. Check the facts too. A rewrite can turn a careful claim into a false general one ("ProShop and E2 print it" becomes "all products print it").

### Self-check before you finish a document

- [ ] No instruction over 20 words, no descriptive sentence over 25 (30 for a rationale)
- [ ] No passive sentence that hides the actor
- [ ] Every multi-step action is a numbered list
- [ ] Each concept has exactly one name in the whole document
- [ ] No "etc.", "various", "as appropriate", "TBD"

## Never

- Never draft in ordinary English with a plan to convert it later. Write STE-80 from the first sentence.
- Never ask the human to check STE-80, and never hand off a file "for an STE-80 review". Rewrite until it passes.
- Never report a file as done while one self-check box is unticked.
- Never skip the review pass: not for a clear subagent summary, not for "only the research file", not in autonomous mode, not because a subagent says it followed STE-80, not for a small edit.

## Enforced by a check

None. The review pass is the only gate.

## See also

- `.claude/skills/spec-writing/SKILL.md`, `.claude/skills/plan/SKILL.md`, `.claude/skills/explain/SKILL.md`
