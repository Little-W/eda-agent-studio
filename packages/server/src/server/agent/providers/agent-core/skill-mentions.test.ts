import { describe, expect, test } from "vitest";
import type { AgentPromptContentBlock } from "../../agent-sdk-types.js";
import {
  type AgentCoreSkillDescriptor,
  hasAgentCoreSkillMentionCandidate,
  resolveAgentCoreSkillMentions,
} from "./skill-mentions.js";

const SKILLS: AgentCoreSkillDescriptor[] = [
  { name: "marker-skill", path: "/workspace/.agents/skills/marker-skill/SKILL.md" },
  { name: "second-skill", path: "/workspace/.agents/skills/second-skill/SKILL.md" },
  { name: "docs", path: "/workspace/.agents/skills/docs/SKILL.md" },
];

describe("hasCodexSkillMentionCandidate", () => {
  test("detects leading, inline, and punctuated slash candidates in user text", () => {
    expect(hasAgentCoreSkillMentionCandidate("/marker-skill")).toBe(true);
    expect(hasAgentCoreSkillMentionCandidate("Use /marker-skill.")).toBe(true);
    expect(hasAgentCoreSkillMentionCandidate("Check /docs/api.md then /marker-skill")).toBe(true);
    expect(
      hasAgentCoreSkillMentionCandidate([
        {
          type: "text",
          mimeType: "text/plain",
          contextKind: "chat_history",
          text: "No candidate here",
        },
        { type: "text", text: "Now run /marker-skill!" },
      ]),
    ).toBe(true);
  });

  test("returns false for plain text, file paths, URLs, bare slashes, and non-user blocks", () => {
    expect(hasAgentCoreSkillMentionCandidate("Answer briefly: what is 2+2?")).toBe(false);
    expect(hasAgentCoreSkillMentionCandidate("Read /docs/api.md before replying")).toBe(false);
    expect(hasAgentCoreSkillMentionCandidate("Read /docs/api.md.")).toBe(false);
    expect(hasAgentCoreSkillMentionCandidate("See https://example.com/marker-skill")).toBe(false);
    expect(hasAgentCoreSkillMentionCandidate("Path foo/marker-skill")).toBe(false);
    expect(hasAgentCoreSkillMentionCandidate("Ratio a/b and bare / or /.")).toBe(false);
    expect(
      hasAgentCoreSkillMentionCandidate([
        {
          type: "text",
          mimeType: "text/plain",
          contextKind: "chat_history",
          text: "Prior message used /marker-skill",
        },
        {
          type: "text",
          mimeType: "text/plain",
          title: "Note",
          text: "Attached snippet with /marker-skill",
        },
        {
          type: "image",
          mimeType: "image/png",
          data: "AAAA",
        },
        {
          type: "github_issue",
          mimeType: "application/github-issue",
          number: 5008,
          title: "Fix /marker-skill",
          url: "https://github.com/getpaseo/paseo/issues/5008",
        },
      ]),
    ).toBe(false);
  });
});

describe("resolveCodexSkillMentions", () => {
  test("resolves leading, inline, multiple, deduplicated, and punctuated mentions", () => {
    expect(resolveAgentCoreSkillMentions("/marker-skill Answer briefly.", SKILLS)).toEqual({
      skills: [{ type: "skill", name: "marker-skill", path: SKILLS[0]!.path }],
      prompt: [
        { type: "skill", name: "marker-skill", path: SKILLS[0]!.path },
        { type: "text", text: "$marker-skill Answer briefly." },
      ],
    });

    expect(
      resolveAgentCoreSkillMentions(
        "Use /second-skill, then /marker-skill; finally (/second-skill or /marker-skill!).",
        SKILLS,
      ),
    ).toEqual({
      skills: [
        { type: "skill", name: "second-skill", path: SKILLS[1]!.path },
        { type: "skill", name: "marker-skill", path: SKILLS[0]!.path },
      ],
      prompt: [
        { type: "skill", name: "second-skill", path: SKILLS[1]!.path },
        { type: "skill", name: "marker-skill", path: SKILLS[0]!.path },
        {
          type: "text",
          text: "Use $second-skill, then $marker-skill; finally (/second-skill or $marker-skill!).",
        },
      ],
    });

    expect(
      resolveAgentCoreSkillMentions(
        "Try /marker-skill? /second-skill: [use /docs] {and /docs}",
        SKILLS,
      ),
    ).toEqual({
      skills: [
        { type: "skill", name: "marker-skill", path: SKILLS[0]!.path },
        { type: "skill", name: "second-skill", path: SKILLS[1]!.path },
        { type: "skill", name: "docs", path: SKILLS[2]!.path },
      ],
      prompt: [
        { type: "skill", name: "marker-skill", path: SKILLS[0]!.path },
        { type: "skill", name: "second-skill", path: SKILLS[1]!.path },
        { type: "skill", name: "docs", path: SKILLS[2]!.path },
        {
          type: "text",
          text: "Try $marker-skill? $second-skill: [use $docs] {and $docs}",
        },
      ],
    });
  });

  test("never corrupts file paths, extensions, suffixes, or unknown slash tokens", () => {
    const prompt =
      "Check /docs/api.md, /docs/api.md., /docs.md, /docs-extra, /docs_v2, path/docs, and /unknown.";
    const result = resolveAgentCoreSkillMentions(prompt, SKILLS);
    expect(result).toEqual({ skills: [], prompt });
    expect(result.prompt).toBe(prompt);
  });

  test("scans only user text blocks and leaves images, chat_history, and attachments untouched", () => {
    const chatHistory: AgentPromptContentBlock = {
      type: "text",
      mimeType: "text/plain",
      contextKind: "chat_history",
      text: "History mentioned /docs",
    };
    const textAttachment: AgentPromptContentBlock = {
      type: "text",
      mimeType: "text/plain",
      title: "Pasted text",
      text: "Attachment mentioned /second-skill",
    };
    const image: AgentPromptContentBlock = {
      type: "image",
      mimeType: "image/png",
      data: "AAAA",
    };
    const blocks: AgentPromptContentBlock[] = [
      chatHistory,
      { type: "text", text: "Please run /marker-skill on /docs/api.md." },
      image,
      textAttachment,
    ];

    const result = resolveAgentCoreSkillMentions(blocks, SKILLS);
    expect(result).toEqual({
      skills: [{ type: "skill", name: "marker-skill", path: SKILLS[0]!.path }],
      prompt: [
        { type: "skill", name: "marker-skill", path: SKILLS[0]!.path },
        chatHistory,
        { type: "text", text: "Please run $marker-skill on /docs/api.md." },
        image,
        textAttachment,
      ],
    });
  });
});
