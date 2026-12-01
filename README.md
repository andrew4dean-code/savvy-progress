# Savvy Progress for Claude Code

A progress bar above the prompt (crabs build it brick by brick and show what the current reply has cost) and an agents panel beside the chat (each helper agent's steps, total cost, tokens, time, context window and background commands).

Works in the Claude desktop app on Mac (Code tab) and in Claude Code in the terminal.

## Install

In Claude Code, run these two commands, then quit Claude (Cmd+Q) and open it again:

```
/plugin marketplace add andrew4dean-code/savvy-progress
```

```
/plugin install savvy-progress@andrew-mods
```

## Update

```
/plugin marketplace update andrew-mods
```

Then restart Claude.

Fork of [johnnyvizz/claude-kit](https://github.com/johnnyvizz/claude-kit) savvy-progress (MIT). Changes are listed in [savvy-progress/README.md](savvy-progress/README.md).
