# Pick up the same session on another device

[Back to overview](../README.en.md) · [中文](session-handoff.md)

Ask Codex in the terminal to summarize the last three commits. On the way out, find that session in Feishu and ask “Who does the second change affect?” Back in the web panel, your question and the answer are already there. Click the animation for a 30-second handoff with English and Chinese captions.

[![Release notes in the terminal, a follow-up in Feishu and the same exchange on the web](session-handoff-en.gif)](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/session-handoff.mp4)

## Web and mobile

In **Sessions**, tap the search icon or press **⌘K / Ctrl+K**. Search for a project, a tag or a phrase you remember. Open a result to see tool progress and send a follow-up. On desktop, drag another conversation to the edge of the current one to watch implementation and tests side by side. [Search and split view](workbench.en.md#find-a-previous-answer)

To continue on your phone, keep the execution machine online and connect the phone to a LAN or VPN that reaches the panel. In your signed-in panel choose **Remote access → Open in browser → Copy sign-in link** and open the link in your phone browser. Redeem it once within ten minutes. Bookmark the regular panel address for later visits in the same browser.

<picture>
  <source media="(max-width: 600px)" srcset="https://raw.githubusercontent.com/13days/my-agents/main/docs/entry-points/web-mobile-en.webp">
  <img src="https://raw.githubusercontent.com/13days/my-agents/main/docs/entry-points/web-en.webp" alt="Desktop and mobile Sketchbook views of the same design-kit checkout test results and follow-up field">
</picture>

## Feishu and Lark

Connect a bot under **Remote access → Feishu**. Suppose a teammate posts a screenshot of the checkout page, then adds “the button is covered at 375 px.” Mention the bot in that thread and ask it to fix the issue and test 320 px too. It passes the messages it can read, their senders and available images to the engine, then replies in the thread. Open **Sessions** on the web to see the same exchange.

In a DM you can ask directly. To continue terminal work, send `/sessions design-kit` in an authorized chat, choose **Switch** on the matching session and send your next question. [Feishu commands and group access (中文)](feishu-interaction.md) · [Dispatch through a Feishu AI colleague](ai-colleague.en.md)

![Preview of a Feishu thread showing the mobile bug report, the request referring to it and test results at both widths](entry-points/feishu-en.webp)

## WeCom

Connect the bot under **Remote access → WeCom**, using **API mode → Long connection**. Have the intended owner send the first DM, `/whoami`. In the panel, enable owner access to panel and terminal sessions in DMs. You can now follow up with text, a voice message or a quote. [Setup and chat permissions (中文)](im-channels.md)

1. Send `/sessions design-kit` in a DM and find the original checkout conversation.
2. If it is the first result, send `/use 1`, then ask “Did the test at 375 px pass?” Use `/new` to start a separate task.

![Preview of a WeCom DM in Chinese finding the checkout session and switching back to it on the original Mac](entry-points/wecom.webp)

## Terminal

Run `codex` or `claude` in the project directory to start. When you return, use **the original machine and account**. Run `codex resume` to choose from the list, or open a session directly with `codex resume <session-id>` or `claude --resume <session-id>`. An active native Codex window needs a daemon with message queue support to accept input from web or Feishu. [Native terminal handoff requirements (中文)](user-guide.md#原-codex-终端网页和飞书之间接续)

![Codex CLI resume picker with Mobile checkout regression selected, ready to open with Enter](entry-points/terminal.webp)

## Full product tour

[![Sketchbook product tour covering handoff, multiple machines, model proxies and assistant approvals](product-tour-en.png)](https://cdn.jsdelivr.net/gh/13days/my-agents@c649f281ab28fba819469a0ad8400c5220aa55a1/docs/my-agents-intro.mp4)

2 min 40 sec, with Chinese narration and English and Chinese captions. [Download the video](https://raw.githubusercontent.com/13days/my-agents/c649f281ab28fba819469a0ad8400c5220aa55a1/docs/my-agents-intro.mp4) · [Download captions](my-agents-intro.srt)

## Changing execution machines in the web panel

A full-access manual Claude switch between trusted online nodes attempts to validate and import a native copy under a new ID. Files, processes and tool state do not move. A busy source blocks the switch. Offline, incomplete or unsupported transfers report a partial checkpoint or no history. Unconfirmed inputs are not replayed. Earlier stages load separately for reading and may overlap a native copy.
