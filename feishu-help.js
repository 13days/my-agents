// Runtime command directory shared by the gateway and the offline web guide.
function feishuHelp(engineIds, { detailed = true, copy = zh => zh } = {}) {
  const text = copy;
  const groups = [
    [text('新建与接续', 'Start or resume', '新規作成と再開'), [
      ['/new', text('可附第一条问题，打开新任务。', 'Optionally include the first prompt to open a new task.', '続けて質問を入力すると新しいタスクを開始します。')],
      ['/current', text('查看当前位置绑定的会话。', 'Show the session bound to this chat.', '現在のチャットに紐付けた会話を表示します。')],
      ['/sessions', text('用关键词找会话，点行尾「切换」。展开「会话详情」查看分支、时间和用户消息。', 'Search by keyword and select Switch on the row. Expand session details for the branch, times and prompts.', 'キーワードで検索し、行末の「切り替え」を選択します。詳細を開くとブランチ、時刻、ユーザーメッセージを確認できます。'), true],
      ['/switch', text('按列表序号、ID 前缀或名称切换。', 'Switch by list number, ID prefix or name.', '一覧の番号、ID の先頭、名前で切り替えます。'), true],
      ['/projects', text('从已有项目中选择工作目录。', 'Choose a project directory.', '既存のプロジェクトから作業ディレクトリを選びます。'), true],
      ['/history', text('查看最近的对话。', 'Read recent messages.', '最近の会話を表示します。'), true],
      ['/collab', text('主人私聊打开协作管理；/分享会话 定位当前会话，/加入协作 打开加入页。不要发送邀请码。', 'Owner DM: open shared chats. Use /分享会话 for the current chat or /加入协作 to join. Do not send codes here.', '所有者の個人チャットから共同作業を開きます。/分享会话 で共有、/加入协作 で参加。招待コードは送らないでください。'), true],
      ['/rename', text('后接新名称，为当前会话命名。', 'Append a name to rename the current session.', '新しい名前を続けて入力すると会話名を変更します。'), true],
    ]],
    [text('任务执行中', 'While a task runs', 'タスクの実行中'), [
      ['/queue', text('后接内容，排在当前任务之后。', 'Queue a message after the running task.', '続けて入力した内容を現在のタスクの後に送ります。')],
      ['/steer', text('后接补充要求，引导当前任务。', 'Send guidance to the running task.', '追加入力を現在のタスクに渡します。')],
      ['/stop', text('停止当前任务，接续原终端时断开 IM 同步。', 'Stop the task or detach IM from an attached terminal.', 'タスクを停止します。元の端末に接続中の場合は IM 同期を切断します。')],
      ['/ask', text('将后面的内容作为正文发送，适合以 / 开头的问题。', 'Send the rest as input, including text that starts with /.', '続く内容を本文として送信します。/ で始まる質問にも使えます。')],
    ]],
    [text('引擎、模型与账号', 'Engine, model and account', 'エンジン、モデル、アカウント'), [
      ['/engine · /use', text('查看引擎，或在命令后指定引擎。', 'Show engines or append an engine name to select one.', 'エンジンを確認するか、コマンドの後にエンジンを指定します。')],
      [engineIds.map(id => '/' + id).join(' · '), text('切换引擎，可附第一条问题。', 'Switch engines and optionally include a prompt.', 'エンジンを切り替えます。質問も続けて入力できます。')],
      ['/model', text('选择会话模型，default 恢复默认。', 'Choose a session model. Use default to restore the default.', '会話のモデルを選択します。default で既定に戻します。')],
      ['/model global', text('设置共享默认模型，可填模型 ID、current 或 default。', 'Set the shared default using a model ID, current or default.', '共有の既定モデルを設定します。モデル ID、current、default を指定できます。'), true],
      ['/route', text('选账号，auto 故障转移，rr 轮询，pin 序号或 off 固定或解除，reset 清除冷却，codex direct 或 proxy 切换连接。', 'Choose an account, auto for failover, rr for round robin, pin NUMBER or off to pin or unpin, reset for cooldowns, or codex direct or proxy for the connection.', 'アカウントを選択します。auto はフェイルオーバー、rr はラウンドロビン、pin 番号 / off は固定 / 解除、reset はクールダウン解除、codex direct / proxy は接続方法の切り替えです。'), true],
    ]],
    [text('聊天与运行位置', 'Chat and machines', 'チャットと実行先'), [
      ['/node', text('查看执行机器，或附节点名和项目路径切换。', 'List machines or append a node name and project path to switch.', '実行マシンを確認します。ノード名とプロジェクトのパスで切り替えられます。')],
      ['/reply', text('按聊天保存回复格式，支持 wide、card、markdown。', 'Save wide, card or markdown replies for this chat.', 'チャット単位で返信形式を設定します。wide、card、markdown に対応します。'), true],
      ['/status', text('查看机器人连接与当前绑定。', 'Check the bot and current binding.', 'ボットの接続と会話の紐付けを確認します。')],
      ['/health', text('查看全部机器磁盘、内存与运行状态，加 clean 可安全清理空间。', 'Check disk, memory and runtime health across machines; append clean to reclaim safe space.', '各マシンのディスク、メモリ、実行状態を確認します。clean を指定すると安全に空き容量を増やせます。')],
      ['/leader', text('查看集群，附节点名可迁移主节点。', 'Show cluster status or append a node name to transfer leadership.', 'クラスターを表示します。ノード名を指定するとリーダーを移動できます。'), true],
      ['/help', text('查看当前位置的命令。', 'Show commands for this chat.', '現在のチャットで利用できるコマンドを表示します。')],
    ]],
  ];
  return groups.map(([title, rows]) => ({ title, rows: rows.filter(([, , management]) => detailed || !management) }));
}
if (typeof module !== 'undefined' && module.exports) module.exports = { feishuHelp };
