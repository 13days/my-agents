# <img src="https://raw.githubusercontent.com/13days/my-agents/main/assets/my-agents.png" width="38" height="38" alt="Three connected nodes"> my-agents

**Ask Codex to review a change in your terminal. Follow up from your phone. Open the web panel to see what it changed. All three open the same conversation.**

my-agents is a self-hosted workspace for Codex, Claude Code and DeepSeek Harness. Use the web, Feishu / Lark or WeCom to work on a Mac or Linux server. Files and commands stay on the execution machine you choose. Model requests go through your configured account or gateway.

[Quick start](#quick-start) · [Connect a chat app](#pick-up-a-terminal-session-in-chat) · [Full tour](#tour-and-guides) · [中文](https://github.com/13days/my-agents/blob/main/README.md)

[![A terminal produces three release notes, Feishu opens the same session, and the web panel shows the follow-up about the second note](https://raw.githubusercontent.com/13days/my-agents/main/docs/session-handoff-en.gif)](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/session-handoff.mp4)

*Click for the 30-second narrated clip with English and Chinese captions. The demo uses a sample project and the Sketchbook theme.*

## Quick start

**To try the latest features from GitHub**, run the installer on a Mac or Linux computer with Git and curl. On first install it downloads the source, installs Node.js if needed and starts the panel.

```sh
curl -fsSL https://raw.githubusercontent.com/13days/my-agents/main/install.sh | sh
```

**To run the npm release**, use the command below with Node.js 18+ and npm. The `latest` tag advances with each published release. Tag search, split view and saved artifacts are on GitHub main and first appeared after npm `0.18.1`. [Current npm release](https://www.npmjs.com/package/@wuchupeng/my-agents)

```sh
npx --yes @wuchupeng/my-agents@latest
```

Sign in to Codex or Claude Code on the execution machine, or configure your model gateway in the panel. Open **[localhost:4321](http://localhost:4321)**, choose **Conversations → New conversation**, pick an engine and a Git project, and ask “Summarize the last few commits in three bullets.” Once the reply arrives, you can pick up your phone and ask about the second bullet. [Engine installation and startup services](https://github.com/13days/my-agents/blob/main/docs/agent-install.md)

## Dispatch work from another agent

Pair a client under **Computers & AI accounts → Connect an agent**. Install the skill for Codex and Claude Code with `my-agents skill install both`. Run `my-agents remote catalog` to see what this panel and grant support. Find the original chat by project or tag, dispatch a turn on its execution machine, then retrieve the reply and artifacts by job ID. [Client installation, pairing and command reference](https://github.com/13days/my-agents/blob/main/docs/remote-cli.md)

## Pick up a terminal session in chat

**Feishu / Lark.** Open **Chat apps → Feishu**. Scan the setup code to create a bot, or pair an existing app with its credentials. DM the bot `/sessions design-kit`, replacing the example with your project name. Choose **Switch** next to the result and ask your follow-up. To share the result with a colleague, generate a read-only card from your completion card. [Feishu commands](https://github.com/13days/my-agents/blob/main/docs/feishu-interaction.md) · [Share card demo](https://raw.githubusercontent.com/13days/my-agents/main/docs/feishu-share.gif)

**WeCom.** Create an intelligent bot in **API mode → Long connection**, then enter its Bot ID and Secret under **Chat apps → WeCom**. Have the intended owner DM `/whoami` first. In the connection settings, allow the paired owner to find and take over panel and terminal sessions in DMs. Send `/sessions design-kit` and use `/use 1` to select the first result. To start fresh, send `/new`. The connection page sets the default machine, folder, engine and model for new chats. [WeCom permissions and commands](https://github.com/13days/my-agents/blob/main/docs/im-channels.md) · [Connection settings preview](https://raw.githubusercontent.com/13days/my-agents/main/docs/wecom-defaults.png)

**Back at your terminal.** On the original machine, use the CLI and account that own the session. Run `codex resume <session-id>` or `claude --resume <session-id>` to continue working in the same project. [Terminal handoff](https://github.com/13days/my-agents/blob/main/docs/user-guide.md)

## Find the work again

Suppose the design group asked for a change last week. You remember it was about mobile, but have forgotten the conversation title.

1. **Label the conversation.** A session started from Feishu gets a source tag after its first successful send. The tag includes the group’s short name or identifies a DM. Open the conversation’s **··· → Edit tags** menu and add your own *Product* tag.
2. **Search inside that group of chats.** Press **⌘K / Ctrl+K** and choose both tags under **Tags**. The results include conversations with both labels. Switch to **Messages** and search “mobile” to find the original wording, or open **Tasks** to check related runs. **Manage tags** lets you create, rename and delete labels.
3. **Keep two conversations in view.** Drag another chat from the list to the edge of a conversation, or choose **Split**. Open up to four panes. **Artifacts** in the top-right corner saves links from the main conversation’s final replies so you can reopen them later.

![Sketchbook search with the Product and Feishu Design tags selected, showing two matching conversations](https://raw.githubusercontent.com/13days/my-agents/main/docs/tag-search-en.png)

To move to another computer, select **Copy sign-in link** under **Computers & AI accounts**. Open it on a device that can reach the panel over your LAN or VPN. The link can be redeemed once within ten minutes. After signing in, use the regular panel address. [Cross-device access and session handoff](https://github.com/13days/my-agents/blob/main/docs/user-guide.md)

## Choose where the work runs

Let Claude Code edit the frontend on your Mac while Codex runs tests on Linux. Each conversation keeps its own execution machine, engine and project directory.

![Web, terminal and chat clients connect to the panel cluster, execution machines, CLI engines and model proxies](https://raw.githubusercontent.com/13days/my-agents/main/docs/my-agents-overview.gif)

- **Connect a Linux server.** Under **Computers & AI accounts → Computers**, choose an SSH host and browse its project folders. Passwordless SSH can install the runner for you. For password or MFA logins, sign in yourself and run the connection command from the panel. [Project folders and worktrees](https://github.com/13days/my-agents/blob/main/docs/execution-workspaces.md)
- **Use GPT with Claude Code.** Sign in with a ChatGPT subscription that includes Codex, then choose **Use Codex subscription proxy → Set up a Claude Code account**. Claude Code runs the tools and the subscription proxy handles model requests. You can also connect an Anthropic Messages-compatible gateway and reuse it with DeepSeek Harness on machines with `dsh` installed. [Codex subscription proxy](https://github.com/13days/my-agents/blob/main/docs/codex-subscription-proxy.md) · [DeepSeek Harness](https://github.com/13days/my-agents/blob/main/docs/deepseek-harness.md)
- **Keep receiving messages.** macOS supports idle-sleep prevention and login startup. With three full panels deployed, two online members can elect a new chat receiver. An existing CLI task still depends on the computer that started it. [Cluster setup and takeover](https://github.com/13days/my-agents/blob/main/docs/cluster-setup.md)

## Let the assistant follow up in Feishu

Authorize your personal Feishu account under **Assistant** and select the DMs and groups to follow. When a colleague asks for a change in a group and adds details in a DM, see which messages the assistant read, which session it suggests and what happened after approval. Confirm, pick a different session or dismiss the suggestion. Later replies and your review history inform future decisions.

![Two messages about a design review grouped into a suggestion for approval](https://raw.githubusercontent.com/13days/my-agents/main/docs/assistant-review-preview.png)

Message sync and model analysis have separate switches. You can set a daily budget for analysis. [Assistant access, review and budget](https://github.com/13days/my-agents/blob/main/docs/heartflow.md)

## Tour and guides

[![Play the 2 minute 40 second Sketchbook tour of session handoff, machines, model proxies and assistant approvals](https://raw.githubusercontent.com/13days/my-agents/main/docs/product-tour-en.png)](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/my-agents-intro.mp4)

**2 min 40 sec · Chinese narration · English and Chinese captions**　[Download MP4](https://raw.githubusercontent.com/13days/my-agents/c649f281ab28fba819469a0ad8400c5220aa55a1/docs/my-agents-intro.mp4) · [Download captions](https://raw.githubusercontent.com/13days/my-agents/main/docs/my-agents-intro.srt)

On main, **Check for updates** shows both the GitHub build and the npm release. Schedule an update while a task runs and the panel will install it when idle. Connected chat apps receive at most one update reminder per 24 hours. [User guide](https://github.com/13days/my-agents/blob/main/docs/user-guide.md) · [Releases](https://github.com/13days/my-agents/releases) · [Report an issue](https://github.com/13days/my-agents/issues) · [MIT license](https://github.com/13days/my-agents/blob/main/LICENSE)
