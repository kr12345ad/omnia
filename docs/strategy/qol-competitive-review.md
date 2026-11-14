# Omnia QoL Competitive Review — November 2026

**Status:** planning record · no feature in this document is claimed shipped  
**Owner:** product/strategy  
**Basis:** Omnia `main` @ `9487c78` (v26.10.4), primary-source review of 26 agent products and surfaces, 13–14 November 2026  
**Question:** what quality-of-life (QoL) work makes Omnia meaningfully better than the 2026 agent market, not just feature-complete?

---

## 0. Decision in one page

The market has converged on a common QoL stack: steerable runs, searchable sessions, per-turn diffs, undo, notifications, voice, mobile follow-up, context meters, and permission modes. Matching that stack is necessary but not differentiating. Omnia should not try to out-Cursor Cursor or out-Claude Claude Code.

**Omnia's QoL wedge is situational awareness for an agent that controls a real computer.**

> **Calm, accountable autonomy:** know what the agent is doing, steer it without waiting, and see exactly what it did — across every app and every machine.

Ship three signature QoL features first, because they compound:

1. **Needs You** — one attention queue for every blocked agent, permission prompt, question, error, and review, across sessions and paired computers.
2. **Run Receipts** — a five-second proof of work after every turn: intent, files changed, commands, apps/windows touched, permissions, screenshots, model route, tokens/cost, duration, verification, and undo.
3. **Find Anything** — search prompts, replies, files, commands, apps, errors, and receipts; jump straight to the message or action.

Then add the force multipliers: **Steer / Queue / Branch**, **Point & Ask** (OS-wide element picker), **Workspace Recipes + Portable Agent import**, and **Calm Mode + Data Ledger**.

Do **not** build another cloud control plane, do not ship unattended autonomy without receipts, and do not copy checkpointing before it is fast (Zed removed its checkpoints in October 2026 because they made the agent slow or hang in large repositories).

---

## 1. Method and scope

### 1.1 What was reviewed

| Class | Products |
|---|---|
| Terminal coding agents | Claude Code, OpenAI Codex, GitHub Copilot CLI, Aider |
| Agentic IDEs / editors | Cursor, Devin Desktop (formerly Windsurf), Zed, Kiro, Cline |
| Agent terminals / platforms | Warp, Amp |
| Local/open-source agents | OpenCode, Goose, Open Interpreter, Agent S |
| Always-on / desktop agents | OpenAI Dots, ChatGPT agent, Manus |

### 1.2 Evidence

Primary sources only: official changelogs, release notes, docs, and product pages, fetched 13–14 November 2026. Omnia facts were verified from this repository. No competitor was tested hands-on, so ratings describe **what the vendor documents**, not observed runtime quality. “Not found” means not found in the reviewed sources; it is evidence-of-search, not proof of absence.

### 1.3 What “QoL” means here

QoL is not visual polish. It is the reduction of friction in the loop between *intent* and *trusted result*:

| Dimension | User question |
|---|---|
| Find | Where is that session, message, file, command, or app I touched? |
| Steer | Can I change the agent's direction without stopping and restarting? |
| See | What is it doing right now, in plain language? |
| Review | What changed, and can I prove it is correct? |
| Undo | Can I get back to before that happened? |
| Know | What will it cost, what context is left, and which model is answering? |
| Trust | What left my machine, what stayed local, and what can it touch? |
| Recover | Can I resume after a crash, disconnect, or restart without losing state? |
| Personalize | Does it fit my keys, themes, projects, permissions, and habits? |

---

## 2. Competitor teardown

### 2.1 Claude Code

**QoL shipped.** `/rewind` restores conversation and files together; `/diff` opens a diff panel; plan mode separates research from execution; `/voice` adds voice input; prompt suggestions appear in the terminal and VS Code; background sessions and `claude agents` make parallel work manageable; Remote Control lets a phone follow and approve one local session; `--worktree` and `EnterWorktree` isolate tasks; `/context`, `/cost`, `/usage` expose context and spend; permission allow/ask/deny rules, sandboxing, auto mode, and `sandbox.autoAllowBashIfSandboxed` cover autonomy; plugins, skills, hooks, MCP, and scheduled tasks fill out the surface.

**Where it still hurts.** It is terminal-first and configuration-heavy; the changelog is over ten thousand lines, much of it fixing long-tail interactions. It cannot see or operate a GUI. Session history does not import from other agents. “No cloud” is false once provider inference is used, and there is no local egress ledger.

**Lesson for Omnia.** Rewind, remote approval, and a broad command surface are QoL. Complexity is the tax. Omnia should ship the outcomes (undo, approve from anywhere, one command surface) without the configuration sprawl.

### 2.2 OpenAI Codex

**QoL shipped.** The agent command center searches older tasks by name, prompt preview, or working directory; side chats sit beside the main chat and survive restart; “Collapse turn details” folds completed activity while keeping answers visible and tool output searchable; terminal notifications use OSC 777 and distinguish approval from network requests; audio-capable models accept recordings; custom model providers can be added in the terminal; the opt-in Cloud connection lets macOS/Linux terminals send images and manage cloud conversations.

**Where it still hurts.** It remains a TUI with provider setup complexity. No GUI control, no real desktop, no import from rival agents, and mobile/cloud is partial.

**Lesson for Omnia.** Transcript readability is a feature: collapse runs, keep answers, make tool output searchable. Task search by *working directory* is a small detail with outsized value.

### 2.3 Cursor

**QoL shipped.** The Agents Window, realtime voice chat (talk while the agent works, hear progress), dictation, live app deployment, cloud agents, canvases, mobile, automations, an Agent SDK, review/Bugbot, and a marketplace. Voice runs on Grok Voice with zero data retention under Privacy Mode.

**Where it still hurts.** It is an editor/cloud product: local desktop control is absent, history is vendor-held, and the Agents Window can become another noisy feed. Auto-run trust depends on cloud policy, not a user-held local control plane.

**Lesson for Omnia.** Voice and mobile are becoming table stakes at the high end. But Cursor's QoL is still code-shaped. Omnia can apply the same primitives to *the whole computer*.

### 2.4 Devin Desktop (formerly Windsurf)

**QoL shipped.** The Agent Command Center is the best session-operations surface in the set: sessions grouped by workspace and Spaces, up to eight sessions side by side, batch archive, mark unread, child sessions, per-session Files/Changes/Terminal tabs, “Since last seen” diffs, app previews with device sizes and element picker, editable queued messages, Enter steers, Cmd/Ctrl+Enter queues, revert mid-turn, exact transcript recovery after reconnect, unified OS notifications when any agent finishes or needs input, and a Cascade migration wizard.

**Where it still hurts.** It is a heavy IDE with a cloud/local split and repeated rebrands. The command center is powerful but cognitively dense.

