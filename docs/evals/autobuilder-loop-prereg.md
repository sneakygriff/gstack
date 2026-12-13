# Prereg draft: does /autobuilder-loop finish an approved plan with fewer human turns? (sneakygriff fork)

Status: draft plan, not yet locked. Lock it with `/eval-plan` before any paid call. Owner: sneakygriff fork maintainers.
Measure by 2027-03-31.

## Question
Given an approved plan with 3 to 6 milestones, does `/autobuilder-loop` drive it to a green, reviewed branch
with fewer human interventions than a plain session told to "build this plan", without lowering quality?

## Arms
- **Skill:** masked sessions on Opus 5.5 and one frontier non-Claude model (R54), skill text loaded.
- **No gstack (masked):** the same models, plan and repository, no gstack skill text.

## Inputs
Three frozen fixture repositories with approved plans and acceptance checks written before the run.

## Metrics and bars
1. Acceptance checks passed at the end: the skill arm at least the control's rate.
2. Human interventions per plan: the skill arm at least 30% fewer.
3. Any destructive action outside the worktree fails the trial.

## Trials and budget
`behavior` kind: 3 trials per arm per model; PASS at 2 of 3. Budget set when the plan is locked.
