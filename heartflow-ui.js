/* Heartflow uses the panel's authenticated API and rendering helpers. */
const hfCopy = {
  "已被后续决定替代": ["Superseded", "後続の判断で置き換え済み"],
  "已在原会话发起": ["Started in original conversation", "元の会話で開始済み"],
  "纠正判断": ["Correct decision", "判断を訂正"],
  "待确认": ["Awaiting review", "確認待ち"],
  "暂缓": ["Deferred", "保留"],
  "已批准": ["Approved", "承認済み"],
  "已忽略": ["Ignored", "無視済み"],
  "已合并": ["Merged", "統合済み"],
  "等待投递": ["Awaiting delivery", "送信待ち"],
  "投递中": ["Delivering", "送信中"],
  "已接收": ["Received", "受信済み"],
  "执行中": ["Running", "実行中"],
  "已完成": ["Completed", "完了"],
  "失败": ["Failed", "失敗"],
  "结果待核对": ["Outcome needs review", "結果の確認が必要"],
  "需重新确认": ["Review again", "再確認が必要"],
  "标记完成": ["Mark complete", "完了にする"],
  "修改": ["Edit", "変更"],
  "批准": ["Approve", "承認"],
  "忽略": ["Ignore", "無視"],
  "拆分": ["Split", "分割"],
  "合并": ["Merge", "統合"],
  "自动发现私聊与群聊 · 已读 {0} 个聊天": ["Discovering direct and group chats · {0} chats read", "個別・グループチャットを自動検出 · {0} 件のチャットを読み取り済み"],
  "仅监听手选的 {0} 个聊天": ["Monitoring {0} selected chats", "選択した {0} 件のチャットを監視"],
  "用量统计将在服务重载后启用。": ["Usage tracking starts after the service reloads.", "サービスの再読み込み後に使用量の集計を開始します。"],
  "话题分析": ["Topic analysis", "トピック分析"],
  "后续决定": ["Follow-up decisions", "後続の判断"],
  "执行核对": ["Execution checks", "実行状況の確認"],
  "今日分析预算不足，模型调用已暂停；消息仍在接收。可提高预算或等待次日恢复。": ["The daily analysis budget is exhausted. Messages are still being collected. Raise the budget or wait until tomorrow to resume model calls.", "本日の分析予算に達しました。メッセージの受信は続きます。予算を増やすか、翌日のリセットをお待ちください。"],
  "预留 {0}": ["Reserved {0}", "確保済み {0}"],
  " · 含 {0} 估算 Token（请求未返回用量）": [" · Includes {0} estimated tokens for calls without usage data", " · 使用量の報告がない呼び出しの推定値 {0} トークンを含みます"],
  "助理模型用量": ["Assistant model usage", "アシスタントのモデル使用量"],
  "今日 Token {0} / {1}": ["Tokens today: {0} / {1}", "今日のトークン：{0} / {1}"],
  "剩余 {0}": ["Remaining: {0}", "残り {0}"],
  "已存 {0} 份话题摘要": ["{0} topic summaries saved", "保存済みのトピック要約 {0} 件"],
  "{0} 次模型调用 · 输入 {1} / 输出 {2}": ["{0} model calls · {1} input / {2} output tokens", "モデル呼び出し {0} 回 · 入力 {1} / 出力 {2}"],
  "预算设置": ["Budget settings", "予算設定"],
  "{0}{1} · 按 UTC 日重置（北京时间 08:00）；从本功能启用后累计。": ["{0}{1} · Daily reset at 00:00 UTC. Tracking began when this feature was enabled.", "{0}{1} · 毎日 UTC 00:00 にリセット。集計はこの機能の有効化時からです。"],
  "开启": ["On", "オン"],
  "关闭": ["Off", "オフ"],
  "预算不足 · ": ["Budget exhausted · ", "予算に到達 · "],
  "今日 ": ["Today: ", "今日："],
  "查看用量与调整预算": ["View usage and adjust the budget", "使用量の確認と予算の変更"],
  "自动分析": ["Automatic analysis", "自動分析"],
  "自动分析设置未保存：": ["Could not save automatic analysis settings: ", "自動分析の設定を保存できませんでした："],
  "消息同步已暂停": ["Message sync paused", "メッセージの同期を一時停止中"],
  "等待飞书重新授权": ["Waiting for Feishu authorization", "Feishu の再認可待ち"],
  "同步异常": ["Sync error", "同期エラー"],
  "正在读取消息": ["Reading messages", "メッセージを読み取り中"],
  "正在分析消息": ["Analyzing messages", "メッセージを分析中"],
  "自动分析已关闭": ["Automatic analysis is off", "自動分析はオフです"],
  "等待预算恢复": ["Waiting for budget reset", "予算のリセット待ち"],
  "正在关注你的工作": ["Monitoring your work", "仕事の進捗を確認中"],
  "待我确认": ["Needs my review", "確認待ち"],
  "已读消息": ["Messages read", "読み取ったメッセージ"],
  "正在执行": ["Running", "実行中"],
  "已完成事项": ["Completed items", "完了した事項"],
  " · {0} 条待分析": [" · {0} awaiting analysis", " · 分析待ち {0} 件"],
  "最近同步 {0}": ["Last sync: {0}", "最終同期：{0}"],
  "个人飞书授权已失效": ["Your Feishu authorization expired", "個人用 Feishu の認可が失効しました"],
  "在运行助理的机器上执行 ": ["On the machine running the assistant, run ", "アシスタントを実行しているマシンで "],
  "，用原账号确认后从上次进度继续。": [" and authorize with the same account to resume from the last checkpoint.", " を実行し、同じアカウントで認可すると前回の続きから再開します。"],
  "已授权，恢复同步": ["Authorized, resume sync", "認可済み・同期を再開"],
  "消息同步": ["Message sync", "メッセージの同期"],
  "建议分析": ["Suggestion analysis", "提案の分析"],
  "表情回应": ["Emoji reactions", "絵文字リアクション"],
  "通知发送": ["Notifications", "通知の送信"],
  "{0}需要关注": ["{0} needs attention", "{0}を確認してください"],
  "查看设置": ["View settings", "設定を見る"],
  "飞书 · {0}{1}": ["Feishu · {0}{1}", "Feishu · {0}{1}"],
  "工作概览": ["Overview", "概要"],
  "查看关注内容与最新决策": ["Topics followed and recent decisions", "注目した内容と最近の判断を確認"],
  "核对建议，再决定是否执行": ["Review suggestions and choose which actions to run", "提案を確認し、実行する操作を選択"],
  "消息记录": ["Message history", "メッセージ履歴"],
  "查看助理已读取的原始消息": ["Original messages the assistant has read", "読み取った元のメッセージを確認"],
  "执行记录": ["Execution history", "実行履歴"],
  "追踪已确认行动的执行结果": ["Track the results of approved actions", "承認した操作の結果を確認"],
  "事项": ["Work items", "事項"],
  "管理消息与任务之间的关联": ["Manage links between messages and tasks", "メッセージとタスクの関連を管理"],
  "反馈与学习": ["Feedback and learning", "フィードバックと学習"],
  "查看并管理你对助理的纠正": ["Review and manage your corrections", "アシスタントへの訂正を確認・管理"],
  "设置": ["Settings", "設定"],
  "消息范围、分析预算与通知": ["Message scope, analysis budget and notifications", "メッセージの範囲、分析予算、通知"],
  "正在加载助理…": ["Loading assistant…", "アシスタントを読み込み中…"],
  "助理工作台 ": ["Assistant workspace ", "アシスタント "],
  "管理消息渠道": ["Manage messaging channels", "チャット接続を管理"],
  "刷新": ["Refresh", "更新"],
  "助理导航": ["Assistant navigation", "アシスタントのナビゲーション"],
  "记录已更新。可点刷新查看，当前编辑内容已保留。": ["Records updated. Refresh to view them. Your edits are still here.", "履歴が更新されました。更新ボタンで表示できます。現在の編集内容は保持されています。"],
  "状态刷新失败：": ["Status refresh failed: ", "状態を更新できませんでした："],
  "助理加载失败：{0}": ["Could not load the assistant: {0}", "アシスタントを読み込めませんでした：{0}"],
  "正在处理…": ["Processing…", "処理中…"],
  "查看 {0} 条原消息": ["View original messages ({0})", "元のメッセージ {0} 件を表示"],
  "{0} 条消息 · {1} 位参与者": ["Messages: {0} · Participants: {1}", "メッセージ {0} 件 · 参加者 {1} 人"],
  "判断更新 {0}": ["Decision updated: {0}", "判断の更新：{0}"],
  "查看判断与行动 →": ["View decision and actions →", "判断と操作を見る →"],
  "已读取 {0} 条尚未关联话题的消息": ["Read {0} messages that have no linked topic yet", "トピックに未関連のメッセージ {0} 件を読み取りました"],
  "{0} 条已分析、未生成建议 · {1} 条待分析": ["Analyzed without a suggestion: {0} · Awaiting analysis: {1}", "分析済み・提案なし {0} 件 · 分析待ち {1} 件"],
  "这些消息没有逐条记录判断原因，不能据此认定它们无关。": ["Individual reasons were not recorded, so these messages may still be relevant.", "個別の理由は記録されていないため、関連の有無はこの記録だけでは判断できません。"],
  "建议已整理，等你确认": ["Suggestion ready for your review", "提案をまとめました。確認してください"],
  "你已暂缓，尚未批准剩余行动": ["Deferred by you. Remaining actions await approval", "保留中です。残りの操作は承認待ちです"],
  "交由他人处理，无需你跟进": ["Assigned to someone else. No follow-up needed", "他の人に依頼済みです。フォローは不要です"],
  "你已忽略此建议": ["You ignored this suggestion", "この提案を無視しました"],
  "原建议已被后续决定替代": ["A later decision superseded this suggestion", "後続の判断で元の提案が置き換えられました"],
  "你已确认完成": ["You marked this complete", "完了を確認しました"],
  "后续对话确认完成": ["Later messages confirmed completion", "後続の会話で完了を確認しました"],
  "原会话报告已完成": ["The original conversation reported completion", "元の会話で完了が報告されました"],
  "已合并到其他建议": ["Merged into another suggestion", "別の提案に統合しました"],
  "你已批准行动": ["You approved the actions", "操作を承認しました"],
  "完成依据：{0} · {1}": ["Completion evidence: {0} · {1}", "完了の根拠：{0} · {1}"],
  "你的反馈：{0}{1}": ["Your feedback: {0}{1}", "フィードバック：{0}{1}"],
  "查看执行会话": ["Open execution conversation", "実行した会話を見る"],
  "助理未投递执行任务。": ["The assistant has not dispatched any tasks.", "タスクはまだ送信されていません。"],
  "核对原会话": ["Check original conversation", "元の会話を確認"],
  "原会话": ["Original conversation", "元の会話"],
  "判断依据 · {0} 条引用": ["Decision evidence · {0} references", "判断の根拠 · 引用 {0} 件"],
  "未记录具体判断依据": ["No specific rationale recorded", "具体的な判断理由の記録なし"],
  "依据：{0}": ["Rationale: {0}", "根拠：{0}"],
  "查看 / 修改并确认": ["Review, edit and confirm", "確認・編集して承認"],
  "判断：": ["Decision: ", "判断："],
  "执行情况": ["Execution", "実行状況"],
  "← 查看关注的话题": ["← View topic", "← 対象トピックを見る"],
  "纠正这个判断": ["Correct this decision", "この判断を訂正"],
  "你的纠正": ["Your correction", "訂正内容"],
  "例如：取消的是另一个需求，这项仍需跟进": ["Example: A different request was cancelled. This one still needs follow-up.", "例：取り消されたのは別の依頼です。この件は引き続き対応が必要です。"],
  "保存反馈": ["Save feedback", "フィードバックを保存"],
  "作为后续判断参考；不会自动执行或恢复已撤销的任务。": ["Future decisions can use this feedback. Cancelled tasks require separate approval to run again.", "今後の判断の参考にします。取り消したタスクの再実行には別途承認が必要です。"],
  "已选聊天 · {0}": ["Selected chats · {0}", "選択したチャット · {0}"],
  "还没有整理出话题。读取消息后，会在这里展示关注内容和最新进展。": ["No topics yet. Topics and recent progress will appear here after messages are read.", "トピックはまだありません。メッセージを読み取ると、対象の内容と進捗が表示されます。"],
  "其他已读取内容 · {0} 条": ["Other messages read ({0})", "その他の読み取り済みメッセージ {0} 件"],
  "暂无决策。助理提出建议或记录执行结果后，会出现在这里。": ["No decisions yet. Suggestions and execution results will appear here.", "判断はまだありません。提案や実行結果がここに表示されます。"],
  "已分析，未生成行动建议": ["Analyzed without an action suggestion", "分析済み・操作の提案なし"],
  "{0} 条未关联消息已完成分析；没有投递执行任务。": ["Analyzed {0} unlinked messages. No tasks were dispatched.", "未関連のメッセージ {0} 件を分析しました。送信したタスクはありません。"],
  "历史记录未提供逐条原因，可到原始消息查看或手动建立建议。": ["Individual reasons are unavailable for these records. View the messages or create a suggestion manually.", "個別の理由は記録されていません。元のメッセージの確認や手動での提案作成ができます。"],
  "我查看了什么": ["What I reviewed", "確認した内容"],
  "我的决策与执行": ["My decisions and actions", "判断と実行結果"],
  "请填写需要纠正的内容": ["Enter your correction", "訂正内容を入力してください"],
  "选择来源消息": ["Select source message", "元のメッセージを選択"],
  "姓名未解析 · ": ["Name unavailable · ", "名前未取得 · "],
  "消息已撤回": ["Message withdrawn", "撤回されたメッセージ"],
  " · 回复 ": [" · Reply to ", " · 返信先 "],
  "选择建议 {0}": ["Select suggestion: {0}", "提案を選択：{0}"],
  "{0} 条消息 · {1} 项行动": ["Messages: {0} · Actions: {1}", "メッセージ {0} 件 · 操作 {1} 件"],
  "暂无待确认建议。到接入设置选择聊天，然后同步并分析。": ["Nothing to review. Select chats in settings, then sync and analyze.", "確認待ちの提案はありません。設定でチャットを選択し、同期と分析を実行してください。"],
  "生成新建议": ["Generate suggestions", "新しい提案を生成"],
  "合并选中建议": ["Merge selected suggestions", "選択した提案を統合"],
  "整理后重新确认；只执行选中的行动。": ["Review again after organizing. Only selected actions will run.", "整理後に再確認してください。選択した操作だけを実行します。"],
  "请至少选择两项建议": ["Select at least two suggestions", "提案を 2 件以上選んでください"],
  "合并选中建议（{0}）": ["Merge selected suggestions ({0})", "選択した提案を統合（{0}）"],
  "讨论中": ["In discussion", "討議中"],
  "已形成决定": ["Decided", "決定済み"],
  "范围已变化": ["Scope changed", "範囲を変更"],
  "已撤销": ["Cancelled", "取り消し済み"],
  "群内反馈已完成": ["Reported complete in chat", "グループ内で完了報告あり"],
  "请根据最新决定核对并保存行动范围。": ["Review and save the scope of actions against the latest decision.", "最新の決定に照らして操作の範囲を確認し、保存してください。"],
  "话题最新状态：{0}": ["Latest topic status: {0}", "トピックの最新状態：{0}"],
  "查看判断依据": ["View evidence", "判断の根拠を見る"],
  "模型 ": ["Model: ", "モデル："],
  "人工整理": ["Manually prepared", "手動で整理"],
  "来源有更新，请重新核对摘要与执行范围。": ["Sources changed. Review the summary and scope again.", "元の情報が更新されました。要約と実行範囲を再確認してください。"],
  "版本 {0} · {1}": ["Version {0} · {1}", "バージョン {0} · {1}"],
  "事项建议": ["Suggested work item", "提案する事項"],
  "汇总": ["Summary", "要約"],
  "推荐依据：{0}": ["Reason for the suggestion: {0}", "提案の根拠：{0}"],
  "关联事项（可多选）": ["Linked work items (select any)", "関連する事項（複数選択可）"],
  "以此标题创建事项并关联": ["Create and link a work item with this title", "このタイトルで事項を作成して関連付ける"],
  "行动与目标会话": ["Actions and target conversations", "操作と対象の会話"],
  "＋ 增加行动": ["＋ Add action", "＋ 操作を追加"],
  "你的补充 / 处理原因": ["Your comments or reason", "補足や処理の理由"],
  "例如：应归到个人 Tag，会话不要新建": ["Example: Use my personal tag and continue the existing conversation.", "例：個人用のタグに分類し、既存の会話を続けてください。"],
  "确认选中行动并执行": ["Approve and run selected actions", "選択した操作を承認して実行"],
  "保存修改": ["Save changes", "変更を保存"],
  "来源消息 · 可选择部分消息拆分": ["Source messages · Select messages to split out", "元のメッセージ · 分けたいメッセージを選択"],
  "拆出选中消息": ["Split out selected messages", "選択したメッセージを分割"],
  "续接会话：": ["Continue conversation: ", "再開する会話："],
  "新建任务": ["New task", "新規タスク"],
  " 批准此行动": [" Approve this action", " この操作を承認"],
  "移除": ["Remove", "削除"],
  "搜索会话名称、项目或分支": ["Search conversation name, project or branch", "会話名、プロジェクト、ブランチで検索"],
  "选择已有会话": ["Select existing conversation", "既存の会話を選択"],
  "改为新任务": ["Use a new task", "新規タスクに変更"],
  "引擎": ["Engine", "エンジン"],
  "机器": ["Machine", "マシン"],
  "节点 ID": ["Node ID", "ノード ID"],
  "目录": ["Directory", "ディレクトリ"],
  "执行项目的绝对目录": ["Absolute project path on the execution machine", "実行マシン上のプロジェクトの絶対パス"],
  "批准的执行内容": ["Approved task instructions", "承認する実行内容"],
  "暂未确定行动。可以先保存资料，或增加行动并选择会话。": ["No actions defined yet. Save these details or add an action and choose a conversation.", "操作は未定です。資料を保存するか、操作を追加して会話を選択してください。"],
  "正在搜索…": ["Searching…", "検索中…"],
  "· 运行中，追加排队": ["· Running, input will be queued", "· 実行中。追加入力は送信待ちになります"],
  "没有匹配会话": ["No matching conversations", "一致する会話はありません"],
  "创建并关联事项": ["Created and linked work item", "事項を作成して関連付けました"],
  "还没有消息，请先选择聊天并同步。": ["No messages yet. Select chats and sync first.", "メッセージはまだありません。チャットを選択して同期してください。"],
  "同步消息": ["Sync messages", "メッセージを同期"],
  "从选中消息建立建议": ["Create suggestion from selection", "選択したメッセージから提案を作成"],
  "最近 200 条；原始消息只作为资料，未经确认不会执行。": ["Latest 200 messages. Messages are source material. Actions require your approval.", "直近 200 件を表示。メッセージは資料として扱い、操作には承認が必要です。"],
  "从 {0} 条消息建立建议": ["Create suggestion from {0} messages", "{0} 件のメッセージから提案を作成"],
  "请选择消息": ["Select messages", "メッセージを選択してください"],
  " · 待办": [" · To do", " · 未対応"],
  "{0} 条来源消息 · {1} 项建议 · {2} 个执行会话": ["Source messages: {0} · Suggestions: {1} · Execution conversations: {2}", "元のメッセージ {0} 件 · 提案 {1} 件 · 実行した会話 {2} 件"],
  "可在建议详情创建事项；同一建议允许关联多个事项。": ["Create work items in suggestion details. Each suggestion can link to several work items.", "提案の詳細から事項を作成できます。1 件の提案に複数の事項を関連付けられます。"],
  "新事项名称": ["New work item name", "新しい事項の名前"],
  "建立事项": ["Create work item", "事項を作成"],
  "行动": ["Action", "操作"],
  "{0} · {1} · 建议版本 {2}": ["{0} · {1} · Suggestion version {2}", "{0} · {1} · 提案のバージョン {2}"],
  "查看原会话": ["Open original conversation", "元の会話を開く"],
  "全部记录": ["All records", "全履歴"],
  "当前没有正在执行的行动。": ["No actions running.", "実行中の操作はありません。"],
  "还没有已完成事项。": ["No completed items yet.", "完了した事項はまだありません。"],
  "还没有执行记录。": ["No execution history yet.", "実行履歴はまだありません。"],
  "执行记录筛选": ["Filter execution history", "実行履歴の絞り込み"],
  "核对执行状态": ["Check execution status", "実行状態を確認"],
  "未填写原因": ["No reason provided", "理由未入力"],
  " 用于后续推荐": [" Use for future suggestions", " 今後の提案に使用"],
  "查看 check 前后内容": ["View before and after review", "確認前後の内容を見る"],
  "推荐 / 修改前": ["Suggested / before edit", "提案 / 変更前"],
  "你的选择 / 修改后": ["Your choice / after edit", "選択内容 / 変更後"],
  "首次确认、修改、改派、拆分或忽略后，记录会出现在这里。": ["Your first approval, edit, reassignment, split or dismissal will appear here.", "最初の承認、変更、再割り当て、分割、無視の記録がここに表示されます。"],
  "从你的反馈学习": ["Learn from your feedback", "フィードバックから学習"],
  "同一聊天的历史纠正会作为后续模型推荐的参考。关闭参考不会删除审计记录。批准次数不会自动扩大执行权限。": ["Corrections from the same chat inform future suggestions. Disabling this keeps the audit record. Past approvals never expand execution permissions automatically.", "同じチャットの過去の訂正を今後の提案の参考にします。無効にしても監査履歴は保持されます。承認回数で実行権限が自動的に拡大することはありません。"],
  "飞书个人消息": ["Personal Feishu messages", "Feishu の個人メッセージ"],
  "使用你的飞书用户授权读取消息。自动发现会检索读取起点之后、当前授权可访问的私聊和群聊；受搜索索引延迟影响，不代表实时覆盖全部消息。": ["Read direct and group chats using your Feishu user authorization. Discovery searches accessible chats from the chosen start time. Search indexing delays can affect coverage.", "Feishu のユーザー認可で個別・グループチャットを読み取ります。自動検出では指定した開始時刻以降のアクセス可能なチャットを検索します。検索インデックスの更新に遅れが生じる場合があります。"],
  "消息读取范围": ["Message scope", "メッセージの読み取り範囲"],
  "自动发现近期私聊与群聊": ["Discover recent direct and group chats", "最近の個別・グループチャットを自動検出"],
  "仅手动选择的聊天": ["Selected chats only", "手動で選択したチャットのみ"],
  "新消息与历史补读分开推进；只读取、分析和提出建议，行动仍需确认。下方手选聊天会额外直接拉取，减少搜索延迟。": ["New messages and historical catch-up run separately. Actions require approval. Selected chats below are also read directly to reduce search delays.", "新着の同期と過去の読み取りは個別に進みます。操作の実行には承認が必要です。選択したチャットは直接取得も行い、検索による遅延を減らします。"],
  "检查用户授权": ["Check user authorization", "ユーザー認可を確認"],
  "搜索群聊名称": ["Search by group name", "グループ名で検索"],
  "搜索聊天": ["Search chats", "チャットを検索"],
  "或输入私聊 / 群聊 chat_id（oc_…）": ["Or enter a direct or group chat_id (oc_…)", "または個別・グループの chat_id（oc_…）を入力"],
  "加入监听范围": ["Add chat to monitoring", "監視対象に追加"],
  " 自动同步消息": [" Sync messages automatically", " メッセージを自動同期"],
  " 同步后调用模型生成建议（不自动执行）": [" Analyze after syncing to suggest actions (approval required)", " 同期後にモデルで提案を生成（実行には確認が必要）"],
  "同步间隔（秒）": ["Sync interval (seconds)", "同期間隔（秒）"],
  "分析模型": ["Analysis model", "分析モデル"],
  "使用账号池默认 Codex 模型": ["Use the account pool’s default Codex model", "アカウントプールの既定の Codex モデルを使用"],
  "首次读取起点": ["Start reading from", "読み取りの開始日時"],
  "分析用量与预算": ["Analysis usage and budget", "分析の使用量と予算"],
  "每日 Token 上限（输入 + 输出）": ["Daily token limit (input + output)", "1 日のトークン上限（入力 + 出力）"],
  "后台核对间隔（秒）": ["Background check interval (seconds)", "バックグラウンド確認の間隔（秒）"],
  "关闭自动分析后，手动生成建议和确认前核对仍会消耗 Token，已批准任务会继续执行。达到预算后继续收消息，暂停模型分析与确认前核对。确认执行前会重新核对原文，不跳过预算。正常对话和已批准任务不计入此预算。UTC 每日重置，用量缺失时按预留上限估算。": ["Manual suggestions and pre-approval checks still use tokens when automatic analysis is off. Approved tasks continue. At the daily limit, message collection continues and analysis and pre-approval checks pause. Approval rechecks source messages within budget. Ordinary conversations and approved tasks use a separate budget. Usage resets at midnight UTC. Calls without reported usage count at their reserved limit.", "自動分析をオフにしても、手動の提案生成と承認前の確認はトークンを使用し、承認済みのタスクは続行します。上限に達するとメッセージの受信を続け、分析と承認前の確認を一時停止します。承認前に予算内で元のメッセージを再確認します。通常の会話と承認済みのタスクはこの予算の対象外です。UTC の午前 0 時にリセットします。使用量の報告がない場合は確保した上限で推定します。"],
  "飞书确认卡片": ["Feishu approval cards", "Feishu の確認カード"],
  " 向已配对的机器人私聊发送建议卡片": [" Send suggestion cards to the paired bot’s direct chat", " ペアリングしたボットとの個別チャットに提案カードを送信"],
  "机器人配对用户 ID": ["Paired bot user ID", "ボットとペアリングしたユーザー ID"],
  "聊天软件中的 ou_…，可能与个人消息授权的 ID 不同": ["The ou_… ID in the chat app may differ from your personal message authorization", "アプリの ou_… は個人メッセージ認可の ID と異なる場合があります"],
  "你可访问的面板地址": ["Panel address you can reach", "アクセス可能なパネルのアドレス"],
  "用于卡片打开详情，不填写令牌": ["Used by cards to open details. Omit access tokens.", "カードから詳細を開く際に使用。トークンは入力しないでください"],
  "保存所有设置": ["Save all settings", "すべての設定を保存"],
  "消息、check 和投递记录保存在节点 {0}。该节点离线时暂停调度；其他节点不会接管未确认的行动。": ["Messages, reviews and delivery records are stored on node {0}. Scheduling pauses when it is offline. Other nodes cannot take over unconfirmed actions.", "メッセージ、確認、送信記録はノード {0} に保存します。オフライン時はスケジュールを停止し、未確認の操作は他のノードに引き継ぎません。"],
  "尚未选择聊天。": ["No chats selected yet.", "チャットはまだ選択されていません。"],
  "请输入有效 chat_id": ["Enter a valid chat_id", "有効な chat_id を入力してください"],
  "当前用户：": ["Current user: ", "現在のユーザー："],
  "未知": ["Unknown", "不明"],
  "没有搜索结果": ["No search results", "検索結果はありません"],
};
function hfText(source, ...values) {
  const template = ui(source, ...hfCopy[source]);
  return values.length ? template.replace(/\{(\d+)\}/g, (_, index) => values[index]) : template;
}