**Lesson for Omnia.** Attention management and review are product features, not settings. Editable queues and “since last seen” are now table stakes for premium agents.

### 2.5 Warp

**QoL shipped.** Agent sessions with usage popover (conversation usage and cost), steering/follow-ups that interrupt a running command without cancelling the conversation, structured notifications, code review, shared sessions with web viewers, tab groups, command palette, attachments, computer-use recordings on cloud runners, and an inline `/usage` command.

**Where it still hurts.** Terminal-bound; no OS-level GUI control; credits/auth complexity; most value is in the terminal workflow.

**Lesson for Omnia.** Usage transparency and shareable session links are cheap, high-trust features. Omnia already has share/export; it should make them first-class.

### 2.6 Zed

**QoL shipped.** Agent Panel with ACP external agents, subagent cards, inline review, strong performance work (lazy tool diffs, lower CPU/memory on long threads), settings/keymaps, remote development, and agent thread search.

**Where it still hurts.** Zed **removed agent checkpoints and “Restore Checkpoint”** in 1.27 because taking a checkpoint before every message made the agent slow or hang in large repositories. That is the clearest cautionary tale in the set: naive time travel is worse than no time travel.

**Lesson for Omnia.** Performance is QoL. If universal undo cannot be fast, scope it to files/actions with cheap snapshots and clear failure states rather than pretending every turn is restorable.

### 2.7 OpenCode

**QoL shipped.** The closest analogue to Omnia's shell: desktop tabs and drafts, background subagents by default, “Jump to message” (`Cmd+Alt+G`), mark read/unread, side-panel tab shortcuts, verbosity levels that collapse tool runs and thoughts, mobile composer dock, worktrees, MCP connection pooling, percentage compaction buffers, and session inbox.

**Where it still hurts.** No real computer control, limited attention/mobile story, no import from other agents. Its QoL is code-and-terminal shaped.

**Lesson for Omnia.** This is the table-stakes list Omnia must close. Then Omnia can one-up it with GUI context: search actions, receipts for app control, and attention across machines.

### 2.8 Cline

**QoL shipped.** A Changes button with session/turn line counts and per-file diffs, project files panel with git status and changed-file markers, integrated terminal, PR status menu, Local Models page for Ollama/LM Studio with memory chip, configurable keybindings including hold-to-quit, slash/@ mentions as chips, startup recovery with Retry and Export diagnostics, ask-question tool, and auto-approval.

**Where it still hurts.** IDE-bound; no real desktop; no mobile; the agent still lives inside a code workspace.

**Lesson for Omnia.** A visible “Changes” entry point and a recoverable startup screen are cheap trust builders.

### 2.9 Goose

**QoL shipped.** Context window report and viewer, collapse-thinking setting, live voice with configurable instructions, resumable subagent delegates, scheduler/recipes, MCP tools, and a desktop app.

**Where it still hurts.** Rough desktop UX, no GUI control, no mobile, limited session operations.

**Lesson for Omnia.** Context transparency (what is in the window, what will be compacted) is a differentiator when done well.

### 2.10 GitHub Copilot CLI

**QoL shipped.** `/rewind` with Conversation + files, `/diff`, `/usage` with an activity graph, `/chronicle` cost tips that recommend cheaper models, sessions list with screen-reader announcements, masked password prompts for git/ssh/sudo, plugins, subagents, sandbox policies, indexed search, and `/copy` that preserves formatting into Office/Teams.

**Where it still hurts.** Terminal-only, enterprise policy complexity, no GUI/desktop control.

**Lesson for Omnia.** Cost coaching (“you could have used a cheaper model for this”) and copy/export fidelity are underrated QoL.

### 2.11 Aider

**QoL shipped.** `/undo`, `/diff`, auto-commit, desktop notifications when a response is ready, voice input, `/copy-context`, watch files with AI comments, architect/editor model split, repo map, `/run` and `/test`, `/settings`, `/load` and `/save`.

**Where it still hurts.** Terminal-only, minimal orchestration, no GUI, no mobile.

**Lesson for Omnia.** Git-native undo and low-ceremony verification are still the gold standard for coding safety. Omnia should bring that certainty to GUI actions.

### 2.12 Amp

**QoL shipped.** “Steer, don't queue” sends a message into the running agent sooner; handoff moves work to a new thread without compaction; thread labels, thread map, and find-threads-by-files-touched; diffs and staging in-thread; Spaces for many agents/teammates; Boxes for always-on computers; Orbs for remote compute; artifacts; voice via Puck; schedules; plugins/skills; portals; iOS/Android.

**Where it still hurts.** Cloud-compute-centric, conceptually dense, and the local desktop is not the product.

**Lesson for Omnia.** “Handoff” is a better primitive than “compact.” Thread maps and find-by-files are the right shape for agent history. Omnia can apply both to real computer work.

### 2.13 Kiro

**QoL shipped.** Mobile follow/steer/review with PR status, `/copy N` and `/copy last N`, configurable auto-compaction threshold, full-screen diagram viewer, output-detail settings, memory view sorting/filtering, “Approve for me” permission mode (safe actions auto-approved, risky blocked, unsure asks), and enterprise policy across IDE/CLI/Web/Crew.

**Where it still hurts.** AWS-centric, IDE/CLI-first, no GUI control, enterprise setup weight.

**Lesson for Omnia.** Permission *modes* (not just per-action prompts) and output-detail levels are high-leverage QoL. “Approve for me” is the shape users want; Omnia's leases can make it safer.

### 2.14 OpenAI Dots

**QoL shipped.** An always-on agent with its own cloud computer, a persistent Activity View, proactive read-only research, custom rules (allow/require approval/block), action review, message/call from ChatGPT/Slack/Teams/mobile, voice, memory, and 4,000+ plugin integrations. Dots can work on several tasks while the user keeps talking.

**Where it still hurts.** Cloud-only by construction, staged rollout, no local desktop, and the user's machine is separate unless explicitly connected.

**Lesson for Omnia.** The Activity View is the right mental model for always-on work. Omnia's counter-position is that the activity happens on *your* computer, with local receipts and leases.

### 2.15 Manus / Manus Studio

**QoL shipped.** Cloud Computer, My Computer (controls local apps), browser operator, Wide Research parallel agents, automations, projects, agent skills, a large connector catalog, mobile, and media generation. Manus Studio adds a desktop workspace that works directly with local files, folders, and tools; Computer Use runs in its own workspace on your computer while you stay in yours; you can speak a request from your phone and watch it work on the desktop; agents follow you across devices.

**Where it still hurts.** Cloud-first, broad but shallow. The separate workspace is safer but can be the wrong side of the boundary when the task needs your real session. There is no local read-back proof or signed audit, and no deterministic replay.

