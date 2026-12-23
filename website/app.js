/**
 * Pig Interactive Desktop Homepage
 * Renders a faithful, live-clickable Pig workspace right in the browser with:
 * - Liquid Glass / Solid material toggle, Light / Dark mode, and all 8 Pig palettes
 * - Interactive canvas Widget (Iron-Flower fireworks), Split Browser + Terminal + Sandbox approval
 * - Dedicated Bot stage with live replies, Kanban board with movable cards, Settings + 3-axis Mood sliders
 * - Live GitHub Releases macOS DMG & Windows NSIS download links + one-click xattr copy
 */
(function () {
  'use strict';

  const REPO = 'smoosex/pig';
  const RELEASES_LATEST_URL = `https://github.com/${REPO}/releases/latest`;
  const RELEASES_API_URL = `https://api.github.com/${REPO}/releases/latest`;

  function detectBrowserLang() {
    const primary = (Array.isArray(navigator.languages) && navigator.languages.length ? navigator.languages[0] : navigator.language) || '';
    return /^zh(?:[-_]|$)/i.test(String(primary).trim()) ? 'zh' : 'en';
  }

  function detectMacArchFromWebGL() {
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
      if (!gl || typeof gl.getParameter !== 'function') return null;
      const ext = typeof gl.getExtension === 'function' ? gl.getExtension('WEBGL_debug_renderer_info') : null;
      const renderer = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) || '');
      if (/apple\s*(gpu|m\d)/i.test(renderer)) return 'arm64';
      if (/intel|amd|radeon|nvidia/i.test(renderer)) return 'x64';
    } catch {}
    return null;
  }

  function detectClientEnvSync() {
    const uadPlatform = (navigator.userAgentData && navigator.userAgentData.platform) || '';
    const platform = uadPlatform || navigator.platform || '';
    const ua = navigator.userAgent || '';
    const combined = `${platform} ${ua}`;
    const os = /win/i.test(combined) ? 'win' : (/mac/i.test(combined) && !/iphone|ipad|ipod/i.test(ua)) ? 'mac' : 'other';
    let arch = null;
    if (/\b(arm64|aarch64|woa|arm)\b/i.test(combined)) arch = 'arm64';
    else if (os === 'win' && /\b(win64|x64|x86_64|amd64|wow64)\b/i.test(combined)) arch = 'x64';
    else if (os === 'mac') arch = detectMacArchFromWebGL() || 'arm64';
    if (!arch) arch = os === 'win' ? 'x64' : 'arm64';
    return { os, arch };
  }

  const PALETTES = [
    { id: 'pig', name: 'Pig', bgLight: '#e5eaf0', bgDark: '#282f32', accentLight: '#386750', accentDark: '#83c092' },
    { id: 'everforest', name: 'Everforest', bgLight: '#efebd4', bgDark: '#343f44', accentLight: '#435416', accentDark: '#a7c080' },
    { id: 'catppuccin', name: 'Catppuccin', bgLight: '#e6e9ef', bgDark: '#181825', accentLight: '#7231c9', accentDark: '#cba6f7' },
    { id: 'tokyo-night', name: 'Tokyo Night', bgLight: '#d5d6db', bgDark: '#16161e', accentLight: '#2952a3', accentDark: '#7aa2f7' },
    { id: 'gruvbox', name: 'Gruvbox', bgLight: '#ebdbb2', bgDark: '#1d2021', accentLight: '#af3a03', accentDark: '#fabd2f' },
    { id: 'nord', name: 'Nord', bgLight: '#e5e9f0', bgDark: '#242933', accentLight: '#3b638f', accentDark: '#88c0d0' },
    { id: 'rose-pine', name: 'Rosé Pine', bgLight: '#f2e9e1', bgDark: '#191724', accentLight: '#9c445e', accentDark: '#ebbcba' },
    { id: 'one', name: 'One', bgLight: '#eaeaeb', bgDark: '#21252b', accentLight: '#2c5fd4', accentDark: '#61afef' }
  ];

  const ICONS = {
    spark: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/></svg>',
    split: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M12 3v18"/><path d="M12 12h9"/></svg>',
    file: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>',
    files: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 7h-3a2 2 0 0 1-2-2V2"/><path d="M9 18a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h7l4 4v10a2 2 0 0 1-2 2Z"/><path d="M3 7.6v12.8A1.6 1.6 0 0 0 4.6 22h9.8"/></svg>',
    fileDiff: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M9 10h6"/><path d="M12 13V7"/><path d="M9 17h6"/></svg>',
    marks: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M13 8H7"/><path d="M17 12H7"/></svg>',
    folder: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>',
    download: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>',
    globe: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg>',
    terminal: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/></svg>',
    shield: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/></svg>',
    settings: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>',
    droplet: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"/></svg>',
    send: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg>',
    copy: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>',
    palette: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/></svg>',
    brain: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/></svg>',
    keyboard: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M8 12h.01M12 12h.01M16 12h.01M7 16h10"/></svg>',
    kanban: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M8 7v7"/><path d="M12 7v4"/><path d="M16 7v9"/></svg>',
    back: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>',
    sun: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>',
    moon: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>',
    botClover: '<svg class="bot-clover-svg lg" viewBox="0 0 100 100" aria-hidden="true"><path fill="url(#pig-bot-grad)" d="M26.53 22.38A25 25 0 0 1 73.47 22.38A7 7 0 0 0 77.62 26.53A25 25 0 0 1 77.62 73.47A7 7 0 0 0 73.47 77.62A25 25 0 0 1 26.53 77.62A7 7 0 0 0 22.38 73.47A25 25 0 0 1 22.38 26.53A7 7 0 0 0 26.53 22.38Z"/><ellipse cx="38" cy="30" rx="14" ry="8" fill="#ffffff" opacity="0.34" transform="rotate(-18 38 30)"/><g class="bot-clover-eyes"><rect x="35" y="42" width="9" height="14" rx="4.5" fill="#102536"/><rect x="56" y="42" width="9" height="14" rx="4.5" fill="#102536"/><circle cx="38" cy="46" r="2.1" fill="#ffffff" opacity="0.92"/><circle cx="59" cy="46" r="2.1" fill="#ffffff" opacity="0.92"/></g></svg>'
  };

  const COPY = {
    zh: {
      download: '下载',
      downloadMac: '下载桌面版',
      downloadSub: '支持 macOS · Windows（Linux 未测）',
      github: 'GitHub 源码',
      spaceDefault: '默认空间',
      spaceLab: '灵感实验室',
      tabs: {
        welcome: '欢迎',
        split: '分屏 · 浏览器与终端',
        readme: 'README.md',
        download: '下载'
      },
      rightTabs: { files: '文件', changes: '变更', marks: '标注' },
      heroDesc: '基于 Pi SDK 开发的个人 Agent 桌面工作台。支持可回溯会话树、个人 Bot 模式、人格心情、双层记忆、多 Git Worktree、Interactive UI、沙箱审批、跨项目看板，以及 Agent 可直接交互的内置终端与浏览器。',
      trySplit: '体验分屏 & 沙箱',
      tryBot: '打开 Bot (⌘⇧B)',
      tryGlass: '切换玻璃 / 实色',
      widgetUserPrompt: 'show your interactive UI',
      widgetProcess: '搜索了 1 次，使用了 1 个工具 · Interactive Widget',
      widgetTitle: '江湖小摊 · 内嵌 Interactive UI 演示',
      widgetSub: '直接点下面按钮试试，这就是 Pig 会话里可真实交互的动态卡片。',
      widgetStageTitle: '神仙渡 · 开坛宴',
      widgetCandy: '松子糖',
      widgetLaunch: '看打铁花',
      widgetGrab: '拿颗松子糖',
      widgetReset: '重来',
      widgetIdle: '夜色正好，点「看打铁花」就能在对话里点亮夜空。',
      widgetFired: '铁花漫天！Agent 可以随时把图谱、表单、仪表盘或小工具直接嵌进对话里。',
      widgetOutro: '欢迎直接把整个网页当成 Pig 桌面端来点：切换左侧项目与空间、点左上角蓝色球进 Bot、点看板切四列任务流、点左下角水滴实时切换 Liquid Glass 与 Solid，或在设置里试玩 8 套配色与三轴心情。',
      composerPlaceholder: '⌘L 试着问点什么，或点击下方快捷问题体验对话…',
      quickChips: ['如何安装 macOS / Windows？', '分屏和沙箱怎么用？', '切换 8 套内置主题'],
      features: [
        { id: 'split', icon: 'split', title: '分屏终端 & 浏览器', desc: '用 @ 引用已打开的浏览器和 PTY 终端，让 Agent 边聊边操作页面和跑命令。' },
        { id: 'bot', icon: 'spark', title: '常驻个人 Bot', desc: '独立跨项目时间线，@项目 即可在隔离 Worktree 委派异步后台任务。' },
        { id: 'kanban', icon: 'kanban', title: '跨项目任务看板', desc: '四列状态流转、图片附件，并与工作区会话和 Bot 后台任务双向关联。' },
        { id: 'persona', icon: 'brain', title: '人格、心情与双层记忆', desc: 'SOUL / USER 人格、三轴心情动态、观测记忆自动提炼与长期记忆 Dream。' }
      ],
      splitChatTitle: '会话 · @browser @terminal',
      splitBrowserTitle: '内置浏览器',
      splitTermTitle: 'PTY 终端 · zsh',
      splitPrompt: '在这浏览器和终端中 show 一下你操纵它们的能力',
      approvalTitle: '允许向终端发送输入？',
      approvalDesc: '内置终端运行在全会话沙箱之外，发送的命令可能修改系统。选择「允许此终端」后，仅当前会话内放行该终端。',
      approvalOpt1: '本次允许',
      approvalOpt2: '允许此终端（本会话）',
      approvalOpt3: '拒绝',
      approvalOk: '已放行并在右侧终端与浏览器执行完毕',
      approvalDenied: '已安全拒绝，未向终端发送任何字符',
      approvalReplay: '重新演示审批',
      approvalHint: '按键盘 1 / 2 / 3 也可直接响应',
      botTitle: 'Bot · 跨项目随身助手',
      botBack: '返回工作区',
      botIntro1: '你好！这里是 Pig 的独立 <strong>Bot 模式</strong>（快捷键 <code class="kbd">⌘⇧B</code>）。在任何项目或标签页里都可以随时呼出我，用 <span class="mention-chip">@pig</span> 跨项目派活，写代码任务默认会在隔离的 <code>bot/*</code> Git Worktree 里跑。',
      botIntro2: '你可以直接在下面输入问题，或者点快捷卡片问我关于下载、沙箱、分屏或架构的细节。',
      botPlaceholder: '向 Bot 提问，例如：如何安装、支持 Windows 吗、如何切换主题…',
      botQuick: ['下载最新 macOS / Windows 安装包', '为什么需要 xattr -cr？', '和 Pi CLI 共用配置吗？', '带我去试 8 套主题'],
      kanbanCols: [
        { id: 'backlog', label: '待规划' },
        { id: 'todo', label: '待处理' },
        { id: 'doing', label: '进行中' },
        { id: 'done', label: '已完成' }
      ],
      kanbanAll: '全部事项',
      kanbanMoveNext: '推进 →',
      settingsNav: [
        { id: 'appearance', icon: 'palette', title: '外观与材质', sub: 'Liquid Glass / 8 套配色' },
        { id: 'persona', icon: 'brain', title: '人格与记忆', sub: 'SOUL / 心情 / 双层记忆' },
        { id: 'permissions', icon: 'shield', title: '权限与沙箱', sub: 'Seatbelt / 审批门控' },
        { id: 'shortcuts', icon: 'keyboard', title: '快捷键', sub: '工作台默认按键' }
      ],
      backToWorkspace: '返回工作区',
      surfaceTitle: '窗口材质与明暗',
      surfaceDesc: '支持 macOS 原生 Liquid Glass 液态玻璃、Windows 11 Mica Alt 与 Solid 清爽实色，点击立即实时预览整个窗口的变化。',
      paletteTitle: '8 套内置配色方案',
      paletteDesc: 'Pig 浅色与深色模式可分别挑选配色，也支持导入自定义 JSON 主题。',
      moodTitle: '三轴心情动态（可拖动试玩）',
      moodDesc: '心情与精力只影响助手的表达风格，绝不限制工作能力或任务执行。',
      valence: '愉悦度',
      arousal: '激活度',
      energy: '精力',
      permTitle: '三种权限模式（可按会话独立切换）',
      permModes: [
        { id: 'default', name: 'default（默认模式）', desc: 'macOS / Linux 在 Seatbelt / Bubblewrap 沙箱内放行非敏感读取与当前工作区写入；Windows 采用路径与按命令审批门控（无系统级进程/网络沙箱）。' },
        { id: 'read-only', name: 'read-only（只读审查）', desc: '禁止所有文件写入、凭据读取与非只读 MCP 工具；macOS / Linux 同步禁网，Windows 放行非敏感文件读取并禁止写入与运行 Shell 命令。' },
        { id: 'full-access', name: 'full-access（完全访问）', desc: '关闭常规沙箱与审批门控；仍保留破坏性清理（如含未合并改动的 Worktree 删除）前的安全确认。' }
      ],
      dlTitle: '下载 Pig 桌面版',
      dlWarn: '平台支持说明：Pig 主力开发与日常使用环境为 macOS，现已支持并提供 Windows（x64 / ARM64，采用审批门控模式，无系统级进程/网络沙箱）安装包；Linux 版本尚未测试，欢迎反馈或提交 PR。',
      dlMacSection: 'macOS（macOS 13+）',
      dlWinSection: 'Windows（Windows 10 / 11）',
      dlRecommended: '推荐',
      dlArmTitle: 'Apple Silicon',
      dlArmDesc: '适用于 M1 / M2 / M3 / M4 系列 Mac',
      dlX64Title: 'Intel Mac',
      dlX64Desc: '适用于 x86_64 架构 Mac',
      dlWinX64Title: 'Windows x64',
      dlWinX64Desc: '适用于常规 64 位 Windows PC（向导安装）',
      dlWinArmTitle: 'Windows ARM64',
      dlWinArmDesc: '适用于骁龙 X / ARM64 设备及 Apple Silicon 虚拟机',
      dlBtn: '下载 DMG',
      dlWinBtn: '下载 EXE',
      dlChecksums: '查看 SHA256SUMS.txt',
      dlAllReleases: '查看全部 GitHub Releases',
      dlFirstLaunchTitle: 'macOS 首次打开未公证包说明',
      dlFirstLaunchDesc: '当前自动构建的 DMG 采用 ad-hoc 签名，尚未经过 Apple 公证。将 Pig.app 拖入「应用程序」后，如遇 macOS 提示“已损坏”或“无法验证开发者”，在终端执行一次以下命令即可正常打开：',
      dlWinFirstLaunchTitle: 'Windows 首次安装与环境说明',
      dlWinFirstLaunchDesc: '当前 Windows 安装包尚未购买代码签名证书，如遇 SmartScreen 提示“Windows 已保护你的电脑”，点击「更多信息 → 仍要运行」即可。无需预先安装 Git 或 Git Bash，默认自动使用内置 PowerShell；需要 Diff / Worktree 时再安装 Git for Windows。',
      dlDevTitle: '从源码本地运行',
      copied: '已复制到剪贴板',
      toastGlass: '已切换为 Liquid Glass 液态玻璃材质',
      toastSolid: '已切换为 Solid 实色材质',
      toastReset: '已重置交互演示状态'
    },
    en: {
      download: 'Download',
      downloadMac: 'Download Pig',
      downloadSub: 'macOS & Windows · Linux untested',
      github: 'GitHub',
      spaceDefault: 'Default',
      spaceLab: 'Workbench Lab',
      tabs: {
        welcome: 'Welcome',
        split: 'Split · Browser & Term',
        readme: 'README.md',
        download: 'Download'
      },
      rightTabs: { files: 'Files', changes: 'Changes', marks: 'Marks' },
      heroDesc: 'A personal agent desktop workspace built on the Pi SDK. Combines traversable session trees, a dedicated Bot mode, persona & mood, two-layer memory, multi-worktree isolation, inline Interactive UI, OS sandboxing, Kanban, and agent-interactive Terminal & Browser.',
      trySplit: 'Try Split & Sandbox',
      tryBot: 'Open Bot (⌘⇧B)',
      tryGlass: 'Glass / Solid',
      widgetUserPrompt: 'show your interactive UI',
      widgetProcess: '1 search, 1 tool call · Interactive Widget',
      widgetTitle: 'Night Market · Live Interactive UI Widget',
      widgetSub: 'Click the buttons below—Pig lets agents embed live, interactive HTML/Canvas widgets right inside chat turns.',
      widgetStageTitle: 'Lantern Pier · Iron Flowers',
      widgetCandy: 'Candies',
      widgetLaunch: 'Launch Sparks',
      widgetGrab: 'Grab Candy',
      widgetReset: 'Reset',
      widgetIdle: 'Clear night sky—click “Launch Sparks” to light up the inline canvas right inside the conversation.',
      widgetFired: 'Sparks flying! Agents can render interactive diagrams, forms, mini-dashboards, or previews inline.',
      widgetOutro: 'Explore this page just like the real Pig app: switch sidebar spaces & worktrees, click the blue Bot orb (⌘⇧B), open the 4-column Kanban board (⌘⇧K), click the bottom-left droplet to swap Liquid Glass vs Solid, or try all 8 color palettes & 3-axis mood sliders in Settings.',
      composerPlaceholder: '⌘L Ask anything here, or click a quick prompt below…',
      quickChips: ['How to install on macOS / Win?', 'Try Split & Sandbox', 'Try all 8 themes'],
      features: [
        { id: 'split', icon: 'split', title: 'Split Browser & Terminal', desc: 'Reference open Browser & PTY Terminal tabs with @ so agents can inspect pages and run commands.' },
        { id: 'bot', icon: 'spark', title: 'Persistent Personal Bot', desc: 'Single cross-project timeline: @project to dispatch async tasks in isolated Git worktrees.' },
        { id: 'kanban', icon: 'kanban', title: 'Cross-Project Kanban', desc: 'Track tasks across repos with columns, attachments, and links back to sessions & Bot jobs.' },
        { id: 'persona', icon: 'brain', title: 'Persona, Mood & Memory', desc: 'SOUL/USER profiles, 3-axis mood dynamics, Observational Memory, and Long-Term Dream.' }
      ],
      splitChatTitle: 'Chat · @browser @terminal',
      splitBrowserTitle: 'Embedded Browser',
      splitTermTitle: 'PTY Terminal · zsh',
      splitPrompt: 'Show how you drive both the embedded browser and terminal panes.',
      approvalTitle: 'Allow sending input to Terminal?',
      approvalDesc: 'Interactive PTY terminals run outside the full-session sandbox. Approving “This session” only allows input to this terminal until the session closes.',
      approvalOpt1: 'Allow once',
      approvalOpt2: 'Allow this terminal (this session)',
      approvalOpt3: 'Deny',
      approvalOk: 'Approved and executed cleanly in the Terminal & Browser panes',
      approvalDenied: 'Safely denied — zero bytes sent to the terminal',
      approvalReplay: 'Replay approval',
      approvalHint: 'Press 1 / 2 / 3 on your keyboard to respond',
      botTitle: 'Bot · Cross-Project Assistant',
      botBack: 'Back to Workspace',
      botIntro1: 'Hey! This is Pig’s dedicated <strong>Bot stage</strong> (<code class="kbd">⌘⇧B</code>). Summon me from anywhere, mention <span class="mention-chip">@pig</span> to delegate background work, and Git writes run safely in isolated <code>bot/*</code> worktrees by default.',
      botIntro2: 'Type a question below or pick a quick chip to explore downloads, sandboxing, themes, or Pi SDK isolation.',
      botPlaceholder: 'Ask Bot about macOS / Windows downloads, xattr, themes, Pi CLI isolation…',
      botQuick: ['Download latest macOS / Win installer', 'Why is xattr -cr needed?', 'Isolated from ~/.pi/agent?', 'Open 8 built-in themes'],
      kanbanCols: [
        { id: 'backlog', label: 'Backlog' },
        { id: 'todo', label: 'Todo' },
        { id: 'doing', label: 'In Progress' },
        { id: 'done', label: 'Done' }
      ],
      kanbanAll: 'All issues',
      kanbanMoveNext: 'Move →',
      settingsNav: [
        { id: 'appearance', icon: 'palette', title: 'Appearance', sub: 'Liquid Glass & 8 palettes' },
        { id: 'persona', icon: 'brain', title: 'Persona & Memory', sub: 'SOUL / Mood / Two-layer' },
        { id: 'permissions', icon: 'shield', title: 'Permissions', sub: 'Seatbelt sandbox & gates' },
        { id: 'shortcuts', icon: 'keyboard', title: 'Shortcuts', sub: 'Workbench keybindings' }
      ],
      backToWorkspace: 'Back',
      surfaceTitle: 'Surface Material & Appearance',
      surfaceDesc: 'Switch between native Liquid Glass (macOS vibrancy / Windows 11 Mica Alt) and crisp Solid surfaces—updates the entire live window immediately.',
      paletteTitle: '8 Built-in Color Palettes',
      paletteDesc: 'Choose independent Light and Dark palettes in Pig, or import your own custom theme JSON.',
      moodTitle: '3-Axis Mood Dynamics (Interactive)',
      moodDesc: 'Mood and energy only influence conversational tone—never work quality or tool execution.',
      valence: 'Valence',
      arousal: 'Arousal',
      energy: 'Energy',
      permTitle: 'Three Permission Modes (Global or Per-Session)',
      permModes: [
        { id: 'default', name: 'default (Sandboxed / Gated)', desc: 'On macOS / Linux, runs inside Seatbelt / Bubblewrap allowing non-secret reads and workspace writes. On Windows, enforces path approval for file tools and per-command approval for shell & background commands.' },
        { id: 'read-only', name: 'read-only', desc: 'Blocks all file writes, credential reads, and mutating MCP tools with zero escalation prompts; blocks network on macOS / Linux and allows non-secret file reading while refusing shells on Windows.' },
        { id: 'full-access', name: 'full-access', desc: 'Disables routine sandbox and approval gates while retaining safety guards for dirty/unmerged worktree deletion.' }
      ],
      dlTitle: 'Download Pig Desktop',
      dlWarn: 'Platform notice: Pig is primarily developed on macOS and now supports Windows (x64 & ARM64, using approval-gated permissions without an OS sandbox). Linux builds are untested—feedback and PRs are welcome.',
      dlMacSection: 'macOS (macOS 13+)',
      dlWinSection: 'Windows (Windows 10 / 11)',
      dlRecommended: 'Recommended',
      dlArmTitle: 'Apple Silicon',
      dlArmDesc: 'For M1 / M2 / M3 / M4 Macs (arm64)',
      dlX64Title: 'Intel Mac',
      dlX64Desc: 'For x86_64 Macs',
      dlWinX64Title: 'Windows x64',
      dlWinX64Desc: 'Standard 64-bit Windows PC (guided NSIS setup)',
      dlWinArmTitle: 'Windows ARM64',
      dlWinArmDesc: 'For Snapdragon X / ARM64 PCs & Apple Silicon VMs',
      dlBtn: 'Download DMG',
      dlWinBtn: 'Download EXE',
      dlChecksums: 'SHA256SUMS.txt',
      dlAllReleases: 'All GitHub Releases',
      dlFirstLaunchTitle: 'macOS First Launch (Unnotarized Build)',
      dlFirstLaunchDesc: 'CI releases are ad-hoc signed and not Apple-notarized yet. After dragging Pig.app to /Applications, if macOS reports it is damaged or unidentified, clear quarantine once:',
      dlWinFirstLaunchTitle: 'Windows First Launch & Environment',
      dlWinFirstLaunchDesc: 'Windows installers are currently unsigned—if SmartScreen shows “Windows protected your PC”, click More info → Run anyway. Works out of the box with built-in PowerShell even without Git or Git Bash; install Git for Windows when you want diffs or worktrees.',
      dlDevTitle: 'Run from Source',
      copied: 'Copied to clipboard',
      toastGlass: 'Switched to Liquid Glass material',
      toastSolid: 'Switched to Solid material',
      toastReset: 'Interactive demo reset'
    }
  };

  const REPO_FILES = {
    'README.md': {
      lang: 'markdown',
      content: `# Pig\n\nPersonal agent desktop app built on the Pi Coding Agent SDK.\n\n## Core Pillars\n- **Workspaces & Parallel Git Worktrees**: Isolate concurrent agent sessions per branch.\n- **Split-Pane Workbench**: Chat, code/diff viewer, PTY terminal (xterm.js + node-pty), and native browser.\n- **Persistent Bot (⌘⇧B)**: Cross-project timeline with @project mentions & async tasks.\n- **Sandboxed Approvals**: default / read-only / full-access backed by @anthropic-ai/sandbox-runtime.\n- **Persona & Two-Layer Memory**: SOUL/USER profiles, 3-axis mood, Observational Memory, and Dream.\n- **Liquid Glass & 8 Built-in Themes**: Native macOS translucency + Solid mode + JSON themes.\n\n## Quick Dev Start\n\`\`\`bash\ngit clone https://github.com/smoosex/pig.git\ncd pig && bun install\nenv -u PIG_DIR bun run dev\n\`\`\``
    },
    'package.json': {
      lang: 'json',
      content: `{\n  "name": "pig",\n  "version": "0.0.4",\n  "description": "Desktop GUI for the pi coding agent",\n  "license": "MIT",\n  "dependencies": {\n    "@anthropic-ai/sandbox-runtime": "0.0.83",\n    "@earendil-works/pi-coding-agent": "1.9.0",\n    "@xterm/headless": "^6.0.0",\n    "node-pty": "^1.1.0"\n  }\n}`
    },
    'electron-builder.yml': {
      lang: 'yaml',
      content: `appId: dev.pig.desktop\nproductName: Pig\nwin:\n  icon: build/icon.ico\n  executableName: Pig\nnsis:\n  oneClick: false\n  allowToChangeInstallationDirectory: true\n  useZip: true\nmac:\n  icon: build/icon.icns\n  extendInfo:\n    CFBundleIconName: Icon\n  target:\n    - dmg\nasarUnpack:\n  - resources/**\n  - node_modules/node-pty/**`
    },
    '.github/workflows/release.yml': {
      lang: 'yaml',
      content: `name: Release\non:\n  push:\n    tags:\n      - 'v*'\njobs:\n  build-mac:\n    runs-on: macos-15 # arm64 + x64 DMGs\n  build-win:\n    runs-on: windows-latest # x64 + arm64 NSIS installers\n  publish:\n    needs: [prepare, build-mac, build-win]\n    # Generates unified SHA256SUMS.txt & publishes GitHub Release.`
    }
  };

  const state = {
    lang: (() => {
      try {
        const saved = localStorage.getItem('pig-web-lang');
        if (saved === 'zh' || saved === 'en') return saved;
      } catch {}
      return detectBrowserLang();
    })(),
    client: detectClientEnvSync(),
    dark: document.documentElement.classList.contains('dark'),
    palette: document.documentElement.dataset.palette || 'pig',
    surface: document.documentElement.dataset.surface || 'glass',
    fullscreen: false,
    leftOpen: window.innerWidth > 820,
    rightOpen: window.innerWidth >= 1080,
    mode: 'workspace', // 'workspace' | 'kanban' | 'settings'
    botOpen: location.hash === '#bot',
    activeSpace: 0,
    spaceSlideDir: null, // 'left' | 'right' | null
    activeTab: 'welcome', // 'welcome' | 'split' | 'readme' | 'download' | 'file:...'
    rightTab: 'files',
    settingsTab: 'appearance',
    permMode: 'default',
    readmeSource: false,
    // Interactive demo state
    candyCount: 0,
    fireworksLaunched: false,
    approvalState: 'pending', // 'pending' | 'approved' | 'denied'
    browserUrl: 'https://example.com',
    terminalLines: [],
    mood: { valence: 0.35, arousal: 0.52, energy: 0.92 },
    kanbanFilter: 'all',
    kanbanCards: [
      { id: 'k1', status: 'done', project: 'pig', titleZh: '原生 Liquid Glass 与 8 套内置配色', titleEn: 'Native Liquid Glass & 8 built-in palettes' },
      { id: 'k2', status: 'done', project: 'pig', titleZh: '分屏内嵌浏览器 + PTY 终端互动', titleEn: 'Split-pane embedded Browser + PTY Terminal' },
      { id: 'k3', status: 'done', project: 'pig', titleZh: 'Tag 推送自动编译发布 macOS & Windows 安装包', titleEn: 'Tag-triggered macOS & Windows GitHub Release CI' },
      { id: 'k4', status: 'doing', project: 'pig', titleZh: '交互式桌面主页（GitHub Pages）', titleEn: 'Interactive desktop landing page (GitHub Pages)' },
      { id: 'k5', status: 'todo', project: 'bot-tasks', titleZh: 'Bot 跨项目隔离 Worktree 并行任务', titleEn: 'Bot parallel tasks in isolated worktrees' },
      { id: 'k6', status: 'todo', project: 'pig', titleZh: '长期记忆 Dream 定期归类与体检', titleEn: 'Long-term memory Dream audit & consolidation' },
      { id: 'k7', status: 'backlog', project: 'pig', titleZh: '代码签名公证与自动更新', titleEn: 'Code signing, notarization & auto-updater' },
      { id: 'k8', status: 'backlog', project: 'pig', titleZh: 'Linux 社区适配与测试', titleEn: 'Linux community adaptation & testing' }
    ],
    botMessages: [],
    release: {
      tag: 'v0.0.4',
      version: '0.0.4',
      publishedAt: '',
      armUrl: `${RELEASES_LATEST_URL}`,
      x64Url: `${RELEASES_LATEST_URL}`,
      winX64Url: `${RELEASES_LATEST_URL}`,
      winArmUrl: `${RELEASES_LATEST_URL}`,
      armName: 'Pig-0.0.4-arm64.dmg',
      x64Name: 'Pig-0.0.4-x64.dmg',
      winX64Name: 'Pig-0.0.4-win-x64-setup.exe',
      winArmName: 'Pig-0.0.4-win-arm64-setup.exe',
      sumsUrl: `${RELEASES_LATEST_URL}`,
      htmlUrl: RELEASES_LATEST_URL,
      loaded: false
    }
  };

  let fireworksCleanup = null;
  let toastTimer = null;

  const $ = (id) => document.getElementById(id);
  const t = () => COPY[state.lang];

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  function copyText(text) {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(() => showToast(t().copied)).catch(() => showToast(text));
    } else {
      showToast(text);
    }
  }

  function applyThemeAttrs() {
    document.documentElement.lang = state.lang === 'zh' ? 'zh-CN' : 'en';
    document.documentElement.classList.toggle('dark', state.dark);
    document.documentElement.dataset.palette = state.palette;
    document.documentElement.dataset.surface = state.surface;
    try {
      localStorage.setItem('pig-web-dark', state.dark ? '1' : '0');
      localStorage.setItem('pig-web-palette', state.palette);
      localStorage.setItem('pig-web-surface', state.surface);
    } catch {}
    const themeBtn = $('btn-theme-mode');
    if (themeBtn) themeBtn.innerHTML = state.dark ? ICONS.sun : ICONS.moon;
    const langBtn = $('btn-lang');
    if (langBtn) langBtn.textContent = state.lang === 'zh' ? 'EN' : '中';
    const dlLabel = $('header-download-label');
    if (dlLabel) dlLabel.textContent = t().download;
  }

  async function refineClientEnv() {
    try {
      if (!navigator.userAgentData || typeof navigator.userAgentData.getHighEntropyValues !== 'function') return;
      const hints = await navigator.userAgentData.getHighEntropyValues(['architecture', 'platform']);
      const nextOs = /win/i.test(hints.platform || '') ? 'win' : /mac/i.test(hints.platform || '') ? 'mac' : state.client.os;
      let nextArch = state.client.arch;
      const rawArch = String(hints.architecture || '').toLowerCase();
      if (rawArch.includes('arm')) nextArch = 'arm64';
      else if (rawArch.includes('x86') || rawArch.includes('x64')) nextArch = 'x64';
      if (nextOs !== state.client.os || nextArch !== state.client.arch) {
        state.client = { os: nextOs, arch: nextArch };
        render();
      }
    } catch {}
  }

  function iconPath() {
    return state.dark ? './assets/pig-icon-dark.webp' : './assets/pig-icon-light.webp';
  }

  // ---------- Live GitHub Latest Release Fetch ----------
  async function fetchLatestRelease() {
    try {
      const res = await fetch(RELEASES_API_URL, { headers: { Accept: 'application/vnd.github+json' } });
      if (!res.ok) return;
      const data = await res.json();
      if (!data || typeof data.tag_name !== 'string') return;
      const assets = Array.isArray(data.assets) ? data.assets : [];
      const version = data.tag_name.replace(/^v/, '');
      const arm = assets.find((a) => /arm64.*\.dmg$/i.test(a.name));
      const x64 = assets.find((a) => /x64.*\.dmg$/i.test(a.name)) || assets.find((a) => /\.dmg$/i.test(a.name) && a !== arm);
      const winArm = assets.find((a) => /arm64.*\.exe$/i.test(a.name));
      const winX64 = assets.find((a) => /x64.*\.exe$/i.test(a.name)) || assets.find((a) => /\.exe$/i.test(a.name) && a !== winArm);
      const sums = assets.find((a) => /SHA256SUMS/i.test(a.name));
      state.release = {
        tag: data.tag_name,
        version,
        publishedAt: data.published_at ? data.published_at.slice(0, 10) : '',
        armUrl: arm?.browser_download_url || data.html_url || RELEASES_LATEST_URL,
        x64Url: x64?.browser_download_url || data.html_url || RELEASES_LATEST_URL,
        winX64Url: winX64?.browser_download_url || data.html_url || RELEASES_LATEST_URL,
        winArmUrl: winArm?.browser_download_url || data.html_url || RELEASES_LATEST_URL,
        armName: arm?.name || `Pig-${version}-arm64.dmg`,
        x64Name: x64?.name || `Pig-${version}-x64.dmg`,
        winX64Name: winX64?.name || `Pig-${version}-win-x64-setup.exe`,
        winArmName: winArm?.name || `Pig-${version}-win-arm64-setup.exe`,
        sumsUrl: sums?.browser_download_url || data.html_url || RELEASES_LATEST_URL,
        htmlUrl: data.html_url || RELEASES_LATEST_URL,
        loaded: true
      };
      render();
    } catch {
      // Keep clean fallback link to releases/latest.
    }
  }

  // ---------- Header Tabs ----------
  function renderHeader() {
    $('btn-left-toggle').classList.toggle('active', state.leftOpen);
    $('btn-right-toggle').classList.toggle('active', state.rightOpen && state.mode === 'workspace');
    $('btn-kanban-toggle').classList.toggle('active', state.mode === 'kanban' && !state.botOpen);
    $('btn-bot-toggle').classList.toggle('active', state.botOpen);

    const strip = $('tab-strip');
    if (state.mode !== 'workspace' || state.botOpen) {
      strip.innerHTML = '';
      strip.style.display = 'none';
      return;
    }
    strip.style.display = 'flex';

    const tabs = [
      { id: 'welcome', icon: ICONS.spark, label: t().tabs.welcome },
      { id: 'split', icon: ICONS.split, label: t().tabs.split },
      { id: 'readme', icon: ICONS.file, label: t().tabs.readme },
      { id: 'download', icon: ICONS.download, label: `${t().tabs.download} ${state.release.tag}` }
    ];
    if (state.activeTab.startsWith('file:')) {
      const filePath = state.activeTab.slice(5);
      tabs.push({ id: state.activeTab, icon: ICONS.file, label: filePath.split('/').pop() });
    }

    strip.innerHTML = tabs
      .map(
        (tab) => `
        <button class="tab-item ${state.activeTab === tab.id ? 'active' : ''}" role="tab" aria-selected="${state.activeTab === tab.id}" data-tab="${escapeHtml(tab.id)}">
          ${tab.icon}
          <span>${escapeHtml(tab.label)}</span>
        </button>`
      )
      .join('');

    strip.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.mode = 'workspace';
        state.botOpen = false;
        state.activeTab = btn.dataset.tab;
        render();
      });
    });
  }

  function syncOverlayBackdrop() {
    const backdrop = $('mobile-backdrop');
    const leftFloating = state.leftOpen && window.innerWidth <= 820;
    const rightFloating = state.rightOpen && state.mode === 'workspace' && !state.botOpen && window.innerWidth <= 1080;
    backdrop.classList.toggle('open', leftFloating || rightFloating);
  }

  // ---------- Left Sidebar ----------
  function renderLeftRail() {
    const rail = $('left-rail');
    rail.classList.toggle('collapsed', !state.leftOpen);
    syncOverlayBackdrop();

    const scroll = $('left-rail-scroll');
    const footer = $('left-rail-footer');

    if (state.mode === 'settings') {
      scroll.innerHTML = `
        <div class="space-heading"><span>${state.lang === 'zh' ? '设置' : 'Settings'}</span></div>
        ${t().settingsNav
          .map(
            (item) => `
            <button class="sidebar-row ${state.settingsTab === item.id ? 'active' : ''}" data-settings="${item.id}" style="align-items:flex-start;padding:8px;">
              <span style="width:16px;height:16px;margin-top:2px;color:var(--primary);flex-shrink:0;">${ICONS[item.icon]}</span>
              <span style="min-width:0;flex:1;">
                <span style="display:block;font-size:12.5px;font-weight:540;">${escapeHtml(item.title)}</span>
                <span style="display:block;font-size:11px;color:var(--muted-foreground);">${escapeHtml(item.sub)}</span>
              </span>
            </button>`
          )
          .join('')}
      `;
      footer.innerHTML = `
        <button class="sidebar-row" id="btn-settings-back" style="padding:6px 8px;color:var(--muted-foreground);">
          <span style="width:14px;height:14px;display:inline-flex;">${ICONS.back}</span>
          <span>${escapeHtml(t().backToWorkspace)}</span>
        </button>
      `;
      scroll.querySelectorAll('[data-settings]').forEach((b) => {
        b.addEventListener('click', () => {
          state.settingsTab = b.dataset.settings;
          if (window.innerWidth <= 820) state.leftOpen = false;
          render();
        });
      });
      $('btn-settings-back').addEventListener('click', () => {
        state.mode = 'workspace';
        render();
      });
      return;
    }

    if (state.mode === 'kanban') {
      const counts = {
        all: state.kanbanCards.length,
        pig: state.kanbanCards.filter((c) => c.project === 'pig').length,
        'bot-tasks': state.kanbanCards.filter((c) => c.project === 'bot-tasks').length
      };
      scroll.innerHTML = `
        <div class="space-heading"><span>${state.lang === 'zh' ? '看板筛选' : 'Board Scope'}</span></div>
        <button class="sidebar-row ${state.kanbanFilter === 'all' ? 'active' : ''}" data-kfilter="all">
          <span style="width:14px;height:14px;display:inline-flex;">${ICONS.kanban}</span>
          <span>${escapeHtml(t().kanbanAll)}</span>
          <span class="sidebar-badge">${counts.all}</span>
        </button>
        <div class="space-heading" style="margin-top:10px;"><span>${state.lang === 'zh' ? '项目' : 'Projects'}</span></div>
        <button class="sidebar-row ${state.kanbanFilter === 'pig' ? 'active' : ''}" data-kfilter="pig">
          <span class="project-avatar" style="background:var(--chart-1);">P</span>
          <span>pig</span>
          <span class="sidebar-badge">${counts.pig}</span>
        </button>
        <button class="sidebar-row ${state.kanbanFilter === 'bot-tasks' ? 'active' : ''}" data-kfilter="bot-tasks">
          <span class="project-avatar" style="background:var(--chart-4);">B</span>
          <span>bot-tasks</span>
          <span class="sidebar-badge">${counts['bot-tasks']}</span>
        </button>
      `;
      scroll.querySelectorAll('[data-kfilter]').forEach((b) => {
        b.addEventListener('click', () => {
          state.kanbanFilter = b.dataset.kfilter;
          if (window.innerWidth <= 820) state.leftOpen = false;
          render();
        });
      });
    } else {
      const spaceName = state.activeSpace === 0 ? t().spaceDefault : t().spaceLab;
      const slideCls =
        state.spaceSlideDir === 'right'
          ? 'space-slide-from-right'
          : state.spaceSlideDir === 'left'
            ? 'space-slide-from-left'
            : '';
      state.spaceSlideDir = null;

      if (state.activeSpace === 0) {
        const extraProjects = [
          { name: 'pi-coding-agent', letter: 'P', color: 'var(--chart-4)', action: () => openFileTab('package.json') },
          { name: 'sandbox-runtime', letter: 'S', color: 'var(--chart-3)', action: () => { state.mode = 'settings'; state.settingsTab = 'permissions'; render(); } },
          { name: 'liquid-glass-themes', letter: 'L', color: 'var(--chart-5)', action: () => { state.mode = 'settings'; state.settingsTab = 'appearance'; render(); } }
        ];
        scroll.innerHTML = `
          <div class="${slideCls}">
            <div class="space-heading">
              <span>${escapeHtml(spaceName)}</span>
              <span style="font-family:var(--font-mono);opacity:0.7;">${escapeHtml(state.release.tag)}</span>
            </div>
            <div class="project-group">
              <button class="sidebar-row active" data-goto="welcome">
                <span class="project-avatar" style="background:var(--chart-1);">P</span>
                <span>pig</span>
              </button>
              <div class="worktree-branch">
                <div class="worktree-label">
                  <span>main</span>
                  <span style="font-family:var(--font-mono);font-size:10px;">worktree</span>
                </div>
                <button class="session-item ${state.activeTab === 'welcome' ? 'active' : ''}" data-goto="welcome">
                  ${ICONS.spark}
                  <span>${escapeHtml(t().tabs.welcome)}</span>
                </button>
                <button class="session-item ${state.activeTab === 'split' ? 'active' : ''}" data-goto="split">
                  ${ICONS.split}
                  <span>${escapeHtml(t().tabs.split)}</span>
                </button>
                <button class="session-item ${state.activeTab === 'readme' ? 'active' : ''}" data-goto="readme">
                  ${ICONS.file}
                  <span>README.md</span>
                </button>
                <button class="session-item ${state.activeTab === 'download' ? 'active' : ''}" data-goto="download">
                  ${ICONS.download}
                  <span>${escapeHtml(t().tabs.download)}</span>
                  <span class="sidebar-badge">macOS · Win</span>
                </button>
              </div>
            </div>
            <div style="margin-top:8px;display:flex;flex-direction:column;gap:2px;">
              ${extraProjects
                .map(
                  (p, i) => `
                  <button class="sidebar-row" data-extra-proj="${i}">
                    <span class="project-avatar" style="background:${p.color};">${p.letter}</span>
                    <span>${escapeHtml(p.name)}</span>
                  </button>`
                )
                .join('')}
            </div>
          </div>
        `;
        scroll.querySelectorAll('[data-goto]').forEach((b) => {
          b.addEventListener('click', () => {
            state.mode = 'workspace';
            state.botOpen = false;
            state.activeTab = b.dataset.goto;
            if (window.innerWidth <= 820) state.leftOpen = false;
            render();
          });
        });
        scroll.querySelectorAll('[data-extra-proj]').forEach((b) => {
          b.addEventListener('click', () => {
            extraProjects[Number(b.dataset.extraProj)]?.action();
            if (window.innerWidth <= 820) state.leftOpen = false;
          });
        });
      } else {
        const labProjects = [
          { name: 'bot-worktrees', letter: 'B', color: 'var(--chart-6)', sub: state.lang === 'zh' ? '隔离分支派活' : 'Isolated Bot worktrees', action: () => { state.botOpen = true; render(); } },
          { name: 'mood-observer', letter: 'M', color: 'var(--chart-2)', sub: state.lang === 'zh' ? '三轴心情与记忆' : '3-axis mood & memory', action: () => { state.mode = 'settings'; state.settingsTab = 'persona'; render(); } },
          { name: 'kanban-board', letter: 'K', color: 'var(--chart-3)', sub: state.lang === 'zh' ? '跨项目任务流' : 'Cross-project Kanban', action: () => { state.mode = 'kanban'; render(); } },
          { name: 'release-ci', letter: 'R', color: 'var(--chart-4)', sub: 'release.yml', action: () => openFileTab('.github/workflows/release.yml') }
        ];
        scroll.innerHTML = `
          <div class="${slideCls}">
            <div class="space-heading">
              <span>${escapeHtml(spaceName)}</span>
              <span style="font-family:var(--font-mono);opacity:0.7;">2 / 2</span>
            </div>
            <div style="display:flex;flex-direction:column;gap:4px;">
              ${labProjects
                .map(
                  (p, i) => `
                  <button class="sidebar-row" data-lab-proj="${i}" style="align-items:flex-start;padding:7px 8px;">
                    <span class="project-avatar" style="background:${p.color};margin-top:2px;">${p.letter}</span>
                    <span style="min-width:0;flex:1;">
                      <span style="display:block;font-size:12.5px;font-weight:520;">${escapeHtml(p.name)}</span>
                      <span style="display:block;font-size:11px;color:var(--muted-foreground);">${escapeHtml(p.sub)}</span>
                    </span>
                  </button>`
                )
                .join('')}
            </div>
          </div>
        `;
        scroll.querySelectorAll('[data-lab-proj]').forEach((b) => {
          b.addEventListener('click', () => {
            labProjects[Number(b.dataset.labProj)]?.action();
            if (window.innerWidth <= 820) state.leftOpen = false;
          });
        });
      }
    }

    footer.innerHTML = `
      <button id="btn-open-settings" class="orb-btn" type="button" title="${state.lang === 'zh' ? '设置 (⌘,)' : 'Settings (⌘,)'}">
        ${ICONS.settings}
      </button>
      <button id="btn-footer-dl" class="orb-btn" type="button" title="${escapeHtml(t().downloadMac)}">
        ${ICONS.download}
      </button>
      <div class="space-dock" role="tablist" aria-label="Spaces">
        <button class="space-dot-btn ${state.activeSpace === 0 ? 'active' : ''}" data-space="0" title="${escapeHtml(t().spaceDefault)}"><span class="space-dot"></span></button>
        <button class="space-dot-btn ${state.activeSpace === 1 ? 'active' : ''}" data-space="1" title="${escapeHtml(t().spaceLab)}"><span class="space-dot"></span></button>
      </div>
      <button id="btn-surface-toggle" class="orb-btn ${state.surface === 'glass' ? 'active' : ''}" type="button" role="switch" aria-checked="${state.surface === 'glass'}" title="${escapeHtml(t().tryGlass)}">
        ${ICONS.droplet}
      </button>
    `;

    $('btn-open-settings').addEventListener('click', () => {
      state.botOpen = false;
      state.mode = 'settings';
      render();
    });
    $('btn-footer-dl').addEventListener('click', () => openDownloadTab());
    footer.querySelectorAll('[data-space]').forEach((b) => {
      b.addEventListener('click', () => {
        const nextSpace = Number(b.dataset.space);
        if (nextSpace === state.activeSpace && state.mode === 'workspace') return;
        state.spaceSlideDir = nextSpace >= state.activeSpace ? 'right' : 'left';
        state.activeSpace = nextSpace;
        if (state.mode !== 'workspace') {
          state.mode = 'workspace';
          render();
        } else {
          // Only animate the sidebar list without remounting the active center canvas.
          renderLeftRail();
        }
      });
    });
    $('btn-surface-toggle').addEventListener('click', toggleSurfaceStyle);
  }

  // ---------- Right Panel ----------
  function renderRightRail() {
    const rail = $('right-rail');
    const visible = state.rightOpen && state.mode === 'workspace' && !state.botOpen;
    rail.classList.toggle('collapsed', !visible);
    syncOverlayBackdrop();

    const tabs = $('right-tabs');
    const rightTabDefs = [
      { key: 'files', icon: ICONS.files, count: null },
      { key: 'changes', icon: ICONS.fileDiff, count: 3 },
      { key: 'marks', icon: ICONS.marks, count: null }
    ];
    if (tabs.dataset.lang !== state.lang || tabs.children.length !== rightTabDefs.length) {
      tabs.dataset.lang = state.lang;
      tabs.innerHTML = rightTabDefs
        .map(
          ({ key, icon, count }) => `
          <button class="right-tab-btn ${state.rightTab === key ? 'active' : ''}" data-rtab="${key}" title="${escapeHtml(t().rightTabs[key])}" aria-label="${escapeHtml(t().rightTabs[key])}">
            ${icon}
            <span class="right-tab-label">
              <span>${escapeHtml(t().rightTabs[key])}</span>
              ${count !== null ? `<span class="right-tab-count">${count}</span>` : ''}
            </span>
          </button>`
        )
        .join('');
      tabs.querySelectorAll('[data-rtab]').forEach((b) => {
        b.addEventListener('click', () => {
          if (state.rightTab === b.dataset.rtab) return;
          state.rightTab = b.dataset.rtab;
          renderRightRail();
        });
      });
    } else {
      tabs.querySelectorAll('[data-rtab]').forEach((b) => {
        b.classList.toggle('active', b.dataset.rtab === state.rightTab);
      });
    }

    const body = $('right-rail-body');
    if (state.rightTab === 'files') {
      const activeFile = state.activeTab.startsWith('file:') ? state.activeTab.slice(5) : state.activeTab === 'readme' ? 'README.md' : '';
      body.innerHTML = `
        <div class="tree-row" style="color:var(--muted-foreground);cursor:default;">${ICONS.folder}<span>.github/workflows</span></div>
        <button class="tree-row tree-indent ${activeFile === '.github/workflows/release.yml' ? 'active' : ''}" data-open-file=".github/workflows/release.yml">${ICONS.file}<span>release.yml</span></button>
        <div class="tree-row" style="color:var(--muted-foreground);cursor:default;">${ICONS.folder}<span>src/main/features</span></div>
        <button class="tree-row tree-indent" data-jump-split>${ICONS.globe}<span>browser/ · terminal/</span></button>
        <button class="tree-row tree-indent" data-jump-settings="persona">${ICONS.brain}<span>persona/ · memory/</span></button>
        <div class="tree-row" style="color:var(--muted-foreground);cursor:default;">${ICONS.folder}<span>src/renderer/themes</span></div>
        <button class="tree-row tree-indent" data-jump-settings="appearance">${ICONS.palette}<span>glass.css · 8 themes</span></button>
        <button class="tree-row ${activeFile === 'electron-builder.yml' ? 'active' : ''}" data-open-file="electron-builder.yml">${ICONS.file}<span>electron-builder.yml</span></button>
        <button class="tree-row ${activeFile === 'package.json' ? 'active' : ''}" data-open-file="package.json">${ICONS.file}<span>package.json</span></button>
        <button class="tree-row ${activeFile === 'README.md' ? 'active' : ''}" data-open-file="README.md">${ICONS.file}<span>README.md</span></button>
      `;
      body.querySelectorAll('[data-open-file]').forEach((b) => {
        b.addEventListener('click', () => openFileTab(b.dataset.openFile));
      });
      body.querySelector('[data-jump-split]')?.addEventListener('click', () => {
        state.activeTab = 'split';
        render();
      });
      body.querySelectorAll('[data-jump-settings]').forEach((b) => {
        b.addEventListener('click', () => {
          state.mode = 'settings';
          state.settingsTab = b.dataset.jumpSettings;
          render();
        });
      });
    } else if (state.rightTab === 'changes') {
      body.innerHTML = `
        <div style="font-size:11.5px;color:var(--muted-foreground);padding:4px 8px 8px;">
          ${state.lang === 'zh' ? '工作树实时变更（点击查看）' : 'Working tree diff (click to view)'}
        </div>
        <button class="tree-row" data-open-file=".github/workflows/release.yml">
          ${ICONS.file}<span>release.yml</span>
          <span class="diff-stat-add">+250</span>
        </button>
        <button class="tree-row" data-open-file="package.json">
          ${ICONS.file}<span>package.json</span>
          <span class="diff-stat-add">+1</span><span class="diff-stat-del">-1</span>
        </button>
        <button class="tree-row" data-open-file="README.md">
          ${ICONS.file}<span>README.md</span>
          <span class="diff-stat-add">+18</span><span class="diff-stat-del">-4</span>
        </button>
      `;
      body.querySelectorAll('[data-open-file]').forEach((b) => {
        b.addEventListener('click', () => openFileTab(b.dataset.openFile));
      });
    } else {
      body.innerHTML = `
        <div class="settings-card" style="padding:11px;margin:4px 2px;font-size:12px;">
          <div style="font-weight:600;margin-bottom:4px;color:var(--primary);">${state.lang === 'zh' ? '行内代码 / 网页标注' : 'Inline Code & Browser Marks'}</div>
          <p style="margin:0 0 8px;color:var(--muted-foreground);line-height:1.5;">
            ${state.lang === 'zh' ? '在文件编辑器、Diff 或内置浏览器上框选元素写下批注，一键批量发回当前 Agent 会话。' : 'Annotate code lines, diffs, or live DOM elements in the embedded browser and send them straight to your chat draft.'}
          </p>
          <button class="btn btn-sm" id="btn-marks-split" style="width:100%;">${escapeHtml(t().trySplit)}</button>
        </div>
      `;
      $('btn-marks-split')?.addEventListener('click', () => {
        state.activeTab = 'split';
        render();
      });
    }
  }

  // ---------- Center Views ----------
  function renderCenter() {
    if (fireworksCleanup) {
      fireworksCleanup();
      fireworksCleanup = null;
    }
    const center = $('center-surface');
    if (state.mode === 'kanban') {
      renderKanban(center);
      return;
    }
    if (state.mode === 'settings') {
      renderSettings(center);
      return;
    }
    if (state.activeTab === 'split') {
      renderSplitTab(center);
      return;
    }
    if (state.activeTab === 'download') {
      renderDownloadTab(center);
      return;
    }
    if (state.activeTab === 'readme') {
      renderFileTab(center, 'README.md');
      return;
    }
    if (state.activeTab.startsWith('file:')) {
      renderFileTab(center, state.activeTab.slice(5));
      return;
    }
    renderWelcomeTab(center);
  }

  function renderWelcomeTab(center) {
    const tr = t();
    center.innerHTML = `
      <div class="center-scroll">
        <div class="chat-col">
          <section class="hero-banner">
            <div class="hero-icon-wrap">
              <img src="${iconPath()}" alt="Pig" />
            </div>
            <div class="hero-copy">
              <div class="hero-title-row">
                <h1 class="hero-title">Pig</h1>
                <span class="version-pill">${escapeHtml(state.release.tag)}</span>
                <span class="platform-pill">${escapeHtml(tr.downloadSub)}</span>
              </div>
              <p class="hero-desc">${escapeHtml(tr.heroDesc)}</p>
              <div class="hero-actions">
                <button class="btn btn-primary" id="hero-dl-btn">${ICONS.download}<span>${escapeHtml(tr.downloadMac)}</span></button>
                <button class="btn" id="hero-split-btn">${ICONS.split}<span>${escapeHtml(tr.trySplit)}</span></button>
                <button class="btn" id="hero-bot-btn">${escapeHtml(tr.tryBot)}</button>
                <button class="btn" id="hero-glass-btn">${ICONS.droplet}<span>${escapeHtml(tr.tryGlass)}</span></button>
              </div>
            </div>
          </section>

          <div class="user-bubble-row">
            <div class="user-bubble">${escapeHtml(tr.widgetUserPrompt)}</div>
          </div>

          <div class="process-toggle">${ICONS.spark}<span>${escapeHtml(tr.widgetProcess)}</span></div>

          <div class="widget-shell">
            <div class="widget-head">
              <div>
                <div class="widget-title">${ICONS.spark}<span>${escapeHtml(tr.widgetTitle)}</span></div>
                <p class="widget-sub">${escapeHtml(tr.widgetSub)}</p>
              </div>
            </div>
            <div class="widget-inner">
              <div style="display:flex;align-items:center;justify-content:space-between;font-size:12px;font-weight:560;">
                <span>${escapeHtml(tr.widgetStageTitle)}</span>
                <span id="candy-counter" class="version-pill">${escapeHtml(tr.widgetCandy)} × ${state.candyCount}</span>
              </div>
              <canvas id="fireworks-canvas" class="fireworks-canvas"></canvas>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <button class="btn btn-primary btn-sm" id="btn-launch-sparks">${escapeHtml(tr.widgetLaunch)}</button>
                <button class="btn btn-sm" id="btn-grab-candy">${escapeHtml(tr.widgetGrab)}</button>
                <button class="btn btn-sm" id="btn-reset-widget" style="background:transparent;box-shadow:none;">${escapeHtml(tr.widgetReset)}</button>
              </div>
              <p id="widget-caption" style="margin:8px 0 0;font-size:12px;color:var(--muted-foreground);">
                ${escapeHtml(state.fireworksLaunched ? tr.widgetFired : tr.widgetIdle)}
              </p>
            </div>
          </div>

          <div class="assistant-prose">
            <p>${escapeHtml(tr.widgetOutro)}</p>
          </div>

          <div class="feature-grid">
            ${tr.features
              .map(
                (f) => `
                <button class="feature-card" data-feat="${f.id}">
                  <div class="feature-card-top">${ICONS[f.icon]}<span>${escapeHtml(f.title)}</span></div>
                  <p>${escapeHtml(f.desc)}</p>
                </button>`
              )
              .join('')}
          </div>
        </div>
      </div>

      <div class="composer-dock">
        <div class="composer-box">
          <div class="composer-input-row">
            <input id="welcome-composer" class="composer-input" type="text" placeholder="${escapeHtml(tr.composerPlaceholder)}" />
          </div>
          <div class="composer-bar">
            <div class="composer-chips">
              <span class="composer-pill" style="cursor:default;font-family:var(--font-mono);">Pi SDK 1.9</span>
              ${tr.quickChips.map((q, i) => `<button class="composer-pill" data-quick="${i}">${escapeHtml(q)}</button>`).join('')}
            </div>
            <button id="welcome-send" class="send-orb" type="button" aria-label="Send">${ICONS.send}</button>
          </div>
        </div>
      </div>
    `;

    $('hero-dl-btn').addEventListener('click', openDownloadTab);
    $('hero-split-btn').addEventListener('click', () => { state.activeTab = 'split'; render(); });
    $('hero-bot-btn').addEventListener('click', () => { state.botOpen = true; render(); });
    $('hero-glass-btn').addEventListener('click', toggleSurfaceStyle);

    center.querySelectorAll('[data-feat]').forEach((card) => {
      card.addEventListener('click', () => {
        const id = card.dataset.feat;
        if (id === 'split') { state.activeTab = 'split'; render(); }
        else if (id === 'bot') { state.botOpen = true; render(); }
        else if (id === 'kanban') { state.mode = 'kanban'; render(); }
        else if (id === 'persona') { state.mode = 'settings'; state.settingsTab = 'persona'; render(); }
      });
    });

    const handleQuickSend = (text) => {
      const val = (text || '').trim();
      if (!val) return;
      state.botOpen = true;
      pushBotExchange(val);
      render();
    };
    const input = $('welcome-composer');
    $('welcome-send').addEventListener('click', () => handleQuickSend(input.value || tr.quickChips[0]));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) handleQuickSend(input.value);
    });
    center.querySelectorAll('[data-quick]').forEach((b) => {
      b.addEventListener('click', () => {
        const idx = Number(b.dataset.quick);
        if (idx === 0) openDownloadTab();
        else if (idx === 1) { state.activeTab = 'split'; render(); }
        else { state.mode = 'settings'; state.settingsTab = 'appearance'; render(); }
      });
    });

    fireworksCleanup = mountFireworksWidget();
  }

  function mountFireworksWidget() {
    const canvas = $('fireworks-canvas');
    if (!canvas) return null;
    const ctx = canvas.getContext('2d');
    let raf = 0;
    let particles = [];
    let w = 640;
    let h = 156;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      w = Math.max(240, rect.width);
      h = Math.max(120, rect.height);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const spawnBurst = (cx, cy) => {
      const palette = ['#fde68a', '#fbbf24', '#f59e0b', '#83c092', '#fff7ed', '#93c5fd'];
      for (let i = 0; i < 58; i++) {
        const angle = (Math.PI * 2 * i) / 58 + (Math.random() - 0.5) * 0.25;
        const speed = 1.4 + Math.random() * 3.4;
        particles.push({
          x: cx,
          y: cy,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 0.7,
          alpha: 1,
          decay: 0.012 + Math.random() * 0.014,
          size: 1.5 + Math.random() * 2,
          color: palette[Math.floor(Math.random() * palette.length)]
        });
      }
    };

    const draw = () => {
      ctx.fillStyle = '#171625';
      ctx.fillRect(0, 0, w, h);

      // Moon
      ctx.fillStyle = '#fde6a2';
      ctx.beginPath();
      ctx.arc(w * 0.76, 30, 11, 0, Math.PI * 2);
      ctx.fill();

      // Silhouetted mountains
      ctx.fillStyle = '#252239';
      ctx.beginPath();
      ctx.moveTo(0, h);
      ctx.lineTo(w * 0.18, h * 0.62);
      ctx.lineTo(w * 0.36, h * 0.8);
      ctx.lineTo(w * 0.54, h * 0.52);
      ctx.lineTo(w * 0.72, h * 0.76);
      ctx.lineTo(w * 0.88, h * 0.58);
      ctx.lineTo(w, h * 0.78);
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fill();

      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.048;
        p.vx *= 0.985;
        p.alpha -= p.decay;
        if (p.alpha <= 0) {
          particles.splice(i, 1);
          continue;
        }
        ctx.globalAlpha = Math.max(0, p.alpha);
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);

    const onLaunch = () => {
      state.fireworksLaunched = true;
      spawnBurst(w * (0.25 + Math.random() * 0.45), h * (0.24 + Math.random() * 0.28));
      setTimeout(() => spawnBurst(w * (0.35 + Math.random() * 0.4), h * (0.2 + Math.random() * 0.25)), 180);
      const cap = $('widget-caption');
      if (cap) cap.textContent = t().widgetFired;
    };
    const onCandy = () => {
      state.candyCount += 1;
      const counter = $('candy-counter');
      if (counter) counter.textContent = `${t().widgetCandy} × ${state.candyCount}`;
    };
    const onReset = () => {
      state.candyCount = 0;
      state.fireworksLaunched = false;
      particles = [];
      const counter = $('candy-counter');
      if (counter) counter.textContent = `${t().widgetCandy} × 0`;
      const cap = $('widget-caption');
      if (cap) cap.textContent = t().widgetIdle;
    };

    $('btn-launch-sparks')?.addEventListener('click', onLaunch);
    $('btn-grab-candy')?.addEventListener('click', onCandy);
    $('btn-reset-widget')?.addEventListener('click', onReset);
    window.addEventListener('resize', resize);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
    };
  }

  // ---------- Split-Pane Browser + Terminal + Sandbox Approval ----------
  function renderSplitTab(center) {
    const tr = t();
    const approved = state.approvalState === 'approved';
    const denied = state.approvalState === 'denied';
    const payload = `terminal: terminal:d9f151ce\naction: send_input\ncommand: "printf 'Pig workspace: '; pwd && echo 'Browser & Terminal ready!'"`;

    center.innerHTML = `
      <div class="split-grid">
        <div class="split-pane">
          <div class="pane-header active">
            <span class="pane-header-left">${ICONS.spark}<span>${escapeHtml(tr.splitChatTitle)}</span></span>
            <span style="font-family:var(--font-mono);font-size:10.5px;">default sandbox</span>
          </div>
          <div class="pane-body">
            <div class="user-bubble-row" style="margin-top:0;">
              <div class="user-bubble" style="max-width:92%;">
                <div style="margin-bottom:4px;">
                  <span class="mention-chip">@browser</span>
                  <span class="mention-chip">@terminal</span>
                </div>
                ${escapeHtml(tr.splitPrompt)}
              </div>
            </div>

            <div class="process-toggle">${ICONS.terminal}<span>terminal_type · browser_navigate</span></div>

            ${
              state.approvalState === 'pending'
                ? `
              <div class="approval-card">
                <div class="approval-title">${ICONS.shield}<span>${escapeHtml(tr.approvalTitle)}</span></div>
                <p style="margin:0;font-size:12px;color:var(--muted-foreground);line-height:1.5;">${escapeHtml(tr.approvalDesc)}</p>
                <pre class="approval-payload">${escapeHtml(payload)}</pre>
                <div class="approval-options">
                  <button class="approval-opt" data-approve="once"><span class="approval-kbd">1</span><span>${escapeHtml(tr.approvalOpt1)}</span></button>
                  <button class="approval-opt" data-approve="session"><span class="approval-kbd">2</span><span>${escapeHtml(tr.approvalOpt2)}</span></button>
                  <button class="approval-opt" data-approve="deny"><span class="approval-kbd">3</span><span>${escapeHtml(tr.approvalOpt3)}</span></button>
                </div>
                <div style="margin-top:8px;font-size:11px;color:var(--muted-foreground);text-align:right;">${escapeHtml(tr.approvalHint)}</div>
              </div>`
                : `
              <div class="status-banner ${approved ? 'ok' : 'deny'}">
                <span>${escapeHtml(approved ? tr.approvalOk : tr.approvalDenied)}</span>
                <button class="btn btn-sm" id="btn-replay-approval">${escapeHtml(tr.approvalReplay)}</button>
              </div>
              <div class="assistant-prose" style="margin-top:12px;">
                ${
                  approved
                    ? `<p>${
                        state.lang === 'zh'
                          ? '两个窗格都执行完啦：右侧浏览器已跳转并提取标题，右下终端打印了当前工作目录，没有改动任何仓库文件。'
                          : 'Both panes completed: the embedded browser navigated and inspected the page, while the PTY terminal printed the workspace directory without modifying any files.'
                      }</p>`
                    : `<p>${
                        state.lang === 'zh'
                          ? '已取消终端输入。沙箱外操作只有在你明确同意后才会真实执行。'
                          : 'Terminal input cancelled. Unsandboxed actions never execute without your explicit approval.'
                      }</p>`
                }
              </div>`
            }
          </div>
        </div>

        <div class="split-right-stack">
          <div class="split-pane">
            <div class="pane-header">
              <span class="pane-header-left">${ICONS.globe}<span>${escapeHtml(tr.splitBrowserTitle)}</span></span>
              <span style="font-size:10.5px;color:${approved ? 'var(--success)' : 'var(--muted-foreground)'};">${approved ? 'Agent synced' : 'WebContentsView'}</span>
            </div>
            <div class="browser-toolbar">
              <button class="btn btn-sm" id="btn-nav-example" style="height:22px;padding:0 7px;font-size:11px;">example.com</button>
              <button class="btn btn-sm" id="btn-nav-iana" style="height:22px;padding:0 7px;font-size:11px;">iana.org</button>
              <div class="browser-url">${escapeHtml(state.browserUrl)}</div>
            </div>
            <div class="browser-page">
              ${
                state.browserUrl.includes('iana')
                  ? `<h3>Example Domains · IANA</h3><p style="color:var(--muted-foreground);margin:0;">As described in RFC 2606 and RFC 6761, a number of domains such as <code>example.com</code> are maintained for documentation and interactive testing.</p>`
                  : `<h3>Example Domain</h3><p style="color:var(--muted-foreground);margin:0 0 8px;">This domain is for use in illustrative examples in documents. In Pig, agents can click elements, read DOM text, capture screenshots, and collect your visual annotations.</p><button class="btn btn-sm" id="btn-browser-more">More information →</button>`
              }
            </div>
          </div>

          <div class="split-pane">
            <div class="pane-header">
              <span class="pane-header-left">${ICONS.terminal}<span>${escapeHtml(tr.splitTermTitle)}</span></span>
              <span style="font-size:10.5px;">xterm.js · node-pty</span>
            </div>
            <div class="terminal-body">
              <div><span class="term-prompt">~/Code/pig · main</span></div>
              ${
                state.terminalLines.length > 0
                  ? state.terminalLines.map((line) => `<div>${escapeHtml(line)}</div>`).join('')
                  : `<div style="color:var(--muted-foreground);">$ ${state.lang === 'zh' ? '# 等待左侧权限审批后执行命令…' : '# waiting for approval on the left pane…'} <span class="term-cursor"></span></div>`
              }
              ${state.terminalLines.length > 0 ? `<div style="margin-top:4px;">$ <span class="term-cursor"></span></div>` : ''}
            </div>
          </div>
        </div>
      </div>
    `;

    center.querySelectorAll('[data-approve]').forEach((b) => {
      b.addEventListener('click', () => handleApproval(b.dataset.approve));
    });
    $('btn-replay-approval')?.addEventListener('click', () => {
      state.approvalState = 'pending';
      state.browserUrl = 'https://example.com';
      state.terminalLines = [];
      render();
    });
    $('btn-nav-example')?.addEventListener('click', () => {
      state.browserUrl = 'https://example.com';
      render();
    });
    $('btn-nav-iana')?.addEventListener('click', () => {
      state.browserUrl = 'https://www.iana.org/help/example-domains';
      render();
    });
    $('btn-browser-more')?.addEventListener('click', () => {
      state.browserUrl = 'https://www.iana.org/help/example-domains';
      render();
    });
  }

  function handleApproval(choice) {
    if (choice === 'deny') {
      state.approvalState = 'denied';
      state.terminalLines = [];
      render();
      return;
    }
    state.approvalState = 'approved';
    state.browserUrl = 'https://www.iana.org/help/example-domains';
    state.terminalLines = [
      "$ printf 'Pig workspace: '; pwd && echo 'Browser & Terminal ready!'",
      'Pig workspace: /Users/you/Code/pig',
      'Browser & Terminal ready!'
    ];
    render();
  }

  // ---------- Kanban Board ----------
  function renderKanban(center) {
    const tr = t();
    const order = ['backlog', 'todo', 'doing', 'done'];
    const filtered = state.kanbanCards.filter((c) => state.kanbanFilter === 'all' || c.project === state.kanbanFilter);

    center.innerHTML = `
      <div class="kanban-board">
        ${tr.kanbanCols
          .map((col, colIdx) => {
            const cards = filtered.filter((c) => c.status === col.id);
            const nextStatus = order[(colIdx + 1) % order.length];
            return `
              <div class="kanban-col">
                <div class="kanban-col-head">
                  <span>${escapeHtml(col.label)}</span>
                  <span class="kanban-count">${cards.length}</span>
                </div>
                <div class="kanban-cards">
                  ${cards
                    .map(
                      (card) => `
                      <div class="kanban-card">
                        <div class="kanban-card-title">${escapeHtml(state.lang === 'zh' ? card.titleZh : card.titleEn)}</div>
                        <div class="kanban-card-meta">
                          <span>${escapeHtml(card.project)}</span>
                          <button class="kanban-move-btn" data-move-card="${card.id}" data-next="${nextStatus}">${escapeHtml(tr.kanbanMoveNext)}</button>
                        </div>
                      </div>`
                    )
                    .join('')}
                </div>
              </div>`;
          })
          .join('')}
      </div>
    `;

    center.querySelectorAll('[data-move-card]').forEach((b) => {
      b.addEventListener('click', () => {
        const card = state.kanbanCards.find((c) => c.id === b.dataset.moveCard);
        if (card) {
          card.status = b.dataset.next;
          render();
        }
      });
    });
  }

  // ---------- Settings View (Appearance / Persona & Mood / Permissions / Shortcuts) ----------
  function moodPreviewText() {
    const { valence, arousal, energy } = state.mood;
    if (state.lang === 'zh') {
      if (energy < 0.3) return '「精力偏低，我先简明扼要把核心改动列出来，直接上代码。」';
      if (valence >= 0.35 && arousal >= 0.5) return '「状态拉满！刚把 Liquid Glass 和分屏骨架都理顺了，接下来要不要直接冲下一个特性？」';
      if (valence < -0.15) return '「有点闷，但我还是先把边界条件和单测稳稳查完，不会漏掉问题。」';
      return '「节奏很稳。按当前需求拆成两步来做，我先确认接口契约再动手。」';
    }
    if (energy < 0.3) return '“Running low on battery—keeping it concise and jumping straight to the diff.”';
    if (valence >= 0.35 && arousal >= 0.5) return '“Feeling sharp! Liquid Glass and split panes are dialed in—ready to ship the next feature?”';
    if (valence < -0.15) return '“Bit gloomy today, still double-checking every edge case and test before touching code.”';
    return '“Steady focus. Breaking this into two clean steps—contract first, implementation next.”';
  }

  function renderSettings(center) {
    const tr = t();
    let bodyHtml = '';

    if (state.settingsTab === 'appearance') {
      bodyHtml = `
        <div class="settings-header">
          <h2>${escapeHtml(tr.surfaceTitle)}</h2>
          <p>${escapeHtml(tr.surfaceDesc)}</p>
        </div>
        <div class="settings-card">
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;">
            <div style="display:flex;gap:8px;">
              <button class="btn ${state.surface === 'glass' ? 'btn-primary' : ''}" data-set-surface="glass">${ICONS.droplet}<span>Liquid Glass</span></button>
              <button class="btn ${state.surface === 'solid' ? 'btn-primary' : ''}" data-set-surface="solid"><span>Solid</span></button>
            </div>
            <div style="display:flex;gap:8px;">
              <button class="btn ${!state.dark ? 'btn-primary' : ''}" data-set-dark="0">${ICONS.sun}<span>${state.lang === 'zh' ? '浅色' : 'Light'}</span></button>
              <button class="btn ${state.dark ? 'btn-primary' : ''}" data-set-dark="1">${ICONS.moon}<span>${state.lang === 'zh' ? '深色' : 'Dark'}</span></button>
            </div>
          </div>
        </div>
        <div class="settings-card">
          <div style="font-size:13px;font-weight:600;margin-bottom:4px;">${escapeHtml(tr.paletteTitle)}</div>
          <p style="margin:0 0 8px;font-size:12px;color:var(--muted-foreground);">${escapeHtml(tr.paletteDesc)}</p>
          <div class="palette-grid">
            ${PALETTES.map(
              (p) => `
              <button class="palette-btn ${state.palette === p.id ? 'active' : ''}" data-set-palette="${p.id}">
                <span class="palette-swatch" style="background:${state.dark ? p.bgDark : p.bgLight};">
                  <span class="palette-swatch-dot" style="background:${state.dark ? p.accentDark : p.accentLight};"></span>
                </span>
                <span>${p.name}</span>
              </button>`
            ).join('')}
          </div>
        </div>
      `;
    } else if (state.settingsTab === 'persona') {
      bodyHtml = `
        <div class="settings-header">
          <h2>${escapeHtml(tr.moodTitle)}</h2>
          <p>${escapeHtml(tr.moodDesc)}</p>
        </div>
        <div class="settings-card">
          <div style="font-size:12px;color:var(--muted-foreground);margin-bottom:6px;">${state.lang === 'zh' ? '当前语气预览' : 'Live Tone Preview'}</div>
          <div id="mood-preview" style="font-size:13.5px;line-height:1.6;padding:10px 12px;border-radius:10px;background:color-mix(in srgb, var(--primary) 10%, transparent);margin-bottom:14px;">
            ${escapeHtml(moodPreviewText())}
          </div>
          <div class="mood-row">
            <div class="mood-row-head"><span>${escapeHtml(tr.valence)}</span><span id="val-valence">${state.mood.valence.toFixed(2)}</span></div>
            <input class="mood-slider" id="sl-valence" type="range" min="-1" max="1" step="0.05" value="${state.mood.valence}" />
            <div class="mood-scale"><span>-1</span><span>+1</span></div>
          </div>
          <div class="mood-row">
            <div class="mood-row-head"><span>${escapeHtml(tr.arousal)}</span><span id="val-arousal">${state.mood.arousal.toFixed(2)}</span></div>
            <input class="mood-slider" id="sl-arousal" type="range" min="0" max="1" step="0.05" value="${state.mood.arousal}" />
            <div class="mood-scale"><span>0</span><span>1</span></div>
          </div>
          <div class="mood-row">
            <div class="mood-row-head"><span>${escapeHtml(tr.energy)}</span><span id="val-energy">${state.mood.energy.toFixed(2)}</span></div>
            <input class="mood-slider" id="sl-energy" type="range" min="0" max="1" step="0.05" value="${state.mood.energy}" />
            <div class="mood-scale"><span>0</span><span>1</span></div>
          </div>
        </div>
        <div class="settings-card" style="font-size:12.5px;line-height:1.6;color:var(--muted-foreground);">
          <strong style="color:var(--foreground);">SOUL.md & USER.md · Observational Memory · Dream</strong><br />
          ${
            state.lang === 'zh'
              ? '观测记忆会在后台自动提炼长对话要点并在临近上下文上限时压缩历史；长期记忆通过 Markdown 笔记沉淀跨会话知识，配合 Dream 一键归类、去重与体检。'
              : 'Observational Memory distills long threads in the background near context limits; Long-Term Memory persists cross-session Markdown notes with auditable Dream consolidation.'
          }
        </div>
      `;
    } else if (state.settingsTab === 'permissions') {
      bodyHtml = `
        <div class="settings-header">
          <h2>${escapeHtml(tr.permTitle)}</h2>
          <p>Powered by <code>@anthropic-ai/sandbox-runtime</code> (macOS Seatbelt / Linux Bubblewrap · Windows approval-gated)</p>
        </div>
        ${tr.permModes
          .map(
            (m) => `
            <div class="settings-card" style="cursor:pointer;border-color:${state.permMode === m.id ? 'var(--primary)' : ''};" data-set-perm="${m.id}">
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
                <strong style="font-size:13px;">${escapeHtml(m.name)}</strong>
                ${state.permMode === m.id ? `<span class="version-pill">${state.lang === 'zh' ? '当前选中' : 'Active'}</span>` : ''}
              </div>
              <p style="margin:0;font-size:12.5px;line-height:1.55;color:var(--muted-foreground);">${escapeHtml(m.desc)}</p>
            </div>`
          )
          .join('')}
      `;
    } else {
      const rows = [
        [state.lang === 'zh' ? '切换左侧边栏' : 'Toggle left sidebar', '⌘E', 'Ctrl+E'],
        [state.lang === 'zh' ? '切换右侧面板' : 'Toggle right panel', '⌘⇧E', 'Ctrl+Shift+E'],
        [state.lang === 'zh' ? '切换 Bot 舞台' : 'Toggle Bot stage', '⌘⇧B', 'Ctrl+Shift+B'],
        [state.lang === 'zh' ? '切换看板' : 'Toggle Kanban board', '⌘⇧K', 'Ctrl+Alt+K'],
        [state.lang === 'zh' ? '打开设置' : 'Open Settings', '⌘,', 'Ctrl+,'],
        [state.lang === 'zh' ? '聚焦输入框' : 'Focus composer', '⌘L', 'Ctrl+L']
      ];
      bodyHtml = `
        <div class="settings-header">
          <h2>${state.lang === 'zh' ? '默认快捷键' : 'Default Keyboard Shortcuts'}</h2>
          <p>${state.lang === 'zh' ? '本演示网页也支持直接按上述快捷键体验切换。' : 'These shortcuts also work live right here in this interactive preview.'}</p>
        </div>
        <div class="settings-card">
          <table class="shortcut-table">
            <thead><tr><th>${state.lang === 'zh' ? '操作' : 'Action'}</th><th>macOS</th><th>Windows / Linux</th></tr></thead>
            <tbody>
              ${rows.map(([a, m, w]) => `<tr><td>${escapeHtml(a)}</td><td><span class="kbd">${m}</span></td><td><span class="kbd">${w}</span></td></tr>`).join('')}
            </tbody>
          </table>
        </div>
      `;
    }

    center.innerHTML = `<div class="center-scroll"><div class="settings-wrap">${bodyHtml}</div></div>`;

    center.querySelectorAll('[data-set-surface]').forEach((b) => {
      b.addEventListener('click', () => {
        state.surface = b.dataset.setSurface;
        applyThemeAttrs();
        render();
      });
    });
    center.querySelectorAll('[data-set-dark]').forEach((b) => {
      b.addEventListener('click', () => {
        state.dark = b.dataset.setDark === '1';
        applyThemeAttrs();
        render();
      });
    });
    center.querySelectorAll('[data-set-palette]').forEach((b) => {
      b.addEventListener('click', () => {
        state.palette = b.dataset.setPalette;
        applyThemeAttrs();
        render();
      });
    });
    center.querySelectorAll('[data-set-perm]').forEach((card) => {
      card.addEventListener('click', () => {
        state.permMode = card.dataset.setPerm;
        render();
      });
    });

    ['valence', 'arousal', 'energy'].forEach((axis) => {
      const sl = $(`sl-${axis}`);
      if (!sl) return;
      sl.addEventListener('input', () => {
        state.mood[axis] = parseFloat(sl.value);
        const valEl = $(`val-${axis}`);
        if (valEl) valEl.textContent = state.mood[axis].toFixed(2);
        const preview = $('mood-preview');
        if (preview) preview.textContent = moodPreviewText();
      });
    });
  }

  // ---------- Download Tab ----------
  function renderDownloadTab(center) {
    const tr = t();
    const rel = state.release;
    const isWin = state.client.os === 'win';
    const isMac = state.client.os === 'mac';
    const xattrCmd = 'xattr -cr /Applications/Pig.app';
    const devCmd = isWin
      ? `git clone https://github.com/${REPO}.git; cd pig; bun install; Remove-Item Env:PIG_DIR -ErrorAction SilentlyContinue; bun run dev`
      : `git clone https://github.com/${REPO}.git && cd pig && bun install && env -u PIG_DIR bun run dev`;

    const macArmCard = { os: 'mac', arch: 'arm64', title: tr.dlArmTitle, desc: tr.dlArmDesc, url: rel.armUrl, btn: tr.dlBtn, name: rel.armName };
    const macX64Card = { os: 'mac', arch: 'x64', title: tr.dlX64Title, desc: tr.dlX64Desc, url: rel.x64Url, btn: tr.dlBtn, name: rel.x64Name };
    const winX64Card = { os: 'win', arch: 'x64', title: tr.dlWinX64Title, desc: tr.dlWinX64Desc, url: rel.winX64Url, btn: tr.dlWinBtn, name: rel.winX64Name };
    const winArmCard = { os: 'win', arch: 'arm64', title: tr.dlWinArmTitle, desc: tr.dlWinArmDesc, url: rel.winArmUrl, btn: tr.dlWinBtn, name: rel.winArmName };

    const macCards = isMac && state.client.arch === 'x64' ? [macX64Card, macArmCard] : [macArmCard, macX64Card];
    const winCards = isWin && state.client.arch === 'arm64' ? [winArmCard, winX64Card] : [winX64Card, winArmCard];

    const renderCard = (card) => {
      const isRec = card.os === state.client.os && card.arch === state.client.arch;
      return `
        <div class="download-card ${isRec ? 'recommended' : ''}">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <strong style="font-size:14px;">${escapeHtml(card.title)}</strong>
            <div style="display:flex;align-items:center;gap:6px;">
              ${isRec ? `<span class="rec-pill">${escapeHtml(tr.dlRecommended)}</span>` : ''}
              <span class="version-pill">${escapeHtml(card.arch)}</span>
            </div>
          </div>
          <p style="margin:0;font-size:12px;color:var(--muted-foreground);">${escapeHtml(card.desc)}</p>
          <a class="btn ${isRec ? 'btn-primary' : ''}" href="${escapeHtml(card.url)}" target="_blank" rel="noreferrer" style="margin-top:6px;">
            ${ICONS.download}<span>${escapeHtml(card.btn)} · ${escapeHtml(card.name)}</span>
          </a>
        </div>
      `;
    };

    const macSection = `
      <div class="download-group-label"><span>${escapeHtml(tr.dlMacSection)}</span></div>
      <div class="download-grid">${macCards.map(renderCard).join('')}</div>
    `;

    const winSection = `
      <div class="download-group-label"><span>${escapeHtml(tr.dlWinSection)}</span></div>
      <div class="download-grid">${winCards.map(renderCard).join('')}</div>
    `;

    const macFirstLaunch = `
      <div class="settings-card">
        <div style="font-size:13px;font-weight:600;margin-bottom:6px;">${escapeHtml(tr.dlFirstLaunchTitle)}</div>
        <p style="margin:0 0 8px;font-size:12.5px;line-height:1.55;color:var(--muted-foreground);">${escapeHtml(tr.dlFirstLaunchDesc)}</p>
        <div class="code-copy-box">
          <code>${escapeHtml(xattrCmd)}</code>
          <button class="btn btn-sm" id="btn-copy-xattr">${ICONS.copy}<span>${state.lang === 'zh' ? '复制' : 'Copy'}</span></button>
        </div>
      </div>
    `;

    const winFirstLaunch = `
      <div class="settings-card">
        <div style="font-size:13px;font-weight:600;margin-bottom:6px;">${escapeHtml(tr.dlWinFirstLaunchTitle)}</div>
        <p style="margin:0;font-size:12.5px;line-height:1.55;color:var(--muted-foreground);">${escapeHtml(tr.dlWinFirstLaunchDesc)}</p>
      </div>
    `;

    center.innerHTML = `
      <div class="center-scroll">
        <div class="download-wrap">
          <div style="display:flex;align-items:center;gap:14px;margin-bottom:14px;">
            <div class="hero-icon-wrap" style="width:52px;height:52px;">
              <img src="${iconPath()}" alt="Pig" style="width:40px;height:40px;" />
            </div>
            <div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <h2 style="margin:0;font-size:19px;">${escapeHtml(tr.dlTitle)}</h2>
                <span class="version-pill">${escapeHtml(rel.tag)}</span>
                ${rel.publishedAt ? `<span style="font-size:11.5px;color:var(--muted-foreground);">${escapeHtml(rel.publishedAt)}</span>` : ''}
              </div>
              <p style="margin:3px 0 0;font-size:12.5px;color:var(--muted-foreground);">MIT License · macOS 13+ / Windows 10+ · Pi Coding Agent SDK</p>
            </div>
          </div>

          <div class="status-banner" style="background:var(--warning-background);color:var(--warning);margin-bottom:14px;">
            <span>${escapeHtml(tr.dlWarn)}</span>
          </div>

          ${isWin ? winSection + macSection : macSection + winSection}

          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px;">
            <a class="btn btn-sm" href="${escapeHtml(rel.sumsUrl)}" target="_blank" rel="noreferrer">${escapeHtml(tr.dlChecksums)}</a>
            <a class="btn btn-sm" href="${escapeHtml(rel.htmlUrl)}" target="_blank" rel="noreferrer">${escapeHtml(tr.dlAllReleases)}</a>
          </div>

          ${isWin ? winFirstLaunch + macFirstLaunch : macFirstLaunch + winFirstLaunch}

          <div class="settings-card">
            <div style="font-size:13px;font-weight:600;margin-bottom:6px;">${escapeHtml(tr.dlDevTitle)}</div>
            <div class="code-copy-box">
              <code>${escapeHtml(devCmd)}</code>
              <button class="btn btn-sm" id="btn-copy-dev">${ICONS.copy}<span>${state.lang === 'zh' ? '复制' : 'Copy'}</span></button>
            </div>
          </div>
        </div>
      </div>
    `;

    $('btn-copy-xattr')?.addEventListener('click', () => copyText(xattrCmd));
    $('btn-copy-dev')?.addEventListener('click', () => copyText(devCmd));
  }

  // ---------- File / README Preview Tab ----------
  function renderFileTab(center, filePath) {
    const file = REPO_FILES[filePath] || REPO_FILES['README.md'];
    const isMd = filePath.endsWith('.md');

    center.innerHTML = `
      <div class="file-header-bar">
        <span style="display:flex;align-items:center;gap:6px;font-weight:540;">${ICONS.file}<span>${escapeHtml(filePath)}</span></span>
        <div style="display:flex;gap:6px;">
          ${isMd ? `<button class="btn btn-sm" id="btn-toggle-md">${state.readmeSource ? (state.lang === 'zh' ? '预览' : 'Preview') : (state.lang === 'zh' ? '源码' : 'Source')}</button>` : ''}
          <a class="btn btn-sm" href="https://github.com/${REPO}/blob/main/${encodeURIComponent(filePath).replace(/%2F/g, '/')}" target="_blank" rel="noreferrer">GitHub ↗</a>
        </div>
      </div>
      <div class="center-scroll">
        <div class="chat-col">
          ${
            isMd && !state.readmeSource
              ? `
            <div class="assistant-prose">
              <div style="display:flex;align-items:center;gap:12px;margin-bottom:14px;">
                <img src="${iconPath()}" width="48" height="48" alt="Pig" />
                <div>
                  <h2 style="margin:0 0 2px;">Pig ${escapeHtml(state.release.tag)}</h2>
                  <div style="font-size:12px;color:var(--muted-foreground);">MIT · Powered by Pi Coding Agent SDK</div>
                </div>
              </div>
              <p>${escapeHtml(t().heroDesc)}</p>
              <ul>
                <li><strong>${state.lang === 'zh' ? '多项目空间与并行 Git Worktree' : 'Spaces & Parallel Git Worktrees'}</strong> — ${state.lang === 'zh' ? '同仓库多分支并行开会话，工作树隔离互不踩脚。' : 'Isolate parallel agent branches without stepping on each other.'}</li>
                <li><strong>${state.lang === 'zh' ? '分屏终端与原生浏览器' : 'Split Terminal & Native Browser'}</strong> — ${state.lang === 'zh' ? '支持 @ 引用终端/浏览器标签和元素行内标注。' : 'Mention open terminal & browser tabs with @ and send visual annotations.'}</li>
                <li><strong>${state.lang === 'zh' ? '独立数据目录 (~/.pig)' : 'Isolated Storage (~/.pig)'}</strong> — ${state.lang === 'zh' ? '登录态、模型、会话与 Skills 完全与独立 Pi CLI 隔离。' : 'Keeps sessions, models, auth, and skills completely separate from ~/.pi/agent.'}</li>
                <li><strong>${state.lang === 'zh' ? '三档权限与系统级沙箱' : '3-Mode Permissions & OS Sandbox'}</strong> — <code>default</code> / <code>read-only</code> / <code>full-access</code>.</li>
              </ul>
              <div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap;">
                <button class="btn btn-primary" id="md-dl-btn">${ICONS.download}<span>${escapeHtml(t().downloadMac)}</span></button>
                <a class="btn" href="https://github.com/${REPO}" target="_blank" rel="noreferrer">${escapeHtml(t().github)}</a>
              </div>
            </div>`
              : `<pre class="file-source-pre">${escapeHtml(file.content)}</pre>`
          }
        </div>
      </div>
    `;

    $('btn-toggle-md')?.addEventListener('click', () => {
      state.readmeSource = !state.readmeSource;
      render();
    });
    $('md-dl-btn')?.addEventListener('click', openDownloadTab);
  }

  // ---------- Dedicated Bot Stage ----------
  function buildBotReply(prompt) {
    const q = prompt.toLowerCase();
    const zh = state.lang === 'zh';
    if (q.includes('下载') || q.includes('download') || q.includes('安装') || q.includes('install') || q.includes('dmg') || q.includes('exe')) {
      return {
        text: zh
          ? `最新版本是 <strong>${escapeHtml(state.release.tag)}</strong>，同时提供 macOS（Apple Silicon <code>arm64</code> / Intel <code>x64</code> DMG）与 Windows（<code>x64</code> / <code>arm64</code> NSIS 安装包）。点下方按钮即可前往下载页查看安装说明。`
          : `The latest release is <strong>${escapeHtml(state.release.tag)}</strong>, shipping macOS (Apple Silicon <code>arm64</code> / Intel <code>x64</code> DMGs) and Windows (<code>x64</code> / <code>arm64</code> NSIS setups). Jump to the Download tab below.`,
        cta: { label: t().downloadMac, action: 'download' }
      };
    }
    if (q.includes('xattr') || q.includes('公证') || q.includes('损坏') || q.includes('notar')) {
      return {
        text: zh
          ? '目前 GitHub Releases 自动编译的包采用 ad-hoc 签名、尚未经过 Apple 公证，浏览器下载会带上隔离标记。把 <code>Pig.app</code> 拖入「应用程序」后运行一次 <code>xattr -cr /Applications/Pig.app</code> 即可正常打开。'
          : 'CI releases are ad-hoc signed and not Apple-notarized yet. After moving <code>Pig.app</code> to <code>/Applications</code>, clear the browser quarantine attribute once with <code>xattr -cr /Applications/Pig.app</code>.',
        cta: { label: zh ? '复制 xattr 命令' : 'Copy xattr command', action: 'copy-xattr' }
      };
    }
    if (q.includes('pi') || q.includes('cli') || q.includes('配置') || q.includes('isolat')) {
      return {
        text: zh
          ? 'Pig 的 Pi SDK 数据全部独立保存在 <code>~/.pig/agent/</code>（开发模式为 <code>&lt;repo&gt;/.pig</code>），<strong>完全不与独立 Pi CLI 的 <code>~/.pi/agent/</code> 共用</strong>，也不会自动加载外部 CLI packages/extensions。'
          : 'All Pig SDK state (auth, models, sessions, skills) lives strictly under <code>~/.pig/agent/</code> (dev: <code>.pig</code>), completely isolated from standalone Pi CLI (<code>~/.pi/agent</code>).',
        cta: { label: 'README.md', action: 'readme' }
      };
    }
    if (q.includes('主题') || q.includes('theme') || q.includes('glass') || q.includes('配色')) {
      return {
        text: zh
          ? 'Pig 内置 Liquid Glass 原生液态玻璃与 Solid 实色两种材质，以及 8 套内置配色（Pig、Everforest、Catppuccin、Tokyo Night、Gruvbox、Nord、Rosé Pine、One），还支持导入自定义 JSON 主题。'
          : 'Pig ships with Liquid Glass + Solid surface styles and 8 built-in palettes (Pig, Everforest, Catppuccin, Tokyo Night, Gruvbox, Nord, Rosé Pine, One), plus custom theme JSON import.',
        cta: { label: zh ? '去外观设置实时切换' : 'Open Appearance Settings', action: 'appearance' }
      };
    }
    if (q.includes('windows')) {
      return {
        text: zh
          ? 'Pig 现已支持 <strong>Windows 10 / 11</strong>（提供 <code>x64</code> 与 <code>arm64</code> 向导安装包），支持原生标题栏与 Windows 11 Mica Alt 玻璃材质，无 Git / Git Bash 时自动使用内置 PowerShell，权限采用路径与按命令审批门控模式。'
          : 'Pig now supports <strong>Windows 10 / 11</strong> (<code>x64</code> and <code>arm64</code> guided NSIS installers) with native titlebar overlay, Windows 11 Mica Alt glass, built-in PowerShell fallback when Git Bash is absent, and approval-gated permissions.',
        cta: { label: t().downloadMac, action: 'download' }
      };
    }
    if (q.includes('linux')) {
      return {
        text: zh
          ? '坦诚说明：目前 macOS 与 Windows 已支持并提供安装包，但 Linux 版本虽然在配置里保留了 AppImage / deb 打包目标，仍<strong>尚未实机测试</strong>，欢迎提 Issue 或 PR 一起完善。'
          : 'Honest heads-up: macOS and Windows are supported with CI installers, while Linux AppImage / deb targets remain untested—issues and PRs are welcome!',
        cta: { label: t().github, action: 'github' }
      };
    }
    return {
      text: zh
        ? '在真实 Pig 里，Bot 可以直接通过 <span class="mention-chip">@项目</span> 在隔离的 Git Worktree 里后台写代码、发完活推送通知，还能对话调整应用设置。你可以试试分屏沙箱演示，或者直接下载 macOS / Windows 桌面版体验！'
        : 'In the real Pig desktop app, Bot dispatches async tasks across projects in isolated Git worktrees, notifies you on completion, and can even adjust app settings via conversation.',
      cta: { label: t().trySplit, action: 'split' }
    };
  }

  function pushBotExchange(prompt) {
    state.botMessages.push({ role: 'user', text: prompt });
    state.botMessages.push({ role: 'bot', ...buildBotReply(prompt) });
  }

  function renderBotStage() {
    const stage = $('bot-stage');
    const body = stage.parentElement;
    if (body) body.classList.toggle('bot-active', state.botOpen);
    stage.classList.toggle('open', state.botOpen);
    stage.setAttribute('aria-hidden', String(!state.botOpen));
    if (!state.botOpen) return;

    const tr = t();
    stage.innerHTML = `
      <div class="file-header-bar" style="height:40px;padding:0 16px;">
        <span style="display:flex;align-items:center;gap:8px;font-weight:600;">
          ${ICONS.botClover}
          <span>${escapeHtml(tr.botTitle)}</span>
        </span>
        <button class="btn btn-sm" id="btn-bot-close">${ICONS.back}<span>${escapeHtml(tr.botBack)}</span></button>
      </div>
      <div class="center-scroll" id="bot-scroll">
        <div class="chat-col">
          <div class="bot-msg-row">
            <span style="margin-top:4px;flex-shrink:0;">${ICONS.botClover}</span>
            <div class="bot-msg-card">
              <p style="margin:0 0 8px;">${tr.botIntro1}</p>
              <p style="margin:0;color:var(--muted-foreground);">${tr.botIntro2}</p>
            </div>
          </div>

          ${state.botMessages
            .map((msg, idx) =>
              msg.role === 'user'
                ? `<div class="user-bubble-row"><div class="user-bubble">${escapeHtml(msg.text)}</div></div>`
                : `<div class="bot-msg-row">
                     <span style="margin-top:4px;flex-shrink:0;">${ICONS.botClover}</span>
                     <div class="bot-msg-card">
                       <div>${msg.text}</div>
                       ${msg.cta ? `<div style="margin-top:10px;"><button class="btn btn-primary btn-sm" data-bot-cta="${idx}">${escapeHtml(msg.cta.label)}</button></div>` : ''}
                     </div>
                   </div>`
            )
            .join('')}
        </div>
      </div>
      <div class="composer-dock">
        <div class="composer-box">
          <div class="composer-input-row">
            <input id="bot-input" class="composer-input" type="text" placeholder="${escapeHtml(tr.botPlaceholder)}" />
          </div>
          <div class="composer-bar">
            <div class="composer-chips">
              ${tr.botQuick.map((q) => `<button class="composer-pill" data-bot-q="${escapeHtml(q)}">${escapeHtml(q)}</button>`).join('')}
            </div>
            <button id="bot-send" class="send-orb" type="button" aria-label="Send">${ICONS.send}</button>
          </div>
        </div>
      </div>
    `;

    $('btn-bot-close').addEventListener('click', () => {
      state.botOpen = false;
      render();
    });
    const sendBot = (text) => {
      const val = (text || '').trim();
      if (!val) return;
      pushBotExchange(val);
      renderBotStage();
      const sc = $('bot-scroll');
      if (sc) sc.scrollTop = sc.scrollHeight;
    };
    const inp = $('bot-input');
    $('bot-send').addEventListener('click', () => sendBot(inp.value));
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) sendBot(inp.value);
    });
    stage.querySelectorAll('[data-bot-q]').forEach((b) => {
      b.addEventListener('click', () => sendBot(b.dataset.botQ));
    });
    stage.querySelectorAll('[data-bot-cta]').forEach((b) => {
      b.addEventListener('click', () => {
        const msg = state.botMessages[Number(b.dataset.botCta)];
        const act = msg?.cta?.action;
        if (act === 'copy-xattr') {
          copyText('xattr -cr /Applications/Pig.app');
          return;
        }
        if (act === 'github') {
          window.open(`https://github.com/${REPO}`, '_blank', 'noopener,noreferrer');
          return;
        }
        state.botOpen = false;
        if (act === 'download') { state.mode = 'workspace'; state.activeTab = 'download'; }
        else if (act === 'split') { state.mode = 'workspace'; state.activeTab = 'split'; }
        else if (act === 'readme') { state.mode = 'workspace'; state.activeTab = 'readme'; }
        else if (act === 'appearance') { state.mode = 'settings'; state.settingsTab = 'appearance'; }
        render();
      });
    });
  }

  // ---------- Helpers & Global Controls ----------
  function openDownloadTab() {
    state.botOpen = false;
    state.mode = 'workspace';
    state.activeTab = 'download';
    render();
  }

  function openFileTab(filePath) {
    state.botOpen = false;
    state.mode = 'workspace';
    state.activeTab = filePath === 'README.md' ? 'readme' : `file:${filePath}`;
    if (window.innerWidth <= 1080) state.rightOpen = false;
    render();
  }

  function toggleSurfaceStyle() {
    state.surface = state.surface === 'glass' ? 'solid' : 'glass';
    applyThemeAttrs();
    showToast(state.surface === 'glass' ? t().toastGlass : t().toastSolid);
    render();
  }

  function render() {
    applyThemeAttrs();
    renderHeader();
    renderLeftRail();
    renderRightRail();
    renderCenter();
    renderBotStage();
  }

  // ---------- Wire Top-Level Events & Shortcuts ----------
  $('tl-close').addEventListener('click', () => {
    state.botOpen = false;
    state.mode = 'workspace';
    state.activeTab = 'welcome';
    state.approvalState = 'pending';
    state.browserUrl = 'https://example.com';
    state.terminalLines = [];
    state.candyCount = 0;
    state.fireworksLaunched = false;
    state.botMessages = [];
    showToast(t().toastReset);
    render();
  });
  $('tl-min').addEventListener('click', toggleSurfaceStyle);
  $('tl-max').addEventListener('click', () => {
    state.fullscreen = !state.fullscreen;
    $('desktop-stage').classList.toggle('is-fullscreen', state.fullscreen);
  });

  $('btn-left-toggle').addEventListener('click', () => {
    state.leftOpen = !state.leftOpen;
    renderLeftRail();
    renderHeader();
  });
  $('mobile-backdrop').addEventListener('click', () => {
    if (window.innerWidth <= 820) state.leftOpen = false;
    if (window.innerWidth <= 1080) state.rightOpen = false;
    renderLeftRail();
    renderRightRail();
    renderHeader();
  });
  $('btn-right-toggle').addEventListener('click', () => {
    if (state.botOpen || state.mode !== 'workspace') {
      state.botOpen = false;
      state.mode = 'workspace';
      state.rightOpen = true;
      render();
      return;
    }
    state.rightOpen = !state.rightOpen;
    if (state.rightOpen && window.innerWidth <= 820) state.leftOpen = false;
    renderLeftRail();
    renderRightRail();
    renderHeader();
  });
  $('btn-kanban-toggle').addEventListener('click', () => {
    state.botOpen = false;
    state.mode = state.mode === 'kanban' ? 'workspace' : 'kanban';
    render();
  });
  $('btn-bot-toggle').addEventListener('click', () => {
    state.botOpen = !state.botOpen;
    if (state.botOpen && window.innerWidth <= 820) state.leftOpen = false;
    render();
  });
  $('btn-download-cta').addEventListener('click', openDownloadTab);
  $('btn-lang').addEventListener('click', () => {
    state.lang = state.lang === 'zh' ? 'en' : 'zh';
    try { localStorage.setItem('pig-web-lang', state.lang); } catch {}
    render();
  });
  $('btn-theme-mode').addEventListener('click', () => {
    state.dark = !state.dark;
    render();
  });

  window.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName) || '';
    const typing = tag === 'INPUT' || tag === 'TEXTAREA';
    const mod = e.metaKey || e.ctrlKey;

    if (mod && !e.shiftKey && e.key.toLowerCase() === 'e') {
      e.preventDefault();
      state.leftOpen = !state.leftOpen;
      render();
      return;
    }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'e') {
      e.preventDefault();
      state.rightOpen = !state.rightOpen;
      render();
      return;
    }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      state.botOpen = !state.botOpen;
      render();
      return;
    }
    if (mod && (e.shiftKey || e.altKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      state.botOpen = false;
      state.mode = state.mode === 'kanban' ? 'workspace' : 'kanban';
      render();
      return;
    }
    if (mod && e.key === ',') {
      e.preventDefault();
      state.botOpen = false;
      state.mode = state.mode === 'settings' ? 'workspace' : 'settings';
      render();
      return;
    }
    if (mod && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      const el = state.botOpen ? $('bot-input') : $('welcome-composer');
      if (el) el.focus();
      return;
    }
    if (!typing && state.mode === 'workspace' && !state.botOpen && state.activeTab === 'split' && state.approvalState === 'pending') {
      if (e.key === '1') handleApproval('once');
      else if (e.key === '2') handleApproval('session');
      else if (e.key === '3') handleApproval('deny');
    }
  });

  let lastSpaceSwipeAt = 0;
  $('left-rail-scroll').addEventListener(
    'wheel',
    (e) => {
      if (state.mode !== 'workspace') return;
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) || Math.abs(e.deltaX) < 18) return;
      const now = Date.now();
      if (now - lastSpaceSwipeAt < 380) return;
      const nextSpace = e.deltaX > 0 ? Math.min(1, state.activeSpace + 1) : Math.max(0, state.activeSpace - 1);
      if (nextSpace === state.activeSpace) return;
      e.preventDefault();
      lastSpaceSwipeAt = now;
      state.spaceSlideDir = nextSpace > state.activeSpace ? 'right' : 'left';
      state.activeSpace = nextSpace;
      renderLeftRail();
    },
    { passive: false }
  );

  render();
  refineClientEnv();
  fetchLatestRelease();
})();
