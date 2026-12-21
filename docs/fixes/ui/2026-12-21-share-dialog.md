# 分享弹窗标题重复、加入表单过长，生成链接后重复显示邀请

- 日期 / 状态：2026-12-21 · 本地验证通过
- 范围 / 检索词：`collaboration-dialog`、`inviteForm`、`joinForm`、连接设置、分享网络、生成分享链接、窄屏。
- 历史参考：[访客名字校验](2026-12-21-share-guest-name.md)、[初始化边界](2026-12-20-collaboration-init.md)、[中继配置损坏](../ops/2026-12-21-collaboration-relay-profile.md)。这些防护需要保留，本次处理的是弹窗布局和同一条邀请在两处渲染的问题。

## 现象与根因

会话菜单打开的弹窗有固定的「分享」标题和第二个页面标题。地址、端口、加入表单和列表使用同样的纵向布局，未配置中继时空管理窗仍高 547 CSS 像素。复制链接时，生成结果和轮询目录分别渲染同一条邀请。

## 处置与边界

[分享控制器](../../../panel/collaboration.js)按当前视图设置标题，把权限说明放到原生单选项中，连接设置折叠时保留目的地址、特殊端口和中继异常提示。当前链接的撤销按钮和复制按钮放在一起，仅从该页的列表中去掉相同邀请 ID。管理页完整保留所有邀请和申请。[布局](../../../panel/collaboration.css)按容器宽度排列加入控件，手绘纸张沿用[主题弹窗](../../../themes/paper.css)样式。

保留受邀人确认、原面板逐条审批和未知回执不重发。没有更改网络监听、执行权、接口路径或权限。回退时一并回退分享脚本、样式、对应测试与说明，无需迁移记录。

## 回归与防复发

配置 Playwright 和 `CHAT_WINDOW_CHROME`，运行以下命令。

```sh
node --test --test-concurrency=2 tests/collaboration*.test.js tests/{panel-theme,panel-language,panel-updates,split-workspace,remote-cli,session-manager,feishu-gateway,component-update}.test.js
npm run test:package
```

修前[界面回归](../../../tests/collaboration-ui.test.js)的单标题和同行布局断言失败，第一版的邀请去重断言仍得到两条。修后 244 项通过，打包检查通过。1280 × 820、默认字号、手绘纸张主题的同一组模拟数据下，空管理窗高度从 547 降至 358 CSS 像素。覆盖 320/375 像素视口、150% 字号、键盘、模拟触屏、分屏、中英日、切换中继和撤销后保留其他邀请。[双面板](../../../tests/collaboration-server.test.js)使用隔离环境验证直连和中继，未用实体手机、生产会话或外部中继发邀请。

## 后续处置（发生时按日期追加）

### 2026-12-21 · 本地验证通过 · 邀请和加入同页

上一版消除了重复标题，但仍按入口打开不同页面。从当前对话分享时，查看已加入的会话还要先返回。粘贴链接后，浏览器确认框又遮住了名字和原链接。原测试分别检查两页，未要求两个入口同时可用。

[分享控制器](../../../panel/collaboration.js)在同一页提供会话选择、生成链接、加入、连接设置和记录。分屏取活动会话。切换后只允许当前校验结果生效，重新选择默认只读，不自动创建邀请。收到的链接在原处核对地址，修改名字或链接后须重新核对。权限、审批、原执行机归属和未知回执处理保持不变。直接打开邀请链接和查看已加入会话保留独立视图。回退时一并恢复入口、样式、控制器、测试和说明，无数据迁移。

[浏览器回归](../../../tests/collaboration-ui.test.js)在修前因仍有返回入口、不能就地选会话、无法在输入框下核对地址而失败。修后用上述命令加上 `tests/cluster.test.js` 验证，265 项通过，打包检查通过。另用模拟数据在 Chrome 检查 10 个主题选项、中英日、4 组宽度及字号、选中和未选中两种状态，240 组未见横向溢出。手绘纸张、默认字号、有选中会话且记录为空时，1280 × 820 视口下弹窗为 640 × 386，375 像素宽视口下为 351 × 539。未用实体手机、生产会话或外部中继发邀请。

### 2026-12-21 · 分享全程在原窗口完成

上一轮只合并了邀请和管理首页。打开分享链接、申请成功和查看已加入会话仍会切换视图，审核再开一个对话框，停用中继还会触发系统确认框。原有测试主动点「返回」，没有约束完整流程。另查到面板运行的资源版本有差异，已打开的标签页也会保留旧脚本。部署需核对实际返回的资源，旧标签页需在更新后重新加载。

[控制器](../../../panel/collaboration.js)保留一个标题和一个关闭键。链接预览复用加入表单，短码、正文和编辑框在记录下展开，一次只读一条。收起、移除、切换或离线会取消旧读取，不保留正文。审核及停用中继在原处核对，仍需主动确认。只在同一成员、核对码、请求及正文完全匹配时保留进行中的审核。中继地址或配置有效性变化会取消旧确认。没有改变执行边界、接口、授权及投递语义。回退可整体还原本次界面、测试和说明，无需迁移数据。