**Lesson for Omnia.** “A second pair of hands” in a separate workspace, voice from the phone, and cross-device continuity are the right shape. Omnia can combine the separate workspace with an explicit “use my real desktop” mode, local receipts, and phone approvals.

### 2.16 ChatGPT Work / ChatGPT agent

**QoL shipped.** ChatGPT Work takes a goal, gathers context from apps/files/tools/browser and approved business context, makes a plan, and checks in when judgment or approval matters. It can schedule recurring work and watch for updates; desktop adds local files, apps, browser access, and Codex; web and mobile let you start, review, and steer. It produces documents, decks, spreadsheets, sites, reports, and analyses, and can review the approach before work begins.

**Where it still hurts.** Inference is cloud-hosted, local access is desktop-only, approvals are vendor-managed, and there is no read-back proof that a save landed, no signed local audit, no deterministic replay, and no per-turn local egress ledger.

**Lesson for Omnia.** Goal + schedule + watch + approval checkpoints is the shape of a work agent. Omnia can keep that shape while adding local proof: read-back, receipts, leases, and an egress ledger.

### 2.17 Claude Cowork (Claude desktop)

**QoL shipped.** Cowork works in folders and tools you choose and delivers polished work for review. It shows each step, lets you follow and redirect from anywhere, and runs on web, desktop, and mobile. It can keep working after you close the laptop, schedule recurring tasks, split big projects into parallel chunks, and use a built-in browser that is separate from your own browser, logins, and tabs (with cookie import when needed). It reaches for connectors and integrations first, falls back to the browser, and uses your screen only as a last resort. Computer use asks permission before each application; deleting needs approval; plans and significant actions can require approval. Skills, connectors, sub-agents, and plugins extend it.

**Where it still hurts.** Computer use is a research preview and deliberately last-resort. “Close the laptop and it keeps going” means cloud execution, not your local machine. There is no read-back verification that a GUI save actually landed, no signed local receipt, no deterministic replay, and no user-held local lease/journal. The isolated browser is good for safety but adds login friction.

**Lesson for Omnia.** The routing hierarchy — direct integration, then browser, then screen — and the isolated browser are strong QoL. Omnia can one-up them with local read-back receipts, leases, and a clear “your desktop vs work desktop” boundary.

### 2.18 Microsoft Copilot Cowork

**QoL shipped.** Cowork executes across Microsoft 365: email, calendar, Teams, Word/Excel/PowerPoint/PDF, OneDrive/SharePoint, search, deep research, briefings, and scheduled or event-driven tasks. It approves each sensitive action with a risk-level indicator and an action-specific label (“Send”, “Post”), offers “skip future prompts for similar actions,” and supports pause/resume/cancel. It shows each step, exposes task views and an Automations tab, and loads skills into a visible side panel. It runs on web, desktop, and mobile.

**Where it still hurts.** It is M365-bound, not a general desktop agent. Approvals are vendor-managed; there is no read-back proof, signed local audit, deterministic replay, or local lease. Event triggers exist, but only inside the Microsoft graph.

**Lesson for Omnia.** Risk-labeled approvals, action-specific buttons, pause/resume, task views, and event-driven tasks are now table stakes for office work. Omnia can bring them to arbitrary apps and local files.

### 2.19 Microsoft Scout

**QoL shipped.** Scout is a desktop AI app that acts across files, shell, browser, development tools, and Microsoft 365 data. It asks for a workspace directory, defaults to auto-approve off, exposes auto-approve / prompt / deny levels, shows progress and rich results in the conversation, and has settings for default model, default reasoning effort, memory, permissions, integrations, privacy, cloud sync, power management, and window behavior.

**Where it still hurts.** It is an enterprise preview (Windows 11/macOS, M365 + GitHub Copilot licenses), with no mobile control, no read-back/signed audit, no deterministic replay, and no multi-device handoff.

**Lesson for Omnia.** Workspace scoping, default-deny, and a visible reasoning-effort setting are good patterns. Omnia already scopes by project/worktree; it should make the boundary and the default visible.

### 2.20 Microsoft Copilot Studio computer use

**QoL shipped.** Computer use in Copilot Studio runs natural-language instructions on a Windows machine with a virtual mouse/keyboard and vision+reasoning. It offers a test panel with a step-by-step reasoning/action log and a live preview of the machine, a Stop testing button, access allowlists for websites and desktop apps, stored credentials (internal or Azure Key Vault), dedicated-machine guidance, and human supervision by email with a response timeout that stops the run. It supports autonomous and conversational agents, streams screenshots/reasoning into chat, and bills per step (5 or 15 Copilot Credits).

**Where it still hurts.** It is a builder tool, not a consumer desktop agent. There is no read-back proof after a save, no signed local audit, no deterministic replay, no local lease, and some app types (Electron, Java, Unity, CLI, Citrix) are unsupported.

**Lesson for Omnia.** Human supervision with a timeout, allowlists, credential vaulting, a live step log + preview, and per-step cost are excellent QoL. Omnia can expose them to the end user instead of an agent builder.

### 2.21 Simular Sai / Agent S

**QoL shipped.** Sai is a “robosecretary” that runs on your device and on autonomous cloud computers, starts using favorite apps with zero setup, keeps working when the laptop closes, and gets more reliable and cheaper on recurring tasks. The research bet is neurosymbolic: bind neural models to deterministic symbolic logic for long-horizon, cost-efficient work. Agent S is the open-source computer-use framework; Simular reports top OSWorld results and a self-healing direction.

**Where it still hurts.** The trust model is vendor-run; there is no user-held lease, signed local receipt, or deterministic replay proof in the product surface. Local and cloud computers are separate, and the user's real desktop is not the primary control plane.

**Lesson for Omnia.** Local + cloud fleet, zero setup, and recurring-task economics are compelling. Omnia can differentiate on *proof and control*, not on fleet size.

### 2.22 OpenAdapt

**QoL shipped.** OpenAdapt records a task once (human or agent), compiles it into a deterministic program, and replays it with **zero model calls**. It checks the right record before a save, reads the saved record back, stops on a mismatch, and writes a **signed Seal** report of what happened. By default every save waits for a person, who approves from their phone with a picture of exactly what will be saved, a five-second undo, and press-and-hold for irreversible steps. It runs on a computer you control.

**Where it still hurts.** Deterministic replay is brittle when the UI changes and the program has no model fallback; it does not do general reasoning, multi-app orchestration, or fleet management on its own.

**Lesson for Omnia.** This is the trust bar for full computer use: **read-back verification + signed receipt + human approval + undo**. No reviewed frontier agent matches it end-to-end. Omnia should combine OpenAdapt's proof with agent reasoning and self-healing replay.

### 2.23 UI-TARS Desktop / Agent TARS

