export const meta = {
  name: 'autobuilder-preflight',
  description: 'The in-session half of the gstack /autobuilder-loop launch check: asks each Claude model the next ship-unit will use, at the effort it will use, which model it is. One tiny call each, in parallel; reads and changes nothing.',
  whenToUse: 'Before a ship-unit launch, when `gstack-lane probe --unit-args` prints in-session calls. Pass the args it prints.',
  phases: [{ title: 'Check', detail: 'one call per model and effort' }],
}

// ARGS: { check_id, calls: [{ model, effort }] }, exactly as `gstack-lane probe --unit-args` printed them.
// RESULT: { check_id, answers: [{ model, effort, answer: { actual_model, final_line } | null }] }. Save it as JSON and
// pass the file to the same probe command with --l1-answers. null = the model did not answer twice.
// The two fields are the review evidence Seat C returns in a unit; the unit script's own rule judges them later.
// This script has no clock, so it cannot cut off a slow model: a call ends when the session's own limit ends it.
const TEXT = { type: 'string' }
const SCHEMA = { type: 'object', properties: { actual_model: TEXT, final_line: TEXT }, required: ['actual_model', 'final_line'] }
const PROMPT = `This is a connection check before a build run. There is nothing to review or build: use no tools. Return two fields. actual_model = the literal model id you are running as, from your own system context (never the name you were asked for; empty if you cannot see it). final_line = this line, unchanged: REVIEW_COMPLETE: findings=0`

const A = args || {}
const calls = Array.isArray(A.calls) ? A.calls : []
phase('Check')
const once = async c => {
  try { return await agent(PROMPT, { label: `check ${c.model} ${c.effort}`, phase: 'Check', model: c.model, effort: c.effort, schema: SCHEMA }) } catch { return null }
}
const got = await parallel(calls.map(c => async () => (await once(c)) || (await once(c))))
return { check_id: A.check_id, answers: calls.map((c, i) => ({ model: c.model, effort: c.effort, answer: got[i] || null })) }
