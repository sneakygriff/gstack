import { test, expect } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { generateAutobuilderSeatC, extractCanonicalBlock } from '../scripts/resolvers/autobuilder';
import { generateAskUserFormat } from '../scripts/resolvers/preamble/generate-ask-user-format';
const root=path.resolve(import.meta.dir,'../autobuilder-loop');
const read=(p:string)=>fs.readFileSync(path.join(root,p),'utf8');
const hash=(s:string)=>crypto.createHash('sha256').update(s).digest('hex');

test('lazy instruction reads are authorized without granting source inspection',()=>{
 const entry=read('SKILL.md.tmpl'),contract=read('sections/contracts.md.tmpl'),gate=read('sections/gate.md.tmpl');
 expect(entry.split('---')[1]).toMatch(/^  - Read$/m);
 expect(entry).toContain('Read is limited to this installed skill');
 expect(contract).toContain('`Read` is limited to this installed skill');
 expect(contract).not.toContain('You have no\nRead/Write/Edit/Glob/Grep');
 expect(contract).toContain('You NEVER read source, diffs, or logs');
 expect(contract).toContain('You NEVER write or edit code');
 expect(contract).toContain('`Workflow`, `Read`');
 expect(gate).toContain('sections/seat-c-review.md');
 expect(gate).not.toContain('reading both skill files from disk');
 expect(contract).toContain('dedicated `sections/seat-c-review.md`');
});

test('every pre-carve source block retains its mapped bytes with only declared contract changes',()=>{
 const map=JSON.parse(read('sections/preservation.json'));expect(map.blocks).toHaveLength(12);
 expect(new Set(map.blocks.map((b:any)=>b.id)).size).toBe(12);
 for(const b of map.blocks){const text=read(b.target);const start=`<!-- PRESERVED:${b.id}:BEGIN -->\n`,end=`\n<!-- PRESERVED:${b.id}:END -->`;
  expect(text.split(start)).toHaveLength(2);expect(text.split(end)).toHaveLength(2);
  const body=text.split(start)[1].split(end)[0];expect(hash(body)).toBe(b.target_sha256);
  if(b.change==='verbatim')expect(b.target_sha256).toBe(b.source_sha256);
 }
});

test('router stays within 1500 words plus the unchanged mandatory question contract',()=>{
 const entry=read('SKILL.md');
 const format=generateAskUserFormat({skillName:'autobuilder-loop',paths:{skillRoot:'~/.claude/skills/gstack'}} as any);
 expect(entry.split(format)).toHaveLength(2);
 expect(read('sections/run-setup.md')).not.toContain('## AskUserQuestion Format');
 expect(entry.replace(format,'').trim().split(/\s+/).length).toBeLessThanOrEqual(1500);
 for(const id of ['run-setup','contracts','build','gate','release','workflow-reference','continuous-queue'])expect(entry).toContain(`sections/${id}.md`);
 for(const text of ['EITHER model FAILs','INVALID never counts as ABSENT','REVIEW_INCOMPLETE','there is no Seat X waiver','BUILT is not','2,500'])expect(entry).toContain(text);
 expect(read('sections/contracts.md.tmpl')).not.toContain('SHIP_METER measurement (`git rev-parse`');
});