**QoL shipped.** UI-TARS Desktop is a native GUI agent driven by a vision-language model: screenshot/visual recognition, precise mouse and keyboard control, local and remote computer operators, browser operators, cross-platform support, and fully local processing. Agent TARS adds a CLI/Web UI, a hybrid browser agent (GUI + DOM), MCP tools, and an event stream for context and UI. The repository was archived on 9 November 2026 and points to Agent TARS as the successor.

**Where it still hurts.** The desktop app is archived; there is no productized permission lease, signed audit, mobile approval, or deterministic replay. It is a strong research/demo stack, not a finished operations surface.

**Lesson for Omnia.** Local-first GUI agents are validated. The moat is productization: leases, receipts, attention, and recovery.

### 2.24 Local OSS baseline: Open Interpreter and Agent S

**QoL shipped.** Local execution, code/shell control, OS mode (Open Interpreter), open models, and no mandatory cloud.

**Where it still hurts.** Rough UX, weak permission models, limited recovery, little product polish.

**Lesson for Omnia.** Omnia's right to exist is “the polished, accountable local agent.” If Omnia loses local trust or polish, these projects become good enough for technical users.
### 2.17 Local OSS baseline: Open Interpreter and Agent S

**QoL shipped.** Local execution, code/shell control, OS mode (Open Interpreter), open models, and no mandatory cloud.

**Where it still hurts.** Rough UX, weak permission models, limited recovery, little product polish.

**Lesson for Omnia.** Omnia's right to exist is “the polished, accountable local agent.” If Omnia loses local trust or polish, these projects become good enough for technical users.

---

## 3. QoL feature matrix

● strong · ◐ partial · ○ not found in reviewed sources

| Product | Find/resume | Steer | Review | Undo | Attention | Voice | Mobile | Context/cost | Permissions | Parallel | Import | Local/offline | Real desktop | Setup portability |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Claude Code | ● | ● | ● | ● | ● | ● | ● | ● | ● | ● | ○ | ○ | ○ | ◐ |
| Codex | ● | ● | ● | ◐ | ● | ◐ | ◐ | ● | ● | ● | ○ | ◐ | ○ | ◐ |
| Cursor | ● | ● | ● | ◐ | ● | ● | ● | ● | ● | ● | ○ | ○ | ◐ | ◐ |
| Devin Desktop | ● | ● | ● | ◐ | ● | ○ | ● | ● | ● | ● | ◐ | ○ | ◐ | ◐ |
| Warp | ● | ● | ● | ◐ | ● | ○ | ◐ | ● | ● | ◐ | ○ | ◐ | ◐ | ○ |
| Zed | ● | ◐ | ● | ○ | ◐ | ○ | ◐ | ◐ | ◐ | ● | ○ | ◐ | ○ | ◐ |
| OpenCode | ● | ● | ● | ● | ● | ◐ | ◐ | ● | ● | ● | ○ | ◐ | ○ | ◐ |
| Cline | ● | ◐ | ● | ◐ | ● | ○ | ◐ | ● | ● | ◐ | ○ | ● | ◐ | ○ |
| Goose | ◐ | ◐ | ◐ | ◐ | ◐ | ● | ○ | ● | ◐ | ◐ | ○ | ● | ○ | ◐ |
| Copilot CLI | ● | ◐ | ● | ● | ● | ◐ | ◐ | ● | ● | ◐ | ○ | ◐ | ○ | ◐ |
| Aider | ◐ | ○ | ● | ● | ● | ● | ○ | ● | ◐ | ○ | ○ | ● | ○ | ◐ |
| Amp | ● | ● | ● | ● | ◐ | ● | ● | ◐ | ◐ | ● | ○ | ◐ | ◐ | ◐ |
| Kiro | ● | ● | ● | ◐ | ● | ◐ | ● | ● | ● | ◐ | ○ | ○ | ○ | ◐ |
| Dots | ◐ | ◐ | ◐ | ○ | ● | ● | ● | ◐ | ● | ● | ○ | ○ | ◐ | ◐ |
| ChatGPT agent | ◐ | ◐ | ◐ | ○ | ● | ● | ● | ◐ | ◐ | ◐ | ○ | ○ | ● | ◐ |
| Manus | ◐ | ◐ | ◐ | ○ | ◐ | ○ | ● | ◐ | ◐ | ● | ○ | ○ | ● | ◐ |

**Reading the matrix.** The middle of the market is crowded on find/resume, steering, review, and context meters. The empty columns are the opportunity: **import/migration, real desktop, local/offline, and setup portability**. No reviewed product combines all four. Omnia already has the hardest one — real desktop control — and a working importer. The QoL strategy should press that advantage.

### 3.2 Full computer-use matrix

● strong · ◐ partial · ○ not found in reviewed sources

| Product | Runs on your desktop | Own cloud computer | Browser + apps | Steer mid-run | Approval model | Unattended | Mobile/remote | Read-back proof | Signed audit | Deterministic replay | Local/offline | Multi-device | Isolated workspace |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Claude Cowork | ● | ● | ● | ● | ● | ● | ● | ○ | ○ | ○ | ○ | ● | ● |
| ChatGPT Work | ● | ● | ● | ● | ● | ● | ● | ○ | ○ | ○ | ◐ | ● | ◐ |
| Microsoft Copilot Cowork | ◐ | ● | ◐ | ● | ● | ● | ● | ○ | ○ | ○ | ○ | ● | ◐ |
| Microsoft Scout | ● | ◐ | ● | ● | ● | ◐ | ○ | ○ | ○ | ○ | ◐ | ◐ | ◐ |
| Copilot Studio computer use | ● | ● | ● | ◐ | ● | ● | ○ | ○ | ○ | ○ | ◐ | ◐ | ● |
| Manus Studio | ● | ● | ● | ● | ◐ | ● | ● | ○ | ○ | ○ | ● | ● | ● |
| Simular Sai | ● | ● | ● | ◐ | ◐ | ● | ◐ | ◐ | ○ | ◐ | ● | ● | ● |
| OpenAdapt | ● | ◐ | ◐ | ◐ | ● | ● | ● | ● | ● | ● | ● | ◐ | ◐ |
| UI-TARS Desktop | ● | ◐ | ● | ◐ | ◐ | ◐ | ○ | ○ | ○ | ○ | ● | ◐ | ◐ |
| **Omnia** | ● | ◐ | ● | ● | ● | ◐ | ○ | ◐ | ○ | ◐ | ● | ● | ◐ |

