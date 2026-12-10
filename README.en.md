# <img src="https://raw.githubusercontent.com/13days/my-agents/main/assets/my-agents.png" width="38" height="38" alt="Three connected nodes"> my-agents

**A self-hosted workspace where you and your agents can run Codex, Claude Code and DeepSeek Harness on your Macs and Linux servers.**

Hand a request to an AI colleague in Feishu. It can read the reproduction steps and follow-up requirements in the thread, then use my-agents to dispatch the work to Claude Code or Codex on your computer. Keep talking in Feishu or pick up the same session in your phone browser. One panel can dispatch work to several machines, with an engine, account or model proxy chosen for each conversation.

[Quick start](#quick-start) · [Web](#web) · [Feishu](#feishu-and-lark) · [AI colleagues](#ai-colleagues) · [WeCom](#wecom) · [Terminal](#terminal) · [Product tour](#tour-and-guides) · [中文](https://github.com/13days/my-agents/blob/main/README.md)

![Chat, web, terminal and external agents such as a Feishu AI Employee using the skill route through my-agents to execution machines, engines and model proxies](https://raw.githubusercontent.com/13days/my-agents/main/docs/my-agents-overview.gif)

## Choose your entry point

Follow a mobile checkout issue in the sample `design-kit` project. The web and terminal views show sample sessions. The Feishu and WeCom images preview chat messages, and the external agent example shows CLI output from a run against the sample project.

### Web

Open the panel in a desktop or phone browser. Tap the search icon, or press **⌘K / Ctrl+K** on a keyboard, to find a conversation by project, tag or a phrase you remember. Open any session you can access to see the tests run in the terminal and the follow-up from Feishu. Ask another question, add instructions during a run or handle a pending tool approval. The original machine continues the work.

On a desktop, drag conversations into up to four panes to watch implementation and tests side by side. On your phone, redeem a one-time sign-in link on the same LAN or over a VPN that reaches the panel. Both screens below show the same sample session. [Sign in on your phone](#continue-in-your-phone-browser) · [Search, tags and artifacts](#find-the-work-again)

<picture>
  <source media="(max-width: 600px)" srcset="https://raw.githubusercontent.com/13days/my-agents/main/docs/entry-points/web-mobile-en.webp">
  <img src="https://raw.githubusercontent.com/13days/my-agents/main/docs/entry-points/web-en.webp" alt="Desktop and mobile Sketchbook views of the same design-kit checkout conversation, its test results and the input for a follow-up">
</picture>

### Feishu and Lark

A teammate posts a screenshot and adds “the bottom bar only covers Checkout at 375 px.” In that thread, **mention the bot** and ask it to fix the issue and check 320 px too. The bot passes the thread messages it can read, their senders and available images to the execution engine, then replies in the thread. Open **Sessions** on the web to continue from the same history.

Connect the bot under **Chat apps → Feishu**. Start in a DM, or run `/sessions design-kit` in an authorized chat and choose **Switch** to pick up an existing terminal or web session. You can generate a read-only share card from the completion card. [Feishu commands and group access](https://github.com/13days/my-agents/blob/main/docs/feishu-interaction.md) · [Watch a handoff](#pick-up-a-terminal-session-in-chat)

![Sample Feishu thread and task card showing the QA report, a request referring to that report and results for both viewport widths](https://raw.githubusercontent.com/13days/my-agents/main/docs/entry-points/feishu-en.webp)

<a name="external-agents"></a>

### AI colleagues

QA posts a screenshot in Feishu and writes, “At 375 px the bottom bar covers Checkout.” A designer replies, “Change mobile only. Keep desktop as it is.” Once a Feishu AI Employee is connected, you can refer to that exchange just as you would with a teammate. It reads the thread through its own Feishu access and carries both the bug report and the design constraint into the task.

> **You**　@AI colleague Fix this with Claude Code on my Mac. Check 320 px too.
>
> **AI colleague**　I found the existing checkout session in `design-kit`. Both regression tests passed, at 320 px and 375 px.
>
> **You**　Which test file did you just run?
>
> **AI colleague**　`checkout.test.cjs`. It covers both widths.

Through the **my-agents skill**, the colleague can find an authorized project, continue a related session or start a new one with Claude Code, Codex or another agent on your computer or a connected server. Add a requirement in Feishu while the job is running and the colleague can pass it along. Ask a question after it finishes and the colleague can start the next turn in the same session and bring the answer back to the thread. [Install the skill and grant access](#dispatch-work-from-another-agent)

![Remote CLI output from the sample project showing two turns in the same checkout session, first running its regression tests and then identifying the test file](https://raw.githubusercontent.com/13days/my-agents/main/docs/entry-points/agent-en.webp)

### WeCom

DM the intelligent bot with text or voice, or quote a colleague’s message and ask a follow-up. Connect the bot in **API mode → Long connection** under **Chat apps → WeCom**, then have the intended owner DM `/whoami` first. Enable owner access to panel and terminal sessions in DMs. Send `/sessions design-kit`, then `/use 1` to continue the first match, as in the exchange below. Use `/new` for a new task. The web panel keeps the execution history. [WeCom setup and commands](https://github.com/13days/my-agents/blob/main/docs/im-channels.md) · [Machine and project defaults](https://raw.githubusercontent.com/13days/my-agents/main/docs/wecom-defaults.png)

![Sample WeCom DM in Chinese showing a session search and the confirmation that the next message will continue the original session on Studio Mac](https://raw.githubusercontent.com/13days/my-agents/main/docs/entry-points/wecom.webp)

### Terminal

Run `codex` or `claude` in your project directory. Pick up the session later in Feishu or on the web. Back on the original machine and account, use `codex resume` to select a conversation, or open it directly with `codex resume <session-id>` or `claude --resume <session-id>`. To dispatch work from one terminal to other computers, use the remote CLI. [Terminal handoff](https://github.com/13days/my-agents/blob/main/docs/user-guide.md) · [Multi-machine CLI](https://github.com/13days/my-agents/blob/main/docs/remote-cli.md)

![The Codex CLI resume picker with Mobile checkout regression selected, ready to open with Enter](https://raw.githubusercontent.com/13days/my-agents/main/docs/entry-points/terminal.webp)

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

Install the client on the machine where your external agent runs. The second command installs the bundled skill in your user-level Codex and Claude Code skill directories. Replace the example URL with a panel address this machine can reach.

```sh
npm install --global --ignore-scripts @13days/my-agents
my-agents skill install both
my-agents remote login https://panel.example.com --name review-agent
```

Open the approval link and match the short code. Choose read-only access to look up history, or grant access to one configured project to run the regression tests above. The command finishes once you approve. Reload the skill and have your agent run `my-agents remote whoami` to check its grant before giving it the task.

![The panel lists the paired Feishu AI colleague, its one-project grant for design-kit and the revoke control](https://raw.githubusercontent.com/13days/my-agents/main/docs/entry-points/grant-en.webp)

Agents with shell access, including a Feishu AI Employee or OpenClaw, can send you the approval link themselves. Run `my-agents remote catalog` to see what the grant allows. A management grant also covers model proxies, chat channels and workflows. A paired client remembers other panels in the cluster and tries its preferred address first on each call. [Pairing from a non-interactive client](https://github.com/13days/my-agents/blob/main/docs/remote-cli.md#第一次连接) · [SKILL.md](https://raw.githubusercontent.com/13days/my-agents/main/skills/my-agents/SKILL.md) · [ClawHub](https://clawhub.ai/13days/skills/my-agents)

## Everyday workflows

### Pick up a terminal session in chat

[![A terminal produces three release notes, Feishu opens the same session, and the web panel shows the follow-up about the second note](https://raw.githubusercontent.com/13days/my-agents/main/docs/session-handoff-en.gif)](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/session-handoff.mp4)

*Click for the 30-second narrated clip with English and Chinese captions. The demo uses a sample project and the Sketchbook theme.*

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
