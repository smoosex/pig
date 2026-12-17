# 性能与交互体验规范

修改 renderer 交互、动画、布局、状态订阅、列表渲染或 Glass 样式前阅读。本篇是 Pig 前端体验性能的唯一权威约束，目标是在 Electron/Chromium 中保持接近原生桌面应用的跟手体感。

## 核心原则与帧预算

- **帧预算**：60Hz 每帧 ≤ `16.6ms`，120Hz ProMotion 每帧 ≤ `8.3ms`；用户点击/按键到下一帧可见反馈目标 `< 50ms`，热切换（舞台、侧栏、标签、折叠项、下拉菜单）目标 **1 帧落定**。
- **默认瞬切，动效必须自证价值**：高频结构操作（Workspace／Bot／Kanban 切换、左右边栏开关、折叠面板展开、空间切换、菜单弹出、Glass／Solid 材质切换）默认瞬间完成，不用 120–380ms 的过渡制造“拖泥带水”的粘滞感。
- **先看瓶颈再写代码**：卡顿通常来自四类之一——主线程 JS 阻塞（全树重渲染、全 DOM 遍历）、逐帧 Layout Reflow、透明窗口 GPU 填充率过载、或串行 IPC 瀑布。严禁靠堆叠 `will-change` 或盲目加缓存掩盖架构问题。

## 1. 渲染管线与 CSS 动画红线

- **禁止对布局属性做过渡动画**：严禁对侧栏、工作区主容器、折叠内容区或列表容器动画 `width`、`height`、`top`/`left`、`padding`、`margin`、`flex-basis`。动画 `width`/`height` 会迫使 Chromium 在每一帧对整个工作区（Markdown 换行、Shiki/Diff、xterm、ResizeObserver）执行全量 Layout + Paint + 合成。
- **禁止全屏逐帧 `mask-image` / `clip-path` 动画**：驱动 `@property` 的 `mask-image: radial-gradient(...)` 或大面积 `clip-path` 无法走 GPU 合成器线程，在 Retina 屏上每帧会在主线程重光栅化整屏纹理。
- **禁止强制同步回流（Forced Synchronous Layout）**：严禁在 `useLayoutEffect` 或交互热路径里交替执行“写样式 → 读 `getBoundingClientRect()` / `getComputedStyle()` / `offsetHeight` → 再写样式”。几何读取必须批量前置，且避免在 idle mount 或 `<Activity>` 恢复时触发无意义测量。
- **全局切态必须抑制过渡风暴**：修改根属性（如 `html[data-surface-style]`）会同时翻转全页上百个控件的背景与阴影。必须通过临时根标记（如 `html[data-surface-switching]` 配 `transition: none !important`）完成单次同步样式提交后立即移除，禁止全页面同时并发上百条 `background-color` / `box-shadow` CSS 过渡。
- **仅允许合成器友好的局部微动效**：确需保留的微动效只能动 `transform` 与 `opacity`，必须尊重 `prefers-reduced-motion`；所有持续 Canvas／rAF 动画必须在窗口失焦、隐藏或滚出视口时暂停。

## 2. 浮层、菜单与交互响应

- **规避 Radix `modal={true}` 全 DOM 遍历**：`DropdownMenu` 默认保持 `modal={false}`（并在 `DropdownMenuContent` 阻止 `onFocusOutside` 误关），避免每次点击菜单触发 `aria-hidden`（`hideOthers`）遍历整棵 `document.body` 以及挂载 `react-remove-scroll`。仅在必须拦截底层鼠标命中的场景（如悬浮侧栏上的右键 `ContextMenu`）保留 `modal={true}`。
- **菜单与轻浮层零进出场延迟**：`DropdownMenu`、`ContextMenu`、`Popover`、`Select`、`Tooltip` 不加 `animate-in` / `animate-out` / `zoom-in` / `slide-in` 延迟动画，避免视觉粘滞及 Radix `Presence` 在关闭期间滞留卸载。
- **列表行内菜单与弹窗延迟挂载**：侧栏项目行、会话行、卡片行内的 `DropdownMenuContent`、`ContextMenuContent` 和局部编辑 `Dialog`（如重命名框）必须受控按打开态挂载，禁止给列表里每一行常驻渲染闭合菜单子树或订阅与菜单相关的 store（如 `spaces` / `assignments`）。
- **高频导航走 `pointerdown`**：切标签、切工作区、开关边栏、切换舞台等导航按钮复用 `lib/instant-press.ts`（`instantPress`），省去鼠标抬起前的 `click` 延迟，同时保留键盘与拖拽取消语义。

## 3. React 渲染隔离与 Zustand 订阅纪律