**Reading the full-computer matrix.** Desktop and cloud control are no longer differentiators: Claude, ChatGPT, Microsoft, Manus, Simular, and UI-TARS all reach a real screen. The sparse columns are **read-back proof, signed audit, deterministic replay, and mobile approval** — exactly the trust surface that matters when the agent can delete a file, send an email, or click “Pay.” OpenAdapt is the only reviewed product strong on proof; Claude and ChatGPT are strong on continuity; Microsoft is strong on supervision and allowlists. Omnia is strong on local control, paired machines, and permissions, but weak on proof, mobile, and unattended work. The one-up is to combine **Omnia's local control + fleet** with **OpenAdapt-grade proof** and **Microsoft-grade supervision**.

---

## 4. What is now table stakes (end of 2026)

1. **Mid-run steering**, not only queueing. Users expect to change direction without killing a run.
2. **Searchable session history** with resume and jump-to-message.
3. **Per-turn review** with file diffs and a “since last seen” view.
4. **Undo/rewind** across conversation and files (at least for code).
5. **Notifications that distinguish** “finished,” “needs permission,” and “has a question.”
6. **Context and cost visibility** with a compaction control.
7. **Permission modes** (supervised / accept edits / approve-for-me) with allow/ask/deny rules.
8. **Background subagents** and parallel sessions.
9. **Skills/plugins/MCP** as the extension surface.
10. **Voice input** (live voice is high-end, not universal).
11. **Mobile follow/approve** at the premium end.
12. **Crash/disconnect recovery** that restores drafts and transcripts.

Omnia has pieces of most of these. The gaps are concentrated in **attention, retrieval, proof, and portability**, which happen to be the areas where its real-computer advantage matters most.

---

## 5. Where competitors are still bad

These are the openings. Each is supported by what vendors are still fixing in their changelogs.

| Pain | Evidence | Omnia opening |
|---|---|---|
| Search stops at titles/metadata | Codex added task search by prompt preview/cwd; OpenCode added jump-to-message; Amp added find-by-files. None search *actions* (“clicked Save in LibreOffice”). | Search prompts, replies, files, commands, apps, windows, errors, and receipts. |
| Attention is fragmented | Devin and Claude Code each have their own inbox/remote view. No product unifies local GUI permission prompts and remote machines. | One **Needs You** queue across sessions, projects, and paired computers. |
| Review is raw diffs | Cursor/Devin show diffs and PRs; none prove what the agent *did* in GUI apps or what it cost in one place. | **Run Receipts** with files, commands, apps, screenshots, permissions, model route, cost, verification, undo. |
| Undo is partial or slow | Claude Code rewinds conversation+files; Zed removed checkpoints because they were too slow; most agents have no GUI undo. | Fast, scoped undo with clear boundaries; tie GUI actions to the Flight Recorder in v27. |
| Queue semantics are ambiguous | Amp markets “steer, don't queue”; Devin uses Enter vs Cmd+Enter; Codex steers during turns. Behavior differs per product. | Explicit **Queue / Steer / Interrupt & branch** with visible intent. |
| Setup tax is constant | Recipes/presets exist (Goose, Amp dial, Kiro specs), but permissions, models, skills, and context are recreated per project. | **Workspace Recipes** that capture project + model + permissions + skills + pins + layout. |
| History is locked in | Only Devin has a migration wizard (Cascade). No one imports Claude Code, Codex, Cursor, Aider, or ChatGPT history. | **Portable Agent** import/continue. Omnia already imports OpenCode/Codex; extend it. |
| Cloud trust is unprovable | Dots/Manus/Cursor run in vendor clouds; no reviewed product shows a per-turn local egress ledger. | **Data Ledger** + **Offline Mode**: what left, what stayed, and a local-only path. |
| Voice is bolt-on | Cursor, Goose, Amp, Kiro, Dots ship voice; most only dictate or talk, not act on the screen. | Voice + **Point & Ask** on the actual OS. |
| Mobile is vendor-cloud-only | Cursor/Kiro/Amp/Dots mobile follow cloud sessions. Claude Code Remote Control is one local session. | Phone approvals for *your* machine via the existing server/tunnel. |
| Interrupt noise | Every vendor is still fixing notification routing, unread state, and “needs input” indicators. | Calm Mode: batch, quiet hours, only interrupt for permissions/errors. |

---

## 6. Omnia's current QoL baseline

Verified in this repository. This is stronger than it looks; the plan should extend these surfaces, not rebuild them.

### 6.1 Already shipped

| Area | What exists | Evidence |
|---|---|---|
| Tabs/drafts | Session tabs, draft tabs, reopen closed tab, tab reorder, mode inheritance | `packages/app/src/context/tabs.tsx`, `titlebar-tab-strip.tsx` |
| Command palette | Contextual command registry, session/file/terminal/review commands, keybinds | `packages/app/src/context/command*`, `pages/session/use-session-commands.tsx` |
| Session history | Home search (title + project), unread navigation, archive, recently closed | `pages/home/home-session-search-controller.ts`, `home-sessions-controller.tsx` |
| Undo/redo | Session undo/redo, revert dock, restore message | `command.session.undo/redo`, `pages/session/composer/session-revert-dock.tsx` |
| Fork/share/export | Fork from message, share/unshare, JSON export | `use-session-commands.tsx` |
| Queue | Follow-up dock, send now, edit queued message; the setting currently coerces `queue` to `steer`, so the dock is unreachable by default | `pages/session/composer/session-followup-dock.tsx`, `prompt-input/submit.ts`, `context/settings.tsx` |
| Context/cost | Context usage circle + tooltip, session cost, context tab | `components/session-context-usage.tsx`, `session-context-tab.tsx` |
| Turn review | Per-turn file diff summary, review panel, line comments | `packages/session-ui/src/components/session-turn.tsx`, `pages/session/review-tab.tsx` |
| Files/terminal | File tree, editor preview, integrated terminal, browser panel | `components/file-tree*`, `terminal.tsx`, `browser-panel.tsx` |
| Worktrees | Project worktrees, session directories | `packages/desktop/src/main/...`, project/session APIs |
| Notifications | Turn-complete and error notifications, sounds; permission/question copy exists but is not wired | `context/notification.tsx`, `i18n/en.ts:672-680` |
| Permissions | Scoped permission manager, auto-accept, permission dock, computer-use previews | `packages/omnia/src/server/permissions.ts`, `session-permission-dock.tsx` |
| Memory/skills | Persistent memory, superskills, settings pages | `packages/omnia/src/memory`, `superskills`, `settings-memory.tsx`, `settings-superskills.tsx` |
| Computer use | GUI drivers, CUA driver status, overlay/input freeze, remote computers | `packages/omnia/src/computer-use`, `docs/computer-use-reliability.md` |
| Import | OpenCode DB + Codex rollout import, blob attachments, ledger | `packages/desktop/src/main/session-import.ts`, `docs/session-import.md` |
| i18n/themes/keybinds | Typed translations, 37 themes, configurable keybinds | `packages/app/src/i18n`, `packages/ui/src/theme`, `settings-keybinds.tsx` |

### 6.2 The real gaps

