# <img src="https://raw.githubusercontent.com/13days/my-agents/main/assets/my-agents.png" width="38" height="38" alt="Three connected nodes"> my-agents

**Start in the terminal, follow up in chat, and check the result on your phone.** my-agents is a self-hosted workspace for Claude Code, Codex and DeepSeek Harness on your Macs and Linux servers.

[中文](https://github.com/13days/my-agents/blob/main/README.md) · [Quick start](#quick-start) · [Guides](#guides)

## When it helps

- **Your tests are still running when you leave your desk.** Open the same session in a phone browser, Feishu/Lark or WeCom. Read the results and ask “Why did the second test fail?” The work stays on the original machine.
- **The bug report is a whole Feishu thread.** Tell a connected AI colleague, “Make the change we discussed above.” With access to the thread, it can pass the screenshot and follow-up requirements to Claude Code or Codex on your computer, report back and take your next question there.
- **Your code, compute and models are in different places.** Dispatch from one terminal to several machines, or reach one machine from several clients. Have your Mac edit the UI and Linux run tests, or use GPT from your Codex subscription with Claude Code’s tools.
- **You remember the wording but forgot which machine you used.** Press ⌘K / Ctrl+K on the web to search messages, tags or tasks across machines. Open a result to return to that session, its test output and its saved links.

[![Animated diagram of chat apps, browsers, terminals and external agents connecting to machines, engines and models. Click to play the product tour](https://raw.githubusercontent.com/13days/my-agents/main/docs/my-agents-overview.gif)](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/my-agents-intro.mp4)

*Click the diagram for the 2 min 40 sec tour, with Chinese narration and English and Chinese captions.*

## Quick start

<a name="set-up-your-panel"></a>Run this on a Mac or Linux machine with Git and curl. The installer sets up Node.js if needed and starts the panel.

```sh
curl -fsSL https://raw.githubusercontent.com/13days/my-agents/main/install.sh | sh
```

Sign in to Codex or Claude Code on the machine that will do the work. Open the [local panel](http://localhost:4321), choose **Sessions → New chat**, pick an engine and a project, and ask “What changed in the last three commits?” With Node.js 18+ you can also try the npm release using `npx --yes @13days/my-agents@latest`.

## Guides

- <a name="everyday-workflows"></a><a name="choose-your-entry-point"></a><a name="web"></a><a name="feishu-and-lark"></a><a name="wecom"></a><a name="terminal"></a><a name="continue-in-your-phone-browser"></a><a name="pick-up-a-terminal-session-in-chat"></a><a name="tour-and-guides"></a>[Pick up a session on another device](https://github.com/13days/my-agents/blob/main/docs/session-handoff.en.md) · Screenshots for web, mobile, Feishu, WeCom and terminal, plus a 30-second handoff.
- <a name="ai-colleagues"></a><a name="external-agents"></a><a name="dispatch-work-from-another-agent"></a>[Give a Feishu AI colleague access to your coding agents](https://github.com/13days/my-agents/blob/main/docs/ai-colleague.en.md) · Install the skill, grant access to a project and follow a two-turn conversation.
- <a name="find-the-work-again"></a><a name="track-background-work"></a><a name="choose-where-the-work-runs"></a><a name="let-the-assistant-follow-up-in-feishu"></a>[Manage work across machines](https://github.com/13days/my-agents/blob/main/docs/workbench.en.md) · Search, monitors, model proxies, cluster failover and the Feishu assistant.

[User manual (中文)](https://github.com/13days/my-agents/blob/main/docs/user-guide.md) · [npm](https://www.npmjs.com/package/@13days/my-agents) · [Releases](https://github.com/13days/my-agents/releases) · [Report an issue](https://github.com/13days/my-agents/issues) · [MIT](https://github.com/13days/my-agents/blob/main/LICENSE)
