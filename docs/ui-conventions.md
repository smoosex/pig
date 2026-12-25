# UI、主题与交互规范

修改 renderer 组件、主题、对话框或共享控件前阅读。具体功能布局见对应专题；这里仅维护跨组件规则。交互响应、动画禁用边界与渲染性能红线见 [性能规范](performance.md)。

## 组件、布局与错误

- 优先复用 `components/ui` 的 shadcn 封装，图标用 lucide-react，不手画 SVG；匹配任务时阅读项目 shadcn／diffs 等 skill。
- Tailwind 放在组件 className，优先间距刻度、size-*、分数尺寸与语义 token；刻度无法表达或 keyframes／伪元素才用 module.css 或任意值。
- 间距刻度 `--spacing` 是 `0.25rem`，px 数值除以 4 即类名，例如 `px-[18px]` 改为 `px-4.5`；百分比优先 `max-w-1/2` 等分数。仅刻度无法表达、keyframes 或伪元素才用任意值／module.css。
- 普通 UI 字体为 Geist Variable，中文引号使用 LXGW WenKai Lite；代码等宽字体为 Lilex Variable，终端另用 Lilex Nerd Font Mono，详见 [终端](terminal.md)。
- 非 macOS 平台禁用原生 `titleBarOverlay`，由顶层单例 `WindowControls` 在右上角渲染统一语义色的最小化／最大化还原／关闭按钮；各舞台顶栏使用 `TITLEBAR_TRAILING_INSET`（`pr-30`）预留空间，在存在右侧操作按钮时显示分组竖分隔线。
- IPC 错误使用 `lib/ipc-error.ts` 的 failureMessage，不在组件里另写原始错误转换。
- IME 组字时 Enter 不能发送。
- 消息滚动复用现有 MessageScroller 和显式锚定，不建立平行滚动状态机；补丁维护见 [SDK](sdk-maintenance.md)。对话从用户消息开始时，首轮顶部留白与视口淡出区共用 `--chat-edge-fade`；实时、已结束未归档和历史投影共用同一位置，后续轮次不单独加留白。
- 全局滚动条统一为超细 hover 形态（`styles.css` 中的 `--scrollbar-size: 6px`、视觉 4px 圆角胶囊、默认透明，由 `lib/scrollbar-hover.ts` 驱动 `data-scroll-active` 在悬停／滚动时稳定显色，`ScrollArea`、`xterm` 与 `@pierre/diffs` 共用同一套语义色 token）；不要在普通滚动区域隐藏滚动条，仅在横向标签栏、空间圆点、迷你地图、面包屑与单行小输入框等窄控件保留 `hideScroll`。
- 带外层内边距的弹窗与弹层滚动列表复用 `lib/utils.ts` 中的 `dialogScroll`／`dialogCommandScroll`／`popoverScroll`／`popoverTightScroll`，用右负边距 + `scrollbar-gutter: stable` 把 6px 轨道嵌入外层留白槽，使滚动条贴边且列表高亮条右缘与顶栏严格对齐；大文本编辑弹窗中的 `Textarea` 使用 `field-sizing-fixed` 在输入框内部滚动。

## 对话框

- 底部操作统一 DialogFooter／AlertDialogFooter：普通弹窗有顶部细分隔线，二次确认无分隔线；不加独立背景或负边距。
- 取消／关闭用 ghost，普通默认尺寸，按钮间距 8px。主操作靠右，危险操作 destructive；辅助信息或独立删除入口靠左。
- 只滚动正文区域，标题和底栏留在滚动区外（正文复用全局超细 hover 滚动条）。通常由 DialogContent 的 p-4 提供留白，p-0 容器须给底栏补 p-4。
- `disableHoverableContent` 模式下，快速掠过按钮时只显示最后停留处的 Tooltip。由共享 `TooltipTrigger` 在移出时取消同批次尚未渲染的打开请求，不给业务按钮加延时。
- 工作区、Bot 和看板顶栏同位置的按钮用 `StageTooltip`，传入所在舞台的可见状态。隐藏时移除提示浮层，显示时重新判断悬停，不依赖切换过程中一定收到指针移出或移动事件。
- 不卸载但隐藏锚点表面的容器（如审批卡片弹出时 `ComposerSurface` 置 `hidden`，或 `WorkspaceLayout`／`SplitPaneContainer` 隐藏工作区与侧栏）用 `AnchoredOverlayBoundary` 传出可见状态；`Popover`、`DropdownMenu`、`Select` 与 `Tooltip` 在边界隐藏时同步关闭且阻止向隐藏锚点回焦，防止浮层瞬移到窗口左上角 `(0, 0)` 或抢走审批卡片焦点。
- `DialogContent`、`AlertDialogContent` 与 `PopoverContent` 在未显式指定 `autoFocus` 输入控件或自定义 `onOpenAutoFocus` 时，默认统一聚焦无轮廓的弹层容器本身，绝不按 DOM 顺序自动选中首个按钮（避免工具栏图标按钮、取消／危险操作或关闭按钮在打开瞬间出现聚焦环并触发零延迟 Tooltip），同时保留 `Esc` 关闭、`Tab` 导航和关闭后焦点恢复；`Dialog`、`AlertDialog`、`Popover`、`DropdownMenu`、`ContextMenu` 与 `Select` 的 `Content` 原语在 `onCloseAutoFocus` 期间统一调用 `suppressTooltipOnRestoredFocus` 屏蔽回焦触发的零延迟 Tooltip，不靠各业务组件分散禁止焦点恢复。二次确认用 `DialogContent confirmation` 或 `AlertDialogContent`（隐藏底栏分隔线）。需要打开即输入的表单框显式声明 `autoFocus`。