1. **Attention:** the new shell regressed the legacy permission/question alert listener. `NotificationProvider` only listens to `session.idle` and `session.error`; `permission.asked` and `question.asked` are stored in sync but never surface as alerts or an inbox. Per-session unseen counts exist in the sidebar and on project rows, but there is no global attention badge and pending permissions/questions do not count as unseen.
2. **Retrieval:** home search filters only `session.title + projectName`. There is no transcript search, no jump-to-message, no search by file/command/app/error.
3. **Proof:** turns show a diff summary, but there is no unified receipt covering GUI actions, commands, permissions, model route, cost, screenshots, and verification.
4. **Control semantics:** queue infrastructure exists, but Settings coerces `queue` to `steer`; there is no visible “steer now” vs “queue” choice and no explicit interrupt-and-branch model in the composer.
5. **Organization:** no mark unread (only unread detection), pin, label, or spaces; session rows are a flat list per project.
6. **Calm:** no per-session detail level; tool runs and thinking are always rendered at full fidelity; no quiet hours or notification batching.
7. **Portability:** importer covers OpenCode/Codex only; no workspace recipes; setup is recreated per project.
8. **Trust:** no per-session egress ledger; no local-only/offline mode; no “what left this machine” view.
9. **Pointing:** no OS-wide element picker or “ask about this screen element” flow.
10. **Remote attention:** paired computers work, but there is no phone/web approval surface for permission prompts.
11. **Archive is a silent no-op on the v2 protocol:** the menu item and command still render, but `session-archive.ts` returns without feedback. Hide it or implement it before calling the session list complete.

---

## 7. Differentiation thesis

### 7.1 The positioning

Coding agents are optimizing the *repository*. Omnia should optimize the *computer*.

That means Omnia's QoL is not “a nicer chat.” It is an **operations desk for an agent that touches real apps**:

- **Attention:** one place where every agent that needs a human shows up.
- **Proof:** every turn leaves a receipt a human can audit in seconds.
- **Direction:** the human can change the agent's course mid-run, from any device.
- **Memory:** every session is searchable by what happened, not just what was said.
- **Portability:** users can bring their history and setup from any agent.
- **Sovereignty:** users can see what stayed local and run without a cloud when needed.

### 7.2 The one-up table

| Competitor strength | Their limit | Omnia's one-up |
|---|---|---|
| Claude Code `/rewind` + Remote Control | Terminal/code only; one session; no GUI | Universal receipt + scoped undo + phone approval for real desktop work |
| Cursor voice + Agents Window + mobile | Editor/cloud-bound | Same immediacy, but the agent acts on the local computer and shows local receipts |
| Devin Command Center + Changes pane | Heavy IDE; cloud/local split | Single lightweight desktop shell with attention + receipts across apps/machines |
| Codex side chats + task search | TUI; no GUI | Action search (“clicked Save in LibreOffice”) and side chats with computer context |
| Amp steer/handoff/thread map | Cloud orbs; no local desktop | Steer + handoff + thread map for local and remote machines |
| Kiro approve-for-me + mobile | AWS-centric; no GUI | Permission leases + phone approvals for GUI actions |
| Dots Activity View + proactive work | Cloud computer | Activity View on *your* computer, with a local egress ledger |
| Manus My Computer | Cloud-first, broad/shallow | Local-first, permissioned, auditable, with receipts |
| OpenCode jump-to-message/unread/verbosity | Code-only | Same table stakes plus GUI actions in search and receipts |

### 7.3 Copy vs one-up

| Copy (table stakes) | One-up (differentiating) |
|---|---|
| Jump to message, transcript search, mark unread, pins | Action search across GUI actions, commands, apps, and receipts |
| Per-turn diffs and a changes pane | Run Receipts that unify files, GUI actions, permissions, model route, cost, and undo |
| Queue/steer controls | Explicit Queue / Steer / Interrupt-and-branch across local and paired machines |
| Detail levels and collapse | Calm Mode that batches attention and exposes a Data Ledger |
| OS notifications | Needs You inbox across sessions, projects, and computers |
| Context/cost meters | Budget-aware receipts and offline queueing |
| Permission modes | User-held leases plus local journal (v27) |
| Voice input | Point & Ask on the real OS |
| Session history | Portable Agent import from rival products + Workspace Recipes |

### 7.4 The claim we can defend

> **“The agent that shows its work — on your machine.”**

Every feature below should reinforce one of three proof points:

1. **It asks in one place.** (Needs You)
2. **It shows what it did.** (Run Receipts)
3. **It lets you change your mind.** (Steer / Queue / Branch + undo)

---

## 8. Top seven signature QoL features

### 8.1 Needs You — the attention inbox

**Experience.** A titlebar badge and a `Needs You` section on Home list every session blocked on a permission, question, error, or review. One keyboard shortcut cycles to the next item. Approve/deny/answer inline. Each row says what is needed, which project, which computer, and how long it has waited. “Take the wheel” opens the session with the permission dock focused.

**Why it one-ups.** Devin's inbox and Claude Code's Remote Control are per-product and mostly per-cloud. Omnia can unify **OS-level permission prompts** (screen, pointer, keyboard, clipboard, secrets, process execution) and **paired computers** in one queue.

**Build.** Subscribe to `permission.asked`, `permission.replied`, `question.asked`, `question.replied/rejected`, `session.idle`, `session.error` in `context/notification.tsx`; derive an `attention` index from `sync.data.permission` / `sync.data.question`; add a home section + titlebar badge; reuse `session-permission-dock.tsx` for inline actions. Effort: **S/M**.

**Acceptance.** Zero missed permission prompts in a 50-prompt soak; median approval latency < 30 s; one shortcut reaches the next item; nothing is marked “seen” until the user acts.

### 8.2 Run Receipts — proof of work in five seconds

**Experience.** At the end of every turn, a compact card: intent, files changed (+/−), commands run, apps/windows touched, permissions used, screenshots for GUI work, model(s) and route, tokens/cost, duration, verification (tests/lint/commands), and a one-click Undo. Expand for the full trace; export as JSON/Markdown; pin a receipt to the session.

**Why it one-ups.** Cursor/Devin show diffs; Claude Code shows tool logs; Warp shows usage. None unify code changes, GUI actions, permissions, model routing, cost, and verification in one auditable object. This is the natural QoL expression of Omnia's Flight Recorder work.

**Build.** Aggregate existing `session-turn` parts (`summary.diffs`, tool parts, usage), computer-use events from `packages/omnia/src/server/events.ts`, and permission decisions; render in `packages/session-ui/src/components/session-turn.tsx`; persist a receipt JSON alongside the message or in a new table. Effort: **M**.

**Acceptance.** ≥90% of completed turns produce a receipt; receipt open rate > 30%; median review time drops 30% in a usability test; Undo restores files and reports GUI actions it cannot restore.

