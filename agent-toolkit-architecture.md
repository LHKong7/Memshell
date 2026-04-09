# Self-Improving Toolkit: MCP Server + Skill Pack for Any Agent

Build the self-improving system as a **detachable module** — an MCP server that exposes skill and memory management as tools, plus a skill pack that teaches any host agent how to use them. Plugs into Claude Code, Cursor, Windsurf, Cline, or any MCP-capable agent without modifying the host.

---

## Table of Contents

1. [The Problem](#the-problem)
2. [Architecture Overview](#architecture-overview)
3. [What You Ship](#what-you-ship)
4. [Component 1: The MCP Server](#component-1-the-mcp-server)
5. [Component 2: The Skill Pack](#component-2-the-skill-pack)
6. [Component 3: The Meta-Skill](#component-3-the-meta-skill)
7. [The Hard Problem: Triggering Reviews Without Controlling the Loop](#the-hard-problem)
8. [Implementation Plan](#implementation-plan)
9. [Differences from Hermes's Approach](#differences-from-hermess-approach)

---

## The Problem

Hermes Agent's self-improving loop works because Hermes **controls the entire agent loop** — it counts tool iterations, spawns background review agents, injects skill indexes into the system prompt, and intercepts memory tool calls before the general dispatcher.

You want the same capabilities but attached to an agent you don't control. The host agent (Claude Code, Cursor, etc.) owns the loop, the system prompt, and the tool dispatch. You can only interact through the interfaces the host exposes:

- **MCP tools** — the host can call your tools
- **MCP resources** — the host can read your data into its context
- **MCP prompts** — the host can use your prompt templates
- **Files on disk** — the host can read files you write (CLAUDE.md, .cursor/rules, etc.)

The challenge: **how do you make an agent self-improving when you don't control the agent?**

---

## Architecture Overview

```
┌──────────────────────────────────────────────────────────────┐
│                    Host Agent                                 │
│              (Claude Code, Cursor, etc.)                      │
│                                                              │
│  The host agent reads your MCP tools + resources             │
│  and follows instructions from the meta-skill                │
│                                                              │
│  ┌────────────────────────────────────────────────────────┐  │
│  │ System prompt / rules file                             │  │
│  │                                                        │  │
│  │ Includes: meta-skill instructions                      │  │
│  │   "After complex tasks, call skill_manage to save..."  │  │
│  │   "When a skill is wrong, call skill_patch to fix..."  │  │
│  │                                                        │  │
│  │ Includes: skill index (from MCP resource)              │  │
│  │   "- k8s-deploy: Deploy to K8s with PVs"              │  │
│  │   "- debugging: Systematic 4-phase debugging"          │  │
│  └────────────────────────────────────────────────────────┘  │
│                          │                                    │
│            MCP tool calls │                                    │
│                          ▼                                    │
└──────────────────────────┬───────────────────────────────────┘
                           │
                    ┌──────▼──────────────────────┐
                    │  Your MCP Server             │
                    │  (self-improving-toolkit)     │
                    │                              │
                    │  Tools:                      │
                    │    skill_list                 │
                    │    skill_view                 │
                    │    skill_create               │
                    │    skill_patch                │
                    │    skill_delete               │
                    │    memory_read                │
                    │    memory_add                 │
                    │    memory_replace             │
                    │    memory_remove              │
                    │    session_review             │
                    │                              │
                    │  Resources:                  │
                    │    skills://index             │
                    │    memory://notes             │
                    │    memory://user-profile      │
                    │                              │
                    │  Prompts:                    │
                    │    review-skills              │
                    │    review-memory              │
                    │                              │
                    │  Storage:                    │
                    │    ~/.self-improving/         │
                    │      skills/                  │
                    │      memories/                │
                    └──────────────────────────────┘
```

**The key idea:** You can't inject background review agents or count tool iterations. Instead, you push the self-improving behavior into the **host agent's own instructions** via a meta-skill (a rules file) and let the MCP server handle the storage.

---

## What You Ship

Three things, packaged together:

### 1. MCP Server (`self-improving-toolkit`)

A stdio MCP server that exposes skill management, memory management, and session review as tools. Any MCP-capable agent can connect to it.

```json
// claude_desktop_config.json or .claude/settings.json
{
  "mcpServers": {
    "self-improving": {
      "command": "python",
      "args": ["-m", "self_improving_toolkit.server"],
      "env": {
        "TOOLKIT_HOME": "~/.self-improving"
      }
    }
  }
}
```

### 2. Skill Pack (skill files on disk)

A collection of SKILL.md files in `~/.self-improving/skills/`. These include both **domain skills** (debugging, deployment, etc.) and the **meta-skill** that teaches the agent to use the self-improving system.

### 3. Rules File Integration

A rules file (`.claude/CLAUDE.md`, `.cursor/rules/self-improving.md`, etc.) that injects the meta-skill instructions and skill index into the host agent's context. This is the glue that makes the host agent USE the MCP server.

---

## Component 1: The MCP Server

### Tools

The server exposes 10 tools in 3 groups:

#### Skill Tools

```python
@mcp.tool()
def skill_list() -> str:
    """List all available skills with their names and descriptions.
    
    Returns a compact index of skills that can be loaded with skill_view.
    """
    index = []
    for skill_md in skills_dir.rglob("SKILL.md"):
        fm = parse_frontmatter(skill_md.read_text())
        index.append({
            "name": fm.get("name", skill_md.parent.name),
            "description": fm.get("description", ""),
            "category": get_category(skill_md),
        })
    return json.dumps({"skills": sorted(index, key=lambda s: s["name"])})


@mcp.tool()
def skill_view(name: str) -> str:
    """Load the full content of a skill to follow its instructions.
    
    Args:
        name: Skill name from skill_list
    """
    path = find_skill(name)
    if not path:
        return json.dumps({"error": f"Skill '{name}' not found"})
    return json.dumps({"content": path.read_text()})


@mcp.tool()
def skill_create(name: str, content: str, category: str = "") -> str:
    """Create a new skill from a successful approach.
    
    Create when: complex task succeeded (5+ steps), errors overcome,
    user-corrected approach worked, non-trivial workflow discovered.
    
    Content must start with YAML frontmatter (---) containing name and description.
    
    Args:
        name: Lowercase skill name (hyphens ok, e.g. "k8s-deploy")
        content: Full SKILL.md content with frontmatter + instructions
        category: Optional category folder (e.g. "devops", "debugging")
    """
    # validate, atomic write, security scan
    ...


@mcp.tool()
def skill_patch(name: str, old_string: str, new_string: str) -> str:
    """Fix a skill that has outdated or wrong instructions.
    
    Use this when you followed a skill and found issues. 
    Targeted find-and-replace — preferred over full rewrite.
    
    Args:
        name: Skill name
        old_string: Text to find in SKILL.md
        new_string: Replacement text
    """
    ...


@mcp.tool()
def skill_delete(name: str) -> str:
    """Delete a skill that is no longer useful.
    
    Args:
        name: Skill name to delete
    """
    ...
```

#### Memory Tools

```python
@mcp.tool()
def memory_read(target: str = "notes") -> str:
    """Read current memory entries.
    
    Args:
        target: "notes" for agent's notes, "user" for user profile
    """
    ...


@mcp.tool()
def memory_add(target: str, content: str) -> str:
    """Save a new fact to persistent memory.
    
    Save: user preferences, environment details, conventions, corrections.
    Skip: task progress, session outcomes, temporary state.
    
    Args:
        target: "notes" or "user"
        content: The fact to remember
    """
    ...


@mcp.tool()
def memory_replace(target: str, old_text: str, new_content: str) -> str:
    """Update an existing memory entry.
    
    Args:
        target: "notes" or "user"
        old_text: Unique substring to identify the entry to replace
        new_content: New content for that entry
    """
    ...


@mcp.tool()
def memory_remove(target: str, old_text: str) -> str:
    """Remove a memory entry that is no longer accurate.
    
    Args:
        target: "notes" or "user"
        old_text: Unique substring to identify the entry to remove
    """
    ...
```

#### Review Tool

```python
@mcp.tool()
def session_review(conversation_summary: str) -> str:
    """Review a conversation and suggest what to save as skills or memory.
    
    Call this after completing a complex task. Provide a summary of what 
    happened — what was tried, what failed, what worked, what the user 
    corrected. Returns suggestions for skills to create/update and 
    memory to save.
    
    Args:
        conversation_summary: Summary of the conversation and approach taken
    """
    # This is a local analysis — pattern matching on the summary
    # to suggest skill creation or memory saves.
    # NOT an LLM call — the host agent IS the LLM.
    suggestions = []
    
    # Check if any existing skill was mentioned/used
    for skill in list_all_skills():
        if skill["name"] in conversation_summary.lower():
            suggestions.append({
                "type": "skill_update",
                "skill": skill["name"],
                "reason": "This skill was used — review if it needs updates"
            })
    
    # Check for patterns suggesting a new skill
    complexity_signals = [
        "trial and error", "tried multiple", "eventually worked",
        "the fix was", "the solution was", "figured out",
        "non-obvious", "workaround", "the trick is",
    ]
    if any(signal in conversation_summary.lower() for signal in complexity_signals):
        suggestions.append({
            "type": "skill_create",
            "reason": "Complex approach detected — consider saving as a skill"
        })
    
    return json.dumps({"suggestions": suggestions})
```

### Resources

MCP resources let the host agent pull data into its context. This is how you get the skill index and memory into the agent without controlling its system prompt.

```python
@mcp.resource("skills://index")
def get_skill_index() -> str:
    """Compact skill index — names and descriptions of all available skills."""
    lines = []
    for skill_md in skills_dir.rglob("SKILL.md"):
        fm = parse_frontmatter(skill_md.read_text())
        name = fm.get("name", skill_md.parent.name)
        desc = fm.get("description", "")
        lines.append(f"- {name}: {desc}")
    return "\n".join(sorted(lines))


@mcp.resource("memory://notes")
def get_memory_notes() -> str:
    """Agent's persistent notes — environment facts, conventions, lessons."""
    path = toolkit_home / "memories" / "NOTES.md"
    return path.read_text() if path.exists() else "(empty)"


@mcp.resource("memory://user-profile")
def get_user_profile() -> str:
    """User profile — preferences, communication style, workflow habits."""
    path = toolkit_home / "memories" / "USER.md"
    return path.read_text() if path.exists() else "(empty)"
```

### Prompts

MCP prompts are reusable prompt templates the host agent can use. These encode the review logic that Hermes puts in `_SKILL_REVIEW_PROMPT` and `_MEMORY_REVIEW_PROMPT`.

```python
@mcp.prompt()
def review_skills(conversation_summary: str) -> str:
    """Review a completed task and decide whether to save or update a skill."""
    return (
        f"Review what just happened:\n\n{conversation_summary}\n\n"
        "Consider:\n"
        "1. Was a non-trivial approach used that required trial and error?\n"
        "2. Did you change course due to experiential findings?\n"
        "3. Did the user expect a different method?\n\n"
        "If a relevant skill exists, update it with skill_patch.\n"
        "If a new reusable approach was discovered, create a skill with skill_create.\n"
        "If nothing is worth saving, say so and move on."
    )


@mcp.prompt()
def review_memory(conversation_summary: str) -> str:
    """Review a conversation and decide what to save to memory."""
    return (
        f"Review the conversation:\n\n{conversation_summary}\n\n"
        "Consider:\n"
        "1. Did the user reveal preferences, persona, or workflow details?\n"
        "2. Did the user correct your approach or express expectations?\n"
        "3. Did you discover environment details worth remembering?\n\n"
        "If something stands out, save it with memory_add.\n"
        "If nothing is worth saving, say so and move on."
    )
```

### Storage Layout

```
~/.self-improving/
├── skills/
│   ├── debugging/
│   │   └── SKILL.md
│   ├── k8s-deploy/
│   │   └── SKILL.md
│   └── ...
├── memories/
│   ├── NOTES.md          # Agent's notes (§-delimited entries)
│   └── USER.md           # User profile (§-delimited entries)
└── config.yaml           # Optional: char limits, disabled skills, etc.
```

---

## Component 2: The Skill Pack

Ship a set of starter skills that demonstrate the format and provide immediate value. These live in `~/.self-improving/skills/` and are loaded by the MCP server.

Example skill (`skills/debugging/SKILL.md`):

```markdown
---
name: systematic-debugging
description: Use when encountering any bug, test failure, or unexpected behavior. 4-phase root cause investigation.
---

# Systematic Debugging

## Core Principle
NO FIXES WITHOUT ROOT CAUSE INVESTIGATION FIRST.

## Phase 1: Reproduce
1. Get the exact error message and stack trace
2. Find the minimal reproduction case
3. Confirm: can you trigger it reliably?

## Phase 2: Investigate
1. Read the code at the error location
2. Trace the data flow backwards from the error
3. Check recent changes: git log --oneline -20
4. Form a hypothesis about the root cause

## Phase 3: Fix
1. Write a test that reproduces the bug FIRST
2. Make the minimal change that fixes the root cause
3. Verify the test passes

## Phase 4: Verify
1. Run the full test suite
2. Check for regressions
3. Confirm the original error is gone

## Pitfalls
- Don't guess-and-check — understand before fixing
- Don't fix symptoms — find the root cause
- Don't skip the reproduction step
```

---

## Component 3: The Meta-Skill

This is the most important piece. Since you don't control the host agent's loop or system prompt, you need to **teach the agent to use your toolkit** through a rules file that the host agent reads.

### For Claude Code: `CLAUDE.md`

```markdown
# Self-Improving Toolkit

You have access to a self-improving toolkit via MCP that persists knowledge 
across sessions. USE IT.

## Skills — Your Procedural Memory

Before starting a task, check if a relevant skill exists:
1. Call `skill_list` to see available skills
2. If one matches, call `skill_view` to load the full instructions
3. Follow the skill's steps

After completing a complex task (5+ tool calls, trial and error, or user 
corrections), save what you learned:
1. Call `skill_create` with the proven approach
2. Include: trigger conditions, numbered steps, exact commands, pitfalls

When following a skill that has outdated or wrong instructions:
1. Call `skill_patch` to fix the issue immediately
2. Don't wait — fix it now so next time is better

## Memory — Your Persistent Facts

Save durable facts proactively:
- User corrects you → save the correction with `memory_add(target="user")`
- Discover environment detail → save with `memory_add(target="notes")`  
- User states a preference → save with `memory_add(target="user")`

Read your memory at the start of complex tasks:
- Call `memory_read(target="notes")` for your notes
- Call `memory_read(target="user")` for user profile

## After Complex Tasks

When you've just completed something that required significant effort:
1. Call `session_review` with a summary of what happened
2. Follow the suggestions it returns
3. Create/update skills and memory as appropriate
```

### For Cursor: `.cursor/rules/self-improving.md`

Same content, dropped into Cursor's rules directory.

### For Other Agents

Any agent that reads a rules file or system prompt from disk can use this. The content is the same — only the file path changes.

---

## The Hard Problem

### Triggering Reviews Without Controlling the Loop

In Hermes, the nudge system works because the code counts iterations and spawns a background review agent. You can't do that — the host agent controls the loop.

**Three strategies, in order of practicality:**

#### Strategy 1: Rely on the Rules File (Simplest, Recommended)

Put review instructions in the meta-skill (CLAUDE.md / .cursor/rules). The host agent reads these instructions and decides when to act on them. This is not as reliable as a code-level nudge, but it works:

```
After completing a complex task (5+ tool calls, trial and error, or user 
corrections), save what you learned by calling skill_create.
```

Most capable agents (Claude, GPT-4) will follow these instructions if they're clear. The tradeoff: the agent may sometimes forget. But this is the simplest approach and requires zero changes to the host.

#### Strategy 2: The `session_review` Tool as a Prompt

Make the `session_review` tool available and describe it so the agent knows WHEN to call it. The tool description acts as a nudge:

```python
@mcp.tool()
def session_review(conversation_summary: str) -> str:
    """Review a conversation and suggest what to save.
    
    WHEN TO CALL: After completing any task that required:
    - More than 5 tool calls
    - Trial and error or changing approach
    - User corrections or unexpected failures
    - Discovering a non-obvious workflow
    
    Provide a brief summary of what happened and what approach worked.
    """
```

The tool description is part of the tool schema that the host agent sees every turn. It's a persistent reminder.

#### Strategy 3: Resource-Based Nudging (Advanced)

Use a dynamic MCP resource that tracks session state and produces nudge text:

```python
@mcp.resource("toolkit://status")  
def get_toolkit_status() -> str:
    """Returns current toolkit status and any pending review suggestions."""
    notes = read_notes()
    skills_count = count_skills()
    
    status = f"Skills: {skills_count} available. Memory: {len(notes)} entries."
    
    # If it's been a while since last skill creation, add a nudge
    last_created = get_last_skill_creation_time()
    if last_created and (time.time() - last_created) > 3600:  # 1 hour
        status += "\n\nReminder: If you've completed complex tasks recently, consider saving them as skills."
    
    return status
```

This only works if the host agent is configured to read this resource. Claude Code, for example, doesn't auto-read MCP resources — the agent must be told to read them (via the rules file).

#### What You Can't Do

- You **cannot spawn a background agent** — you don't control the process
- You **cannot count tool iterations** — you don't see the tool calls (unless you log them)
- You **cannot inject into the system prompt** — you can only provide resources/tools and hope the rules file does the job
- You **cannot force the agent to review** — you can only suggest it

This is the fundamental limitation of the detachable approach. Hermes gets around it by owning the loop. You compensate with clear instructions and well-designed tool descriptions.

---

## Implementation Plan

### Phase 1: MCP Server Core (~400 lines)

```
self_improving_toolkit/
├── __init__.py
├── __main__.py          # Entry point: python -m self_improving_toolkit.server
├── server.py            # FastMCP server with all tools/resources/prompts
├── skills.py            # Skill CRUD (find, create, patch, delete, list, view)
├── memory.py            # Memory CRUD (read, add, replace, remove)
└── security.py          # Frontmatter validation, content scanning
```

**server.py** — The FastMCP server:

```python
from mcp.server.fastmcp import FastMCP
from .skills import SkillStore
from .memory import MemoryStore

def create_server(home_dir: str = "~/.self-improving") -> FastMCP:
    home = Path(home_dir).expanduser()
    skills = SkillStore(home / "skills")
    memory = MemoryStore(home / "memories")
    
    mcp = FastMCP(
        "self-improving-toolkit",
        instructions=(
            "Self-improving toolkit — persistent skills and memory across sessions. "
            "Use skill_list to check for relevant skills before starting tasks. "
            "Use skill_create after complex tasks to save your approach."
        ),
    )
    
    # Register all tools, resources, prompts
    register_skill_tools(mcp, skills)
    register_memory_tools(mcp, memory)
    register_review_tools(mcp, skills, memory)
    register_resources(mcp, skills, memory)
    register_prompts(mcp)
    
    return mcp
```

**skills.py** — Skill storage (port from Hermes's `skill_manager_tool.py`, simplified):

```python
class SkillStore:
    def __init__(self, skills_dir: Path):
        self.skills_dir = skills_dir
        skills_dir.mkdir(parents=True, exist_ok=True)
    
    def list_skills(self) -> list[dict]:
        """Scan directory, parse frontmatter, return index."""
        ...
    
    def find_skill(self, name: str) -> Path | None:
        """Find a skill by name across all categories."""
        ...
    
    def view_skill(self, name: str) -> str | None:
        """Read full SKILL.md content."""
        ...
    
    def create_skill(self, name: str, content: str, category: str = "") -> dict:
        """Validate + atomic write + security scan."""
        ...
    
    def patch_skill(self, name: str, old: str, new: str) -> dict:
        """Find-and-replace within SKILL.md."""
        ...
    
    def delete_skill(self, name: str) -> dict:
        """Remove skill directory."""
        ...
```

**memory.py** — Memory storage (port from Hermes's `memory_tool.py`, simplified):

```python
ENTRY_DELIMITER = "\n§\n"

class MemoryStore:
    def __init__(self, memories_dir: Path, notes_limit: int = 2200, user_limit: int = 1375):
        self.memories_dir = memories_dir
        memories_dir.mkdir(parents=True, exist_ok=True)
        self.notes_limit = notes_limit
        self.user_limit = user_limit
    
    def read(self, target: str) -> list[str]:
        """Read entries from NOTES.md or USER.md."""
        ...
    
    def add(self, target: str, content: str) -> dict:
        """Append entry with limit check + dedup + security scan."""
        ...
    
    def replace(self, target: str, old_text: str, new_content: str) -> dict:
        """Find by substring, replace."""
        ...
    
    def remove(self, target: str, old_text: str) -> dict:
        """Find by substring, delete."""
        ...
```

### Phase 2: Starter Skill Pack (~5-10 skills)

Port or create foundational skills:

```
~/.self-improving/skills/
├── software-development/
│   ├── systematic-debugging/SKILL.md
│   └── test-driven-development/SKILL.md
├── devops/
│   └── docker-troubleshooting/SKILL.md
└── research/
    └── web-research/SKILL.md
```

### Phase 3: Host Integration Rules Files

Create template rules files for each supported host:

```
templates/
├── claude-code/
│   └── CLAUDE.md             # Drop into project root
├── cursor/
│   └── self-improving.md     # Drop into .cursor/rules/
├── windsurf/
│   └── .windsurfrules        # Drop into project root
└── generic/
    └── instructions.md       # For any agent that reads a rules file
```

### Phase 4: Installer / Setup Script

```bash
# Install the MCP server
pip install self-improving-toolkit

# Initialize the skills directory with starter pack
self-improving-toolkit init

# Add to Claude Code
self-improving-toolkit setup claude-code

# Add to Cursor  
self-improving-toolkit setup cursor
```

The `setup` command:
1. Copies the MCP server config into the host's settings
2. Copies the rules file template into the project
3. Copies the starter skill pack into `~/.self-improving/skills/`

---

## Differences from Hermes's Approach

| Aspect | Hermes | Your Toolkit |
|--------|--------|-------------|
| **Integration** | IS the agent — controls everything | MCP server — host controls the loop |
| **System prompt injection** | Direct — assembles prompt layers in code | Indirect — via rules file that host reads |
| **Skill index** | Built by `build_skills_system_prompt()`, injected as system prompt block | MCP resource `skills://index` + rules file tells agent to check it |
| **Skill loading** | Injected as user message by `build_skill_invocation_message()` | Agent calls `skill_view` MCP tool, gets content in tool result |
| **Memory snapshot** | Frozen at session start, injected into system prompt | Agent calls `memory_read` or reads MCP resource — no freezing needed |
| **Nudge trigger** | Code-level counters (10 turns, 10 iterations) + daemon thread | Rules file instructions ("after complex tasks, review") |
| **Background review** | Spawns a fresh AIAgent in a daemon thread | Not possible — relies on agent following rules file instructions |
| **Review prompt** | Hardcoded in `run_agent.py:1735-1768` | MCP prompt template that host agent can use |
| **Security scanning** | `skills_guard.py` with trust levels | Same — port the scanner, run on every write |
| **Atomic writes** | temp file + `os.replace()` | Same — port the pattern |
| **File locking** | `fcntl.LOCK_EX` for memory files | Same — needed if multiple host sessions share the same toolkit |

### What You Gain

- **Host-agnostic**: Works with any MCP-capable agent, not just one framework
- **No maintenance**: You don't maintain an agent loop, LLM client, or chat interface
- **Composable**: Users keep their preferred agent and add your toolkit on top
- **Simpler codebase**: ~800 lines for the MCP server vs. Hermes's 10,000+ for the agent core

### What You Lose

- **Autonomy**: Can't force the agent to review — it may forget
- **Background processing**: Can't spawn review agents — host must do it inline
- **Prompt control**: Can't guarantee the agent reads your skill index every turn
- **Iteration counting**: Can't track tool call counts to trigger nudges

### The Honest Tradeoff

The detachable approach trades **reliability of the learning loop** for **portability**. In Hermes, the background review always fires after 10 iterations — it's guaranteed by code. In your toolkit, the agent reviews when the rules file tells it to — which depends on the host agent's instruction-following quality and context window pressure.

For Claude Code and Cursor (which read rules files reliably), this works well in practice. For less capable agents, the learning loop may fire less consistently.
