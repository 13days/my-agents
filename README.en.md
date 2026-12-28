# <img src="https://raw.githubusercontent.com/13days/my-agents/main/assets/my-agents.png" width="38" height="38" alt="Three connected nodes"> my-agents

[![Tests](https://github.com/13days/my-agents/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/13days/my-agents/actions/workflows/test.yml)

**Give Claude Code on your computer a task from Feishu. Follow up from your phone.**

my-agents is a self-hosted workspace for Claude Code, Codex and DeepSeek Harness. They run on your Mac or Linux server. You can return to the same session from a terminal, a browser, Feishu (Lark) or WeCom.

[Quick start](#quick-start) · [Native macOS client](macos/README.md) · [Watch a 30-second handoff](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/session-handoff.mp4) · [Connect an AI colleague](https://github.com/13days/my-agents/blob/main/docs/ai-colleague.en.md) · [中文](https://github.com/13days/my-agents/blob/main/README.md)

<a name="when-it-helps"></a><a name="ai-colleagues"></a><a name="dispatch-work-from-another-agent"></a>

## From a screenshot to two passing tests

QA posts a screenshot in Feishu. At 375 px, the bottom bar covers the checkout button. A designer adds, “Change mobile only.”

> **You**　@AI colleague Fix this with Claude Code on my Mac. Check 320 px too.<br>
> **AI colleague**　Fixed. Both regression tests passed, at 320 px and 375 px.<br>
> **You**　Which test file did you run?<br>
> **AI colleague**　`checkout.test.cjs` covers both widths.

You can skip copying the thread into your terminal. Your AI colleague reads the messages and screenshot with its own Feishu permissions. The [my-agents skill](https://github.com/13days/my-agents/blob/main/skills/my-agents/SKILL.md) lets it find the original session in a project you authorized. Claude Code edits the files and runs the tests on your Mac. When you follow up from your phone, the test output is still there.

[![Animated diagram of chat apps, browsers, terminals and external agents connecting to machines, engines and models. Click to play the full tour](https://raw.githubusercontent.com/13days/my-agents/main/docs/my-agents-overview.gif)](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/my-agents-intro.mp4)

[Watch the full tour · 2 min 40 sec](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/my-agents-intro.mp4) · Chinese narration with English and Chinese captions

## Quick start

<a name="set-up-your-panel"></a>

Start on one Mac or Linux machine with Node.js 18+. [Install and sign in to Claude Code or Codex](https://github.com/13days/my-agents/blob/main/docs/user-guide.md#2-安装与首次启动) (中文), then run the panel.

```sh
MY_AGENTS_NO_PROXY_SETUP=1 \
  npx --yes @13days/my-agents@latest
```

Open the [local panel](http://localhost:4321), choose **Sessions → New chat**, then select a Git project and the engine you signed in to. Ask “What changed in each of the last three commits?”

<details>
<summary>What gets installed? What if I don’t have Node.js?</summary>

This runs the panel in the foreground with local access only by default. The environment variable skips shell proxy setup. Installation checks for the Feishu and WeCom command-line tools and installs missing ones under `~/.local`. Connecting chat accounts requires separate authorization.

With Git and curl, you can [review the installer](https://github.com/13days/my-agents/blob/main/install.sh) and use it to install Node.js if needed and start the panel from source.

```sh
curl -fsSL https://raw.githubusercontent.com/13days/my-agents/main/install.sh | sh
```

</details>

<a name="everyday-workflows"></a><a name="choose-your-entry-point"></a><a name="web"></a><a name="continue-in-your-phone-browser"></a>

## Pick up the conversation on your phone

Keep the computer online and the panel running. Under **Remote access → Open in browser**, follow the prompts to enable LAN access and copy a one-time sign-in link. Connect your phone to the same LAN or a VPN that reaches the panel. Open the link within ten minutes.

Select the session you just started and ask **“Who does the second change affect?”** Back at your desk, you’ll see the question and answer in the same session.

<picture>
  <source media="(max-width: 600px)" srcset="https://raw.githubusercontent.com/13days/my-agents/main/docs/entry-points/web-mobile-en.webp">
  <img src="https://raw.githubusercontent.com/13days/my-agents/main/docs/entry-points/web-en.webp" alt="Desktop and mobile Sketchbook views showing the same checkout test results at 320 px and 375 px, with room for a follow-up">
</picture>

<a name="find-the-work-again"></a>

Remember “checkout button” but forgot which machine you used? Press **⌘K / Ctrl+K** in the browser, search for that phrase and open the matching session. Drag another session alongside it to compare changes with test output. [Search, tags and split view](https://github.com/13days/my-agents/blob/main/docs/workbench.en.md#find-a-previous-answer)

## Guides

- <a name="feishu-and-lark"></a><a name="wecom"></a><a name="terminal"></a><a name="pick-up-a-terminal-session-in-chat"></a><a name="tour-and-guides"></a>**[Use a Feishu or WeCom bot directly](https://github.com/13days/my-agents/blob/main/docs/session-handoff.en.md)**. Send `/sessions project-name` in an authorized chat and switch to the matching terminal session.
- <a name="external-agents"></a>**[Give an existing AI colleague a task](https://github.com/13days/my-agents/blob/main/docs/ai-colleague.en.md)**. Install the skill and grant the agent access to one project or read-only access to history.
- <a name="choose-where-the-work-runs"></a>**[Choose machines, engines and models](https://github.com/13days/my-agents/blob/main/docs/workbench.en.md#choose-the-machine-and-model)**. From one terminal, have your Mac edit the UI and Linux run tests. Claude Code can also use GPT through the Codex subscription proxy.
- <a name="track-background-work"></a><a name="let-the-assistant-follow-up-in-feishu"></a>**[Follow up on work](https://github.com/13days/my-agents/blob/main/docs/workbench.en.md#track-background-work)**. Check PR monitors and execution traces. With separate permission, the Feishu assistant can combine related group messages and DMs into one suggestion for your review.

[User manual (中文)](https://github.com/13days/my-agents/blob/main/docs/user-guide.md) · [Remote CLI and ACP (中文)](https://github.com/13days/my-agents/blob/main/docs/remote-cli.md) · [Engine compatibility (中文)](https://github.com/13days/my-agents/blob/main/docs/engine-compatibility.md) · [Cluster setup (中文)](https://github.com/13days/my-agents/blob/main/docs/cluster-setup.md)

[npm](https://www.npmjs.com/package/@13days/my-agents) · [Releases](https://github.com/13days/my-agents/releases) · [Security](https://github.com/13days/my-agents/blob/main/SECURITY.md) · [Contributing](https://github.com/13days/my-agents/blob/main/CONTRIBUTING.md) · [Report an issue](https://github.com/13days/my-agents/issues) · [MIT](https://github.com/13days/my-agents/blob/main/LICENSE)
