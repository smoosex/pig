import Foundation

/// Offline demo dataset enabling TestFlight reviewers and prospective users to exercise the full
/// Bot conversation, live task inspection, and mirrored approval flow without a running desktop Mac.
public enum DemoFixtures {
    public static func initialSnapshot() -> RemoteBotSnapshot {
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        let taskCompleted = RemoteBotTask(
            taskId: "demo-task-1",
            title: "Eliminate hover reflow on space switcher",
            summary: "Removed spring layout animation and replaced per-dot tooltips with a shared overlay.",
            projectName: "pig",
            branch: "bot/space-hover-perf-a0df14",
            mode: "write",
            executor: "pi",
            status: "completed",
            latestReceipt: RemoteBotTaskReceipt(
                summary: "Replaced layout-bound hover transitions with transform-only styling and a shared tooltip.",
                changedFiles: [
                    RemoteBotFileChangeSummary(path: "src/renderer/src/components/sidebar/ProjectSpaceSwitcher.tsx", status: "modified", added: 84, removed: 112),
                    RemoteBotFileChangeSummary(path: "src/renderer/src/components/sidebar/space-icons.tsx", status: "modified", added: 18, removed: 26)
                ],
                totalAdded: 102,
                totalRemoved: 138,
                collectedAt: now - 180_000
            ),
            createdAt: now - 420_000,
            updatedAt: now - 180_000
        )

        let taskBlocked = RemoteBotTask(
            taskId: "demo-task-2",
            title: "Run release check & build verification",
            summary: "Waiting for permission to execute `bun run typecheck && bun test` inside the isolated worktree.",
            projectName: "pig",
            branch: "bot/release-check-4b92c1",
            mode: "write",
            executor: "codex",
            status: "blocked_approval",
            createdAt: now - 90_000,
            updatedAt: now - 15_000
        )

        let approval = RemoteBotApproval(
            requestId: "demo-approval-1",
            sessionId: "ext:codex:demo-thread",
            source: "external",
            title: "Run verification suite",
            summary: "bun run typecheck && bun test tests/remote-gateway.test.ts",
            detail: "Worktree: .pig/worktrees/pig/bot-4b92c1",
            taskId: taskBlocked.taskId,
            taskTitle: taskBlocked.title,
            projectName: "pig",
            executor: "codex",
            options: [
                RemoteApprovalOption(id: "allow_once", label: "Allow once", kind: "allow_once"),
                RemoteApprovalOption(id: "allow_session", label: "Allow this session", kind: "allow_always"),
                RemoteApprovalOption(id: "deny", label: "Deny", kind: "reject_once")
            ],
            allowReason: false,
            createdAt: now - 15_000
        )

        let timeline: [RemoteBotTimelineItem] = [
            RemoteBotTimelineItem(
                id: "demo-msg-1",
                kind: "user",
                text: "帮我排查一下左下角项目空间切换器 hover 卡顿的原因并修掉",
                createdAt: now - 450_000
            ),
            RemoteBotTimelineItem(
                id: "demo-msg-2",
                kind: "assistant",
                messageType: "delivery",
                content: """
                已经修好了，核心根因是每次 `pointermove` 都会触发 `getBoundingClientRect()` 配合宽度过渡导致整栏回流。

                **已完成的改动：**
                - 移除了 Dock 弹簧缩放与布局属性过渡，改为零回流高亮
                - 拆分并记忆化每个空间按钮，消除无关订阅重渲染
                - 将多个 Radix Tooltip Portal 收敛为单一共享浮层

                ```bash
                bun run typecheck && bun test tests/sidebar.test.ts
                # 14 pass, 0 fail
                ```
                """,
                taskIds: [taskCompleted.taskId],
                reactions: [RemoteMessageReaction(emoji: "🔥", actor: "user", createdAt: now - 170_000)],
                createdAt: now - 180_000
            ),
            RemoteBotTimelineItem(
                id: "demo-msg-3",
                kind: "user",
                text: "顺便帮我跑一轮发版前的远程网关测试验证",
                createdAt: now - 95_000
            ),
            RemoteBotTimelineItem(
                id: "demo-msg-4",
                kind: "assistant",
                messageType: "text",
                content: "已经在隔离 worktree 中启动验证任务，执行测试命令前需要你确认一次权限（下方卡片可直接批准或拒绝）。",
                taskIds: [taskBlocked.taskId],
                createdAt: now - 14_000
            )
        ]

        return RemoteBotSnapshot(
            eventCursor: 1,
            hostName: "Demo MacBook Pro",
            avatar: "clover",
            timeline: timeline,
            timelineStart: 0,
            timelineTotal: timeline.count,
            tasks: [taskBlocked, taskCompleted],
            taskProgress: [
                taskBlocked.taskId: RemoteTaskLiveProgress(
                    taskId: taskBlocked.taskId,
                    runId: "demo-run-2",
                    stage: "testing",
                    detail: "remote-gateway.test.ts",
                    updatedAt: now - 15_000
                )
            ],
            streaming: false,
            reportingTaskIds: [],
            streamingReply: nil,
            approvals: [approval],
            controls: RemoteBotControls(
                provider: "anthropic",
                providerName: "Anthropic",
                modelId: "claude-sonnet-4-6",
                modelName: "Claude Sonnet 4.6",
                thinkingLevel: "medium",
                thinkingLevels: ["off", "low", "medium", "high"]
            )
        )
    }

    public static func demoModels() -> [RemoteModelOption] {
        [
            RemoteModelOption(
                provider: "anthropic",
                providerName: "Anthropic",
                modelId: "claude-sonnet-4-6",
                name: "Claude Sonnet 4.6",
                reasoning: true,
                thinkingLevels: ["off", "low", "medium", "high"]
            ),
            RemoteModelOption(
                provider: "openai",
                providerName: "OpenAI",
                modelId: "gpt-5.4",
                name: "GPT-5.4",
                reasoning: true,
                thinkingLevels: ["off", "low", "medium", "high", "xhigh"]
            )
        ]
    }
}