test('generated references have no unresolved macros and all manifest targets exist',()=>{
 const manifest=JSON.parse(read('sections/manifest.json'));
 for(const entry of manifest.sections){expect(read(`sections/${entry.file}`)).not.toMatch(/\{\{[A-Z_]+/);expect(read(`sections/${entry.file}.tmpl`).length).toBeGreaterThan(0);}
 const rubric=generateAutobuilderSeatC({skillName:'autobuilder-loop',host:'claude'} as any);expect(rubric).toContain('Apply both checklist passes');
});


test('canonical extraction rejects missing and ambiguous source markers',()=>{
 expect(extractCanonicalBlock('before START policy END after','START','END','fixture')).toBe('START policy');
 for(const input of ['START policy','END policy','START START policy END','START policy END END'])
  expect(()=>extractCanonicalBlock(input,'START','END','fixture')).toThrow('missing or ambiguous');
});


test('host handoff preserves ship range, task ownership and serialized helper lifecycle',()=>{
 const reference=read('sections/continuous-queue.md.tmpl');
 for(const rule of ['base: shipBase','Pass `waves` metadata','gateClass: critical','Serialize helper commands','completionTimeoutMs','missing scope evidence is BLOCKED'])expect(reference).toContain(rule);
});

test('the documented synthesis fallback and override list are the ones the workflow runs',()=>{
 const script=read('autobuilder-unit.js'),contract=read('sections/contracts.md.tmpl');
 const list=(name:string)=>[...script.match(new RegExp(`const ${name} = \\[([^\\]]+)\\]`))![1].matchAll(/'([^']+)'/g)].map(m=>m[1]);
 const chain=list('SYN_CHAIN'),label:Record<string,string>={fable:'Fable','claude-opus-5-6':'Opus 5.6','claude-opus-4-8':'Opus 4.8'};
 const row=contract.match(/^\| Decomposition, synthesis, forum consolidation \|([^|]+)\|([^|]+)\|/m)!;
 const steps=[row[1],...row[2].replace(/\([^)]*\)/g,'').split('→')].map(x=>x.trim());
 expect(steps).toEqual(chain.map(m=>`L1 ${label[m]}`)); // every step in-session, same order, no extra lane
 expect(contract).toContain(`in order \`${chain.join(' → ')}\``);
 const doc=contract.match(/`seatCModel` accept only\s+([^;]+?), anything else stops the unit/)![1];
 expect([...doc.matchAll(/`([^`]+)`/g)].map(m=>m[1])).toEqual(list('ORCH_MODELS'));
 const seatC=read('sections/manual-gate.md.tmpl').match(/on the exact allowlist\s+\(([^;]+);/)![1];
 expect([...seatC.matchAll(/`([^`]+)`/g)].map(m=>m[1]).sort()).toEqual(list('SEATC_MODELS').sort());
});

test('READY_TO_PUBLISH: every consumer hands the packet to the session, and the procedure keeps its order and guards',()=>{
 for(const f of ['SKILL.md','sections/build.md','sections/contracts.md','sections/release.md','sections/workflow-reference.md','sections/continuous-queue.md'])expect([f,read(f).includes('READY_TO_PUBLISH')]).toEqual([f,true]);
 const all=['SKILL.md','sections/build.md','sections/contracts.md','sections/release.md','sections/workflow-reference.md'].map(read).join('\n');
 expect(all).not.toMatch(/shipAttempt|script returns READY \(|returns `PUBLISHED/);
 const release=read('sections/release.md');const steps=release.split('**Publish the packet')[1].split('**After publication')[0];
 const order=['**Authority.**','`pr_body_blob`','Step 14.5','**plain prose only**','gstack-lane commit --cwd','--name-status <packet head> HEAD','gstack-lane scan --cwd','gh pr list --repo','"Known issues (shipped open)"','--from-file <publish_file>','<pr_title_sh> | ~/','git hash-object --no-filters <publish_file>`. Directly before','gh pr edit <n>','push origin <head>:refs/heads/<branch>','git/ref/heads/<branch>','Look before you create, on every run','Only an empty list','gh pr create --repo','`<head>` into the packet\'s `record_pr`','gstack-ci-state --pr'];
 const flat=steps.replace(/\s+/g,' ');const at=order.map(x=>flat.indexOf(x));expect(at).not.toContain(-1);expect([...at].sort((a,b)=>a-b)).toEqual(at);
 const audit=steps.split('**Documentation audit')[1].split('4. **PR text.**')[0].replace(/\s+/g,' ');
 expect(audit).toContain('ends in `.md`, `.txt` or `.rst` and is not generated output');expect(audit).toMatch(/Any other edit — a `\.tmpl` or `\.mdx` source, a generated page, code, config — is `BLOCKED` for this packet: push nothing/);
 expect(audit).toContain('each `M` or `A`');expect(audit).not.toContain('permitted doc paths');
 expect(steps.replace(/\s+/g,' ')).toContain('a stacked unit carries over every entry of its "Known issues (shipped open)" section that the new text lacks');
 expect(steps).not.toMatch(/push (?:-f\b|--force)|--no-verify/);expect(steps).toMatch(/never reword,\s+wrap or reroute/);
 // the session edits one file and compares names; the content diff and the doc edits are the audit subagent's
 expect(audit).toContain("Reading the content diff and every doc edit are that subagent's work");
 expect(read('sections/contracts.md').replace(/\s+/g,' ')).toContain("During publish you may edit one file, the publish file beside the packet's PR body file, and run only the file-name checks step f names; the content diff and every documentation edit belong to the audit subagent.");
 expect(flat).toContain("Run nothing else from ship's Step 19");expect(steps).not.toContain('<default branch>');
 const resume=release.split('**On a resume**')[1].split('**After publication')[0].replace(/\s+/g,' ');
 for(const rule of ['Run steps 1 and 2 (they settle `<head>`), then read the remote ref','- step 3: the ref is absent or an ancestor of `<head>`','go on at step 4. - step 4:','then step 5. - step 5: the ref is `<head>` = pushed. Step 4 without its edit, no second push, then step 7','- step 7: the same ref; step 7 finds the PR and creates nothing','- step 8: the same; step 8 writes the same record again','Any other ref is `BLOCKED`'])expect(resume).toContain(rule);
 // nothing the session can only judge from content: the audit classifies every page it touched
 expect(audit).toContain('decisions holds one line per path of files_updated, `hand-written: PATH` or `generated: PATH`');expect(audit).toContain('the audit says `hand-written`; a path it does not classify counts as generated');expect(audit).not.toContain('no generated-file header');
 // two files: the packet's text is never edited, the published body is rebuilt from it every time
 expect(flat).toContain("the packet's own body file stays as written");expect(flat).toContain('or the current body alone when it already holds that section');expect(flat).toContain('and never after it — editing a PR after a push');
 for(const bin of ['gstack-lane','gstack-ci-state','gstack-autobuilder-ops','gstack-redact','gstack-check-run','gstack-suite-shards'])expect(fs.existsSync(path.join(import.meta.dir,'..','bin',bin))).toBe(true);
});