- **禁止顶层巨石订阅**：不要在 `App.tsx` 等根组件里直接订阅高频或仅局部使用的状态。无 UI 的副作用同步（如 `NotificationVisibilitySync`、`ThemeSync`、`StartupBlueprintRecorder`）应拆成独立子组件各自订阅，避免局部状态变化引发整棵应用树重绘。
- **按实体窄化 selector，禁止行组件订阅全量集合**：列表行组件（`ProjectRow`、`WorktreeRow`、`SessionRow`、看板卡片等）必须用 `memo` 包裹，且只能按自身 `cwd`/`id` 读取最小字段（如 `s.expandedWorktrees[cwd]`），禁止订阅整张 `expandedWorktrees` 映射或全量 `openTabs` 数组；selector 返回派生数组/对象时必须使用 `zustand/react/shallow` 的 `useShallow`。
- **高频指针与滚动交互严禁用 React `useState`**：鼠标悬停滑块（`SmoothHoverHighlight`）、拖拽定位、滚动条显隐等高频事件一律走 `ref` + 命令式 DOM / `MotionValue` + 复用 `ResizeObserver`，不能每次 `pointermove` 跨行触发 React 重渲染或重建 Observer。
- **稳定派生集合与深层回调**：不要在高频渲染体里直接 `new Set(...)`、`JSON.stringify(...)` 或把匿名闭包（`renderPane` 等）直接传给 `memo` 子树；使用 `useMemo` / `useCallback` 控制传播边界。
- **禁止通过换 `key` 强行重建整棵列表**：切换空间、筛选或视图时应让 React 原地复用或按项 diff，不用 `key={currentSpaceId}` 卸载整栏重挂。
- **禁止用 Context 计数广播全局事件**：像 `window` blur／resize 这类事件不要写成 Provider 的递增 state（会导致全站上百个关闭态 `Tooltip` 同时重绘），改为仅在组件处于活跃/打开态时向 listener `Set` 注册。

## 4. 切换链路、IPC 并发与感知速度

- **激活与刷新并发，不写串行 IPC 瀑布**：切换项目或工作区时（如 `selectProjectCwd`），激活目标标签（`activateTab`）与后台刷新目录会话列表（`loadWorktreeSessions`）应并发执行，禁止让主视图傻等磁盘扫描返回。
- **消除 `useEffect` 双帧瀑布**：会立刻决定首屏可见内容的联动（如切换空间后切换当前项目 `useSpaceWorkspaceSync`、切换主题后写入根属性 `ThemeSync`）放在 `useLayoutEffect` 或同一次 store action 中完成，避免先画一帧旧内容再闪切到新内容。
- **长驻保活与渲染边界**：
  - 顶层舞台（工作区、Bot、看板）用 React `<Activity>` + `hidden`/`inert` 保活，回切零重挂载。
  - 长对话、外部 Agent 会话与大文件必须走滑窗/分页或虚拟化（`MessageScroller`、Bot 滑窗、外部 Agent 本地快照首屏），绝不一次性把整份历史渲染进 DOM。
  - 非首屏依赖（语法高亮器、代码查看器、设置页）走懒加载或 `requestIdleCallback` 预热；热路径禁止同步磁盘 I/O 或主线程大 JSON 全量序列化。
- **原生材质切换栅栏**：Glass → Solid 只需保留最小两帧绘制栅栏（`waitForSurfacePaint`）确保不透明背景上屏后再关闭 macOS vibrancy，既防闪黑帧又把等待压在 ~16–32ms 内。

## 5. 透明 Glass 窗口与 GPU 合成预算

- **收敛大半径多层阴影**：透明 Vibrancy 窗口中每叠加一层大模糊半径（≥ 30px）`box-shadow` 都在成倍增加 Retina GPU 填充开销。`themes/glass.css` 中按钮、卡片、弹窗、浮层的阴影原则上不超过 **2 层**（1 层适度模糊外投影 + 1 层 1px 内高光），不叠 5–7 层阴影或多重 `radial-gradient`。
- **遵守 Glass 合成边界**：透明窗口内严禁对控件加 `backdrop-filter`（详见 [UI 规范](ui-conventions.md)）；全高浮层使用静态 `[data-overlay-clip]` 即时裁剪底层内容，不对 `clip-path` 做过渡动画。
- **临时 GPU 资源用完即毁**：任何按需挂载的 Canvas／WebGL 叠层必须设合理 DPR 上限，并在结束、取消或窗口隐藏时立刻停止 rAF、释放上下文并移除 DOM，空闲期保持零占用。

## 6. 改动前自查清单

提交任何涉及 UI、状态或交互链路的改动前，逐项核对：

1. **动了布局属性吗？** 是否新增了 `transition-[width]`、`transition-[height]`、`transition-all` 或逐帧 `mask-image` / `clip-path`？
2. **会触发回流风暴吗？** 是否有 `useLayoutEffect` 里读写交错的 DOM 测量，或全局属性切换引发批量 CSS 过渡？
3. **菜单/弹窗有没有拖累大 DOM？** 新增的 `DropdownMenu` 是否保持 `modal={false}` 且无进出场延迟？列表行内的菜单和 `Dialog` 是否只在打开时挂载？
4. **订阅范围够窄吗？** 新增的 Zustand selector 是否在行组件里订阅了全量数组/对象，或在 `App.tsx` 引入了高频重绘？返回新数组/对象是否加了 `useShallow`？
5. **高频事件进了 React state 吗？** `pointermove`、`scroll`、`wheel`、`resize`、`window.blur` 是否直接调用了 `setState`？
6. **切态有没有等串行 IPC 或双帧闪烁？** 点击后主视图能否在当前帧响应，后台扫盘/拉取是否与视图激活并发？
7. **Glass 模式下掉帧吗？** 是否引入了 `backdrop-filter`、≥ 30px 多层叠加阴影或全屏实时模糊？
8. **实机验证**：在 `env -u PIG_DIR bun run dev` 的 Glass 模式下打开 DevTools Performance 面板，录制开关边栏、展开列表、弹菜单、切工作区/Bot/看板，确认无 > 50ms Long Task、无连续多帧紫块（Layout）和全屏绿块（Paint）。