### 8.3 Steer / Queue / Branch — change your mind without waiting

**Experience.** The composer shows what Enter will do. `Enter` queues, `Cmd/Ctrl+Enter` steers now, `Alt+Enter` interrupts and branches from the current message. Queued items are editable and reorderable; a steered message shows a “steering” chip in the timeline. Branch creates a new session from any message with the same context and a clear diff of what changed.

**Why it one-ups.** Amp/Devin/Codex each have a piece; none exposes the intent explicitly across local and remote machines. Users should never wonder whether a message will wait, interrupt, or vanish.

**Build.** Extend `prompt-input/submit.ts` (`shouldQueue`/`onQueue` already exist), `prompt-input.tsx` modifier handling, `use-composer-commands.tsx` keybind hints, `session-followup-dock.tsx` edit/reorder, and the existing fork path for branch. Effort: **S/M**.

**Acceptance.** 100% of sends have a visible intent; queued messages edit without loss; branch preserves context and never mutates the original session.

### 8.4 Find Anything — search what happened, not just what was said

**Experience.** One search box across prompts, replies, tool calls, commands, files, apps, windows, errors, and receipts. Filters: project, computer, date, type. Results show a snippet and a direct jump to the message or action. `Cmd+Alt+G` opens “Jump to message” for the current session. Search works offline.

**Why it one-ups.** Codex searches tasks; OpenCode jumps to messages; Amp finds threads by files. None search the *actions* an agent performed. For an agent that controls a computer, “find the time it clicked Save in LibreOffice” is the killer query.

**Build.** Start client-side over loaded sessions; add a derived SQLite index (FTS5 or a compact `search_doc` table) built from message/part/command/computer-event rows; expose `GET /v1/search`; wire `home-session-search-controller.ts` and the command palette. Effort: **M**.

**Acceptance.** <200 ms p95 for 10k messages; finds a prior GUI action, file edit, and error; jump-to-message scrolls and highlights; no network required.

### 8.5 Point & Ask — point at anything on your screen

**Experience.** Global hotkey turns the cursor into a crosshair. Click a button, field, window, or region. Omnia attaches the accessible role/name/app/window plus a screenshot to the composer. Ask “what is this?”, “why is it disabled?”, or “fill this in.” Nothing is clicked without permission.

**Why it one-ups.** Cursor's element picker is browser-only; Manus and Dots are cloud desktops. Omnia can do this **OS-wide** because it already owns accessibility drivers and an overlay. This is the most demo-able QoL feature in the plan.

**Build.** Use the existing overlay (`packages/desktop/src/main/omnia/overlay.ts`) and accessibility tree (`computer-use` drivers); add an IPC capture mode and a `screen-element` context item in the prompt input; use `computer_visual` inspect/ground for the answer. Effort: **M**.

**Acceptance.** Works on at least three apps (browser, editor, file manager); ≥90% element-name accuracy; capture sends zero input events; permission gate covers screen read.

### 8.6 Workspace Recipes + Portable Agent

**Experience.** Save a named recipe: project, worktree, mode, model/agent, permission scopes, skills, context pins, layout. Launch it from Home or the command palette. Separately, “Bring your history” imports sessions from Claude Code, Codex, OpenCode, Cursor, Aider, and ChatGPT exports, preserving attachments and a resumable transcript.

**Why it one-ups.** Setup tax and lock-in are universal. Only Devin has a migration wizard (from Cascade). No one makes it easy to move between agents. Omnia already has the importer and attachment handling; this is an extension, not a new subsystem.

**Build.** New `recipes` JSON store + home/command-palette UI; extend `session-import.ts` with parsers for Claude Code JSONL, Cursor, Aider markdown, and ChatGPT `conversations.json`; map to the same `session`/`message`/`part` schema; keep blobs. Effort: **M**.

**Acceptance.** Import three formats without data loss; recipes relaunch in one click; no permission scope is silently widened by a recipe (show a diff before launch).

### 8.7 Calm Mode + Data Ledger

**Experience.** Per-session detail level: Summary (answers + receipts), Standard (tool runs collapsed), Debug (everything). Quiet hours and notification batching; only permissions/errors break through unless the user opts in. A per-session **Data Ledger** shows every provider request: destination, model, bytes, redactions, and whether it was local. An **Offline Mode** forces local models and queues cloud-bound work with a clear capability list.

**Why it one-ups.** Every competitor is noisy; none shows a local egress ledger. This turns Omnia's “no telemetry / local-first” claim into something a user can see and verify. It also makes the app usable on a plane or on sensitive work.

**Build.** Detail level in settings + `session-turn.tsx` collapse behavior; quiet hours in notification context; instrument provider calls in `packages/opencode/src/session/llm/*` to emit a ledger event; store in a local JSONL/SQLite table; add a settings/status panel; offline mode checks available local providers and queues sends. Effort: **M/L**.

**Acceptance.** 100% of provider calls attributed; ledger shows zero egress in offline/local-only mode; notification interrupts drop ≥50% in a diary study; no prompt is lost when queued offline.

---

## 9. Roadmap

### Wave 1 — “Feels fast” (≈2 weeks)

| # | Feature | Effort | Why now |
|---|---|---|---|
| 1 | Wire permission/question notifications + titlebar badge | S | Biggest missing trust signal; events already exist |
| 2 | Jump to message (`Cmd+Alt+G`) + find in session | S | Table stakes; upstream OpenCode already ships it |
| 3 | Session content search v1 (prompt/reply text) | M | Home search is title-only today |
| 4 | Mark unread / pin | S | Cheap organization; i18n and unread state exist |
| 5 | Queue/steer keybind hints + editable queue polish | S | Queue exists; intent does not |
| 6 | Detail levels + collapse completed tool runs | S/M | Immediate noise reduction |

**Exit criteria:** a new user can find a prior session by content, jump to a message, see when an agent needs them, and choose how much detail they see.

### Wave 2 — “Feels trustworthy” (≈4 weeks)

| # | Feature | Effort | Why now |
|---|---|---|---|
| 7 | Needs You inbox page (all sessions/computers) | M | Turns notifications into an operations desk |
| 8 | Run Receipts v1 (files/commands/apps/cost/undo) | M | The signature proof feature |
| 9 | Changes drawer with “since last seen” + per-turn grouping | M | Review is the daily bottleneck |
| 10 | Workspace Recipes v1 | M | Removes setup tax; high retention leverage |
| 11 | Portable Agent import v1 (Claude Code + ChatGPT) | M | Unique switching advantage; importer exists |

**Exit criteria:** a user can leave Omnia for a day, come back, and reconstruct exactly what happened and what needs them in under a minute.

### Wave 3 — “Feels magical” (≈6–8 weeks)

