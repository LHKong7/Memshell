import path from "node:path";
import os from "node:os";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { SkillStore } from "./skills.js";
import { MemoryStore } from "./memory.js";
import { sessionReview } from "./review.js";
import type { MemoryTarget } from "./types.js";

const TOOLKIT_HOME =
  process.env.TOOLKIT_HOME ||
  path.join(os.homedir(), ".self-improving");

const skills = new SkillStore(path.join(TOOLKIT_HOME, "skills"));
const memory = new MemoryStore(path.join(TOOLKIT_HOME, "memories"));

function textResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
  };
}

function errorResult(message: string) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify({ error: message }) }],
    isError: true,
  };
}

export function createServer(): McpServer {
  const server = new McpServer(
    { name: "self-improving-toolkit", version: "0.1.0" },
    {
      instructions:
        "Self-improving toolkit — persistent skills and memory across sessions. " +
        "Use skill_list to check for relevant skills before starting tasks. " +
        "Use skill_create after complex tasks to save your approach.",
    }
  );

  // ── Skill Tools ────────────────────────────────────────────

  server.registerTool(
    "skill_list",
    {
      description:
        "List all available skills with their names and descriptions. Returns a compact index of skills that can be loaded with skill_view.",
    },
    async () => textResult({ skills: skills.list() })
  );

  server.registerTool(
    "skill_view",
    {
      description:
        "Load the full content of a skill to follow its instructions.",
      inputSchema: {
        name: z.string().describe("Skill name from skill_list"),
      },
    },
    async ({ name }) => {
      const content = skills.view(name);
      if (!content) return errorResult(`Skill '${name}' not found`);
      return textResult({ content });
    }
  );

  server.registerTool(
    "skill_create",
    {
      description:
        "Create a new skill from a successful approach. " +
        "Create when: complex task succeeded (5+ steps), errors overcome, " +
        "user-corrected approach worked, non-trivial workflow discovered. " +
        "Content must start with YAML frontmatter (---) containing name and description.",
      inputSchema: {
        name: z
          .string()
          .describe('Lowercase skill name (hyphens ok, e.g. "k8s-deploy")'),
        content: z
          .string()
          .describe("Full SKILL.md content with frontmatter + instructions"),
        category: z
          .string()
          .optional()
          .describe('Optional category folder (e.g. "devops", "debugging")'),
      },
    },
    async ({ name, content, category }) => {
      const result = skills.create(name, content, category || "");
      if (!result.success) return errorResult(result.error!);
      return textResult({ success: true, name });
    }
  );

  server.registerTool(
    "skill_patch",
    {
      description:
        "Fix a skill that has outdated or wrong instructions. " +
        "Use this when you followed a skill and found issues. " +
        "Targeted find-and-replace — preferred over full rewrite.",
      inputSchema: {
        name: z.string().describe("Skill name"),
        old_string: z.string().describe("Text to find in SKILL.md"),
        new_string: z.string().describe("Replacement text"),
      },
    },
    async ({ name, old_string, new_string }) => {
      const result = skills.patch(name, old_string, new_string);
      if (!result.success) return errorResult(result.error!);
      return textResult({ success: true, name });
    }
  );

  server.registerTool(
    "skill_delete",
    {
      description: "Delete a skill that is no longer useful.",
      inputSchema: {
        name: z.string().describe("Skill name to delete"),
      },
    },
    async ({ name }) => {
      const result = skills.delete(name);
      if (!result.success) return errorResult(result.error!);
      return textResult({ success: true, name });
    }
  );

  // ── Memory Tools ───────────────────────────────────────────

  server.registerTool(
    "memory_read",
    {
      description: "Read current memory entries.",
      inputSchema: {
        target: z
          .enum(["notes", "user"])
          .describe('"notes" for agent\'s notes, "user" for user profile'),
      },
    },
    async ({ target }) => {
      const entries = memory.read(target as MemoryTarget);
      return textResult({ target, entries, count: entries.length });
    }
  );

  server.registerTool(
    "memory_add",
    {
      description:
        "Save a new fact to persistent memory. " +
        "Save: user preferences, environment details, conventions, corrections. " +
        "Skip: task progress, session outcomes, temporary state.",
      inputSchema: {
        target: z.enum(["notes", "user"]).describe('"notes" or "user"'),
        content: z.string().describe("The fact to remember"),
      },
    },
    async ({ target, content }) => {
      const result = memory.add(target as MemoryTarget, content);
      if (!result.success) return errorResult(result.error!);
      return textResult({ success: true, target });
    }
  );

  server.registerTool(
    "memory_replace",
    {
      description: "Update an existing memory entry.",
      inputSchema: {
        target: z.enum(["notes", "user"]).describe('"notes" or "user"'),
        old_text: z
          .string()
          .describe("Unique substring to identify the entry to replace"),
        new_content: z.string().describe("New content for that entry"),
      },
    },
    async ({ target, old_text, new_content }) => {
      const result = memory.replace(
        target as MemoryTarget,
        old_text,
        new_content
      );
      if (!result.success) return errorResult(result.error!);
      return textResult({ success: true, target });
    }
  );

  server.registerTool(
    "memory_remove",
    {
      description: "Remove a memory entry that is no longer accurate.",
      inputSchema: {
        target: z.enum(["notes", "user"]).describe('"notes" or "user"'),
        old_text: z
          .string()
          .describe("Unique substring to identify the entry to remove"),
      },
    },
    async ({ target, old_text }) => {
      const result = memory.remove(target as MemoryTarget, old_text);
      if (!result.success) return errorResult(result.error!);
      return textResult({ success: true, target });
    }
  );

  // ── Review Tool ────────────────────────────────────────────

  server.registerTool(
    "session_review",
    {
      description:
        "Review a conversation and suggest what to save as skills or memory. " +
        "WHEN TO CALL: After completing any task that required more than 5 tool calls, " +
        "trial and error or changing approach, user corrections or unexpected failures, " +
        "or discovering a non-obvious workflow. " +
        "Provide a brief summary of what happened and what approach worked.",
      inputSchema: {
        conversation_summary: z
          .string()
          .describe(
            "Summary of the conversation — what was tried, what failed, what worked, what the user corrected"
          ),
      },
    },
    async ({ conversation_summary }) => {
      const existingSkills = skills.list();
      const suggestions = sessionReview(conversation_summary, existingSkills);
      return textResult({ suggestions });
    }
  );

  // ── Resources ──────────────────────────────────────────────

  server.registerResource(
    "skill-index",
    "skills://index",
    {
      description:
        "Compact skill index — names and descriptions of all available skills.",
      mimeType: "text/plain",
    },
    async (uri) => ({
      contents: [
        { uri: uri.href, mimeType: "text/plain", text: skills.index() },
      ],
    })
  );

  server.registerResource(
    "memory-notes",
    "memory://notes",
    {
      description:
        "Agent's persistent notes — environment facts, conventions, lessons.",
      mimeType: "text/plain",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/plain",
          text: memory.readRaw("notes"),
        },
      ],
    })
  );

  server.registerResource(
    "memory-user-profile",
    "memory://user-profile",
    {
      description:
        "User profile — preferences, communication style, workflow habits.",
      mimeType: "text/plain",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/plain",
          text: memory.readRaw("user"),
        },
      ],
    })
  );

  // ── Prompts ────────────────────────────────────────────────

  server.registerPrompt(
    "review-skills",
    {
      description:
        "Review a completed task and decide whether to save or update a skill.",
      argsSchema: {
        conversation_summary: z
          .string()
          .describe("Summary of what happened during the task"),
      },
    },
    async ({ conversation_summary }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text:
              `Review what just happened:\n\n${conversation_summary}\n\n` +
              "Consider:\n" +
              "1. Was a non-trivial approach used that required trial and error?\n" +
              "2. Did you change course due to experiential findings?\n" +
              "3. Did the user expect a different method?\n\n" +
              "If a relevant skill exists, update it with skill_patch.\n" +
              "If a new reusable approach was discovered, create a skill with skill_create.\n" +
              "If nothing is worth saving, say so and move on.",
          },
        },
      ],
    })
  );

  server.registerPrompt(
    "review-memory",
    {
      description:
        "Review a conversation and decide what to save to memory.",
      argsSchema: {
        conversation_summary: z
          .string()
          .describe("Summary of the conversation"),
      },
    },
    async ({ conversation_summary }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text:
              `Review the conversation:\n\n${conversation_summary}\n\n` +
              "Consider:\n" +
              "1. Did the user reveal preferences, persona, or workflow details?\n" +
              "2. Did the user correct your approach or express expectations?\n" +
              "3. Did you discover environment details worth remembering?\n\n" +
              "If something stands out, save it with memory_add.\n" +
              "If nothing is worth saving, say so and move on.",
          },
        },
      ],
    })
  );

  return server;
}

async function main() {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  console.error("Server error:", error);
  process.exit(1);
});