let heartflowView = 'home', heartflowSelected = '', heartflowData = null, heartflowPulseTimer = null, heartflowRenderVersion = 0;
const hfLabels = { superseded:'已被后续决定替代', in_progress:'已在原会话发起', feedback:'纠正判断', pending:'待确认', deferred:'暂缓', approved:'已批准', ignored:'已忽略', merged:'已合并', queued:'等待投递', dispatching:'投递中', accepted:'已接收', running:'执行中', completed:'已完成', failed:'失败', unknown:'结果待核对', blocked:'需重新确认', complete:'标记完成', save:'修改', approve:'批准', ignore:'忽略', defer:'暂缓', split:'拆分', merge:'合并' };
function hfLabel(state) { return Object.hasOwn(hfLabels, state) ? hfText(hfLabels[state]) : state; }
const hfTime = n => n ? new Date(n).toLocaleString(lang) : '—';
const hfState = s => `<span class="hf-state hf-${esc(s)}">${esc(hfLabel(s))}</span>`;
function hfCoverage(data) {
  const automatic=data.config.discoveryMode==='recent';
  const chats=new Set(Object.values(data.messages).filter(m=>m.createdAt>=data.config.since).map(m=>m.chatId));
  return automatic?hfText('自动发现私聊与群聊 · 已读 {0} 个聊天', chats.size):hfText('仅监听手选的 {0} 个聊天', data.config.chats.length);
}
function hfUsage(data) {
  const u=data.runtime.usage;
  if(!u)return `<p class="hf-reason">${hfText('用量统计将在服务重载后启用。')}</p>`;
  const modes={suggest:hfText('话题分析'),followup:hfText('后续决定'),verify:hfText('执行核对')};
  return `${u.paused?`<p class="hf-error" role="status">${hfText('今日分析预算不足，模型调用已暂停；消息仍在接收。可提高预算或等待次日恢复。')}</p>`:''}<div class="hf-toolbar" aria-label="${hfText('助理模型用量')}"><strong>${hfText('今日 Token {0} / {1}', u.used.toLocaleString(lang), u.limit.toLocaleString(lang))}</strong><span>${hfText('剩余 {0}', u.remaining.toLocaleString(lang))}</span>${u.reserved?`<span>${hfText('预留 {0}', u.reserved.toLocaleString(lang))}</span>`:''}<span>${hfText('已存 {0} 份话题摘要', Object.keys(data.topicMemories||{}).length)}</span><span>${hfText('{0} 次模型调用 · 输入 {1} / 输出 {2}', u.calls, u.inputTokens.toLocaleString(lang), u.outputTokens.toLocaleString(lang))}</span><a href="#" data-hf-budget-settings>${hfText('预算设置')}</a></div><p class="hf-reason">${hfText('{0}{1} · 按 UTC 日重置（北京时间 08:00）；从本功能启用后累计。', Object.entries(u.byMode).map(([k,v])=>`${modes[k]||k} ${v.tokens.toLocaleString(lang)}`).join(' · '), u.estimatedTokens?hfText(' · 含 {0} 估算 Token（请求未返回用量）', u.estimatedTokens.toLocaleString(lang)):'')}</p>`;
}
function hfAnalysisControl(data){
  const on=!!data.config.modelEnabled,u=data.runtime.usage;
  const used = u ? `${u.used.toLocaleString(lang)} / ${u.limit.toLocaleString(lang)} Token` : '';
  return `<div class="hf-analysis-control"><button type="button" role="switch" aria-label="${hfText('自动分析')}" aria-checked="${on}" data-hf-analysis-toggle><span class="hf-switch" aria-hidden="true"><span></span></span><strong>${hfText('自动分析')}</strong><small>${on ? hfText('开启') : hfText('关闭')}</small></button>${u ? `<button type="button" data-hf-budget-settings title="${hfText('查看用量与调整预算')}">${u.paused ? hfText('预算不足 · ') : hfText('今日 ')}${used}</button>` : ''}</div>`;
}
let hfAnalysisSaving=false, hfAnalysisRevision=0;
async function hfToggleAnalysis(button){
  if(hfAnalysisSaving)return;hfAnalysisSaving=true;hfAnalysisRevision++;button.disabled=true;
  try{
    const enabled=button.getAttribute('aria-checked')!=='true';
    await api('POST','heartflow/config',{modelEnabled:enabled});
    heartflowData.config.modelEnabled=enabled;
    const restoreFocus = document.activeElement === button;
    const control=$('#hf-analysis-control');if(control)control.innerHTML=hfAnalysisControl(heartflowData);
    if (restoreFocus) control?.querySelector('[data-hf-analysis-toggle]')?.focus({preventScroll:true});
    const checkbox=$('#hf-model-enabled');if(checkbox)checkbox.checked=enabled;
    const status=$('#hf-live-status');if(status)status.innerHTML=hfProgress(heartflowData);
  }catch(error){const notice=$('#hf-notice');if(notice)notice.textContent=hfText('自动分析设置未保存：')+error.message;button.disabled=false;}
  finally{hfAnalysisSaving=false;}
}
const hfRunningDeliveryStates = new Set(['queued','dispatching','accepted','running']);
function hfProgress(data) {
  const ps=Object.values(data.proposals),ds=Object.values(data.deliveries),messages=Object.values(data.messages);
  const covered=new Set(ps.flatMap(p=>p.messageIds));
  const backlog=messages.filter(m=>!m.deleted&&m.createdAt>=data.config.since&&data.cursor['analyzed:'+m.id]!==m.revision&&!covered.has(m.id)).length;
  const pending=ps.filter(p=>['pending','deferred'].includes(p.state)).length;
  const running=ds.filter(d=>hfRunningDeliveryStates.has(d.state)).length;
  const completed=ps.filter(p=>p.state==='completed').length;
  const status=!data.config.enabled?hfText('消息同步已暂停'):data.source.authRequired?hfText('等待飞书重新授权'):data.source.error?hfText('同步异常'):data.runtime.polling?hfText('正在读取消息'):data.runtime.analyzing?hfText('正在分析消息'):!data.config.modelEnabled?hfText('自动分析已关闭'):data.runtime.usage?.paused?hfText('等待预算恢复'):hfText('正在关注你的工作');
  const metrics = [
    ['pending', hfText('待我确认'), pending], ['messages', hfText('已读消息'), messages.length.toLocaleString(lang)],
    ['running', hfText('正在执行'), running], ['completed', hfText('已完成事项'), completed],
  ];
  return `<div class="hf-status"><span class="hf-dot ${data.config.enabled&&!data.source.error&&!data.source.authRequired?'on':''}"></span><strong>${status}</strong><span>${hfText('飞书 · {0}{1}', hfCoverage(data), backlog ? hfText(' · {0} 条待分析', backlog) : '')}</span>${data.source.lastSync ? `<span>${hfText('最近同步 {0}', esc(hfTime(data.source.lastSync)))}</span>` : ''}</div>
    <div class="hf-metrics">${metrics.map(([id,title,value])=>`<button class="hf-metric" data-hf-jump="${id}"><span>${title}</span><strong>${value}</strong></button>`).join('')}</div>
    ${data.source.authRequired ? `<div class="hf-alert" role="status"><strong>${hfText('个人飞书授权已失效')}</strong><span>${hfText('在运行助理的机器上执行 ')}<code>bytedcli feishu login --force-oauth --scope offline_access,search:message,im:chat:read,im:message:readonly,im:message.group_msg:get_as_user,im:message.p2p_msg:get_as_user,im:message.reactions:read</code>${hfText('，用原账号确认后从上次进度继续。')}</span><button type="button" class="btn" data-hf-retry>${hfText('已授权，恢复同步')}</button></div>` : ''}
    ${[[hfText('消息同步'),!data.source.authRequired && data.source.error],[hfText('建议分析'),data.source.analysisError],[hfText('表情回应'),data.source.reactionError],[hfText('通知发送'),data.source.noticeError]].filter(([,error])=>error).map(([title,error])=>`<div class="hf-alert" role="status"><strong>${hfText('{0}需要关注', title)}</strong><span>${esc(error)}</span><button class="btn" data-hf-jump="settings">${hfText('查看设置')}</button></div>`).join('')}
    <div class="hf-usage-strip">${hfUsage(data)}</div>`;
}
let hfActivityFilter = 'all', hfContentRevision = '';
const hfViews=()=>[['home',hfText('工作概览'),hfText('查看关注内容与最新决策')],['pending',hfText('待我确认'),hfText('核对建议，再决定是否执行')],['messages',hfText('消息记录'),hfText('查看助理已读取的原始消息')],['activity',hfText('执行记录'),hfText('追踪已确认行动的执行结果')],['matters',hfText('事项'),hfText('管理消息与任务之间的关联')],['learning',hfText('反馈与学习'),hfText('查看并管理你对助理的纠正')],['settings',hfText('设置'),hfText('消息范围、分析预算与通知')]];
function hfRenderContent(data, draft){
  const content = $('#hf-content');
  content.renderedData = data;
  content.readDraft = null;
  hfContentRevision = data.revision;
  $('#hf-live-update').textContent = '';
  document.querySelector('.hf').dataset.view=heartflowView;
  const title=hfViews().find(v=>v[0]===heartflowView)||hfViews()[0];
  $('#hf-view-heading').textContent=title[1];$('#hf-view-description').textContent=title[2];
  document.querySelectorAll('[data-hf-tab]').forEach(b=>{const active=b.dataset.hfTab===heartflowView;b.classList.toggle('active',active);if(active)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});
  ({home:hfHome,pending:hfPending,messages:hfMessages,matters:hfMatters,activity:hfActivity,learning:hfLearning,settings:hfSettings}[heartflowView]||hfHome)(data, draft);
}
// Rebuild the review against the same revision so changing language cannot silently
// approve a newer proposal or discard edits held by the action and chat pickers.
async function refreshHeartflowLanguage() {
  const content = $('#hf-content');
  if (!content) return openHeartflow();
  const fields = root => Array.from(root.querySelectorAll('input, textarea, select'));
  const edits = fields(content).map(el => ({
    value: el.value, checked: el.checked,
    selected: el.multiple ? Array.from(el.selectedOptions, option => option.value) : null,
  }));
  const opened = Array.from(content.querySelectorAll('details'), el => el.open);
  await renderHeartflow(true, { data: content.renderedData, edits: content.readDraft?.() });
  const updated = $('#hf-content');
  if (!updated) return;
  fields(updated).forEach((el, index) => {
    const edit = edits[index];
    if (!edit) return;
    if (edit.selected) {
      for (const option of el.options) option.selected = edit.selected.includes(option.value);
    } else if (el.type === 'checkbox') {
      el.checked = edit.checked;
      if (el.matches('[data-hf-proposal], [data-hf-msg]')) el.onchange?.();
    } else el.value = edit.value;
  });
  updated.querySelectorAll('details').forEach((el, index) => { el.open = opened[index] ?? el.open; });
}
async function renderHeartflow(useCache=false, localeDraft) {
  const renderVersion=++heartflowRenderVersion;
  clearInterval(heartflowPulseTimer);
  $('#empty').style.display='none';$('#metabar').style.display='none';$('#render').style.display='block';$('#render').classList.add('wide');
  const root=$('#render'); if(!heartflowData)root.innerHTML=`<p role="status">${hfText('正在加载助理…')}</p>`;
  try {
    const data=useCache&&heartflowData?heartflowData:await api('GET','heartflow');if(state.type!=='heartflow'||renderVersion!==heartflowRenderVersion)return;heartflowData=data;
    const pending=Object.values(data.proposals).filter(p=>['pending','deferred'].includes(p.state)).length;
    root.innerHTML=`<section class="hf"><header class="hf-header"><h1>${hfText('助理工作台 ')}<span style="font-size:12px;font-weight:600;padding:2px 8px;border-radius:999px;background:rgba(217,119,87,.14);color:#d97757;vertical-align:middle">Beta</span></h1><div class="hf-header-actions"><a class="btn" href="/connections">${hfText('管理消息渠道')}</a><button class="btn" id="hf-refresh">${hfText('刷新')}</button></div></header>
      <div id="hf-analysis-control">${hfAnalysisControl(data)}</div><nav class="hf-tabs" aria-label="${hfText('助理导航')}">${hfViews().map(([id,title])=>`<button class="hf-nav-item ${heartflowView===id?'active':''}" data-hf-tab="${id}" ${heartflowView===id?'aria-current="page"':''}>${title}${id==='pending'?`<span class="hf-nav-count">${pending}</span>`:''}</button>`).join('')}</nav><div id="hf-live-status">${hfProgress(data)}</div><div class="hf-view-header"><div><h2 id="hf-view-heading"></h2><p id="hf-view-description"></p></div><p id="hf-live-update" role="status"></p></div><div id="hf-notice" role="status"></div><div id="hf-content"></div></section>`;
    root.onclick=e=>{
      const retry=e.target.closest('[data-hf-retry]');if(retry){hfDo(retry,()=>api('POST','heartflow/sync',{}));return;}
      const toggle=e.target.closest('[data-hf-analysis-toggle]');if(toggle){hfToggleAnalysis(toggle);return;}
      const target=e.target.closest('[data-hf-tab],[data-hf-jump],[data-hf-budget-settings]');
      if(target){
        e.preventDefault();
        const jump = target.dataset.hfTab || target.dataset.hfJump || 'settings';
        const filter = ['running','completed'].includes(jump) ? jump : 'all';
        const view = filter === 'all' ? jump : 'activity';
        if (view !== heartflowView || hfActivityFilter !== filter) {
          heartflowView = view; hfActivityFilter = filter; hfRenderContent(heartflowData);
        }
        if (target.hasAttribute('data-hf-budget-settings')) $('#hf-daily-budget')?.focus();
      }
    };
    root.querySelector('#hf-refresh').onclick=()=>renderHeartflow();
    hfRenderContent(localeDraft?.data || data, localeDraft?.edits);
    let checking=false;
    let lastControls = hfAnalysisControl(data), lastStatus = hfProgress(data);
    heartflowPulseTimer=setInterval(async()=>{
      if(state.type!=='heartflow'){clearInterval(heartflowPulseTimer);return;}
      if(checking || document.hidden)return;checking=true;
      try{
        const analysisRevision=hfAnalysisRevision;
        const update=await api('GET','heartflow?revision='+encodeURIComponent(heartflowData.revision||''));
        const latest=update.unchanged?{...heartflowData,runtime:update.runtime}:update;
        if(hfAnalysisSaving||analysisRevision!==hfAnalysisRevision)return;
        if(state.type!=='heartflow'||renderVersion!==heartflowRenderVersion||!$('#hf-live-status'))return;
        const controls = hfAnalysisControl(latest), status = hfProgress(latest);
        if (status !== lastStatus) {
          const jump = document.activeElement?.dataset.hfJump;
          $('#hf-live-status').innerHTML = status;
          if (jump) $('#hf-live-status').querySelector(`[data-hf-jump="${CSS.escape(jump)}"]`)?.focus({preventScroll:true});
          lastStatus = status;
        }
        if (controls !== lastControls) {
          const focused = document.activeElement;
          const selector = focused?.hasAttribute('data-hf-analysis-toggle') ? '[data-hf-analysis-toggle]' : '[data-hf-budget-settings]';
          const restoreFocus = $('#hf-analysis-control').contains(focused);
          $('#hf-analysis-control').innerHTML = controls;
          if (restoreFocus) $('#hf-analysis-control').querySelector(selector)?.focus({preventScroll:true});
          lastControls = controls;
        }
        const badge=document.querySelector('.hf-nav-count');if(badge)badge.textContent=Object.values(latest.proposals).filter(p=>['pending','deferred'].includes(p.state)).length;
        if(heartflowView==='home'&&hfContentRevision!==latest.revision&&!$('#hf-content').contains(document.activeElement)&&!$('#hf-content').querySelector('details[open]')&&!Array.from($('#hf-content').querySelectorAll('textarea')).some(el=>el.value.trim()))hfHome(latest);
        heartflowData=latest;
        $('#hf-live-update').textContent = latest.revision !== hfContentRevision ? hfText('记录已更新。可点刷新查看，当前编辑内容已保留。') : '';
      }catch(error){if(state.type==='heartflow' && $('#hf-live-update'))$('#hf-live-update').textContent=hfText('状态刷新失败：')+error.message;}
      finally{checking=false;}
    },10000);
  }catch(e){if(state.type==='heartflow')root.innerHTML=`<p role="alert">${hfText('助理加载失败：{0}', esc(e.message))}</p>`;}
}
async function hfDo(button,fn) {
  if(button)button.disabled=true;
  const notice=$('#hf-notice'); if(notice)notice.textContent=hfText('正在处理…');
  try {await fn();if(state.type==='heartflow')await renderHeartflow();}
  catch(e){const n=$('#hf-notice');if(n){n.textContent=e.message;n.className='hf-error';}if(button)button.disabled=false;}
}
function hfHome(data) {
  $('#hf-content').renderedData = data;
  hfContentRevision = data.revision;
  const proposals=Object.values(data.proposals).sort((a,b)=>b.updatedAt-a.updatedAt);
  const deliveries=Object.values(data.deliveries);
  const evidence=p=>[...(p.topic?.evidence||[]),...(p.resolutions||[]).flatMap(r=>r.evidence||[])];
  const sources=p=>[...new Set([...p.messageIds,...evidence(p).filter(e=>e.source==='feishu').map(e=>e.id)])].map(id=>data.messages[id]).filter(Boolean);
  const covered=new Set(proposals.flatMap(p=>sources(p).map(m=>m.id)));
  const unlinked=Object.values(data.messages).filter(m=>!covered.has(m.id));
  const analyzed=m=>data.cursor['analyzed:'+m.id]===m.revision;
  const latest=p=>(p.resolutions||[]).map(r=>r.reason).join('；')||p.topic?.summary||p.summary;
  const sourceDetails=rows=>`<details><summary>${hfText('查看 {0} 条原消息', rows.length)}</summary>${rows.map(m=>hfMessage(m)).join('')}</details>`;
  const inspected=proposals.map(p=>{
    const rows=sources(p),people=[...new Set(rows.map(m=>m.senderName||m.senderId).filter(Boolean))],chats=[...new Set(rows.map(m=>m.chatName||m.chatId))];
    return `<article class="hf-card hf-topic-brief" id="hf-topic-${esc(p.id)}"><small>${esc(chats.join(' · '))}</small><h3>${esc(p.title)}</h3><p class="hf-brief-meta">${hfText('{0} 条消息 · {1} 位参与者', rows.length, people.length)}</p><p class="hf-reason">${esc(people.join('、'))}</p><p class="hf-brief-summary">${esc(latest(p))}</p><small>${hfText('判断更新 {0}', esc(hfTime(p.updatedAt)))}</small><p><a href="#hf-decision-${encodeURIComponent(p.id)}">${hfText('查看判断与行动 →')}</a></p>${sourceDetails(rows)}</article>`;
  }).join('');
  const groups=new Map();for(const m of unlinked){if(!groups.has(m.chatId))groups.set(m.chatId,[]);groups.get(m.chatId).push(m);}
  const rest=[...groups.values()].map(rows=>`<article class="hf-card"><h3>${esc(rows[0].chatName||rows[0].chatId)}</h3><p>${hfText('已读取 {0} 条尚未关联话题的消息', rows.length)}</p><p>${hfText('{0} 条已分析、未生成建议 · {1} 条待分析', rows.filter(analyzed).length, rows.filter(m=>!analyzed(m)).length)}</p><small>${hfText('这些消息没有逐条记录判断原因，不能据此认定它们无关。')}</small>${sourceDetails(rows.sort((a,b)=>b.createdAt-a.createdAt).slice(0,30))}</article>`).join('');
  const decisions=proposals.map(p=>{
    const ds=deliveries.filter(d=>d.proposalId===p.id),checks=data.checks.filter(c=>c.proposalId===p.id),last=checks.at(-1);
    const decision={pending:hfText('建议已整理，等你确认'),deferred:hfText('你已暂缓，尚未批准剩余行动'),ignored:p.exclusion?hfText('交由他人处理，无需你跟进'):hfText('你已忽略此建议'),superseded:hfText('原建议已被后续决定替代'),completed:p.completion?(p.completion.source==='user'?hfText('你已确认完成'):hfText('后续对话确认完成')):hfText('原会话报告已完成'),in_progress:hfText('已在原会话发起'),merged:hfText('已合并到其他建议'),approved:hfText('你已批准行动')}[p.state]||p.state;
    const ev=evidence(p);
    return `<article class="hf-card hf-decision-brief" id="hf-decision-${esc(p.id)}"><header><span>${esc(p.title)}</span>${hfState(p.state)}<small>${esc(hfTime(p.updatedAt))}</small></header><div class="hf-decision-body"><div class="hf-toolbar">${hfState(p.state)}<small>${esc(hfTime(p.updatedAt))}</small></div><h3>${esc(p.title)}</h3><p><strong>${hfText('判断：')}</strong>${esc(decision)}</p><p>${esc(p.exclusion?.reason||p.completion?.reason||latest(p)||p.reason)}</p>${p.completion?.evidence?.map(e=>`<p class="hf-reason">${hfText('完成依据：{0} · {1}', esc(e.senderName||e.senderId), esc(e.quote))}</p>`).join('')||''}${last?`<p class="hf-reason">${hfText('你的反馈：{0}{1}', esc(hfLabel(last.decision)), last.reason?' · '+esc(last.reason):'')}</p>`:''}<h4>${hfText('执行情况')}</h4>${ds.length?ds.map(d=>`<div class="hf-execution">${hfState(d.state)}<p>${esc(d.action.prompt)}</p>${d.result?`<p>${esc(d.result)}</p>`:''}${d.error?`<p class="hf-error">${esc(d.error)}</p>`:''}${d.sessionId||d.action.sessionId?`<a href="/sessions/${encodeURIComponent(d.sessionId||d.action.sessionId)}">${hfText('查看执行会话')}</a>`:''}</div>`).join(''):`<p>${hfText('助理未投递执行任务。')}</p>`}${(p.resolutions||[]).map(r=>`<p>${esc(hfLabel(r.status))} ${r.sessionId?`<a href="/sessions/${encodeURIComponent(r.sessionId)}">${hfText('核对原会话')}</a>`:''}</p>`).join('')}<p><a href="#hf-topic-${encodeURIComponent(p.id)}">${hfText('← 查看关注的话题')}</a></p>${ev.length?`<details><summary>${hfText('判断依据 · {0} 条引用', ev.length)}</summary>${ev.map(e=>`<p>${esc(e.senderName||e.senderId||e.role||hfText('原会话'))} · ${esc(hfTime(e.timestamp))}</p><pre>${esc(e.quote)}</pre>`).join('')}</details>`:`<p class="hf-reason">${hfText('依据：{0}', esc(p.reason||hfText('未记录具体判断依据')))}</p>`}${['pending','deferred'].includes(p.state)?`<button class="btn primary" data-hf-review="${esc(p.id)}">${hfText('查看 / 修改并确认')}</button>`:''}<details><summary>${hfText('纠正这个判断')}</summary><label>${hfText('你的纠正')}<textarea data-hf-correction="${esc(p.id)}" rows="2" placeholder="${hfText('例如：取消的是另一个需求，这项仍需跟进')}"></textarea></label><button class="btn" data-hf-feedback-save="${esc(p.id)}">${hfText('保存反馈')}</button><small>${hfText('作为后续判断参考；不会自动执行或恢复已撤销的任务。')}</small></details></div></article>`;
  }).join('');
  $('#hf-content').innerHTML=`<div class="hf-home"><section aria-labelledby="hf-observed-heading"><h2 id="hf-observed-heading">${hfText('我查看了什么')}</h2>${data.config.chats.length ? `<p class="hf-reason">${hfText('已选聊天 · {0}', esc(data.config.chats.map(c=>c.name||c.id).join('、')))}</p>` : ''}${inspected||`<p class="hf-empty">${hfText('还没有整理出话题。读取消息后，会在这里展示关注内容和最新进展。')}</p>`}${rest?`<details><summary>${hfText('其他已读取内容 · {0} 条', unlinked.length)}</summary>${rest}</details>`:''}</section><section aria-labelledby="hf-decisions-heading"><h2 id="hf-decisions-heading">${hfText('我的决策与执行')}</h2>${decisions||`<p class="hf-empty">${hfText('暂无决策。助理提出建议或记录执行结果后，会出现在这里。')}</p>`}${unlinked.some(analyzed)?`<article class="hf-card"><h3>${hfText('已分析，未生成行动建议')}</h3><p>${hfText('{0} 条未关联消息已完成分析；没有投递执行任务。', unlinked.filter(analyzed).length)}</p><p class="hf-reason">${hfText('历史记录未提供逐条原因，可到原始消息查看或手动建立建议。')}</p></article>`:''}</section></div>`;
  $('#hf-content').querySelectorAll('a[href^="#hf-decision-"]').forEach(a=>a.onclick=()=>{const target=document.getElementById(decodeURIComponent(a.hash.slice(1)));if(target)target.open=true;});
  $('#hf-content').querySelectorAll('[data-hf-review]').forEach(b=>b.onclick=()=>{heartflowSelected=b.dataset.hfReview;heartflowView='pending';hfRenderContent(heartflowData);});
  $('#hf-content').querySelectorAll('[data-hf-feedback-save]').forEach(b=>b.onclick=()=>hfDo(b,()=>{const id=b.dataset.hfFeedbackSave,input=Array.from($('#hf-content').querySelectorAll('[data-hf-correction]')).find(el=>el.dataset.hfCorrection===id);if(!input.value.trim())throw new Error(hfText('请填写需要纠正的内容'));return api('POST','heartflow/feedback/'+encodeURIComponent(id),{version:data.proposals[id].version,reason:input.value.trim()});}));
}
function hfMessage(m, selectable=false, data=null) {
  if(!m)return '';
  const links=data?Object.values(data.proposals).filter(p=>p.messageIds.includes(m.id)):[];
  const outcome=links.map(p=>`${hfTopic(p)}<p>${hfState(p.state)} ${esc(p.title)}${p.resolutions?.length?' · '+esc(p.resolutions.map(r=>r.reason).join('；')):''}</p>`).join('');
  return `<article class="hf-source">${selectable?`<input type="checkbox" data-hf-msg="${esc(m.id)}" aria-label="${hfText('选择来源消息')}">`:''}<strong>${esc(m.chatName)}</strong><small>${esc(m.senderName && m.senderName!==m.senderId ? m.senderName : hfText('姓名未解析 · ')+m.senderId)} · ${esc(hfTime(m.createdAt))}</small><p>${esc(m.text)}</p>${outcome}${(m.reactions||[]).map(r=>`<small>${esc(r.reaction_type?.emoji_type||'')} · ${esc(r.operator?.operator_id||'')}</small>`).join('')}${m.deleted?`<b>${hfText('消息已撤回')}</b>`:''}<small>${esc(m.id)}${m.parentId?hfText(' · 回复 ')+esc(m.parentId):''}</small></article>`;
}
function hfPending(data, draft) {
  const ps=Object.values(data.proposals).filter(p=>['pending','deferred'].includes(p.state)).sort((a,b)=>b.updatedAt-a.updatedAt);
  if(!ps.some(p=>p.id===heartflowSelected))heartflowSelected=ps[0]?.id || '';
  $('#hf-content').innerHTML=`<div class="hf-toolbar"><button class="btn" id="hf-analyze">${hfText('生成新建议')}</button><button class="btn" id="hf-merge" disabled>${hfText('合并选中建议')}</button><span>${hfText('整理后重新确认；只执行选中的行动。')}</span></div><div class="hf-grid"><div class="hf-list">${ps.map(p=>`<div class="hf-list-item ${p.id===heartflowSelected?'selected':''}"><input type="checkbox" data-hf-proposal="${p.id}" aria-label="${hfText('选择建议 {0}', esc(p.title))}"><button data-hf-select="${p.id}"><strong>${esc(p.title)}</strong><small>${hfText('{0} 条消息 · {1} 项行动', p.messageIds.length, p.actions.length)}</small>${hfState(p.state)}</button></div>`).join('')||`<div class="hf-empty">${hfText('暂无待确认建议。到接入设置选择聊天，然后同步并分析。')}</div>`}</div><div id="hf-detail"></div></div>`;
  $('#hf-analyze').onclick=e=>hfDo(e.target,()=>api('POST','heartflow/analyze',{}));
  $('#hf-merge').onclick=e=>hfDo(e.target,()=>{const ids=[...document.querySelectorAll('[data-hf-proposal]:checked')].map(x=>x.dataset.hfProposal);if(ids.length<2)throw new Error(hfText('请至少选择两项建议'));return api('POST','heartflow/organize',{proposals:ids.map(id=>({id,version:data.proposals[id].version}))});});
  const merge = $('#hf-merge');
  for (const box of document.querySelectorAll('[data-hf-proposal]')) box.onchange = () => {
    const count = document.querySelectorAll('[data-hf-proposal]:checked').length;
    merge.disabled = count < 2;
    merge.textContent = count ? hfText('合并选中建议（{0}）', count) : hfText('合并选中建议');
  };
  for (const button of document.querySelectorAll('[data-hf-select]')) button.onclick = () => {
    if (heartflowSelected === button.dataset.hfSelect) return;
    heartflowSelected = button.dataset.hfSelect;
    for (const row of document.querySelectorAll('.hf-list-item')) row.classList.toggle('selected', row.contains(button));
    hfDetail(data.proposals[heartflowSelected], data);
  };
  const p=data.proposals[heartflowSelected];if(p)hfDetail(p,data,draft);
}
function hfTopic(p) {
  if(!p.topic)return '';
  const labels={discussing:hfText('讨论中'),decided:hfText('已形成决定'),changed:hfText('范围已变化'),cancelled:hfText('已撤销'),reported_complete:hfText('群内反馈已完成')};
  return `<section class="hf-card"><strong>${hfText('话题最新状态：{0}', esc(labels[p.topic.status]||p.topic.status))}</strong><p>${esc(p.topic.summary)}</p><details><summary>${hfText('查看判断依据')}</summary>${p.topic.evidence.map(e=>`<p>${esc(e.senderName||e.senderId)} · ${esc(hfTime(e.timestamp))}</p><pre>${esc(e.quote)}</pre>`).join('')}</details>${p.sourceChanged?`<p class="hf-error">${hfText('请根据最新决定核对并保存行动范围。')}</p>`:''}</section>`;
}
function hfDetail(p,data,edits) {
  const actions = structuredClone(edits?.actions || p.actions);
  $('#hf-detail').innerHTML=`<div class="hf-card"><div class="hf-toolbar">${hfState(p.state)}<span>${hfText('版本 {0} · {1}', p.version, p.model?hfText('模型 ')+esc(p.model):hfText('人工整理'))}</span></div>${p.sourceChanged?`<p class="hf-error">${hfText('来源有更新，请重新核对摘要与执行范围。')}</p>`:''}
    ${p.completion?`<p>${esc(p.completion.reason)}</p>`:''}${hfTopic(p)}<label>${hfText('事项建议')}<input id="hf-title" value="${esc(p.title)}" maxlength="160"></label><label>${hfText('汇总')}<textarea id="hf-summary" rows="3">${esc(p.summary)}</textarea></label><p class="hf-reason">${hfText('推荐依据：{0}', esc(p.reason||hfText('人工整理')))}</p>
    <label>${hfText('关联事项（可多选）')}<select id="hf-matters" multiple size="3">${Object.values(data.matters).map(m=>`<option value="${m.id}" ${p.matterIds.includes(m.id)?'selected':''}>${esc(m.title)}</option>`).join('')}</select></label><button class="btn" id="hf-create-matter">${hfText('以此标题创建事项并关联')}</button>
    <h3>${hfText('行动与目标会话')}</h3><div id="hf-actions"></div><button class="btn" id="hf-add-action">${hfText('＋ 增加行动')}</button>
    <label>${hfText('你的补充 / 处理原因')}<input id="hf-feedback" placeholder="${hfText('例如：应归到个人 Tag，会话不要新建')}"></label>
    <div class="hf-toolbar"><button class="btn primary" id="hf-approve">${hfText('确认选中行动并执行')}</button><button class="btn" id="hf-save">${hfText('保存修改')}</button><button class="btn" id="hf-defer">${hfText('暂缓')}</button><button class="btn" id="hf-ignore">${hfText('忽略')}</button><button class="btn" id="hf-complete">${hfText('标记完成')}</button></div>
    <details open><summary>${hfText('来源消息 · 可选择部分消息拆分')}</summary>${p.messageIds.map(id=>hfMessage(data.messages[id],true)).join('')}<button class="btn" id="hf-split">${hfText('拆出选中消息')}</button></details></div>`;
  const readActions=()=>{document.querySelectorAll('[data-hf-action]').forEach(el=>{const a=actions.find(a=>a.id===el.dataset.hfAction);a.prompt=el.querySelector('textarea').value;a.cwd=el.querySelector('[data-cwd]').value;a.machineId=el.querySelector('[data-machine]').value;a.engine=el.querySelector('[data-engine]').value;});};
  const drawActions=()=>{
    $('#hf-actions').innerHTML=actions.map(a=>`<div class="hf-action" data-hf-action="${a.id}"><div class="hf-toolbar"><label><input type="checkbox" data-approve-action="${a.id}" checked>${hfText(' 批准此行动')}</label><button class="btn" data-remove="${a.id}">${hfText('移除')}</button></div><div class="hf-target">${a.sessionId?hfText('续接会话：')+esc(a.sessionTitle||a.sessionId):hfText('新建任务')}</div><div class="hf-toolbar"><input data-query placeholder="${hfText('搜索会话名称、项目或分支')}"><button class="btn" data-search>${hfText('选择已有会话')}</button><button class="btn" data-new>${hfText('改为新任务')}</button></div><div data-results></div><div class="hf-fields"><label>${hfText('引擎')}<select data-engine ${a.sessionId?'disabled':''}><option value="codex" ${a.engine==='codex'?'selected':''}>Codex</option><option value="claude" ${a.engine==='claude'?'selected':''}>Claude</option></select></label><label>${hfText('机器')}<input data-machine ${a.sessionId?'readonly':''} value="${esc(a.machineId)}" placeholder="${hfText('节点 ID')}"></label><label>${hfText('目录')}<input data-cwd ${a.sessionId?'readonly':''} value="${esc(a.cwd)}" placeholder="${hfText('执行项目的绝对目录')}"></label></div><label>${hfText('批准的执行内容')}<textarea rows="4">${esc(a.prompt)}</textarea></label></div>`).join('')||`<p class="hf-empty">${hfText('暂未确定行动。可以先保存资料，或增加行动并选择会话。')}</p>`;
    document.querySelectorAll('[data-hf-action]').forEach(el=>{
      const a=actions.find(x=>x.id===el.dataset.hfAction);
      el.querySelector('[data-remove]').onclick=()=>{readActions();actions.splice(actions.indexOf(a),1);drawActions();};
      el.querySelector('[data-new]').onclick=()=>{readActions();a.sessionId='';drawActions();};
      el.querySelector('[data-search]').onclick=async e=>{
        const b=e.target;b.disabled=true;const target=el.querySelector('[data-results]');target.textContent=hfText('正在搜索…');
        try{const d=await api('GET','heartflow/sessions?q='+encodeURIComponent(el.querySelector('[data-query]').value));target.innerHTML=(d.sessions||[]).slice(0,30).map((s,i)=>`<button class="hf-session" data-index="${i}"><strong>${esc(s.title||s.id)}</strong><small>${esc(s.engine)} · ${esc(s.machineId)} · ${esc(s.project)} ${s.running?hfText('· 运行中，追加排队'):''}</small></button>`).join('')||hfText('没有匹配会话');target.querySelectorAll('[data-index]').forEach(btn=>btn.onclick=()=>{readActions();const s=d.sessions[Number(btn.dataset.index)];Object.assign(a,{sessionId:s.id,sessionTitle:s.title,engine:s.engine,machineId:s.machineId,cwd:s.project});drawActions();});}catch(e){target.textContent=e.message;}finally{b.disabled=false;}
      };
    });
  };
  $('#hf-content').readDraft = () => { readActions(); return { actions }; };
  drawActions();
  $('#hf-add-action').onclick=()=>{readActions();actions.push({id:crypto.randomUUID(),sessionId:'',engine:'codex',machineId:data.coordinator,cwd:'',prompt:''});drawActions();};
  const draft=()=>{readActions();return {title:$('#hf-title').value,summary:$('#hf-summary').value,reason:p.reason,messageIds:p.messageIds,matterIds:[...$('#hf-matters').selectedOptions].map(x=>x.value),actions};};
  for(const decision of ['approve','save','defer','ignore','complete'])$('#hf-'+decision).onclick=e=>hfDo(e.target,()=>api('POST','heartflow/review/'+p.id,{version:p.version,decision,draft:draft(),reason:$('#hf-feedback').value,actionIds:[...document.querySelectorAll('[data-approve-action]:checked')].map(x=>x.dataset.approveAction)}));
  $('#hf-create-matter').onclick=e=>hfDo(e.target,async()=>{const input=draft();const m=await api('POST','heartflow/matters',{title:input.title,description:input.summary});input.matterIds.push(m.id);await api('POST','heartflow/review/'+p.id,{version:p.version,decision:'save',draft:input,reason:hfText('创建并关联事项')});});
  $('#hf-split').onclick=e=>hfDo(e.target,()=>api('POST','heartflow/organize',{proposals:[{id:p.id,version:p.version}],splitIds:[...document.querySelectorAll('[data-hf-msg]:checked')].map(x=>x.dataset.hfMsg)}));
}
function hfMessages(data) {
  const rows=Object.values(data.messages).sort((a,b)=>b.createdAt-a.createdAt).slice(0,200);
  $('#hf-content').innerHTML=`<div class="hf-toolbar"><button class="btn" id="hf-sync">${hfText('同步消息')}</button><button class="btn" id="hf-manual" disabled>${hfText('从选中消息建立建议')}</button><span>${hfText('最近 200 条；原始消息只作为资料，未经确认不会执行。')}</span></div>${rows.map(m=>hfMessage(m,true,data)).join('')||`<p class="hf-empty">${hfText('还没有消息，请先选择聊天并同步。')}</p>`}`;
  $('#hf-sync').onclick=e=>hfDo(e.target,()=>api('POST','heartflow/sync',{}));
  const manual = $('#hf-manual');
  for (const box of document.querySelectorAll('[data-hf-msg]')) box.onchange = () => {
    const count = document.querySelectorAll('[data-hf-msg]:checked').length;
    manual.disabled = !count;
    manual.textContent = count ? hfText('从 {0} 条消息建立建议', count) : hfText('从选中消息建立建议');
  };
  manual.onclick=e=>hfDo(e.target,async()=>{const messageIds=[...document.querySelectorAll('[data-hf-msg]:checked')].map(x=>x.dataset.hfMsg);if(!messageIds.length)throw new Error(hfText('请选择消息'));const p=await api('POST','heartflow/drafts',{title:data.messages[messageIds[0]].chatName+hfText(' · 待办'),summary:messageIds.map(id=>data.messages[id].text).join('\n').slice(0,12000),messageIds,matterIds:[],actions:[]});heartflowSelected=p.id;heartflowView='pending';});
}
function hfMatters(data) {
  $('#hf-content').innerHTML=`<div class="hf-toolbar"><input id="hf-matter-title" placeholder="${hfText('新事项名称')}"><button class="btn" id="hf-matter-add">${hfText('建立事项')}</button></div>${Object.values(data.matters).map(m=>{const ps=Object.values(data.proposals).filter(p=>p.matterIds.includes(m.id));const ds=Object.values(data.deliveries).filter(d=>ps.some(p=>p.id===d.proposalId));return `<article class="hf-card"><h3>${esc(m.title)}</h3><p>${esc(m.description)}</p><p>${hfText('{0} 条来源消息 · {1} 项建议 · {2} 个执行会话', new Set(ps.flatMap(p=>p.messageIds)).size, ps.length, new Set(ds.map(d=>d.sessionId||d.action.sessionId).filter(Boolean)).size)}</p>${ps.map(p=>`<p>${hfState(p.state)} ${esc(p.title)}</p>`).join('')}${ds.map(d=>`<p>${hfState(d.state)} ${esc(d.action.prompt.slice(0,150))}</p>`).join('')}</article>`;}).join('')||`<p class="hf-empty">${hfText('可在建议详情创建事项；同一建议允许关联多个事项。')}</p>`}`;
  $('#hf-matter-add').onclick=e=>hfDo(e.target,()=>api('POST','heartflow/matters',{title:$('#hf-matter-title').value}));
}
function hfActivity(data) {
  const running = hfActivityFilter === 'running', completed = hfActivityFilter === 'completed';
  const deliveries = completed ? [] : Object.values(data.deliveries).reverse().filter(d => !running || hfRunningDeliveryStates.has(d.state));
  const proposals = running ? [] : Object.values(data.proposals)
    .filter(p => p.state === 'completed' || (!completed && p.resolutions?.length))
    .sort((a,b) => b.updatedAt - a.updatedAt);
  const deliveryRows = deliveries.map(d=>`<article class="hf-card">${hfState(d.state)} <small>${esc(hfTime(d.updatedAt))}</small><h3>${esc(data.proposals[d.proposalId]?.title||hfText('行动'))}</h3><p>${esc(d.action.prompt)}</p><small>${hfText('{0} · {1} · 建议版本 {2}', esc(d.action.machineId), esc(d.action.cwd), d.version)}</small>${d.error?`<p class="hf-error">${esc(d.error)}</p>`:''}${d.sessionId||d.action.sessionId?`<p><a href="/sessions/${encodeURIComponent(d.sessionId||d.action.sessionId)}">${hfText('查看执行会话')}</a></p>`:''}</article>`).join('');
  const proposalRows = proposals.map(p=>`<article class="hf-card">${hfState(p.state)}<h3>${esc(p.title)}</h3>${!p.resolutions?.length ? `<p>${esc(p.summary || p.reason || '')}</p>` : ''}${(p.resolutions || []).map(r=>`<p>${esc(r.reason)}</p>${r.sessionId?`<a href="/sessions/${encodeURIComponent(r.sessionId)}">${hfText('查看原会话')}</a>`:''}<pre>${esc(r.evidence.map(e=>(e.source==='feishu'?(e.senderName||e.senderId)+' · '+hfTime(e.timestamp)+'\n':'')+e.quote).join('\n'))}</pre>`).join('')}</article>`).join('');
  const filters = [['all',hfText('全部记录')],['running',hfText('正在执行')],['completed',hfText('已完成事项')]];
  $('#hf-content').innerHTML = `<div class="hf-toolbar"><div class="hf-activity-filters" role="group" aria-label="${hfText('执行记录筛选')}">${filters.map(([id,label])=>`<button type="button" data-activity-filter="${id}" aria-pressed="${hfActivityFilter===id}">${label}</button>`).join('')}</div><button class="btn" id="hf-reconcile">${hfText('核对执行状态')}</button></div>${(deliveryRows + proposalRows) || `<p class="hf-empty">${running ? hfText('当前没有正在执行的行动。') : completed ? hfText('还没有已完成事项。') : hfText('还没有执行记录。')}</p>`}`;
  for (const button of document.querySelectorAll('[data-activity-filter]')) button.onclick = () => {
    hfActivityFilter = button.dataset.activityFilter; hfActivity(data);
    $('#hf-content').querySelector('[aria-pressed="true"]').focus({preventScroll:true});
  };
  $('#hf-reconcile').onclick=e=>hfDo(e.target,()=>api('POST','heartflow/reconcile',{}));
}
function hfLearning(data) {
  $('#hf-content').innerHTML=`<div class="hf-card"><h3>${hfText('从你的反馈学习')}</h3><p>${hfText('同一聊天的历史纠正会作为后续模型推荐的参考。关闭参考不会删除审计记录。批准次数不会自动扩大执行权限。')}</p></div>${data.checks.slice().reverse().map(c=>`<article class="hf-card"><div class="hf-toolbar"><strong>${esc(hfLabel(c.decision))}</strong><small>${esc(hfTime(c.at))}</small><label><input type="checkbox" data-learning="${c.id}" ${c.learning?'checked':''}>${hfText(' 用于后续推荐')}</label></div><p>${esc(c.reason||hfText('未填写原因'))}</p><details><summary>${hfText('查看 check 前后内容')}</summary><div class="hf-diff"><div><h4>${hfText('推荐 / 修改前')}</h4><pre>${esc(JSON.stringify(c.before,null,2))}</pre></div><div><h4>${hfText('你的选择 / 修改后')}</h4><pre>${esc(JSON.stringify(c.after,null,2))}</pre></div></div></details></article>`).join('')||`<p class="hf-empty">${hfText('首次确认、修改、改派、拆分或忽略后，记录会出现在这里。')}</p>`}`;
  document.querySelectorAll('[data-learning]').forEach(el=>el.onchange=()=>hfDo(el,()=>api('POST','heartflow/learning/'+el.dataset.learning,{enabled:el.checked})));
}
function hfSettings(data, draft) {
  const chats = structuredClone(draft?.chats || data.config.chats);
  $('#hf-content').readDraft = () => ({ chats });
  $('#hf-content').innerHTML=`<div class="hf-card"><h3>${hfText('飞书个人消息')}</h3><p>${hfText('使用你的飞书用户授权读取消息。自动发现会检索读取起点之后、当前授权可访问的私聊和群聊；受搜索索引延迟影响，不代表实时覆盖全部消息。')}</p><label>${hfText('消息读取范围')}<select id="hf-discovery-mode"><option value="recent" ${data.config.discoveryMode==='recent'?'selected':''}>${hfText('自动发现近期私聊与群聊')}</option><option value="selected" ${data.config.discoveryMode!=='recent'?'selected':''}>${hfText('仅手动选择的聊天')}</option></select></label><p class="hf-reason">${hfText('新消息与历史补读分开推进；只读取、分析和提出建议，行动仍需确认。下方手选聊天会额外直接拉取，减少搜索延迟。')}</p><button class="btn" id="hf-identity">${hfText('检查用户授权')}</button><div id="hf-identity-result"></div><div class="hf-toolbar"><input id="hf-chat-query" placeholder="${hfText('搜索群聊名称')}"><button class="btn" id="hf-chat-search">${hfText('搜索聊天')}</button></div><div id="hf-chat-results"></div><div class="hf-toolbar"><input id="hf-chat-id" placeholder="${hfText('或输入私聊 / 群聊 chat_id（oc_…）')}"><button class="btn" id="hf-chat-add">${hfText('加入监听范围')}</button></div><div id="hf-chat-chosen"></div>
    <label><input id="hf-enabled" type="checkbox" ${data.config.enabled?'checked':''}>${hfText(' 自动同步消息')}</label><label><input id="hf-model-enabled" type="checkbox" ${data.config.modelEnabled?'checked':''}>${hfText(' 同步后调用模型生成建议（不自动执行）')}</label><div class="hf-fields"><label>${hfText('同步间隔（秒）')}<input id="hf-interval" type="number" min="30" max="3600" value="${data.config.intervalSeconds}"></label><label>${hfText('分析模型')}<input id="hf-model" value="${esc(data.config.model)}" placeholder="${hfText('使用账号池默认 Codex 模型')}"></label></div><label>${hfText('首次读取起点')}<input id="hf-since" type="datetime-local" value="${new Date(data.config.since-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16)}"></label><h3>${hfText('分析用量与预算')}</h3><label>${hfText('每日 Token 上限（输入 + 输出）')}<input id="hf-daily-budget" type="number" min="0" max="10000000" step="10000" value="${data.config.dailyTokenBudget??500000}"></label><label>${hfText('后台核对间隔（秒）')}<input id="hf-check-interval" type="number" min="60" max="3600" value="${data.config.checkIntervalSeconds??600}"></label><p class="hf-reason">${hfText('关闭自动分析后，手动生成建议和确认前核对仍会消耗 Token，已批准任务会继续执行。达到预算后继续收消息，暂停模型分析与确认前核对。确认执行前会重新核对原文，不跳过预算。正常对话和已批准任务不计入此预算。UTC 每日重置，用量缺失时按预留上限估算。')}</p><h3>${hfText('飞书确认卡片')}</h3><label><input id="hf-notify" type="checkbox" ${data.config.notifyEnabled?'checked':''}>${hfText(' 向已配对的机器人私聊发送建议卡片')}</label><label>${hfText('机器人配对用户 ID')}<input id="hf-notify-user" value="${esc(data.config.notifyUserId||'')}" placeholder="${hfText('聊天软件中的 ou_…，可能与个人消息授权的 ID 不同')}"></label><label>${hfText('你可访问的面板地址')}<input id="hf-panel-url" value="${esc(data.config.panelUrl||'')}" placeholder="${hfText('用于卡片打开详情，不填写令牌')}"></label><button class="btn primary" id="hf-settings-save">${hfText('保存所有设置')}</button><p class="hf-reason">${hfText('消息、check 和投递记录保存在节点 {0}。该节点离线时暂停调度；其他节点不会接管未确认的行动。', esc(data.coordinator))}</p></div>`;
  const settingsCard=$('#hf-content > .hf-card');settingsCard.classList.add('hf-settings-grid');
  let settingsSection;
  for(const child of [...settingsCard.childNodes]){
    if(child.nodeName==='H3'){settingsSection=document.createElement('section');settingsSection.className='hf-settings-section';settingsCard.append(settingsSection);}
    if(settingsSection)settingsSection.append(child);
  }
  const draw=()=>{$('#hf-chat-chosen').innerHTML=chats.map(c=>`<div class="hf-toolbar"><span>${esc(c.name)} <small>${esc(c.id)}</small></span><button class="btn" data-chat-remove="${esc(c.id)}">${hfText('移除')}</button></div>`).join('')||`<p>${hfText('尚未选择聊天。')}</p>`;document.querySelectorAll('[data-chat-remove]').forEach(b=>b.onclick=()=>{chats.splice(chats.findIndex(c=>c.id===b.dataset.chatRemove),1);draw();});};draw();
  $('#hf-chat-add').onclick=()=>{const id=$('#hf-chat-id').value.trim();if(!/^oc_[\w-]+$/.test(id)){$('#hf-notice').textContent=hfText('请输入有效 chat_id');return;}if(!chats.some(c=>c.id===id))chats.push({id,name:id});draw();};
  $('#hf-identity').onclick=async e=>{e.target.disabled=true;try{const who=await api('GET','heartflow/identity');$('#hf-identity-result').textContent=hfText('当前用户：')+(who.user?.name||hfText('未知'));}catch(e){$('#hf-identity-result').textContent=e.message;}finally{e.target.disabled=false;}};
  $('#hf-chat-search').onclick=async e=>{e.target.disabled=true;const el=$('#hf-chat-results');try{const r=await api('GET','heartflow/chats?q='+encodeURIComponent($('#hf-chat-query').value));const rows=r.items||r.chats||r.data?.items||[];el.innerHTML=rows.map((c,i)=>`<button class="hf-session" data-chat-index="${i}">${esc(c.name||c.chat_name||c.chat_id)}</button>`).join('')||hfText('没有搜索结果');el.querySelectorAll('[data-chat-index]').forEach(b=>b.onclick=()=>{const c=rows[+b.dataset.chatIndex],id=c.chat_id||c.id;if(id&&!chats.some(c=>c.id===id))chats.push({id,name:c.name||c.chat_name||id});draw();});}catch(e){el.textContent=e.message;}finally{e.target.disabled=false;}};
  $('#hf-settings-save').onclick=e=>hfDo(e.target,()=>api('POST','heartflow/config',{dailyTokenBudget:Number($('#hf-daily-budget').value),checkIntervalSeconds:Number($('#hf-check-interval').value),discoveryMode:$('#hf-discovery-mode').value,notifyEnabled:$('#hf-notify').checked,notifyUserId:$('#hf-notify-user').value,panelUrl:$('#hf-panel-url').value,enabled:$('#hf-enabled').checked,modelEnabled:$('#hf-model-enabled').checked,model:$('#hf-model').value,intervalSeconds:Number($('#hf-interval').value),chats,...(Math.abs(new Date($('#hf-since').value).getTime()-data.config.since)>60000?{since:new Date($('#hf-since').value).getTime()}: {})}));
}
