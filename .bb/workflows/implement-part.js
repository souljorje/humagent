export const meta = {
  name: "implement-part",
  description: "Implement one part of the Humagent redesign: workers build the plan, a reviewer and a validator check it, workers fix up to two times, then the run reports done or escalates",
  phases: [
    { title: "Implement", detail: "One worker per slice of the plan" },
    { title: "Check", detail: "Reviewer and validator in parallel" },
    { title: "Fix", detail: "One worker fixes every reported issue" },
  ],
  inputSchema: {
    type: "object",
    required: ["part", "intent", "plan", "criteria", "checks", "slices"],
    properties: {
      part: { type: "string", minLength: 1 },
      intent: { type: "string", minLength: 1 },
      plan: { type: "string", minLength: 1, description: "The full plan, or the workspace path of the plan file and a summary" },
      criteria: { type: "array", minItems: 1, items: { type: "string", minLength: 1 } },
      checks: { type: "array", minItems: 1, items: { type: "string", minLength: 1 }, description: "Commands the validator runs" },
      slices: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          required: ["id", "task"],
          properties: {
            id: { type: "string", minLength: 1 },
            task: { type: "string", minLength: 1 },
            files: { type: "array", items: { type: "string" } },
          },
          additionalProperties: false,
        },
      },
      context: { type: "string", description: "Paths of the decision records and other reading" },
    },
    additionalProperties: false,
  },
};

// Models and efforts follow ~/.codex/agents: worker gpt-6.2-sol high, reviewer gpt-6.2-sol medium, validator gpt-6-luna low.
const MAX_FIX_ROUNDS = 2;

const criteriaText = args.criteria.map((c, i) => `${i + 1}. ${c}`).join("\n");
const checksText = args.checks.map((c) => `- ${c}`).join("\n");
const contextText = args.context ? `\nRead first:\n${args.context}\n` : "";

const header = `Part: ${args.part}
Intent (what must become true): ${args.intent}
${contextText}
Plan:
${args.plan}

Acceptance criteria:
${criteriaText}
`;

const WORK_RESULT = {
  type: "object",
  required: ["changedFiles", "summary", "openIssues"],
  properties: {
    changedFiles: { type: "array", items: { type: "string" } },
    summary: { type: "string" },
    openIssues: { type: "array", items: { type: "string" } },
  },
  additionalProperties: false,
};

