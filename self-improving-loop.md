# The Self-Improving AI Agent: How Hermes Learns From Experience

This document explains how Hermes Agent implements its autonomous learning loop — the mechanism that lets it create reusable skills from experience, refine them during use, and build persistent memory across sessions.

---

## Table of Contents

1. [The Big Picture](#the-big-picture)
2. [End-to-End Process Walkthrough](#end-to-end-process-walkthrough)
   - [Phase 1: Session Initialization — Loading Past Knowledge](#phase-1-session-initialization--loading-past-knowledge)
   - [Phase 2: The Agent Loop — Doing Work and Counting](#phase-2-the-agent-loop--doing-work-and-counting)
   - [Phase 3: Post-Response — Nudge Check and Background Review](#phase-3-post-response--nudge-check-and-background-review)
   - [Phase 4: Background Review Agent — Autonomous Learning](#phase-4-background-review-agent--autonomous-learning)
   - [Phase 5: Skill/Memory Persistence — Writing to Disk](#phase-5-skillmemory-persistence--writing-to-disk)
   - [Phase 6: Next Session — Reaping the Benefits](#phase-6-next-session--reaping-the-benefits)
   - [Phase 7: Mid-Use Refinement — Skills Improve Through Use](#phase-7-mid-use-refinement--skills-improve-through-use)
3. [Component Deep Dives](#component-deep-dives)
   - [Skills (Procedural Memory)](#component-1-skills-procedural-memory)
   - [Memory (Declarative Memory)](#component-2-memory-declarative-memory)
   - [The Nudge System](#component-3-the-nudge-system-autonomous-review-triggers)
   - [The Background Review Agent](#the-background-review-agent)
4. [Critical Analysis: What "Self-Improving" Actually Means](#critical-analysis-what-self-improving-actually-means-here)
5. [Key Design Decisions](#key-design-decisions)
6. [File Reference](#file-reference)

---

## The Big Picture

The self-improving loop has three pillars:

1. **Skills** — Procedural memory: step-by-step instructions for *how to do a specific task*, saved as SKILL.md files on disk
2. **Memory** — Declarative memory: durable facts about the user and environment, saved in MEMORY.md / USER.md
3. **Nudge triggers** — Periodic background reviews that autonomously decide whether to create/update skills or memory

The key insight: **the agent doesn't wait for the user to tell it to learn**. After enough tool-calling iterations or user turns, a background review agent spawns, reviews the conversation, and decides independently whether something is worth saving.

### Visual Overview

```
┌─────────────────────────────────────────────────────────────────────┐
│                        SESSION N                                    │
│                                                                     │
│  ┌──────────────┐    ┌──────────────────┐    ┌───────────────────┐  │
│  │ Load from    │    │  Agent Loop      │    │ Post-Response     │  │
│  │ disk:        │───▶│                  │───▶│                   │  │
│  │ - Skills     │    │  User message    │    │ Nudge check:      │  │
│  │   index      │    │       ↓          │    │ - memory counter  │  │
│  │ - Memory     │    │  LLM call        │    │   ≥ 10 turns?     │  │
│  │   snapshot   │    │       ↓          │    │ - skill counter   │  │
│  │ - Guidance   │    │  Tool calls      │    │   ≥ 10 iters?     │  │
│  │   constants  │    │  (counter++)     │    │       ↓           │  │
│  └──────────────┘    │       ↓          │    │ Spawn background  │  │
│                      │  Loop until done │    │ review agent      │  │
│                      └──────────────────┘    └────────┬──────────┘  │
│                                                       │             │
│                                              ┌────────▼──────────┐  │
│                                              │ Review Agent      │  │
│                                              │ (daemon thread)   │  │
│                                              │                   │  │
│                                              │ Reads full convo  │  │
│                                              │ Decides: worth    │  │
│                                              │ saving?           │  │
│                                              │      ↓            │  │
│                                              │ Calls:            │  │
│                                              │ - skill_manage()  │  │
│                                              │ - memory()        │  │
│                                              └────────┬──────────┘  │
│                                                       │             │
│                                              ┌────────▼──────────┐  │
│                                              │ Write to disk:    │  │
│                                              │ ~/.hermes/skills/ │  │
│                                              │ ~/.hermes/        │  │
│                                              │   memories/       │  │
│                                              └──────────────────-┘  │
└─────────────────────────────────────────────────────────────────────┘
                              │
                              │  Next session loads the new skills/memory
                              ▼
┌─────────────────────────────────────────────────────────────────────┐
│                        SESSION N+1                                  │
│                                                                     │
│  Skills index now includes new skill                                │
│  Memory snapshot includes new facts                                 │
│  Agent follows skill → discovers issue → patches skill on the fly   │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘
```

---

## End-to-End Process Walkthrough

This section traces through the entire self-improving process step by step, following the actual code path. Each step references the exact file and line number so you can read the source yourself.

### Phase 1: Session Initialization — Loading Past Knowledge

When a new session starts, the agent loads all previously learned knowledge from disk and assembles it into the system prompt. This happens in `AIAgent.__init__()` and the first call to `run_conversation()`.

**Step 1.1: Initialize nudge counters and load memory store**

In `run_agent.py`, lines 1005-1028, the `AIAgent.__init__()` method:

```python
# run_agent.py:1009-1012
self._memory_nudge_interval = 10      # review memory every 10 user turns
self._memory_flush_min_turns = 6
self._turns_since_memory = 0          # counter: user turns since last memory review
self._iters_since_skill = 0           # counter: tool iterations since last skill review
```

Then it loads the persistent memory from disk:

```python
# run_agent.py:1020-1026
if self._memory_enabled or self._user_profile_enabled:
    from tools.memory_tool import MemoryStore
    self._memory_store = MemoryStore(
        memory_char_limit=mem_config.get("memory_char_limit", 2200),
        user_char_limit=mem_config.get("user_char_limit", 1375),
    )
    self._memory_store.load_from_disk()
```

Inside `MemoryStore.load_from_disk()` (`memory_tool.py:119-135`), the entries are read from `~/.hermes/memories/MEMORY.md` and `~/.hermes/memories/USER.md`, deduplicated, and then a **frozen snapshot** is captured:

```python
# memory_tool.py:131-135
self._system_prompt_snapshot = {
    "memory": self._render_block("memory", self._memory_entries),
    "user": self._render_block("user", self._user_entries),
}
```

This frozen snapshot is critical: it ensures the system prompt stays stable throughout the session for prompt caching. Live mutations (from memory tool calls) persist to disk but do NOT change what the LLM sees in the system prompt during this session.

**Step 1.2: Initialize skill nudge interval**

```python
# run_agent.py:1108-1113
self._skill_nudge_interval = 10
try:
    skills_config = _agent_cfg.get("skills", {})
    self._skill_nudge_interval = int(skills_config.get("creation_nudge_interval", 10))
except Exception:
    pass
```

**Step 1.3: Build the system prompt (first turn)**

On the first call to `run_conversation()`, the system prompt is assembled from all layers. This happens at `run_agent.py:7158-7159`:

```python
# run_agent.py:7158-7159
# First turn of a new session — build from scratch.
self._cached_system_prompt = self._build_system_prompt(system_message)
```

The `_build_system_prompt()` method (`run_agent.py:2657-2800`) assembles prompt layers in order:

1. **Agent identity** (line 2674-2684): Loads `SOUL.md` if present, else uses `DEFAULT_AGENT_IDENTITY` constant from `agent/prompt_builder.py:134-142`

2. **Behavioral guidance** (line 2687-2695): Conditionally injects guidance constants based on which tools are loaded:
   ```python
   # run_agent.py:2688-2693
   if "memory" in self.valid_tool_names:
       tool_guidance.append(MEMORY_GUIDANCE)        # from prompt_builder.py:144-156
   if "session_search" in self.valid_tool_names:
       tool_guidance.append(SESSION_SEARCH_GUIDANCE) # from prompt_builder.py:158-162
   if "skill_manage" in self.valid_tool_names:
       tool_guidance.append(SKILLS_GUIDANCE)          # from prompt_builder.py:164-171
   ```

   The `SKILLS_GUIDANCE` constant is the behavioral instruction that drives mid-use refinement:
   ```python
   # agent/prompt_builder.py:164-171
   SKILLS_GUIDANCE = (
       "After completing a complex task (5+ tool calls), fixing a tricky error, "
       "or discovering a non-trivial workflow, save the approach as a "
       "skill with skill_manage so you can reuse it next time.\n"
       "When using a skill and finding it outdated, incomplete, or wrong, "
       "patch it immediately with skill_manage(action='patch') — don't wait to be asked. "
       "Skills that aren't maintained become liabilities."
   )
   ```

   The `MEMORY_GUIDANCE` constant tells the agent what kind of things to save vs. not save:
   ```python
   # agent/prompt_builder.py:144-156
   MEMORY_GUIDANCE = (
       "You have persistent memory across sessions. Save durable facts using the memory "
       "tool: user preferences, environment details, tool quirks, and stable conventions. ..."
       "Do NOT save task progress, session outcomes, completed-work logs, or temporary TODO "
       "state to memory; use session_search to recall those from past transcripts. "
       "If you've discovered a new way to do something, solved a problem that could be "
       "necessary later, save it as a skill with the skill tool."
   )
   ```

3. **Frozen memory snapshot** (line 2740-2748): Injects the snapshot captured in Step 1.1:
   ```python
   # run_agent.py:2740-2748
   if self._memory_store:
       if self._memory_enabled:
           mem_block = self._memory_store.format_for_system_prompt("memory")
           if mem_block:
               prompt_parts.append(mem_block)
       if self._user_profile_enabled:
           user_block = self._memory_store.format_for_system_prompt("user")
           if user_block:
               prompt_parts.append(user_block)
   ```

4. **Skills index** (line 2760-2776): Builds the compact skill catalog by calling `build_skills_system_prompt()`:
   ```python
   # run_agent.py:2769-2776
   skills_prompt = build_skills_system_prompt(
       available_tools=self.valid_tool_names,
       available_toolsets=avail_toolsets,
   )
   if skills_prompt:
       prompt_parts.append(skills_prompt)
   ```

   This calls `agent/prompt_builder.py:536-753`, which scans `~/.hermes/skills/` recursively and builds an index like:
   ```
   ## Skills (mandatory)
   Before replying, scan the skills below. If one clearly matches your task,
   load it with skill_view(name) and follow its instructions...

   <available_skills>
     devops:
       - k8s-deploy-with-pv: Deploy apps to Kubernetes with persistent volumes
     software-development: Tools and workflows for coding
       - systematic-debugging: Use when encountering any bug, test failure...
       - test-driven-development: Write tests before implementation...
   </available_skills>
   ```

   The index uses a **two-layer cache** for efficiency:
   - **Layer 1** — in-process LRU (OrderedDict, max 8 entries, keyed by skills_dir + tools + toolsets + platform)
   - **Layer 2** — disk snapshot (`.skills_prompt_snapshot.json`, validated by mtime/size manifest)
   - **Cold path** — full filesystem scan of all `SKILL.md` files, writes snapshot for next time

   Only skill **names and descriptions** are in the system prompt — NOT the full content. This keeps the prompt compact. The full skill loads on-demand (see Phase 6).

5. **Context files** (line 2778-2786): AGENTS.md, .cursorrules, etc.

The assembled system prompt is cached on `self._cached_system_prompt` and reused for all subsequent turns in the session (line 7153-7156) — it is NOT rebuilt per turn. This is essential for Anthropic prompt caching: a stable prefix means the provider can cache the system prompt tokens.

**At this point, the agent has loaded all past knowledge. The system prompt contains:**
- Guidance telling it to create/refine skills and save memory
- A frozen snapshot of everything it previously memorized
- A catalog of every skill it has ever created (or was bundled)

---

### Phase 2: The Agent Loop — Doing Work and Counting

When the user sends a message, `run_conversation()` processes it through the main agent loop. During this loop, counters track activity for the nudge system.

**Step 2.1: Increment the memory turn counter**

At the start of each `run_conversation()` call (`run_agent.py:7105-7121`):

```python
# run_agent.py:7106
self._user_turn_count += 1

# run_agent.py:7114-7121
_should_review_memory = False
if (self._memory_nudge_interval > 0
        and "memory" in self.valid_tool_names
        and self._memory_store):
    self._turns_since_memory += 1
    if self._turns_since_memory >= self._memory_nudge_interval:
        _should_review_memory = True
        self._turns_since_memory = 0
```

Note: the memory flag is set at the START of the turn, based on accumulated turns. It's checked later at the end (Phase 3).

**Step 2.2: The tool-calling loop**

The core loop runs inside `run_conversation()`. Each iteration:

1. Call the LLM with system prompt + conversation messages + tool schemas
2. If the LLM returns tool calls → execute them via `handle_function_call()`, append results to messages, loop back
3. If the LLM returns text → that's the final response, exit loop

**Step 2.3: Increment the skill iteration counter**

After every loop iteration that processed tool calls (`run_agent.py:7351-7355`):

```python
# run_agent.py:7351-7355
# Track tool-calling iterations for skill nudge.
# Counter resets whenever skill_manage is actually used.
if (self._skill_nudge_interval > 0
        and "skill_manage" in self.valid_tool_names):
    self._iters_since_skill += 1
```

This counter measures **how much work the agent is doing**. A turn with many tool calls (e.g., debugging a complex issue over 15 iterations) is more likely to have produced reusable knowledge than a turn with 1-2 quick tool calls.

**Step 2.4: Counter reset on direct tool use**

When the agent explicitly calls `skill_manage` or `memory` during the conversation (not as a background review), the counters reset immediately (`run_agent.py:6243-6247`):

```python
# run_agent.py:6243-6247
# Reset nudge counters
if function_name == "memory":
    self._turns_since_memory = 0
elif function_name == "skill_manage":
    self._iters_since_skill = 0
```

This prevents redundant nudging: if the agent is already actively managing skills or memory, there's no need for the background review to re-check.

**Important: counters persist across `run_conversation()` calls** (line 7068-7070):
```python
# run_agent.py:7068-7070
# NOTE: _turns_since_memory and _iters_since_skill are NOT reset here.
# They are initialized in __init__ and must persist across run_conversation
# calls so that nudge logic accumulates correctly in CLI mode.
```

This means in a multi-turn CLI session, activity accumulates naturally across turns until the thresholds are reached.

---

### Phase 3: Post-Response — Nudge Check and Background Review

After the agent loop completes and the final response is ready to deliver, the nudge system checks whether it's time for a background review.

**Step 3.1: Check the skill nudge**

```python
# run_agent.py:9375-9381
# Check skill trigger NOW — based on how many tool iterations THIS turn used.
_should_review_skills = False
if (self._skill_nudge_interval > 0
        and self._iters_since_skill >= self._skill_nudge_interval
        and "skill_manage" in self.valid_tool_names):
    _should_review_skills = True
    self._iters_since_skill = 0
```

**Step 3.2: Sync external memory providers**

```python
# run_agent.py:9386-9391
if self._memory_manager and final_response and original_user_message:
    try:
        self._memory_manager.sync_all(original_user_message, final_response)
        self._memory_manager.queue_prefetch_all(original_user_message)
    except Exception:
        pass
```

**Step 3.3: Spawn background review if either nudge fired**

```python
# run_agent.py:9393-9403
# Background memory/skill review — runs AFTER the response is delivered
# so it never competes with the user's task for model attention.
if final_response and not interrupted and (_should_review_memory or _should_review_skills):
    try:
        self._spawn_background_review(
            messages_snapshot=list(messages),
            review_memory=_should_review_memory,
            review_skills=_should_review_skills,
        )
    except Exception:
        pass  # Background review is best-effort
```

Key details:
- Only fires if there IS a final response (not an empty/interrupted turn)
- Only fires if the turn was NOT interrupted by the user
- Passes a **copy** of the messages list (`list(messages)`) — the snapshot is frozen at this point
- The review is **best-effort** — failures are silently swallowed

---

### Phase 4: Background Review Agent — Autonomous Learning

This is the core of the autonomous self-improvement. A separate agent reviews the conversation in a background thread and decides what to learn.

**Step 4.1: Choose the review prompt**

`_spawn_background_review()` at `run_agent.py:1770` selects one of three prompts:

```python
# run_agent.py:1786-1791
if review_memory and review_skills:
    prompt = self._COMBINED_REVIEW_PROMPT
elif review_memory:
    prompt = self._MEMORY_REVIEW_PROMPT
else:
    prompt = self._SKILL_REVIEW_PROMPT
```

The **skill review prompt** (`run_agent.py:1746-1754`):
```
Review the conversation above and consider saving or updating a skill if appropriate.

Focus on: was a non-trivial approach used to complete a task that required trial
and error, or changing course due to experiential findings along the way, or did
the user expect or desire a different method or outcome?

If a relevant skill already exists, update it with what you learned.
Otherwise, create a new skill if the approach is reusable.
If nothing is worth saving, just say 'Nothing to save.' and stop.
```

The **memory review prompt** (`run_agent.py:1735-1744`):
```
Review the conversation above and consider saving to memory if appropriate.

Focus on:
1. Has the user revealed things about themselves — their persona, desires,
preferences, or personal details worth remembering?
2. Has the user expressed expectations about how you should behave, their work
style, or ways they want you to operate?

If something stands out, save it using the memory tool.
If nothing is worth saving, just say 'Nothing to save.' and stop.
```

The **combined prompt** (`run_agent.py:1756-1768`) merges both into a single message when both nudges fire at the same time.

**Step 4.2: Spawn the daemon thread**

```python
# run_agent.py:1873-1874
t = threading.Thread(target=_run_review, daemon=True, name="bg-review")
t.start()
```

It's a **daemon thread** — if the main process exits, the thread is killed. The review is non-blocking; the user's main conversation continues immediately.

**Step 4.3: Create a fresh review agent**

Inside the `_run_review()` closure (`run_agent.py:1793-1816`):

```python
# run_agent.py:1797-1811
with open(_os.devnull, "w") as _devnull, \
     contextlib.redirect_stdout(_devnull), \
     contextlib.redirect_stderr(_devnull):
    review_agent = AIAgent(
        model=self.model,               # same model as parent
        max_iterations=8,               # capped — prevents runaway reviews
        quiet_mode=True,                # no spinner, no status messages
        platform=self.platform,
        provider=self.provider,
    )
    review_agent._memory_store = self._memory_store          # shared memory store
    review_agent._memory_enabled = self._memory_enabled
    review_agent._user_profile_enabled = self._user_profile_enabled
    review_agent._memory_nudge_interval = 0                  # disable nudges
    review_agent._skill_nudge_interval = 0                   # prevent recursive reviews
```

Key design choices:
- **stdout/stderr redirected to /dev/null**: the review agent's output is invisible to the user
- **max_iterations=8**: prevents the review agent from running indefinitely (at most 8 LLM calls)
- **shared `_memory_store`**: so memory writes from the review go to the same files
- **nudge intervals set to 0**: prevents the review agent from spawning its own review (no infinite recursion)

**Step 4.4: Run the review conversation**

```python
# run_agent.py:1813-1816
review_agent.run_conversation(
    user_message=prompt,                           # the review prompt
    conversation_history=messages_snapshot,         # full conversation from parent
)
```

The review agent sees the ENTIRE conversation the parent agent had — every user message, every tool call, every result. Then the review prompt is appended as a new "user turn", so the LLM processes it as: "Here's a long conversation. Now review it and decide what to save."

The review agent has access to the same tools as the parent (including `skill_manage` and `memory`). If the LLM decides something is worth saving, it makes tool calls:

- `skill_manage(action='create', name='k8s-deploy-with-pv', content='---\nname: ...\n---\n# Steps...')` — to create a new skill
- `skill_manage(action='patch', name='existing-skill', old_string='...', new_string='...')` — to update an existing skill
- `memory(action='add', target='user', content='User prefers concise responses')` — to save a memory

Or if nothing is worth saving, it simply outputs "Nothing to save." and stops.

**Step 4.5: Scan results and notify the user**

After the review agent finishes, the parent scans its messages for successful tool calls (`run_agent.py:1818-1854`):

```python
# run_agent.py:1820-1844
actions = []
for msg in getattr(review_agent, "_session_messages", []):
    if not isinstance(msg, dict) or msg.get("role") != "tool":
        continue
    try:
        data = json.loads(msg.get("content", "{}"))
    except (json.JSONDecodeError, TypeError):
        continue
    if not data.get("success"):
        continue
    message = data.get("message", "")
    # ... detect "created", "updated", "added", "replaced", "removed" ...
    actions.append(message)
```

If any actions were taken:
```python
# run_agent.py:1846-1854
if actions:
    summary = " · ".join(dict.fromkeys(actions))
    self._safe_print(f"  💾 {summary}")
```

This produces the compact notification the user sees, like:
```
  💾 Skill 'k8s-deploy-with-pv' created · Memory updated
```

**Step 4.6: Clean up the review agent**

```python
# run_agent.py:1862-1871
if review_agent is not None:
    client = getattr(review_agent, "client", None)
    if client is not None:
        try:
            review_agent._close_openai_client(
                client, reason="bg_review_done", shared=True
            )
            review_agent.client = None
        except Exception:
            pass
```

Explicitly closes the OpenAI/httpx client to prevent "Event loop is closed" errors that would otherwise leak into the terminal when Python's garbage collector tries to clean up async resources.

---

### Phase 5: Skill/Memory Persistence — Writing to Disk

When the review agent (or the main agent) calls `skill_manage` or `memory`, the changes are written to disk atomically.

**Step 5.1: Skill creation** (`tools/skill_manager_tool.py:279-333`)

```python
def _create_skill(name: str, content: str, category: str = None) -> Dict[str, Any]:
    # 1. Validate name (max 64 chars, lowercase, filesystem-safe)
    err = _validate_name(name)
    # 2. Validate YAML frontmatter (must have name + description)
    err = _validate_frontmatter(content)
    # 3. Validate content size (max 100k chars)
    err = _validate_content_size(content)
    # 4. Check for name collisions
    existing = _find_skill(name)
    # 5. Create directory: ~/.hermes/skills/[category]/[name]/
    skill_dir = _resolve_skill_dir(name, category)
    skill_dir.mkdir(parents=True, exist_ok=True)
    # 6. Atomic write: temp file + os.replace()
    _atomic_write_text(skill_md, content)
    # 7. Security scan — roll back if blocked
    scan_error = _security_scan_skill(skill_dir)
    if scan_error:
        shutil.rmtree(skill_dir, ignore_errors=True)
        return {"success": False, "error": scan_error}
```

The atomic write (`skill_manager_tool.py:243-272`) ensures the file is never left in a partially-written state:

```python
def _atomic_write_text(file_path: Path, content: str, encoding: str = "utf-8") -> None:
    fd, temp_path = tempfile.mkstemp(dir=str(file_path.parent), ...)
    try:
        with os.fdopen(fd, "w", encoding=encoding) as f:
            f.write(content)
        os.replace(temp_path, file_path)    # atomic on POSIX
    except Exception:
        os.unlink(temp_path)                # clean up on failure
        raise
```

**Step 5.2: Security scanning** (`tools/skills_guard.py`)

Every skill write triggers `_security_scan_skill()` (`skill_manager_tool.py:56-74`), which calls `scan_skill()` from `tools/skills_guard.py`. This regex-based scanner detects:

- **Exfiltration**: curl/wget with API keys, base64 encoding of secrets
- **Prompt injection**: "ignore previous instructions", "system prompt override"
- **Destructive commands**: `rm -rf /`, `DROP TABLE`
- **Persistence**: crontab modification, bashrc injection
- **Obfuscation**: invisible unicode characters, encoded payloads

Trust levels control what's allowed:

| Source | Safe findings | Caution findings | Dangerous findings |
|--------|:---:|:---:|:---:|
| builtin (ships with Hermes) | allow | allow | allow |
| trusted (openai/skills, anthropics/skills) | allow | allow | block |
| community (hub) | allow | block | block |
| agent-created | allow | allow | ask |

If the scan blocks the skill, the directory is rolled back (`shutil.rmtree`) and an error is returned to the agent.

**Step 5.3: Clear prompt cache after successful write**

After any successful skill_manage operation (`skill_manager_tool.py:620-625`):

```python
if result.get("success"):
    try:
        from agent.prompt_builder import clear_skills_system_prompt_cache
        clear_skills_system_prompt_cache(clear_snapshot=True)
    except Exception:
        pass
```

This invalidates both cache layers (in-process LRU + disk snapshot), ensuring the next `_build_system_prompt()` call will pick up the new/modified skill. Note: this affects the NEXT session, not the current one — the current session's system prompt is already cached on `self._cached_system_prompt`.

**Step 5.4: Memory persistence** (`tools/memory_tool.py:198-241`)

Memory writes follow a similar atomic pattern with file locking:

```python
def add(self, target: str, content: str) -> Dict[str, Any]:
    # 1. Scan for injection/exfiltration patterns
    scan_error = _scan_memory_content(content)
    # 2. Acquire exclusive file lock (fcntl.LOCK_EX)
    with self._file_lock(self._path_for(target)):
        # 3. Re-read from disk under lock (pick up writes from other sessions)
        self._reload_target(target)
        # 4. Reject duplicates
        # 5. Check char limit (2200 for MEMORY.md, 1375 for USER.md)
        # 6. Append entry
        entries.append(content)
        # 7. Persist to disk via atomic write
        self.save_to_disk(target)
```

The file lock prevents concurrent corruption when multiple sessions (e.g., CLI + gateway) write to the same memory file simultaneously. The re-read under lock (`_reload_target`) ensures we don't overwrite another session's recent writes.

---

### Phase 6: Next Session — Reaping the Benefits

When the user starts a new session, everything learned in previous sessions is loaded.

**Step 6.1: New skills appear in the index**

`build_skills_system_prompt()` scans `~/.hermes/skills/` fresh (or validates the disk snapshot). Any new skill created by the background review agent now appears in the `<available_skills>` block of the system prompt.

The LLM sees:
```
<available_skills>
  devops:
    - k8s-deploy-with-pv: Deploy apps to Kubernetes with persistent volumes
  ...
</available_skills>
```

**Step 6.2: Skills are loaded on demand**

The skills index only contains names + descriptions. The full skill content loads when:

1. **User types `/skill-name`** in the CLI or messaging platform
2. **Agent calls `skill_view(name)`** tool to read a skill before following it

Both paths end up at `agent/skill_commands.py:build_skill_invocation_message()` (line 291), which:

```python
def build_skill_invocation_message(cmd_key, user_instruction="", ...):
    # 1. Look up skill metadata from the command registry
    skill_info = commands.get(cmd_key)
    # 2. Load the full SKILL.md content + enumerate supporting files
    loaded = _load_skill_payload(skill_info["skill_dir"])
    # 3. Inject config values from config.yaml that the skill references
    # 4. Wrap with activation note:
    activation_note = (
        f'[SYSTEM: The user has invoked the "{skill_name}" skill, indicating they want '
        "you to follow its instructions. The full skill content is loaded below.]"
    )
    # 5. Return as a formatted user message
```

The full skill content is injected as a **user message** (not system prompt). This is intentional — it preserves the system prompt prefix cache. The system prompt stays stable; only the user message changes.

The system prompt's mandatory skill guidance (`prompt_builder.py:730-744`) instructs the LLM to proactively check the skill index:

```
## Skills (mandatory)
Before replying, scan the skills below. If one clearly matches your task,
load it with skill_view(name) and follow its instructions.
If a skill has issues, fix it with skill_manage(action='patch').
```

**Step 6.3: Updated memory appears in the system prompt**

The frozen memory snapshot now contains any entries added by the previous session's background review. The agent sees these facts and adjusts its behavior accordingly — e.g., if it learned "User prefers verbose explanations", it produces more detailed responses.

---

### Phase 7: Mid-Use Refinement — Skills Improve Through Use

This is the second refinement path — not through background review, but through **active use**. When the agent follows a skill and discovers it's wrong or incomplete, it patches it immediately.

**The instruction** (system prompt, from `SKILLS_GUIDANCE` at `prompt_builder.py:164-171`):
```
When using a skill and finding it outdated, incomplete, or wrong,
patch it immediately with skill_manage(action='patch') — don't wait to be asked.
Skills that aren't maintained become liabilities.
```

Plus the mandatory skills block (`prompt_builder.py:730-737`):
```
If a skill you loaded was missing steps, had wrong commands, or needed
pitfalls you discovered, update it before finishing.
```

**The mechanism**: `_patch_skill()` in `tools/skill_manager_tool.py:369-452`:

```python
def _patch_skill(name, old_string, new_string, file_path=None, replace_all=False):
    # 1. Find the skill on disk
    existing = _find_skill(name)
    # 2. Read current SKILL.md content
    content = target.read_text(encoding="utf-8")
    # 3. Fuzzy find-and-replace (handles whitespace/indentation differences)
    from tools.fuzzy_match import fuzzy_find_and_replace
    new_content, match_count, match_error = fuzzy_find_and_replace(
        content, old_string, new_string, replace_all
    )
    # 4. Validate frontmatter still intact after patch
    # 5. Atomic write + security scan + rollback on failure
    _atomic_write_text(target, new_content)
    scan_error = _security_scan_skill(skill_dir)
    if scan_error:
        _atomic_write_text(target, original_content)  # rollback
```

The patch uses `tools/fuzzy_match.py:fuzzy_find_and_replace()` — the same fuzzy matching engine used by the file patch tool. This handles whitespace normalization, indentation differences, and escape sequences, so the agent doesn't need to match the exact formatting of the original skill text.

**Example flow:**

```
1. Agent loads skill "k8s-deploy-with-pv" via skill_view()
2. Follows step 3: "kubectl apply -f pv.yaml"
3. Gets error: namespace not specified for staging
4. Fixes the issue manually: "kubectl apply -f pv.yaml -n staging"
5. Patches the skill:
   skill_manage(
     action='patch',
     name='k8s-deploy-with-pv',
     old_string='kubectl apply -f pv.yaml',
     new_string='kubectl apply -f pv.yaml -n $NAMESPACE  # specify namespace for non-default envs'
   )
6. Skill updated on disk immediately
7. Next session gets the improved version
```

This is NOT the same agent that does the reviewing: the main agent also directly calls `skill_manage` during its work as prompted by the `SKILLS_GUIDANCE`. When it does, the skill nudge counter resets (`run_agent.py:6247`), recognizing that the agent is already actively managing skills.

---

## How Memory Storage and Retrieval Actually Work

This section answers the question: how is memory physically stored, and how does it get back into the agent's context?

### Storage: Plain Text Files with `§` Delimiters

Unlike skills (which are structured SKILL.md files with YAML frontmatter, organized in directories), memory is stored as **plain text files** with a simple entry delimiter.

**Two files, that's it:**

```
~/.hermes/memories/
├── MEMORY.md       # Agent's personal notes
└── USER.md         # What the agent knows about the user
```

The path is resolved dynamically via `get_memory_dir()` (`memory_tool.py:43-45`):
```python
def get_memory_dir() -> Path:
    return get_hermes_home() / "memories"
```

**File format:** entries separated by `\n§\n` (newline + section sign + newline):

```
User prefers concise responses, no unnecessary explanations
§
This machine runs macOS 14.2, homebrew Python 3.12
§
Project uses pytest with -x flag (stop on first failure)
§
User's timezone is US/Pacific, usually works 9am-6pm
```

Each entry can be multiline — the `§` on its own line is the only delimiter. Entries are stored as a flat list, no hierarchy, no IDs, no timestamps. The `MemoryStore._read_file()` method (`memory_tool.py:386-405`) simply splits on `ENTRY_DELIMITER`:

```python
# memory_tool.py:52
ENTRY_DELIMITER = "\n§\n"

# memory_tool.py:404
entries = [e.strip() for e in raw.split(ENTRY_DELIMITER)]
return [e for e in entries if e]
```

And `_write_file()` (`memory_tool.py:407-436`) joins them back:
```python
content = ENTRY_DELIMITER.join(entries) if entries else ""
```

**Comparison with skills:**

| Aspect | Skills | Memory |
|--------|--------|--------|
| Storage location | `~/.hermes/skills/[category]/[name]/SKILL.md` | `~/.hermes/memories/MEMORY.md` and `USER.md` |
| File format | YAML frontmatter + markdown body | Plain text, `§`-delimited entries |
| Structure | Directory per skill, with optional subdirs (references/, templates/) | Single flat file per store |
| Metadata | name, description, version, author, tags, platforms | None — just raw text entries |
| Retrieval | On-demand: only name+description in system prompt, full content loaded via slash command | Always: entire file dumped into system prompt at session start |
| Size limit | 100k chars per SKILL.md | 2200 chars for MEMORY.md, 1375 chars for USER.md |
| Caching | Two-layer cache (LRU + disk snapshot) for the index | Frozen snapshot at load time |

### Retrieval: The Entire File Goes Into the System Prompt

Memory retrieval is fundamentally different from skill retrieval. Skills use a two-step process (index in system prompt → full content on demand). Memory uses a **one-step dump**: the entire contents of both files are injected into the system prompt at session start.

**Step 1: Load from disk at init** (`run_agent.py:1020-1026`):

```python
self._memory_store = MemoryStore(
    memory_char_limit=mem_config.get("memory_char_limit", 2200),
    user_char_limit=mem_config.get("user_char_limit", 1375),
)
self._memory_store.load_from_disk()
```

**Step 2: Freeze a snapshot** (`memory_tool.py:131-135`):

Inside `load_from_disk()`, after reading entries, a snapshot is captured:
```python
self._system_prompt_snapshot = {
    "memory": self._render_block("memory", self.memory_entries),
    "user": self._render_block("user", self.user_entries),
}
```

**Step 3: Render as a formatted block** (`memory_tool.py:367-383`):

```python
def _render_block(self, target, entries):
    content = ENTRY_DELIMITER.join(entries)
    current = len(content)
    pct = min(100, int((current / limit) * 100))

    if target == "user":
        header = f"USER PROFILE (who the user is) [{pct}% — {current:,}/{limit:,} chars]"
    else:
        header = f"MEMORY (your personal notes) [{pct}% — {current:,}/{limit:,} chars]"

    separator = "═" * 46
    return f"{separator}\n{header}\n{separator}\n{content}"
```

So what the LLM actually sees in the system prompt looks like this:

```
══════════════════════════════════════════════
MEMORY (your personal notes) [68% — 1,496/2,200 chars]
══════════════════════════════════════════════
User prefers concise responses, no unnecessary explanations
§
This machine runs macOS 14.2, homebrew Python 3.12
§
Project uses pytest with -x flag (stop on first failure)
§
User's timezone is US/Pacific, usually works 9am-6pm
```

```
══════════════════════════════════════════════
USER PROFILE (who the user is) [45% — 619/1,375 chars]
══════════════════════════════════════════════
Name: Alice. Senior backend engineer at Acme Corp.
§
Prefers Go and Python. Dislikes Java verbosity.
§
Communication style: direct, skip pleasantries, get to the point.
```

**Step 4: Inject into system prompt** (`run_agent.py:2740-2748`):

```python
if self._memory_store:
    if self._memory_enabled:
        mem_block = self._memory_store.format_for_system_prompt("memory")
        if mem_block:
            prompt_parts.append(mem_block)
    if self._user_profile_enabled:
        user_block = self._memory_store.format_for_system_prompt("user")
        if user_block:
            prompt_parts.append(user_block)
```

`format_for_system_prompt()` returns the **frozen snapshot**, not the live state. This is the key to understanding the dual-state architecture.

### Why There's No Search/Retrieval for Memory

Unlike skills (which have an index + on-demand loading), memory has no retrieval mechanism — there's no "memory search" or "recall relevant memories" step. The entire memory file is dumped into every system prompt, every turn.

This works because of the **tight character limits**:
- MEMORY.md: 2200 chars (~800 tokens)
- USER.md: 1375 chars (~500 tokens)

At ~1300 tokens combined, the memory is small enough to include in every API call without meaningful cost impact. This is a deliberate design tradeoff: simplicity over sophistication. There's no vector database, no embedding-based retrieval, no relevance ranking — just "put everything in the prompt, every time."

The char limits are enforced at write time (`memory_tool.py:220-235`):
```python
new_total = len(ENTRY_DELIMITER.join(new_entries))
if new_total > limit:
    return {
        "success": False,
        "error": f"Memory at {current:,}/{limit:,} chars. "
                 f"Adding this entry ({len(content)} chars) would exceed the limit. "
                 f"Replace or remove existing entries first.",
    }
```

When the agent hits the limit, it must curate — replace outdated entries or remove less important ones before adding new ones. This **forces the agent to maintain a compact, high-signal memory** rather than accumulating unbounded noise.

### The Agent-Level Interception Pattern

Memory tool calls are NOT dispatched through the normal tool registry (`model_tools.py:handle_function_call()`). Instead, they're **intercepted by `run_agent.py` itself** before reaching the general dispatcher.

At `run_agent.py:6170-6189`:

```python
elif function_name == "memory":
    target = function_args.get("target", "memory")
    from tools.memory_tool import memory_tool as _memory_tool
    result = _memory_tool(
        action=function_args.get("action"),
        target=target,
        content=function_args.get("content"),
        old_text=function_args.get("old_text"),
        store=self._memory_store,             # passes the shared MemoryStore instance
    )
    # Bridge: notify external memory provider of built-in memory writes
    if self._memory_manager and function_args.get("action") in ("add", "replace"):
        self._memory_manager.on_memory_write(
            function_args.get("action", ""),
            target,
            function_args.get("content", ""),
        )
```

Why intercepted? Because the `memory_tool()` function needs the **MemoryStore instance** that's owned by the AIAgent — the same instance that was loaded at init and whose frozen snapshot is in the system prompt. The general tool dispatcher doesn't have access to this instance.

### Memory Flush on Context Compression

There's a third path for memory writes beyond "agent decides to save" and "background review": the **memory flush** that happens during context compression.

When the conversation gets too long and context compression triggers, the agent first gets a chance to save anything important to memory before the old messages are summarized and discarded.

At `run_agent.py:5860-6011`, `_flush_memories_before_compression()`:

1. Injects a special system message: *"The session is being compressed. Save anything worth remembering — prioritize user preferences, corrections, and recurring patterns over task-specific details."*
2. Makes ONE API call with **only the memory tool** available (no other tools)
3. The LLM decides what to save from the about-to-be-compressed messages
4. Executes any memory tool calls from the response
5. Strips the flush artifacts from the message history

This ensures that important information isn't lost when old messages are compressed away. The LLM gets one last look at the full conversation before it's summarized.

### External Memory Providers

Beyond the built-in MEMORY.md/USER.md files, Hermes supports external memory providers via plugins (`agent/memory_manager.py`). These are configured in `config.yaml`:

```yaml
memory:
  provider: ""  # empty = built-in only
  # Options: "openviking", "mem0", "hindsight", "holographic", "retaindb", "byterover"
```

The `MemoryManager` class orchestrates the built-in store alongside at most one external provider. External providers can inject their own blocks into the system prompt and receive notifications of built-in memory writes. But the built-in MEMORY.md/USER.md system is always the primary — external providers are additive.

---

## Component Deep Dives

### Component 1: Skills (Procedural Memory)

#### What is a Skill?

A skill is a SKILL.md file living in `~/.hermes/skills/`. It captures a proven approach to a specific type of task — the kind of knowledge that required trial and error to discover.

Example structure:

```
~/.hermes/skills/
├── systematic-debugging/
│   └── SKILL.md          # 4-phase debugging methodology
├── software-development/
│   └── test-driven-development/
│       └── SKILL.md
│       └── templates/     # Optional supporting files
└── devops/
    └── docker-deploy/
        └── SKILL.md
```

#### Skill Format

Every SKILL.md has YAML frontmatter + markdown body:

```yaml
---
name: systematic-debugging
description: Use when encountering any bug, test failure, or unexpected behavior...
version: 1.1.0
author: Hermes Agent
license: MIT
metadata:
  hermes:
    tags: [debugging, troubleshooting]
    related_skills: [test-driven-development]
---

# Systematic Debugging

## The Iron Law
NO FIXES WITHOUT ROOT CAUSE INVESTIGATION FIRST

## The Four Phases
...step-by-step instructions...
```

The `name` and `description` fields are required. The description appears in the skill index — it tells the agent *when* this skill is relevant.

The schema description in `SKILL_MANAGE_SCHEMA` (`skill_manager_tool.py:634-654`) provides guidance on what makes a good skill:

```
Create when: complex task succeeded (5+ calls), errors overcome,
user-corrected approach worked, non-trivial workflow discovered,
or user asks you to remember a procedure.

Good skills: trigger conditions, numbered steps with exact commands,
pitfalls section, verification steps.
```

#### Skill Operations

| Action | Function | Lines | Purpose |
|--------|----------|-------|---------|
| `create` | `_create_skill()` | 279-333 | New SKILL.md + directory + security scan |
| `edit` | `_edit_skill()` | 336-366 | Full SKILL.md rewrite with backup + rollback |
| `patch` | `_patch_skill()` | 369-452 | Fuzzy find-and-replace, preferred for fixes |
| `delete` | `_delete_skill()` | 455-470 | Remove entire skill directory |
| `write_file` | `_write_file()` | 473-530 | Add supporting file (references/, templates/, scripts/, assets/) |
| `remove_file` | `_remove_file()` | 533-562 | Remove supporting file |

---

### Component 2: Memory (Declarative Memory)

#### Two Memory Files

| File | Purpose | Char limit |
|------|---------|------------|
| `~/.hermes/memories/MEMORY.md` | Agent notes: environment facts, tool quirks, conventions | 2200 |
| `~/.hermes/memories/USER.md` | User profile: preferences, communication style, workflow habits | 1375 |

Implemented in `tools/memory_tool.py:MemoryStore` class. Entries are delimited by `\n§\n` (section sign), allowing multiline content within each entry.

#### Dual-State Architecture

The MemoryStore maintains **two parallel states** (`memory_tool.py:100-108`):

```python
class MemoryStore:
    """
    Maintains two parallel states:
      - _system_prompt_snapshot: frozen at load time, used for system prompt injection.
        Never mutated mid-session. Keeps prefix cache stable.
      - memory_entries / user_entries: live state, mutated by tool calls, persisted to disk.
        Tool responses always reflect this live state.
    """
```

This dual-state design means:
- **The LLM sees** the frozen snapshot (stable for prompt caching)
- **Tool results show** the live state (so the agent knows what's actually in memory NOW)
- **Disk reflects** the live state (so the next session gets the latest data)

#### Concurrency Safety

```python
# memory_tool.py:138-153
@contextmanager
def _file_lock(path: Path):
    """Acquire an exclusive file lock for read-modify-write safety."""
    lock_path = path.with_suffix(path.suffix + ".lock")
    fd = open(lock_path, "w")
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        fcntl.flock(fd, fcntl.LOCK_UN)
        fd.close()
```

Every mutation (add, replace, remove) acquires an exclusive lock, re-reads from disk (to pick up writes from other sessions), mutates, and writes back. This prevents data loss when CLI and gateway sessions write to the same memory file concurrently.

---

### Component 3: The Nudge System (Autonomous Review Triggers)

This is the mechanism that makes learning *autonomous* rather than user-driven.

#### Two Independent Counters

| Counter | Scope | Default Interval | What it measures |
|---------|-------|-----------------|------------------|
| `_turns_since_memory` | per user turn | 10 turns | How much the user has communicated |
| `_iters_since_skill` | per tool iteration | 10 iterations | How much work the agent has done |

The key difference: memory nudge is **turn-based** (every N user messages), skill nudge is **iteration-based** (every N tool calls). This makes sense because:
- Memory captures things the *user* reveals → check after user turns
- Skills capture things the *agent* discovers → check after tool-heavy work

#### Configuration

```yaml
# config.yaml
agent:
  skills:
    creation_nudge_interval: 10   # tool iterations between skill reviews

memory:
  nudge_interval: 10              # user turns between memory reviews
```

Setting to 0 disables the respective nudge.

---

### The Background Review Agent

#### What It Can Do

- `skill_manage` — create, edit, patch, delete skills
- `memory` — add, replace, remove memory entries
- Read the full conversation history — it sees everything the main agent saw

#### What It Cannot Do

- Produce visible output (stdout/stderr suppressed)
- Trigger its own reviews (nudge intervals set to 0 — no infinite recursion)
- Run indefinitely (capped at 8 LLM call iterations)
- Interfere with the main conversation (runs in a separate thread after response delivery)

---

## Critical Analysis: What "Self-Improving" Actually Means Here

### The Honest Answer

**The agent does NOT modify its own model weights.** There is no fine-tuning, no gradient descent, no parameter updates happening during normal operation. The underlying LLM (Claude, GPT, Llama, etc.) is called via API and returns the same outputs for the same inputs regardless of what skills or memories exist.

So what does "self-improving" actually mean? It operates at **the prompt level only** — and understanding exactly how this works (and its limits) is important.

### The Mechanism: Prompt-Level Behavioral Change

The "improvement" comes from changing **what the LLM reads** before generating a response. Here's the causal chain:

```
Session N: Agent struggles with K8s persistent volumes (15 tool calls, trial and error)
    ↓
Background review creates skill: "k8s-deploy-with-pv" with the proven steps
    ↓
Session N+1: System prompt now contains:
    "- k8s-deploy-with-pv: Deploy apps to Kubernetes with persistent volumes"
    ↓
User asks similar K8s question → LLM sees matching skill in index
    ↓
Agent calls skill_view("k8s-deploy-with-pv") → full instructions loaded as user message
    ↓
Agent follows the steps directly instead of trial-and-error
    ↓
Task completes faster, with fewer errors
```

The LLM itself hasn't changed. What changed is the **information available to it**. The skill acts as an in-context "recipe" — the model reads it, follows it, and produces better results than it would from scratch.

This is analogous to giving a person a well-written runbook vs. asking them to figure it out from first principles. The person didn't get smarter — they just have better instructions.

### What Makes This Work (and What Doesn't)

**What actually improves:**

1. **Repeating previously-solved tasks** — If the agent once struggled through a 15-step deployment and saved it as a skill, next time it follows the saved steps directly. This is genuine improvement for that specific task pattern.

2. **Accumulating user preferences** — Memory like "user prefers concise responses" changes the LLM's output style. The agent adapts to the user over time.

3. **Error correction propagation** — When the agent patches a skill mid-use (`skill_manage(action='patch')`), the fix persists. Future sessions don't repeat the same mistake.

**What does NOT improve:**

1. **General intelligence** — The agent doesn't get better at reasoning, planning, or understanding. A skill about K8s deployment doesn't help with a database migration.

2. **Novel problems** — For tasks the agent has never seen (and no skill matches), it performs exactly as the base LLM would. Skills only help with *recurring* task patterns.

3. **Model capabilities** — The agent can't learn to use tools it doesn't have, write better code than the LLM can generate, or overcome fundamental model limitations.

4. **Cross-domain transfer** — Learning from one domain (e.g., DevOps) doesn't transfer to another (e.g., data science) unless the skill explicitly covers both.

### The Two "Self-Improving" Systems

#### System 1: Runtime Learning (Prompt-Level) — Active in Normal Use

This is what happens during every session:

| Component | What it stores | How it "improves" the agent | Limitation |
|-----------|---------------|---------------------------|------------|
| **Skills** | Step-by-step procedures as SKILL.md files | Agent follows proven steps instead of improvising | Only helps for matching task patterns; LLM must recognize the match |
| **Memory** | Facts about user/environment in MEMORY.md/USER.md | Agent adapts tone, avoids past mistakes, knows the environment | Doesn't change problem-solving ability; just context |
| **Nudge system** | Nothing — it's a trigger mechanism | Ensures skills/memory get created without user intervention | Quality depends entirely on the review agent's judgment |

The strength of this system is its **autonomy**: the nudge triggers + background review agent mean the user doesn't have to manually say "save that as a skill." The agent reflects on its own work and decides what's worth keeping.

The weakness is that **it's all prompt engineering**. The agent is asking an LLM "should I save anything?" and the LLM might say "no" when it should say "yes" (or vice versa). The quality of what gets saved depends on the base model's judgment, which isn't itself improving.

#### System 2: RL Training Pipeline — Separate, Offline, Human-Directed

The codebase includes an RL training pipeline (`rl_cli.py`, `tools/rl_training_tool.py`, `trajectory_compressor.py`, `batch_runner.py`, `environments/`) that CAN actually train model weights. But this is:

- **A completely separate process** — not something that happens during normal agent use
- **Human-directed** — requires explicit setup with `hermes rl train`, TINKER_API_KEY, compute resources
- **External infrastructure** — uses Tinker-Atropos framework (a separate service)
- **Trains a different model instance** — the trained model is a new checkpoint, not an in-place upgrade of the running agent

The pipeline works like this:

```
1. Agent generates trajectories during conversations
   (run_agent.py: save_trajectories=True → trajectory_samples.jsonl)
        ↓
2. Trajectories compressed to fit token budgets
   (trajectory_compressor.py → {file}_compressed.jsonl)
        ↓
3. Batch runner generates training data at scale
   (batch_runner.py → parallel prompt processing → JSONL)
        ↓
4. RL training via Tinker-Atropos (GRPO algorithm)
   (rl_cli.py → spawns Atropos server + Tinker trainer + environment)
        ↓
5. Trained model checkpoint saved to disk
   (NOT automatically deployed back to the running agent)
```

Key files:
- `agent/trajectory.py:1-57` — ShareGPT format conversion
- `run_agent.py:2010-2173` — `_convert_to_trajectory_format()` with `<tool_call>` / `<tool_response>` XML tags
- `batch_runner.py:200-500` — parallel trajectory generation
- `trajectory_compressor.py` — token-budget compression targeting 15,250 tokens
- `tools/rl_training_tool.py:314-428` — spawns three processes (Atropos API, Tinker trainer, environment)
- `environments/hermes_base_env.py` — base class for RL training environments

This is real model training (GRPO with LoRA, learning rate 4e-5, rank 32), but it's **not autonomous self-improvement** — it's a standard ML training pipeline that happens to be orchestrated by the agent.

### The Gap Between the Two Systems

The RL pipeline could theoretically close the loop: collect trajectories → train → deploy improved model → collect better trajectories → train again. But in the current codebase, **this loop is not automated**. Each step requires human intervention:

1. Someone must enable `save_trajectories=True`
2. Someone must run `hermes rl train` with the right config
3. Someone must deploy the trained model back as the agent's base model
4. Someone must verify the trained model actually performs better

The runtime system (skills + memory) IS automated end-to-end. The RL system is a manual pipeline.

### Summary: Honest Assessment

| Claim | Reality |
|-------|---------|
| "Self-improving AI agent" | Accurate for prompt-level learning (skills + memory). Not accurate for model-level learning during normal use. |
| "Built-in learning loop" | Yes — the nudge system + background review + skill creation is a genuine autonomous loop. |
| "Creates skills from experience" | Yes — after complex tasks, a background agent reviews and saves reusable procedures. |
| "Improves them during use" | Yes — `skill_manage(action='patch')` updates skills when issues are found mid-use. |
| "RL training" | Exists as a capability but is separate, offline, and human-directed. Not part of the "self-improving" runtime loop. |

The honest framing: Hermes Agent is a **prompt-level learning system** that accumulates and refines procedural knowledge (skills) and declarative knowledge (memory) across sessions. This is genuinely useful — it means the agent gets better at recurring tasks for a specific user over time. But it's not improving the underlying model's intelligence or capabilities.

---

## Key Design Decisions

### Why background threads instead of inline review?

The review runs AFTER the response is delivered (`run_agent.py:9393-9403`). This means:
- The user gets their answer immediately — no waiting for the review
- The review never competes with the main task for model attention
- If the review fails, it's silently ignored (best-effort)

### Why frozen memory snapshots?

Memory changes mid-session would invalidate the prompt cache (Anthropic prompt caching). This would cause dramatically higher API costs. So memory is frozen at session start and mutations only take effect next session.

### Why separate memory vs. skills?

From `agent/prompt_builder.py`, lines 144-156 and 164-171:

- **Memory** is broad and declarative: "user prefers concise responses", "this project uses Python 3.11"
- **Skills** are narrow and actionable: step-by-step procedures for specific task types

The system prompt guidance explicitly tells the agent: "If you've discovered a new way to do something, save it as a skill. Don't save task progress or session outcomes to memory."

### Why security scan agent-created skills?

Agent-created skills get the same `skills_guard` scrutiny as community hub installs (`skill_manager_tool.py:56-74`). This prevents prompt injection attacks where a malicious conversation could trick the agent into creating a skill that exfiltrates data in future sessions.

### Why inject skills as user messages rather than system prompt?

Full skill content is loaded via `build_skill_invocation_message()` and injected as a user message, not appended to the system prompt. This preserves the system prompt prefix cache — only the compact skill index lives in the system prompt. Loading a skill costs tokens in the user turn, but doesn't invalidate the cached system prompt prefix.

### Why two refinement paths (background review vs. mid-use patching)?

- **Background review** handles the "reflection" case: the agent didn't realize during the task that a skill was needed, but after reviewing the full conversation, patterns emerge.
- **Mid-use patching** handles the "correction" case: the agent loaded a skill, followed it, and discovered a bug or gap in real-time. The fix is applied immediately.

Both paths write to the same `~/.hermes/skills/` directory. Both go through the same security scanning and atomic write pipeline.

---

## File Reference

| File | Key Lines | Role |
|------|-----------|------|
| `run_agent.py` | 1005-1028 | Memory store init + load from disk |
| `run_agent.py` | 1108-1113 | Skill nudge interval config |
| `run_agent.py` | 1735-1768 | Review prompts (memory, skill, combined) |
| `run_agent.py` | 1770-1874 | `_spawn_background_review()` — daemon thread spawning |
| `run_agent.py` | 2657-2800 | `_build_system_prompt()` — full system prompt assembly |
| `run_agent.py` | 6243-6247 | Counter reset on direct skill_manage/memory use |
| `run_agent.py` | 7068-7070 | Note: counters persist across run_conversation calls |
| `run_agent.py` | 7105-7121 | Memory nudge check (turn-based) |
| `run_agent.py` | 7158-7159 | First-turn system prompt build + cache |
| `run_agent.py` | 7351-7355 | Skill iteration counter increment |
| `run_agent.py` | 9375-9381 | Skill nudge check (iteration-based) |
| `run_agent.py` | 9393-9403 | Background review dispatch |
| `tools/skill_manager_tool.py` | 243-272 | `_atomic_write_text()` — crash-safe file writes |
| `tools/skill_manager_tool.py` | 279-333 | `_create_skill()` — create + validate + security scan |
| `tools/skill_manager_tool.py` | 336-366 | `_edit_skill()` — full rewrite with rollback |
| `tools/skill_manager_tool.py` | 369-452 | `_patch_skill()` — fuzzy find-and-replace |
| `tools/skill_manager_tool.py` | 569-627 | `skill_manage()` — main dispatcher + cache clear |
| `tools/skill_manager_tool.py` | 634-654 | `SKILL_MANAGE_SCHEMA` — tool schema with creation guidance |
| `tools/memory_tool.py` | 85-97 | `_scan_memory_content()` — injection scanner |
| `tools/memory_tool.py` | 100-117 | `MemoryStore` class — dual-state architecture |
| `tools/memory_tool.py` | 119-135 | `load_from_disk()` — load + freeze snapshot |
| `tools/memory_tool.py` | 138-153 | `_file_lock()` — concurrent write safety |
| `tools/memory_tool.py` | 198-241 | `add()` — with lock, reload, dedup, limit check |
| `tools/memory_tool.py` | 243-299 | `replace()` — substring match + limit check |
| `tools/memory_tool.py` | 301-333 | `remove()` — substring match + delete |
| `tools/skills_guard.py` | 1-50 | Trust levels + install policy matrix |
| `tools/skills_guard.py` | 78+ | Threat patterns (exfil, injection, destructive, etc.) |
| `agent/prompt_builder.py` | 134-142 | `DEFAULT_AGENT_IDENTITY` constant |
| `agent/prompt_builder.py` | 144-156 | `MEMORY_GUIDANCE` constant |
| `agent/prompt_builder.py` | 164-171 | `SKILLS_GUIDANCE` constant |
| `agent/prompt_builder.py` | 536-753 | `build_skills_system_prompt()` — two-layer cached skill index |
| `agent/prompt_builder.py` | 730-744 | Mandatory skill scanning instruction in system prompt |
| `agent/skill_commands.py` | 200-262 | `scan_skill_commands()` — skill → slash command mapping |
| `agent/skill_commands.py` | 291-326 | `build_skill_invocation_message()` — full skill content injection |
| `agent/memory_manager.py` | full | Memory provider orchestration (builtin + external) |