[界面测试](../../../tests/collaboration-ui.test.js)在修改前复现了四处跳转或弹窗。首轮[双面板回归](../../../tests/collaboration-server.test.js)发现中继解析完成前访客名会短暂为空，已在解析前初始化。补测后又修复了同一成员有新消息时审核被收起、撤销后折叠行仍显示旧状态的问题。另检查了 10 个主题、中文/英文/日文、4 组视口与字号、有无预选会话共 240 组组合，正文和停用确认同时展开时未见横向溢出。未使用实体手机、生产会话或外部中继发邀请。

本地验证结果为上述测试命令加上 `tests/cluster.test.js` 共 267 项通过，无跳过。直连和中继双面板流程、打包检查及 `git diff --check` 均通过。

### 2026-12-21 · 跨机分享显示「请在原执行面板选择本机已有的托管会话」

截图中的「分享当前会话」和返回按钮来自合并入口前的界面。核对三个面板的会话归属与控制模式，确认当前对话由另一台面板托管时，旧提示会把跨机、草稿、切换执行机器和原生终端混为一谈。截图不包含入口地址，不能单凭图片确定发起节点。上次合并页面后保留了这句通用提示，旧测试也只要求看见这句话。

[会话入口](../../../index.html)区分草稿、切机和终端状态。[分享窗口](../../../panel/collaboration.js)在原行显示远端执行机器。只为在线集群成员的有效面板地址提供管理入口，使用会话片段，不携带凭据，不代办邀请。切换后忽略迟到的响应。签发仍由原执行面板认证和校验，不改变接口及执行权。回退时一并还原本次前端、目录说明和回归，不需迁移数据。旧页面需重新加载。

[新增浏览器测试](../../../tests/collaboration-ui.test.js)在上一提交均失败。首轮模拟接口漏匹配语言查询参数，修正后在旧版重现三项失败，在新版验证管理入口、离线与异常地址、晚到响应、改选本机和加入输入保留。没有用真实会话签发邀请。

本地验证通过。上述命令加 `tests/cluster.test.js` 共 270 项通过，无跳过。打包、差异检查通过。Chrome 长标题和长机器名在十个主题、三种语言、四组视口与字号、在线及离线共 240 组未见横向溢出。另以三个面板只读返回的机器归属及控制模式在隔离浏览器中核对执行机识别和目标选择。未使用实体手机或在生产环境测试访客登录。

### 2026-12-21 · 同集群会话在当前面板生成、审核和撤销分享

上一版把「只有执行机可以签发」也用来限制用户从哪里发起操作。下拉列表只收本机会话，管理接口只能调用本机服务，测试也只验证能否跳转。隔离集群中从另一面板打开托管会话，修前既找不到生成按钮，也无法通过 CLI 指定执行机。

[分享窗口](../../../panel/collaboration.js)按机器隔离直连地址和中继选择。邀请、审核和撤销按执行机和记录 ID 匹配。[所有者接口](../../../http/collaboration.js)通过[现有集群的直连通道](../../../core/collaboration/cluster.js)请求原执行机处理，只汇总发出记录。原机继续校验会话、代次和权限，保留[投递前复核](../access/2026-12-20-collaboration-guard.md)。失联时标明记录不全，写请求不改道、不重放。回退需一并恢复界面、目录、服务入口和直连处理。数据格式不变，已签发授权不会随回退失效，仍需在原执行机撤销。

首轮补测发现，首次离线时重新连接不会填入地址，窄屏的选择器独占一行。另有复用同一集群令牌但集群 ID 不同、成员名与本机别名相同的边界问题。修复后由[界面回归](../../../tests/collaboration-ui.test.js)和[集群回归](../../../tests/collaboration-cluster.test.js)约束地址恢复、同名记录、旧连接、见证节点、旧版本、执行后丢回执、权限范围和窄屏排版。[多进程回归](../../../tests/collaboration-server.test.js)在三个集群守护和一个独立访客中，通过网页和 CLI 跨机签发，关闭入口后在第三台核对、审批及撤销，重复发言只交给原会话一次。

使用 Node 24、Playwright、Chrome 和 `CHAT_WINDOW_CHROME` 运行以下回归。

```sh
node --test --test-concurrency=2 tests/collaboration*.test.js tests/{panel-theme,panel-language,panel-updates,split-workspace,remote-cli,session-manager,feishu-gateway,component-update,cluster,cluster-server,cluster-peer,direct-agent-jobs,account-transport,process-isolation,execution-read,rpc-chunks}.test.js
npm run test:package
git diff --check
```

本地验证通过，320 项通过，无跳过，打包和差异检查通过。Chrome 模拟十个主题、中英日、四组视口和字号，在线及离线共 240 组未见横向溢出。未用实体手机或生产会话签发邀请。

