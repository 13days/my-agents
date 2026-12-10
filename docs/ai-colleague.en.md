# Give a Feishu AI colleague access to your Claude Code or Codex

[Back to overview](../README.en.md) · [中文](ai-colleague.md)

QA posts a screenshot in Feishu and writes, “At 375 px the bottom bar covers Checkout.” A designer adds, “Change mobile only. Keep desktop as it is.” A Feishu AI colleague reads those messages through its own Feishu access. With the **my-agents skill**, it can find a project you authorized and give the coding agent on your computer both the reproduction steps and the design constraint.

## Give it a task and ask a follow-up

> **You**　@AI colleague Fix this with Claude Code on my Mac. Check 320 px too.
>
> **AI colleague**　I found the existing checkout session in `design-kit`. Both regression tests passed, at 320 px and 375 px.
>
> **You**　Which test file did you just run?
>
> **AI colleague**　`checkout.test.cjs`. It covers both widths.

The follow-up uses the same session, so the coding agent can name the test it ran. You can also add requirements during a run. If there is no related session, the colleague can start one in an authorized project. Here is the remote CLI output from the sample project.

![Two remote CLI requests in the same sample checkout session, running regression tests and then identifying the test file](entry-points/agent-en.webp)

## Grant access to one project

1. On **the machine running the external agent**, use Node.js 18+ to install the client and the skill. These commands install the skill for the current user’s Codex and Claude Code. For another agent with shell access, such as OpenClaw, use `my-agents skill install --dir <skills-directory>` as the second command.

   ```sh
   npm install --global --ignore-scripts @13days/my-agents
   my-agents skill install both
   ```

2. Replace the example URL with a panel the agent’s machine can reach and start pairing.

   ```sh
   my-agents remote login https://panel.example.com --name review-agent
   ```

3. Open the approval link while signed in to the panel and match the short code. Grant access to one project to allow the colleague to run tasks and continue sessions, or choose read-only to let it look up history. After approval, reload the skill and run `my-agents remote whoami` to check the grant.

![Authorization record for the paired Feishu AI colleague showing its one-project design-kit grant and revoke control](entry-points/grant-en.webp)

The agent can also initiate pairing and send you the approval link. After pairing, it can discover available operations with `my-agents remote catalog`. The client remembers alternate panel addresses in the same cluster. [Remote CLI and non-interactive pairing (中文)](remote-cli.md#第一次连接) · [Skill instructions](../skills/my-agents/SKILL.md) · [ClawHub](https://clawhub.ai/13days/skills/my-agents)