const REVIEW_RESULT = {
  type: "object",
  required: ["pass", "findings"],
  properties: {
    pass: { type: "boolean" },
    findings: {
      type: "array",
      items: {
        type: "object",
        required: ["status", "detail"],
        properties: {
          criterion: { type: "string" },
          status: { enum: ["missing", "partial", "different", "unplanned", "defect"] },
          file: { type: "string" },
          line: { type: "integer" },
          detail: { type: "string" },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};

const VALIDATION_RESULT = {
  type: "object",
  required: ["pass", "failures"],
  properties: {
    pass: { type: "boolean" },
    failures: {
      type: "array",
      items: {
        type: "object",
        required: ["command", "excerpt"],
        properties: {
          command: { type: "string" },
          exitCode: { type: "integer" },
          excerpt: { type: "string" },
          environment: { type: "boolean", description: "True when the failure comes from the sandbox or the machine, not from the code" },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};

const workerRules = `Rules for the worker:
- Do the assigned task and nothing more. Edit only files the task needs.
- Do not commit, push, or change git branches. The orchestrator commits.
- Other workers may edit other files in this workspace at the same time. Touch only your slice.
- Return the changed files, a short summary, and open issues.`;

function implement(slice) {
  const files = slice.files && slice.files.length ? `\nFiles of this slice: ${slice.files.join(", ")}` : "";
  return agent(
    `${header}\nYour slice: ${slice.id}\n${slice.task}${files}\n\n${workerRules}`,
    { provider: "codex", model: "gpt-6.2-sol", reasoningLevel: "high", label: `Worker: ${slice.id}`, phase: "Implement", schema: WORK_RESULT },
  );
}

function check(changedFiles, round) {
  const files = changedFiles.length ? changedFiles.join("\n") : "(see git status and git diff)";
  return parallel([
    () =>
      agent(
        `${header}\nChanged files:\n${files}\n\nYou are the reviewer. Never edit files.
Review the implementation (git diff against the branch base, plus untracked files) against the plan and each acceptance criterion.
For each criterion that is not met, report missing, partial, or different. Report changes the plan does not include as unplanned. Report correctness bugs as defect.
Reference each finding by file path and line. Set pass to true only if every criterion is met and no defect remains.`,
        { provider: "codex", model: "gpt-6.2-sol", reasoningLevel: "medium", label: `Reviewer, round ${round}`, phase: "Check", schema: REVIEW_RESULT },
      ),
    () =>
      agent(
        `${header}\nYou are the validator. Run validation commands only. Never edit files.
Run each command:\n${checksText}\n
Set pass to true only if every command exits 0. For each failure, give the command, the exit code, and a short error excerpt.
If a failure comes from the sandbox or the machine (for example, a browser that cannot start), set environment to true.`,
        { provider: "codex", model: "gpt-6-luna", reasoningLevel: "low", label: `Validator, round ${round}`, phase: "Check", schema: VALIDATION_RESULT },
      ),
  ]);
}

function issuesOf(review, validation) {
  const issues = [];
  if (!review) issues.push("The reviewer returned no result.");
  else for (const f of review.findings) issues.push(`[review: ${f.status}] ${f.file ? `${f.file}${f.line ? `:${f.line}` : ""} ` : ""}${f.criterion ? `(${f.criterion}) ` : ""}${f.detail}`);
  if (!validation) issues.push("The validator returned no result.");
  else for (const f of validation.failures) issues.push(`[validation${f.environment ? ", environment" : ""}] ${f.command}${f.exitCode !== undefined ? ` (exit ${f.exitCode})` : ""}: ${f.excerpt}`);
  return issues;
}

phase("Implement");
const built = (await parallel(args.slices.map((slice) => () => implement(slice)))).filter(Boolean);
if (built.length !== args.slices.length) {
  return { status: "escalate", reason: "A worker failed to finish its slice.", rounds: 0, work: built, issues: [] };
}
let changedFiles = [...new Set(built.flatMap((w) => w.changedFiles))];
const work = [...built];

let round = 0;
for (;;) {
  phase("Check");
  const [review, validation] = await check(changedFiles, round);
  const pass = Boolean(review && review.pass && validation && validation.pass);
  const issues = issuesOf(review, validation);
  if (pass) {
    log(`Part passed after ${round} fix round(s).`);
    return { status: "done", rounds: round, changedFiles, work, review, validation, issues };
  }
  const onlyEnvironment = validation && !validation.pass && validation.failures.every((f) => f.environment) && review && review.pass;
  if (onlyEnvironment) {
    return { status: "escalate", reason: "Only environment failures remain. The code passed review.", rounds: round, changedFiles, work, review, validation, issues };
  }
  if (round >= MAX_FIX_ROUNDS) {
    return { status: "escalate", reason: `Issues remain after ${MAX_FIX_ROUNDS} fix rounds.`, rounds: round, changedFiles, work, review, validation, issues };
  }
  round += 1;
  phase("Fix");
  const fixed = await agent(
    `${header}\nChanged files so far:\n${changedFiles.join("\n")}\n\nFix round ${round} of ${MAX_FIX_ROUNDS}. The reviewer and the validator reported these issues. Fix all of them:\n${issues.map((i) => `- ${i}`).join("\n")}\n\nIf an issue is wrong, do not change code for it; explain why in openIssues.\n\n${workerRules}`,
    { provider: "codex", model: "gpt-6.2-sol", reasoningLevel: "high", label: `Worker: fix round ${round}`, phase: "Fix", schema: WORK_RESULT },
  );
  if (!fixed) {
    return { status: "escalate", reason: "The fix worker failed to finish.", rounds: round, changedFiles, work, review, validation, issues };
  }
  work.push(fixed);
  changedFiles = [...new Set([...changedFiles, ...fixed.changedFiles])];
}