## 输入框

- `components/ui/input-surface.ts` 是统一表面，基准为添加供应商搜索框：glass 使用 glass-prompt-foreground/6 填充、glass-border；solid 使用 input/30 填充和边框。
- Input、Textarea、InputGroup 共用，业务仅改尺寸／布局；亮暗模式不再追加另一套默认背景。组内控件透明，由外框绘制一次背景和禁用透明度。
- 搜索框统一复用 `components/ui/search-input.tsx` 的 `SearchInput`（独立框）或 `SearchClearButton`（`InputGroup`／自定义搜索栏，`CommandInput` 已内置）：有内容且非禁用时，悬停搜索框容器后在右侧展示圆形实心镂空 X 清除按钮，点击清空且不夺走输入焦点。
- 正常聚焦不添加主题色边框或光晕，错误态保留。占位文字由 inputPlaceholder 统一：glass 中性前景色 75%，solid 使用 foreground，亮暗色板均检查至少 4.5:1。
- 聊天输入的 solid 使用独立 composer-input-background，默认匹配公共填充，不改变阅读卡片 composer-background。浏览器评论通过计算后的 input／inputBorder／inputPlaceholder 传入 guest，不能传未解析的 var() 或继承网页样式。

## 主题契约

- 中性 Glass 材质 token 集中定义在 `themes/glass.css`（`html` 浅色、`html.dark` 暗色），所有内置与自定义主题共享，不在各色板中重复声明 `--glass-*`；主色光晕通过 `var(--primary)` 动态跟随当前色板。
- 内置色板共 8 套（`pig`、`everforest`、`catppuccin`、`tokyo-night`、`gruvbox`、`nord`、`rose-pine`、`one`），放在 `themes/theme-<name>.css`：light 用 `html[data-palette='<name>']`，dark 用 `html.dark[data-palette='<name>']`，每个 selector 定义相同的完整 78 项颜色 token + 2 项派生 `color-mix` 契约。
- 自定义主题使用 Pig JSON 规范（`schemaVersion: 1`，定义在 `src/shared/themes.ts`，持久化于 `$PIG_DIR/themes.json`），支持仅浅色、仅暗色或双模式；导入时严格校验 `#rrggbb` 与白名单 token 并编译为 `<style id="pig-custom-themes">` 注入（同步镜像至 `localStorage` 避免冷启动闪烁），禁止任意 CSS 注入或覆盖 `--glass-*`。
- `styles.css` 只注册 Tailwind token，不把某套基础色板硬映射成角色；字面颜色只放色板 selector（或主题预览色卡的数据映射），不进业务组件或通用 .dark 覆盖。
- 使用 shadcn 的 background／foreground、card、popover、primary、secondary、muted、accent、destructive 及对应前景色，另有 border／input／ring／sidebar-*。基础色名不是组件 API。
- chat-background、composer-background、composer-input-background、user-message-background／user-message-foreground 独立可配，不把消息绑定到主按钮颜色；input 用于控件边框／半透明填充，不能直接充当聊天编辑器的背景角色。
- 页面、侧栏、卡片、聊天没有固定明度顺序，各色板自行建立可读层次。菜单 hover／键盘选择用 accent，不用与 popover 同底的 muted。
- link、selection-background／selection-foreground、success、warning、info、destructive-background、各状态背景对和 chart-1…7 与 primary 独立。
- 代码容器使用 code-background／code-foreground／code-border，高亮交给 Shiki；dot-base 只控制装饰性活动点。
- 普通文字与按钮标签对实际背景至少 4.5:1，大字和必要非文字指示至少 3:1；装饰色可例外，但一旦用于文字仍需检查。
- 验证亮暗模式与内置色板下的正文、说明、按钮、输入、弹层和选中态，不只看色卡。

## Glass 合成边界

- glass 磨砂来自网页下面的原生材质（macOS vibrancy、Windows tabbed / Mica Alt）。不要用 backdrop-filter 模糊透明窗口中的浮层／卡片／按钮，使用填充透明度、边缘高光和阴影表达层次；solid 可用 solid: 前缀保留模糊。
- Chromium 的透明窗口 backdrop-filter 会把模糊结果叠在未模糊原内容上，甚至读回上一帧导致半截变色，参见 [Electron 问题](https://github.com/electron/electron/issues/19765) 与 [Chromium 问题](https://issues.chromium.org/issues/380416865)。
- glass 对话框用 styles.css 的 :has() 给应用根 `[data-modal-blur-root]` 加 filter:blur(8px)，弹窗 portal 到 body 保持清晰；不要复用嵌套的 data-app-surface，否则重复模糊。
- 全高侧边覆层（工作区左右 hover 侧栏 `data-sidebar-overlay` 与 Bot 任务抽屉 `BotTaskDrawer`）使用专用 `--glass-overlay-*` 半透明材质，并通过 `[data-overlay-clip]` 与侧栏边缘同步裁剪底层内容区，让原生 vibrancy 直接透出且不透字、不模糊未遮挡阅读区。
- 原生网页不能靠 DOM z-index、overflow 或 filter 遮挡／裁剪，必须走 [浏览器](browser.md) 的视图隐藏、截帧交接和原生裁剪。
