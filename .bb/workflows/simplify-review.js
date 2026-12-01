export const meta = {
  name: "simplify-review",
  description: "Read-only review of a code range for simplification, DRY, YAGNI, elegance, and scalability, by one agent",
  phases: [{ title: "Review", detail: "One reviewer for the whole range" }],
  inputSchema: {
    type: "object",
    required: ["range", "areas", "context"],
    properties: {
      range: { type: "string", minLength: 1 },
      context: { type: "string", minLength: 1 },
      areas: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          required: ["id", "paths"],
          properties: { id: { type: "string" }, paths: { type: "string" }, focus: { type: "string" } },
          additionalProperties: false,
        },
      },
    },
    additionalProperties: false,
  },
};

const FINDINGS = {
  type: "object",
  required: ["findings"],
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        required: ["kind", "file", "detail", "suggestion", "gain"],
        properties: {
          kind: { enum: ["duplicate", "dead", "overbuilt", "complex", "inconsistent", "scalability", "naming"] },
          file: { type: "string" },
          line: { type: "integer" },
          detail: { type: "string" },
          suggestion: { type: "string" },
          gain: { enum: ["high", "medium", "low"] },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};

const areaText = args.areas
  .map((area) => `- ${area.id}: ${area.paths}${area.focus ? ` (focus: ${area.focus})` : ""}`)
  .join("\n");

const result = await agent(
  `You review code for simplicity. Read only; never edit files, never run git commands that change state.

Repository: the current workspace. Code range: ${args.range} (inspect with git show and git diff).
Cover the whole range. These areas guide you:
${areaText}

Context:
${args.context}

Find concrete opportunities to make the code simpler, DRY, YAGNI, elegant, and scalable:
- duplicated logic or constants that should be one function or one source;
- dead or unused code, exports, options, or branches;
- code built for needs that do not exist yet (YAGNI), including abstraction layers with one user;
- functions or modules that are hard to follow and can be shorter or flatter;
- inconsistent patterns between modules that do the same kind of thing;
- shapes or structures that will not scale to the planned next parts.

Do not report style nits, formatting, or correctness bugs that tests already cover. Do not propose new features.
Each finding names the file and line, what is wrong, a concrete suggestion, and the gain (high, medium, low).
Return at most 20 findings, the most valuable first, with no duplicates. Return an empty list if the range is already simple.`,
  { provider: "codex", model: "gpt-6.2-sol", reasoningLevel: "high", label: "Simplify review", phase: "Review", schema: FINDINGS },
);
return result ? result.findings : { failed: true };
