# Mac 会话重命名后标题栏已变化，侧栏仍显示旧名称

- 2026-12-29 · Mac 1.6.5 本地回归。
- 检索词包括 LibraryRow、session-rename、titleUpdatedAt、置顶和重命名。[侧栏单选](2026-12-29-macos-sidebar-selection.md)已让复用行观察当前选中项，名称和菜单仍依赖创建时传入的行。

## 现象与根因

只读核对运行中置顶会话的持久记录及目录响应，两者均已保存手动标题。旧客户端忽略 PATCH 返回的标题，只等待完整目录刷新。刷新进行中时会跳过第二次请求，早发的响应也可能覆盖修改。侧栏延迟列表保留旧行时，窗口标题已更新，列表和右键菜单仍可使用旧值。

## 处置与边界

[改名对话框](../../../macos/Sources/MyAgents/App.swift)绑定实际操作的会话，使用与服务端一致的长度校验。[工作区](../../../macos/Sources/MyAgents/Workspace.swift)按确认回执更新目标标题及版本，旧目录数据保留较新的标题，其他状态正常刷新。[侧栏行](../../../macos/Sources/MyAgents/WindowChrome.swift)按会话标识读取当前值。未改变接口、写入位置或运行任务，不重发真实改名请求。回退客户端只影响显示。

## 回归与防复发

修前刷新期间改名未更新两处标题。修后[回环用例](../../../macos/Tests/ClientChecks.swift)覆盖保存、过期列表、正在运行及置顶不变，[原生窗口](../../../macos/Tests/WindowChecks.swift)比较保留同一行时标题区域改名前后的像素。未操作用户原会话的右键菜单。命令和结果见[同版回归](2026-12-29-macos-recent-pages.md)。
