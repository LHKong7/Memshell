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