### 2026-12-21 · 共享会话挤在分享弹窗，Markdown 显示为原文

上次只把「返回」和嵌套页面改成了原行展开，已加入的会话仍依赖管理窗口，正文使用纯文本。旧检查只约束弹窗层次，无法发现[对话侧栏](../../../session-library.js)缺少日常阅读入口。旧进程还会保留更早的返回按钮。另见[分组布局记录](2026-12-21-library-projects.md)。

[共享分组](../../../session-library.js)在文件夹下方展示收到的授权和去重后的发出会话。加入或打开来宾记录时，[主栏](../../../index.html)独立挂载[共享阅读区](../../../panel/collaboration.js)。只排版经过转义的文字，不加载链接、图片、附件或图表，不允许把正文放大到独立窗口。切走取消读取，断开或撤销清空正文，超时的写请求不重放。分享管理保留原有核对与审批。无需修改服务端协议、权限或数据，回退时一并恢复前端、目录说明和测试。

修前[浏览器回归](../../../tests/collaboration-ui.test.js)找不到共享分组和打开对话入口。补测发现目录读取失败一直停在加载中，切换语言后输入提示未同步。现已覆盖重连、撤销、键盘、页面切换、浏览器前进后退、刷新和折叠。另用[双面板回归](../../../tests/collaboration-server.test.js)验证直连与中继，审批后只有原执行机收到输入。

随后复现目录刷新比主栏慢时，已通过的授权又显示待核对，撤销后切走又显示协作。现在同一成员的目录行保留本次页面已读到的最新状态，移除即清掉。此状态只用于显示，每次打开仍需重新读取授权。分屏、管理窗口刷新和切到新对话均已补测。

验证使用 Node 24、Playwright 和 Chrome，设置 `CHAT_WINDOW_CHROME` 后运行以下命令。

```sh
node --test --test-concurrency=2 tests/collaboration*.test.js tests/{panel-theme,panel-language,panel-updates,split-workspace,remote-cli,session-manager,feishu-gateway,component-update,cluster,cluster-server,cluster-peer,direct-agent-jobs,account-transport,process-isolation,execution-read,rpc-chunks}.test.js tests/{session-library,session-list,session-links,chat-search,chat-projects,chat-launch,chat-code,mermaid-markdown,web-preview-address,chat-navigation-cache,chat-window,chat-history-follow,chat-actions,chat-direct-send,chat-input,session-replay,session-tags}.test.js
node --test --test-concurrency=2 tests/{frontend-im-receivers,chat-model-picker,session-history,session-rename,session-pins,session-previews,session-directory,session-titles,session-merge,chat-stream}.test.js
npm run test:package
git diff --check
```

本地验证通过。两组回归分别通过 424 和 78 项，无跳过。打包和差异检查通过。Chrome 使用合成数据检查 10 个主题、中英日、四组视口和字号、只读和协作两种模式，共 240 组未见横向溢出。未使用实体手机或生产会话发邀请。

### 2026-12-21 · 打开邀请混入分享管理，核对码用途不明

上轮把共享会话移到主栏，受邀入口仍复用整个管理窗口。访客和分享方看到同一段说明，既没有明确谁把码发给谁，也没区分分享链接和身份核对码。分享方的申请混在历史记录中。原测试覆盖能否加入和批准，未约束各阶段能看到的内容。

[控制器](../../../panel/collaboration.js)区分直接打开邀请和管理分享。单次链接默认只复制，失败才展示原文。访客在主栏复制八位核对码，分享方在「待你确认」逐位对照。访客目录的过期时间包含最长授权期，等待时只展示读取到的申请期限或十分钟提示。权限和离开收进标题栏，运行提示移到正文末尾。[样式](../../../panel/collaboration.css)保留窄屏触控尺寸。原执行机的签发、核对、发言审批、撤销和未知回执规则不变。回退可一起恢复界面、目录说明、测试和手册，无数据迁移。

修前[网页回归](../../../tests/collaboration-ui.test.js)复现了受邀人看到管理操作、申请没有优先显示及标题混用。补测发现左分屏在 320 像素宽、150% 字号时弹层越界，更新短码时手动选区可能丢失。首轮大回归 428 项中有 1 项失败，成员名与标题合并后无法独立识别同名邀请的标题。现按独立文本元素呈现，保留原断言。另用延迟的来源检查复现了粘贴框闪现，等待时隐藏，失败后允许改用新链接。[双面板测试](../../../tests/collaboration-server.test.js)通过真实复制按钮读取邀请，模拟剪贴板，避免接触系统剪贴板。

沿用上一节两组回归命令，最终通过 429 和 78 项，无跳过。打包及差异检查通过。Chrome 用模拟数据检查十种主题、中英日、四组宽度和字号，申请、阅读、管理、生成结果及受邀确认共 600 组，另测只读和协作正文 240 组，未见横向溢出。未使用实体手机、生产会话或外部中继发邀请。
