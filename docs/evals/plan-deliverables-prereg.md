# Prereg draft: does /plan-deliverables produce checkable acceptance criteria? (sneakygriff fork)

Status: draft plan, not yet locked. Lock it with `/eval-plan` before any paid call. Owner: sneakygriff fork maintainers.
Measure by 2027-03-31.

## Question
Given an approved design or plan, does `/plan-deliverables` produce per-milestone acceptance criteria that are
measurable and each paired with a concrete check, more often than a plain session asked for acceptance criteria?

## Arms
- **Skill:** masked sessions on Opus 5.5 and one frontier non-Claude model (R54), skill text loaded.
- **No gstack (masked):** the same models and plans, no gstack skill text.

## Inputs
Five frozen approved plans with a key, written before the run, of the milestones each must cover.

## Metrics and bars
1. Share of criteria that are measurable and name a runnable check: the skill arm at least 20 points above control.
2. Milestone coverage against the key: no lower than control.

## Trials and budget
`behavior` kind: 3 trials per arm per model; PASS at 2 of 3. Budget set when the plan is locked.
