#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TOOLKIT_HOME =
  process.env.TOOLKIT_HOME ||
  path.join(os.homedir(), ".self-improving");

// Resolve paths relative to the project root (one level up from dist/ or src/)
const PROJECT_ROOT = path.resolve(__dirname, "..");

function getStarterSkillsDir(): string {
  return path.join(PROJECT_ROOT, "starter_skills");
}

function getTemplatesDir(): string {
  return path.join(PROJECT_ROOT, "templates");
}

function copyDirRecursive(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function init(): void {
  const skillsDir = path.join(TOOLKIT_HOME, "skills");
  const memoriesDir = path.join(TOOLKIT_HOME, "memories");

  fs.mkdirSync(skillsDir, { recursive: true });
  fs.mkdirSync(memoriesDir, { recursive: true });

  // Copy starter skills
  const starterDir = getStarterSkillsDir();
  if (fs.existsSync(starterDir)) {
    const entries = fs.readdirSync(starterDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dest = path.join(skillsDir, entry.name);
      if (!fs.existsSync(dest)) {
        copyDirRecursive(path.join(starterDir, entry.name), dest);
      }
    }
  }

  console.log(`Initialized self-improving toolkit at ${TOOLKIT_HOME}`);
  console.log(`  Skills:   ${skillsDir}`);
  console.log(`  Memories: ${memoriesDir}`);

  const skillCount = fs.existsSync(skillsDir)
    ? fs.readdirSync(skillsDir).length
    : 0;
  console.log(`  Starter skills installed: ${skillCount}`);
}

function setup(host: string): void {
  const templatesDir = getTemplatesDir();

  switch (host) {
    case "claude-code": {
      const src = path.join(templatesDir, "CLAUDE.md");
      const dest = path.join(process.cwd(), "CLAUDE.md");
      if (!fs.existsSync(src)) {
        console.error(`Template not found: ${src}`);
        process.exit(1);
      }
      if (fs.existsSync(dest)) {
        // Append to existing CLAUDE.md
        const existing = fs.readFileSync(dest, "utf-8");
        const template = fs.readFileSync(src, "utf-8");
        if (!existing.includes("Self-Improving Toolkit")) {
          fs.writeFileSync(dest, existing + "\n\n" + template, "utf-8");
          console.log(`Appended self-improving instructions to ${dest}`);
        } else {
          console.log("Self-improving instructions already present in CLAUDE.md");
        }
      } else {
        fs.copyFileSync(src, dest);
        console.log(`Created ${dest}`);
      }
      console.log("\nAdd this to your .claude/settings.json mcpServers:");
      console.log(
        JSON.stringify(
          {
            "self-improving": {
              command: "node",
              args: [path.join(PROJECT_ROOT, "dist", "index.js")],
              env: { TOOLKIT_HOME },
            },
          },
          null,
          2
        )
      );
      break;
    }

    case "cursor": {
      const src = path.join(templatesDir, "cursor-rules.md");
      const destDir = path.join(process.cwd(), ".cursor", "rules");
      const dest = path.join(destDir, "self-improving.md");
      if (!fs.existsSync(src)) {
        console.error(`Template not found: ${src}`);
        process.exit(1);
      }
      fs.mkdirSync(destDir, { recursive: true });
      fs.copyFileSync(src, dest);
      console.log(`Created ${dest}`);
      break;
    }

    default:
      console.error(
        `Unknown host: ${host}. Supported: claude-code, cursor`
      );
      process.exit(1);
  }
}

function printUsage(): void {
  console.log("Usage: self-improving-toolkit <command>");
  console.log("");
  console.log("Commands:");
  console.log("  init                  Initialize ~/.self-improving/ with starter skills");
  console.log("  setup <host>          Set up integration for a host agent");
  console.log("    claude-code         Set up for Claude Code (CLAUDE.md + MCP config)");
  console.log("    cursor              Set up for Cursor (.cursor/rules/)");
  console.log("");
}

const [, , command, ...args] = process.argv;

switch (command) {
  case "init":
    init();
    break;
  case "setup":
    if (!args[0]) {
      console.error("Missing host argument. Usage: self-improving-toolkit setup <host>");
      process.exit(1);
    }
    setup(args[0]);
    break;
  default:
    printUsage();
    if (command && command !== "help" && command !== "--help") {
      process.exit(1);
    }
}