| # | Feature | Effort | Why now |
|---|---|---|---|
| 12 | Point & Ask (OS-wide element picker) | M | Most demo-able differentiator |
| 13 | Data Ledger + Offline Mode | M/L | Converts local-first claim into visible proof |
| 14 | Universal undo / time machine (scoped) | L | Depends on v27 Flight Recorder; do not fake it |
| 15 | Phone approvals via existing server/tunnel | L | Extends Needs You beyond the desk |
| 16 | Voice command bar | M/L | High-end table stakes; after steering/search |

**Sequencing rule:** each wave must leave the previous wave's metrics green. Do not start Wave 3 until Needs You and Run Receipts are default-on and measured.

### 9.1 Current sprint — attention + retrieval

Implemented in the working tree for the first sprint (pending desktop build and manual verification):

- Permission/question events now create local attention records, OS notifications, sounds, and persistent toasts in the new shell; replies/rejections clear them.
- Titlebar **Needs You** badge and menu list blocked sessions, with `Mod+Shift+U` to jump to the next one.
- Session sidebar searches loaded transcript text, not only titles.
- Sidebar row context menu adds **Pin**, **Mark unread**, and **Mark read**; pinned sessions get their own group.
- **Jump to message** (`Mod+Alt+G`) searches user turns and their assistant replies and scrolls to the turn.
- Follow-up behavior is now a real setting (Steer / Queue); the queue dock is reachable again.
- The legacy shell keeps its own alert listener; the new shell uses the notification context, so alerts do not double-fire.
- Archive now explains that the v2 server does not support it instead of silently doing nothing.

Not in this sprint: Run Receipts, full Needs You inbox page, archive repair, server-side content index, Point & Ask.

---

## 10. Metrics

### 10.1 North star

**Completed intents per weekly active user** — sessions that end in an accepted result, not just messages sent.

### 10.2 Feature metrics

| Area | Metric | Target |
|---|---|---|
| Attention | Median time-to-approve a permission/question | < 30 s |
| Attention | Permission prompts missed/expired per 100 | 0 |
| Retrieval | Search success (result opened) | > 60% |
| Retrieval | Time to resume a prior session | −40% vs baseline |
| Review | Receipt open rate | > 30% of turns |
| Review | Median review time per turn | −30% |
| Control | Sends using explicit steer/queue intent | > 80% |
| Control | Queued messages edited instead of resent | > 20% |
| Trust | Provider calls attributed in ledger | 100% |
| Trust | Offline sessions with no cloud egress | 100% of offline runs |
| Calm | Notification interrupts per active hour | −50% |
| Recovery | Drafts/transcripts restored after restart | > 99% |

### 10.3 Experiments

- **Receipt A/B:** receipt-on vs receipt-off; measure review time, undo rate, and trust survey.
- **Needs You batching:** immediate vs batched notifications; measure response latency and interrupt rating.
- **Search entry point:** command palette vs Home vs `Cmd+K`; measure first-result success.
- **Recipe onboarding:** recipe-first vs blank-project first; measure time-to-first-completed-task.

---

## 11. Anti-features

1. **No second control plane.** Do not deploy the enterprise `omnia-server` for this. Use the normal server.
2. **No unattended autonomy without receipts.** Every autonomous action must land in a receipt and, where possible, an undo path.
3. **No checkpointing before performance.** Zed removed checkpoints because they froze large repos. Scope undo; measure before shipping.
4. **No voice before steering/search.** Voice is high-cost and lower-frequency; it is a Wave 3 feature.
5. **No feed-like inbox.** “Needs You” contains only actionable items: permission, question, error, review. Everything else is a notification, not an inbox row.
6. **No hidden costs.** Show model route, tokens, and cost in the receipt; never surprise the user at billing time.
7. **No settings sprawl.** Recipes and presets, not 100 toggles. Every new setting needs a sensible default and a one-click reset.
8. **No history lock-in.** Export must be complete (transcript + attachments + receipts) and import must be lossless enough to resume.
9. **No GUI automation without a visible boundary.** Point & Ask captures context only; it never clicks without a permission lease.
10. **No “AI slop” summaries.** Receipts are factual and link to evidence; never replace the trace with a model-written narrative.

---

## 12. Source notes

Accessed 13–14 November 2026.

1. Claude Code changelog, `raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md` (v2.1.325).
2. OpenAI Codex releases, `github.com/openai/codex/releases` (0.169.0, 0.168.0).
3. Cursor changelog, `cursor.com/changelog` (voice chat, live apps, Agent SDK, canvases).
4. Devin Desktop / Windsurf changelog, `docs.devin.ai/desktop/changelog` (3.12.59; command center, changes, notifications).
5. Warp changelog, `docs.warp.dev/changelog/2026/` (Nov 2026; usage popover, steering, shared sessions).
6. Zed releases, `zed.dev/releases/stable` (1.28.1, 1.27.0; checkpoints removed).
7. OpenCode releases, `github.com/sst/opencode/releases` (v2.3.0; background subagents, jump-to-message, unread).
8. Cline releases, `github.com/cline/cline/releases` (v4.1.26, desktop 0.0.49).
9. Goose releases, `github.com/block/goose/releases` (v1.59.0; context viewer, voice).
10. GitHub Copilot CLI releases, `github.com/github/copilot-cli/releases` (v1.0.112; /rewind, /usage, /chronicle).
11. Aider release history, `aider.chat/HISTORY.html`.
12. Amp news, `ampcode.com/news` (steer, handoff, thread map, spaces, boxes).
13. Kiro changelog, `kiro.dev/changelog/` (mobile, /copy N, compaction threshold, approve-for-me).
14. OpenAI, “Introducing dots,” 29 September 2026, `openai.com/index/introducing-dots/`.
15. Manus features, `manus.im/features` (My Computer, cloud computer, wide research, connectors).
16. OpenAI ChatGPT desktop and Computer Use documentation, `openai.com/chatgpt/desktop/` and `platform.openai.com/docs/guides/computer-use`; the verified competitor matrix in `docs/strategy/v27-decision-brief.md` was used for the desktop-control comparison.
17. Omnia repository: `OMNIA_CONTEXT.md`, `docs/strategy/v27-decision-brief.md`, `docs/dots-feature-roadmap.md`, `packages/app/src`, `packages/session-ui/src`, `packages/omnia/src`, `packages/desktop/src/main/session-import.ts`.

### Review limitations

- Vendor changelogs emphasize recent fixes, not overall UX quality; a product can ship many QoL fixes and still feel rough.
- “Not found” ratings are not proof of absence.
- No competitor was tested on this machine; latency, reliability, and accessibility claims need hands-on validation before external use.
- Pricing, plan gating, and rollout vary by region and change quickly; this document makes no pricing claims.
