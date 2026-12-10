# Manage work across machines

[Back to overview](../README.en.md) · [中文](workbench.md)

## Find a previous answer

A colleague reported a mobile issue last week. All you remember is “checkout button.” Press **⌘K / Ctrl+K → Messages** in the web panel, search for the phrase and open the result to return to the original session. If you know the request came from the design group, select both *Product requirements* and *Feishu · Design* under **Tags** to see their intersection.

![Sketchbook search with the Product and Feishu Design tags selected, showing two matching conversations](tag-search-en.png)

- Drag frequent conversations into Favorites or a folder you create. A conversation can have several tags. Turn on **AI topic tags** under **Manage tags** to classify conversations from **your questions**, reusing existing tags where possible.
- Drag a second session to the edge of the conversation for a split view, with up to four panes. For delivery links, open **Artifacts** at the top right. It saves links from the main conversation’s final replies.
- In **More → Work report**, choose a project and period, then sort by estimated cost or token usage. You can set reference prices for models used through a subscription or a custom proxy.

## Track background work

After asking Claude Code to watch a PR, choose **View monitor** under its reply or **Session monitors** at the top of the conversation. If you have forgotten the session, open **⌘K / Ctrl+K → Tasks** and search by PR number, description or monitor ID. *Started* records an acknowledgment from the engine. A run that passes its expected end time without a completion receipt is marked separately. Users of npm 0.20.0 can use the GitHub installation from the overview to try this view.

![Task search for PR 42 with two monitor statuses and links back to the sessions](session-monitors-en.png)

To see what happened on a specific turn, open **View execution trace** and expand its tool calls, system reminders (SR) or skill list. A tool’s model label includes its source. Open the matching proxy request if one was retained. For a recurring check, create a schedule in **Settings → Schedules**. The cluster leader triggers it. [Execution traces (中文)](remote-cli.md#按电脑查看用量对话和代理请求) · [Scheduling commands (中文)](remote-cli.md#安全策略定时任务skill-校验与-acp)

## Choose the machine and model

- **Run tests on Linux.** Under **Computers & AI accounts → Computers**, select an SSH host and browse its projects. Passwordless SSH can install the runner directly. For password or MFA logins, sign in yourself and run the connection command supplied by the panel. Each session keeps its own machine, engine and project. [Machines and workspaces (中文)](execution-workspaces.md)
- **Choose another model for Claude Code.** Connect an Anthropic Messages-compatible gateway under **AI accounts** and set a preferred model for that account. To use GPT from your Codex subscription, sign in with a ChatGPT subscription that includes Codex, then add a **Codex subscription proxy** under Claude Code accounts. Claude Code still reads the files and runs the commands on the chosen machine. DeepSeek Harness can use compatible gateways on machines with `dsh` installed. [Subscription proxy (中文)](codex-subscription-proxy.md) · [Gateway models (中文)](user-guide.md#claude-代理账号的模型列表) · [DeepSeek Harness (中文)](deepseek-harness.md)
- **Find the tools on another machine.** Open **Toolbox**, choose a machine and an engine, and browse its skills, commands and extensions. A remote agent with a management grant can query them too. [Toolbox commands (中文)](remote-cli.md#查看一台电脑上的-agent-工具)
- **Keep the bot reachable.** A Mac can stay awake while idle and start the panel at login. With three full panels, two online members can elect a new chat receiver. Running CLI tasks still need the machine that started them. [Cluster setup and failover (中文)](cluster-setup.md)

## Have the assistant follow up in Feishu

For proactive follow-up, authorize your personal Feishu account under **Assistant** and select the chats to read. When a colleague requests a change in a group and adds details in a DM, the assistant can group the messages into a suggestion. Review the sources, the proposed session and the outcome, pick a different session or dismiss the suggestion. Later decisions can use your review history.

![Two design messages grouped into one suggestion for approval](assistant-review-preview.png)

Message sync and model analysis have separate switches. You can set a daily budget for analysis. [Access, approvals and budget (中文)](heartflow.md)
