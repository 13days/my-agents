# <img src="https://raw.githubusercontent.com/13days/my-agents/main/assets/my-agents.png" width="38" height="38" alt="Three connected nodes"> my-agents

**A self-hosted workspace where you and your agents can run Codex, Claude Code and DeepSeek Harness on your Macs and Linux servers.**

People can start from a terminal, the web, Feishu / Lark or WeCom. An external agent, such as a Feishu AI Employee with shell access, uses the **my-agents skill** to join the same project and conversation. The selected machine runs the tools with the model account or proxy configured on the panel.

[Set up a panel](#quick-start) · [Install the skill for my agent](#dispatch-work-from-another-agent) · [Find a background monitor](#track-background-work) · [Watch the tour](#tour-and-guides) · [中文](https://github.com/13days/my-agents/blob/main/README.md)

![Chat, web, terminal and external agents such as a Feishu AI Employee using the skill route through my-agents to execution machines, engines and model proxies](https://raw.githubusercontent.com/13days/my-agents/main/docs/my-agents-overview.gif)

## What you can do

- **Control several machines from one terminal, or the same machine from several terminals.** From your laptop CLI, have your Mac edit the frontend and your Linux server run tests. A second authorized computer can check progress and continue the original session. [Multi-machine execution](#choose-where-the-work-runs)
- **Give your agent a way to find and continue work across computers.** Ask a Feishu AI Employee to “find last week’s Codex conversation about mobile regressions and run the tests we discussed.” Within its grant, the agent can find sessions by project or tag, read the last few turns and continue on the original machine. With full-text search access, it can also find an exchange from a phrase you remember. [Install and pair the skill](#dispatch-work-from-another-agent)
- **Continue the same conversation across apps.** Start a code review in a terminal. When you head out, follow up in Feishu or use your signed-in phone browser to check progress and send another message. [Chat handoff](#pick-up-a-terminal-session-in-chat) · [Mobile web](#continue-in-your-phone-browser)
- **Use multiple models with one engine.** Run Claude Code on Linux and choose a model from your gateway for each conversation, or use GPT through the Codex subscription proxy. [Model selection and gateways](#choose-where-the-work-runs)
- **Keep chat connected when a machine goes offline.** In a three-panel cluster, if the chat receiver goes offline, the other two panels can elect a new receiver while they can reach each other. A running CLI task still depends on its original machine. [Cluster setup and takeover](https://github.com/13days/my-agents/blob/main/docs/cluster-setup.md)
- **Follow up on chat with context.** The assistant groups related Feishu messages, checks later replies and proposes work for your review. [Assistant and approvals](#let-the-assistant-follow-up-in-feishu)

## Quick start

### Set up your panel

**To try the latest features from GitHub**, run the installer on a Mac or Linux computer with Git and curl. On first install it downloads the source, installs Node.js if needed and starts the panel.

```sh
curl -fsSL https://raw.githubusercontent.com/13days/my-agents/main/install.sh | sh
```

**To run the npm release**, use Node.js 18+. If you installed the previous package globally, follow the migration steps. [npm package](https://www.npmjs.com/package/@13days/my-agents) · [Switch the npm package](https://github.com/13days/my-agents/blob/main/docs/migration.md#switch-the-npm-package)

```sh
npx --yes @13days/my-agents@latest
```

Sign in to Codex or Claude Code on the execution machine, or configure your model gateway in the panel. Open **[localhost:4321](http://localhost:4321)**, choose **Sessions → New chat**, pick an engine and a Git project, and ask “Summarize the last few commits in three bullets.” Once the reply arrives, you can pick up your phone and ask about the second bullet. [Engine installation and startup services](https://github.com/13days/my-agents/blob/main/docs/agent-install.md)

### Dispatch work from another agent

> Use my-agents to find the Mobile conversation tagged “Product requirements” and run the regression tests on its original machine. Tell me what it’s waiting on, then send me the result and report link.

Your agent can resume work started in chat or a terminal with the original project and engine, or submit a new task in another configured project. With the job ID it can inspect active tools, pending approvals and recent output, send follow-ups, stop work and retrieve the final answer and artifacts. A panel-management grant also covers machines, model proxies, chat channels and workflows. Run `my-agents remote catalog` to discover what the current connection allows.

Install the client on the machine where your external agent runs. The second command installs the bundled skill in your user-level Codex and Claude Code skill directories. Replace the example URL with a panel address this machine can reach.

```sh
npm install --global --ignore-scripts @13days/my-agents
my-agents skill install both
my-agents remote login https://panel.example.com --name review-agent
```

Open the approval link and match the short code. Choose read-only access to look up history, or grant access to one configured project to run the regression tests above. The command finishes once you approve. Reload the skill and have your agent run `my-agents remote whoami` to check its grant before giving it the task.

Agents with shell access, including a Feishu AI Employee or OpenClaw, can send you the approval link themselves. A paired client remembers other panels in the cluster and tries its preferred address first on each call. [Pairing from a non-interactive client](https://github.com/13days/my-agents/blob/main/docs/remote-cli.md#第一次连接) · [SKILL.md](https://raw.githubusercontent.com/13days/my-agents/main/skills/my-agents/SKILL.md) · [ClawHub](https://clawhub.ai/13days/skills/my-agents)

## Everyday workflows

### Pick up a terminal session in chat

[![A terminal produces three release notes, Feishu opens the same session, and the web panel shows the follow-up about the second note](https://raw.githubusercontent.com/13days/my-agents/main/docs/session-handoff-en.gif)](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/session-handoff.mp4)

*Click for the 30-second narrated clip with English and Chinese captions. The demo uses a sample project and the Sketchbook theme.*

**Feishu / Lark.** Open **Chat apps → Feishu**. Scan the setup code to create a bot, or pair an existing app with its credentials. DM the bot `/sessions design-kit`, replacing the example with your project name. Choose **Switch** next to the result and ask your follow-up. To share the result with a colleague, generate a read-only card from your completion card. [Feishu commands](https://github.com/13days/my-agents/blob/main/docs/feishu-interaction.md) · [Share card demo](https://raw.githubusercontent.com/13days/my-agents/main/docs/feishu-share.gif)

**WeCom.** Create an intelligent bot in **API mode → Long connection**, then enter its Bot ID and Secret under **Chat apps → WeCom**. Have the intended owner DM `/whoami` first. In the connection settings, allow the paired owner to find and take over panel and terminal sessions in DMs. Send `/sessions design-kit` and use `/use 1` to select the first result. To start fresh, send `/new`. The connection page sets the default machine, folder, engine and model for new chats. [WeCom permissions and commands](https://github.com/13days/my-agents/blob/main/docs/im-channels.md) · [Connection settings preview](https://raw.githubusercontent.com/13days/my-agents/main/docs/wecom-defaults.png)

**Back at your terminal.** On the original machine, use the CLI and account that own the session. Run `codex resume <session-id>` or `claude --resume <session-id>` to continue working in the same project. [Terminal handoff](https://github.com/13days/my-agents/blob/main/docs/user-guide.md)

### Find the work again

Suppose the design group asked for a change last week. You remember it was about mobile, but have forgotten the conversation title.

1. **Organize conversations.** Drag a chat into Favorites or a folder you create. One conversation can have several tags, such as *Product requirements*, the execution machine’s name and the Feishu group it came from. A title you set follows the conversation across machines.
2. **Find a topic or a phrase.** Press **⌘K / Ctrl+K** and select two tags under **Tags** to see their intersection. Search “mobile” under **Messages** to find the original wording. For automatic grouping, turn on **AI topic tags** in **Manage tags**. The classifier uses your questions, reuses short labels where possible and creates a topic when needed.
3. **Keep two conversations in view.** Drag another chat from the list to the edge of a conversation, or choose **Split**. Open up to four panes. **Artifacts** in the top-right corner saves links from the main conversation’s final replies so you can reopen them later.
4. **Review what the work cost.** In **More → Work report**, choose a project and period, sort conversations by estimated cost or token usage, and open one to continue. Set reference prices for models used through a subscription or custom proxy.

![Sketchbook search with the Product and Feishu Design tags selected, showing two matching conversations](https://raw.githubusercontent.com/13days/my-agents/main/docs/tag-search-en.png)

### Track background work

After asking Claude Code to watch a pull request, choose **View monitor** under its reply or **Session monitors** at the top of the conversation. To find it later, press **⌘K / Ctrl+K → Tasks** and search by PR number, description or monitor ID. Open a result to return to the original conversation. *Started* records the engine’s acknowledgment. A monitor that passes its expected end time without a final receipt is marked separately. This view is available on GitHub main and is newer than npm 0.20.0.

![Sketchbook task search for PR 42 showing the status of two monitors and links back to their conversations](https://raw.githubusercontent.com/13days/my-agents/main/docs/session-monitors-en.png)

- **Inspect a turn.** Open **View execution trace**, jump to a turn and expand its tool calls, system reminders (SR) or skill list to read the original text. When a proxy has retained a matching request, open it from the trace. A tool’s model label includes its source, such as the model response or routing record. [Execution traces and model attribution](https://github.com/13days/my-agents/blob/main/docs/remote-cli.md#按电脑查看用量对话和代理请求)
- **Schedule recurring work.** For a daily check, create and enable a schedule under **Settings → Schedules**. The cluster leader triggers it. [Scheduling commands](https://github.com/13days/my-agents/blob/main/docs/remote-cli.md#安全策略定时任务skill-校验与-acp)

### Continue in your phone browser

Keep the Mac or Linux server hosting the panel online. Connect your phone to the same LAN, or use a VPN that can reach the panel while you’re away. In your signed-in panel, select **Computers & AI accounts → Copy sign-in link**. Send the link to yourself and open it in your phone browser. Select the original conversation to see tool progress or send a follow-up. The link can be redeemed once within ten minutes. After signing in, bookmark the regular panel address in that browser. You can connect another computer the same way. [Cross-device access](https://github.com/13days/my-agents/blob/main/docs/user-guide.md)

### Choose where the work runs

Let Claude Code edit the frontend on your Mac while Codex runs tests on Linux. Each conversation keeps its execution machine, engine and project directory. Machines with `agy` installed can also run text sessions with the experimental Antigravity CLI engine.

- **Browse tools on each machine.** In **Toolbox**, choose a machine and engine to browse its skills, commands and extensions. An authorized external agent can read the same catalog with `my-agents remote toolbox`. [Remote CLI guide](https://github.com/13days/my-agents/blob/main/docs/remote-cli.md#查看一台电脑上的-agent-工具)
- **Connect a Linux server.** Under **Computers & AI accounts → Computers**, choose an SSH host and browse its project folders. Passwordless SSH can install the runner for you. For password or MFA logins, sign in yourself and run the connection command from the panel. [Project folders and worktrees](https://github.com/13days/my-agents/blob/main/docs/execution-workspaces.md)
- **Choose a model for each conversation.** Under **Computers & AI accounts → AI accounts → Claude Code**, connect an Anthropic Messages-compatible gateway. Use **Preferred model** on each account to choose its default. You can also select a model for a single conversation or edit a proxy’s fixed routing rules under **Model mapping**. If Claude Code is waiting on an upstream proxy, switch the conversation’s **Preferred proxy** to trigger a retry. DeepSeek Harness can reuse the gateway on machines with `dsh` installed. [Model and account settings](https://github.com/13days/my-agents/blob/main/docs/user-guide.md#claude-代理账号的模型列表) · [DeepSeek Harness](https://github.com/13days/my-agents/blob/main/docs/deepseek-harness.md)
- **Use your Codex subscription to run GPT with Claude Code.** Under **AI accounts**, sign in with a ChatGPT subscription that includes Codex, then open Claude Code and choose **Add account → Codex subscription proxy → Set up a Claude Code account**. Your subscription supplies the GPT models. Claude Code reads files and runs commands on the machine you selected. [Codex subscription proxy](https://github.com/13days/my-agents/blob/main/docs/codex-subscription-proxy.md)
- **Keep receiving messages.** macOS supports idle-sleep prevention and login startup. With three full panels deployed, two online members can elect a new chat receiver. An existing CLI task still depends on the computer that started it. [Cluster setup and takeover](https://github.com/13days/my-agents/blob/main/docs/cluster-setup.md)

### Let the assistant follow up in Feishu

Authorize your personal Feishu account under **Assistant** and select the DMs and groups to follow. When a colleague asks for a change in a group and adds details in a DM, see which messages the assistant read, which session it suggests and what happened after approval. Confirm, pick a different session or dismiss the suggestion. Later replies and your review history inform future decisions.

![Two messages about a design review grouped into a suggestion for approval](https://raw.githubusercontent.com/13days/my-agents/main/docs/assistant-review-preview.png)

Message sync and model analysis have separate switches. You can set a daily budget for analysis. [Assistant access, review and budget](https://github.com/13days/my-agents/blob/main/docs/heartflow.md)

## Tour and guides

[![Play the 2 minute 40 second Sketchbook tour of session handoff, machines, model proxies and assistant approvals](https://raw.githubusercontent.com/13days/my-agents/main/docs/product-tour-en.png)](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/my-agents-intro.mp4)

**2 min 40 sec · Chinese narration · English and Chinese captions**　[Download MP4](https://raw.githubusercontent.com/13days/my-agents/c649f281ab28fba819469a0ad8400c5220aa55a1/docs/my-agents-intro.mp4) · [Download captions](https://raw.githubusercontent.com/13days/my-agents/main/docs/my-agents-intro.srt)

On main, **Check for updates** shows both the GitHub build and the npm release. Schedule an update while a task runs and the panel will install it when idle. Connected chat apps receive at most one update reminder per 24 hours. [User guide](https://github.com/13days/my-agents/blob/main/docs/user-guide.md) · [Releases](https://github.com/13days/my-agents/releases) · [Report an issue](https://github.com/13days/my-agents/issues) · [MIT license](https://github.com/13days/my-agents/blob/main/LICENSE)
