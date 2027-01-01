'use strict';
/**
 * renderer.js — 渲染进程(纯 SSH/SFTP 终端版)
 * 会话列表(SQLite)→ 双击 → 建标签 + xterm 终端 → SSH 直连
 */

/* global XTerm, XTermAddonFit, Terminal, FitAddon */

// ---- xterm 全局兼容 ----
// 不同版本/构建的浏览器全局名不一样,这里统一归一成"类":
//   xterm 5.3:   window.Terminal(类)   window.FitAddon(命名空间,类在 .FitAddon 里)
//   其他版本:    window.XTerm(.Terminal)   window.XTermAddonFit(.FitAddon)
const XTermClass =
  (window.XTerm && window.XTerm.Terminal) ||
  (window.Terminal && window.Terminal.Terminal) ||
  window.Terminal;
const FitAddonClass =
  (window.XTermAddonFit && window.XTermAddonFit.FitAddon) ||
  (window.FitAddon && window.FitAddon.FitAddon) ||
  window.FitAddon;
const SearchAddonClass =
  (window.XTermAddonSearch && window.XTermAddonSearch.SearchAddon) ||
  (window.SearchAddon && window.SearchAddon.SearchAddon) ||
  window.SearchAddon;
// xterm WebGL 渲染(xterm-addon-webgl 的 UMD 暴露 window.WebglAddon,类在 .WebglAddon,
// 个别版本直接暴露类 → 兼容两种):
// 大数据量输出(滚屏/tail 大日志)从 canvas 软渲染换成 GPU 加速,终端更流畅。
// GPU 不可用/崩溃时 addon 会抛错,这里解析为 null 并靠 loadAddon 的 try/catch 兜底回退。
const WebglAddonClass = (window.WebglAddon && window.WebglAddon.WebglAddon) || window.WebglAddon || null;

// 启动计时起点(调试日志 BOOT 埋点用,排查"打开慢"问题)
const __bootT0 = performance.now();

// ---- 主题预设(11 套精选;参考 Tabby / iTerm2 的配色库 + cube-shell 同款 Tango)----
// term = 终端配色;ansi = 该主题的 ANSI 16 色板(官方色板优先,未设置兜底 DEFAULT_ANSI)
// UI 变量统一由 deriveUiTokens 从 term 配色按 appearance 派生(单一事实来源),不再手写 css
// 配色来源:Tabby 社区配色方案(tabby-community-color-schemes,MIT License,Copyright © 2017 Tabby
// Developers;配色本身移植自 iTerm2-Color-Schemes,MIT)。只取终端色板(fg/bg/cursor/16 色 ANSI),
// UI 外壳(面板/边框/悬停/次要文字)仍由 deriveUiTokens 从 bg/fg 派生,风格与原来一致。
// 换配色只改这里;THEME_ALIASES 负责把老用户存的旧键迁移到新键(见下方)。
const THEMES = {
  // 默认主题 = cube-shell(PySide6 + PyQtDarkTheme)的开箱外观:
  //   终端色板 = qtermwidget 自带 Tango.colorscheme(黑底白字 + 经典 16 色)
  //   外壳 = PyQtDarkTheme dark(#202124/#3f4042/#e4e7eb)+ cube-shell setDarkTheme 的 primary #00A1FF
  tango: {
    name: "探戈 Tango(cube-shell 默认)", appearance: 'dark',
    term: { background: '#000000', foreground: '#ffffff', cursor: '#ffffff', selectionBackground: '#204a87', selectionForeground: '#ffffff' },
    ansi: ['#000000', '#cc0000', '#4e9a06', '#c4a000', '#3465a4', '#75507b', '#06989a', '#d3d7cf', '#555753', '#ef2929', '#8ae234', '#fce94f', '#729fcf', '#ad7fa8', '#34e2e2', '#eeeeec'],
    // 外壳不走 derive(纯黑 bg 派生出来是一片 #0d0d0d,和 cube-shell 的灰蓝外壳差太远),
    // 直接钉 qdarktheme dark 的实测值;--accent-rgb 供 styles.css 里的 rgba() 辉光跟随强调色
    css: {
      '--bg': '#202124', '--bg-panel': '#202124', '--bg-panel-2': '#1f2023',
      '--bg-hover': '#2a2b2f', '--border': '#3f4042', '--input-bg': '#3f4042',
      '--text': '#e4e7eb', '--text-dim': '#9aa0a6',
      '--accent': '#00a1ff', '--accent-hover': '#66b5ff', '--accent-rgb': '0, 161, 255',
    },
  },
  tokyonight: {
    name: "夜色 Tokyo Night", appearance: 'dark',
    term: { background: '#1a1b26', foreground: '#c0caf5', cursor: '#c0caf5', selectionBackground: '#54586e', selectionForeground: '#c0caf5' },
    ansi: ['#15161e', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#a9b1d6', '#414868', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#c0caf5'],
  },
  dracula: {
    name: "德古拉 Dracula", appearance: 'dark',
    term: { background: '#1e1f29', foreground: '#f8f8f2', cursor: '#bbbbbb', selectionBackground: '#6a6b6f', selectionForeground: '#f8f8f2' },
    ansi: ['#000000', '#ff5555', '#50fa7b', '#f1fa8c', '#bd93f9', '#ff79c6', '#8be9fd', '#bbbbbb', '#555555', '#ff5555', '#50fa7b', '#f1fa8c', '#bd93f9', '#ff79c6', '#8be9fd', '#ffffff'],
  },
  nord: {
    name: "极地 Nord", appearance: 'dark',
    term: { background: '#2e3440', foreground: '#d8dee9', cursor: '#d8dee9', selectionBackground: '#6a707b', selectionForeground: '#d8dee9' },
    ansi: ['#3b4252', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#88c0d0', '#e5e9f0', '#373e4d', '#94545d', '#809575', '#b29e75', '#68809a', '#8c738c', '#6d96a5', '#aeb3bb'],
  },
  solarizedDark: {
    name: "日晒 Solarized Dark", appearance: 'dark',
    term: { background: '#001e27', foreground: '#9cc2c3', cursor: '#f34b00', selectionBackground: '#37575e', selectionForeground: '#9cc2c3' },
    ansi: ['#002831', '#d11c24', '#6cbe6c', '#a57706', '#2176c7', '#c61c6f', '#259286', '#eae3cb', '#006488', '#f5163b', '#51ef84', '#b27e28', '#178ec8', '#e24d8e', '#00b39e', '#fcf4dc'],
  },
  gruvboxDark: {
    name: "格鲁夫 Gruvbox", appearance: 'dark',
    term: { background: '#1e1e1e', foreground: '#e6d4a3', cursor: '#bbbbbb', selectionBackground: '#645e4d', selectionForeground: '#e6d4a3' },
    ansi: ['#161819', '#f73028', '#aab01e', '#f7b125', '#719586', '#c77089', '#7db669', '#faefbb', '#7f7061', '#be0f17', '#868715', '#cc881a', '#377375', '#a04b73', '#578e57', '#e6d4a3'],
  },
  oneHalfDark: {
    name: "半深 One Half", appearance: 'dark',
    term: { background: '#282c34', foreground: '#dcdfe4', cursor: '#a3b3cc', selectionBackground: '#676b72', selectionForeground: '#dcdfe4' },
    ansi: ['#282c34', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#dcdfe4', '#282c34', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#dcdfe4'],
  },
  iceberg: {
    name: "冰山 Iceberg", appearance: 'dark',
    term: { background: '#161821', foreground: '#c6c8d1', cursor: '#c6c8d1', selectionBackground: '#54565f', selectionForeground: '#c6c8d1' },
    ansi: ['#1e2132', '#e27878', '#b4be82', '#e2a478', '#84a0c6', '#a093c7', '#89b8c2', '#c6c8d1', '#6b7089', '#e98989', '#c0ca8e', '#e9b189', '#91acd1', '#ada0d3', '#95c4ce', '#d2d4de'],
  },
  rosePine: {
    name: "松雾 Rosé Pine", appearance: 'dark',
    term: { background: '#191724', foreground: '#e0def4', cursor: '#555169', selectionBackground: '#5f5d6d', selectionForeground: '#e0def4' },
    ansi: ['#26233a', '#eb6f92', '#31748f', '#f6c177', '#9ccfd8', '#c4a7e7', '#ebbcba', '#e0def4', '#6e6a86', '#eb6f92', '#31748f', '#f6c177', '#9ccfd8', '#c4a7e7', '#ebbcba', '#e0def4'],
  },
  github: {
    name: "GitHub 浅", appearance: 'light',
    term: { background: '#f4f4f4', foreground: '#3e3e3e', cursor: '#3f3f3f', selectionBackground: '#b4b4b4', selectionForeground: '#3e3e3e' },
    ansi: ['#3e3e3e', '#970b16', '#07962a', '#f8eec7', '#003e8a', '#e94691', '#89d1ec', '#ffffff', '#666666', '#de0000', '#87d5a2', '#f1d007', '#2e6cba', '#ffa29f', '#1cfafe', '#ffffff'],
  },
  oneHalfLight: {
    name: "半浅 One Half", appearance: 'light',
    term: { background: '#fafafa', foreground: '#383a42', cursor: '#bfceff', selectionBackground: '#b6b7ba', selectionForeground: '#383a42' },
    ansi: ['#383a42', '#e45649', '#50a14f', '#c18401', '#0184bc', '#a626a4', '#0997b3', '#fafafa', '#4f525e', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#ffffff'],
  },
};

// 旧主题键 → 新主题键(v1.0.8 把 10 套自研配色换成 Tabby/iTerm2 精选配色):
// 老用户 localStorage 里存的是旧键,这里做一次性映射,避免升级后主题被重置成默认。
const THEME_ALIASES = {
  dark: 'tango',             // 原「深空」(老默认深色)→ 新默认 Tango(cube-shell 同款)
  light: 'github',           // 原「极简白」→ GitHub 浅
  termiusDark: 'oneHalfDark',   // 原「Graphite 深」→ 半深 One Half
  termiusLight: 'oneHalfLight', // 原「Mist 浅」→ 半浅 One Half
  catppuccinMocha: 'iceberg',   // 原「Truffle 摩卡」→ 冰山 Iceberg
  // solarizedDark / nord / dracula / gruvboxDark / rosePine:同名保留,无需映射
};
const DEFAULT_THEME = 'tango';
// ---- 终端字体预设(按当前平台裁剪) ----
// 原则:只列「该平台开箱就有」的等宽字体,不摆本机根本没装的字体名(想用自装字体走下拉末尾的「自定义…」)。
//  - Windows:Consolas / Lucida Console / Courier New(系统自带)+ Cascadia Mono(Win11 的 Windows Terminal 自带)
//  - macOS:Monaco / Menlo / SF Mono(系统自带)
//  - Linux:DejaVu Sans Mono / Liberation Mono / Ubuntu Mono(主流发行版自带)
// 默认值与 cube-shell 对齐:Windows → Consolas、macOS → Monaco(即其 conf/theme.json 的 font 值),字号统一 14。
const APP_PLATFORM = (() => {
  const p = (window.api && window.api.platform) || '';
  if (p) return p;
  const nav = `${navigator.platform || ''} ${navigator.userAgent || ''}`; // 无 preload 平台信息时退化(仅兜底)
  return /Windows|Win32/i.test(nav) ? 'win32' : /Mac/i.test(nav) ? 'darwin' : 'linux';
})();
const FONT_PRESET_TABLES = {
  win32: {
    default: 'Consolas, "Lucida Console", "Courier New", monospace',
    options: [
      ['Consolas (cube-shell 默认,Windows 自带)', 'Consolas, "Lucida Console", "Courier New", monospace'],
      ['Consolas', 'Consolas, "Courier New", monospace'],
      ['Lucida Console', '"Lucida Console", Consolas, monospace'],
      ['Courier New', '"Courier New", Consolas, monospace'],
      ['Cascadia Mono (Windows Terminal)', '"Cascadia Mono", "Cascadia Code", Consolas, monospace'],
    ],
  },
  darwin: {
    default: 'Monaco, Menlo, "SF Mono", monospace',
    options: [
      ['Monaco (cube-shell 默认,macOS 自带)', 'Monaco, Menlo, "SF Mono", monospace'],
      ['系统等宽(SF Mono)', 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace'],
      ['Monaco', 'Monaco, Menlo, monospace'],
      ['Menlo', 'Menlo, Monaco, monospace'],
    ],
  },
  linux: {
    default: '"DejaVu Sans Mono", "Liberation Mono", "Ubuntu Mono", monospace',
    options: [
      ['DejaVu Sans Mono (默认)', '"DejaVu Sans Mono", "Liberation Mono", "Ubuntu Mono", monospace'],
      ['Liberation Mono', '"Liberation Mono", "DejaVu Sans Mono", monospace'],
      ['Ubuntu Mono', '"Ubuntu Mono", "DejaVu Sans Mono", monospace'],
    ],
  },
};
function fontPresetsFor(platform) { return FONT_PRESET_TABLES[platform] || FONT_PRESET_TABLES.linux; }

// 界面字体预设同样按平台裁剪:Windows 只留雅黑/思源黑体,苹果只留 SF Pro/苹方(mac 上摆「微软雅黑」也是同样的问题)
const UI_FONT_PRESET_TABLES = {
  win32: [
    ['自动(Windows 雅黑 · 思源黑体)', ''],
    ['微软雅黑(Windows)', '"Microsoft YaHei UI", "Microsoft YaHei", "Segoe UI", sans-serif'],
    ['思源黑体 / Noto', '"Noto Sans CJK SC", "Noto Sans SC", "Source Han Sans SC", "Microsoft YaHei UI", sans-serif'],
  ],
  darwin: [
    ['自动(苹果 SF Pro / 苹方)', ''],
    ['苹果系统字体(SF Pro)', '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Helvetica Neue", "PingFang SC", Arial, sans-serif'],
    ['苹方(中文,苹果设计)', '"PingFang SC", "Hiragino Sans GB", "Heiti SC", -apple-system, sans-serif'],
  ],
  linux: [
    ['自动(Linux Noto / 思源黑体)', ''],
    ['Noto / 思源黑体', '"Noto Sans CJK SC", "Noto Sans SC", "Source Han Sans SC", sans-serif'],
  ],
};
function uiFontPresetsFor(platform) { return UI_FONT_PRESET_TABLES[platform] || UI_FONT_PRESET_TABLES.linux; }
const DEFAULT_FONT_FAMILY = fontPresetsFor(APP_PLATFORM).default;
const DEFAULT_FONT_SIZE = 14;                      // cube-shell font_size
// v3 及之前的终端字体默认值 + v4 开发期的两条候选链(都视为「老默认」,迁移时换成当前平台默认)
const LEGACY_DEFAULT_FONT_FAMILIES = new Set([
  '"SF Mono", Menlo, Consolas, "Courier New", monospace', // v3 默认
  'Monaco, "JetBrains Mono", "Fira Code", "Source Code Pro", Consolas, Menlo, "DejaVu Sans Mono", "Liberation Mono", "Courier New", monospace', // 中途尝试过的一条链
  '"JetBrains Mono", "Fira Code", "Source Code Pro", Consolas, Monaco, Menlo, "DejaVu Sans Mono", "Liberation Mono", "Courier New", monospace',
]);

// 主题键归一化:旧键 → 新键;未知/已删主题 → 默认主题(不抛错,渲染不被坏配置拖死)
function normalizeThemeId(id) {
  if (!id || id === 'auto') return id;
  if (THEMES[id]) return id;
  const mapped = THEME_ALIASES[id];
  if (mapped && THEMES[mapped]) return mapped;
  return DEFAULT_THEME;
}

// 当前生效主题对象(所有取配色的地方都走这里,避免漏掉别名迁移)
function currentTheme() {
  return THEMES[resolveEffectiveThemeId()] || THEMES[DEFAULT_THEME];
}

// ---- 颜色工具:hex→rgb→线性插值(Chaterm 参考的 colorUtils) ----
function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}
function mix(a, b, t) {
  const A = hexToRgb(a), B = hexToRgb(b);
  const c = A.map((v, i) => Math.round(v + (B[i] - v) * t));
  return '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
}
const darken = (hex, t) => mix(hex, '#000000', t);
const lighten = (hex, t) => mix(hex, '#ffffff', t);

// WCAG 相对亮度 / 对比度:配色库里有不少"正文偏暗"的配色(Royal、Shaman、C64…),
// 固定混合比例会让次要文字糊成一片(实测 189 套里 95 套 --text-dim 对比度 < 3)。
// 所以派生时做一层"保底":正文 ≥ 4.5,次要文字 ≥ 3.0(只调整到刚够,尽量保留原配色观感)。
function relLum(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrastRatio(a, b) {
  const A = relLum(a), B = relLum(b);
  return (Math.max(A, B) + 0.05) / (Math.min(A, B) + 0.05);
}
// 把 color 往"远离 bg"的方向推,直到对比度 ≥ target(每步 8%,最多 12 步 —— 近似最小改动)
function ensureContrast(color, bg, target) {
  if (contrastRatio(color, bg) >= target) return color;
  const away = relLum(bg) > 0.35 ? '#000000' : '#ffffff';
  let c = color;
  for (let i = 0; i < 12; i++) {
    c = mix(c, away, 0.08);
    if (contrastRatio(c, bg) >= target) return c;
  }
  return c;
}
// 次要文字:从"偏向 bg"的混合色出发,逐步靠回 fg 直到达标(比固定比例更稳)
function dimTowards(fg, bg, start, target) {
  let c = mix(fg, bg, start);
  for (let i = 0; i < 20 && contrastRatio(c, bg) < target; i++) c = mix(c, fg, 0.1);
  return c;
}

// 从终端配色派生 9 个 UI 变量(对齐现有 CSS 变量名,变量名不变 → styles.css 零改动)
// 方向:dark 面板/边框比 bg 提亮,light 则加深
function deriveUiTokens(term, appearance) {
  const bg = term.background;
  const fg = ensureContrast(term.foreground, bg, 4.5); // 正文保底 WCAG AA
  const dim = dimTowards(fg, bg, appearance === 'light' ? 0.45 : 0.55, 3.0); // 次要文字保底
  if (appearance === 'light') {
    return {
      '--bg': bg, '--term-bg': bg,
      '--bg-panel': lighten(bg, 0.02), '--bg-panel-2': darken(bg, 0.05),
      '--bg-hover': darken(bg, 0.06), '--border': darken(bg, 0.12),
      '--input-bg': lighten(bg, 0.015),
      '--text': fg, '--text-dim': dim,
    };
  }
  return {
    '--bg': bg, '--term-bg': bg,
    '--bg-panel': lighten(bg, 0.05), '--bg-panel-2': lighten(bg, 0.09),
    '--bg-hover': lighten(bg, 0.12), '--border': lighten(bg, 0.16),
    '--input-bg': lighten(bg, 0.03),
    '--text': fg, '--text-dim': dim,
  };
}

// 终端 ANSI 16 色默认色板(可用设置自定义覆盖)
const DEFAULT_ANSI = ['#333333', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5', '#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#ffffff'];

// ---------- 元素引用 ----------
const $ = (id) => document.getElementById(id);
const els = {
  toolbarStatus: $('toolbar-status'),
  btnNewSession: $('btn-new-session'),
  inputSessionSearch: $('input-session-search'),
  scopeSelect: $('scope-select'),
  sessionTree: $('session-tree'),
  tabBar: $('tab-bar'),
  tabScrollLeft: $('tab-scroll-left'),
  tabScrollRight: $('tab-scroll-right'),
  terminalContainer: $('terminal-container'),
  welcomeHintSession: $('welcome-hint-session'),

  sessionModal: $('session-modal'),
  sessionModalTitle: $('session-modal-title'),
  fProtocol: $('f-protocol'),
  fSshOnly: $('f-ssh-only'),
  sessionAdvanced: $('session-advanced'),
  fPortLabel: $('f-port-label'),
  fUsernameLabel: $('f-username-label'),
  fPasswordLabel: $('f-password-label'),
  fName: $('f-name'),
  fHost: $('f-host'),
  fPort: $('f-port'),
  fUsername: $('f-username'),
  fPassword: $('f-password'),
  fPasswordToggle: $('f-password-toggle'),
  fPrivateKey: $('f-private-key'),
  fPrivateKeyPick: $('f-private-key-pick'),
  fPassphrase: $('f-passphrase'),
  fPassphraseToggle: $('f-passphrase-toggle'),
  fSuPassword: $('f-su-password'),
  fSuPasswordToggle: $('f-su-password-toggle'),
  fAccountAdd: $('f-account-add'),
  fAccountsList: $('f-accounts-list'),
  fAccountsEmpty: $('f-accounts-empty'),
  acctPickModal: $('account-picker-modal'),
  acctPickTarget: $('acct-pick-target'),
  acctPickList: $('acct-pick-list'),
  acctPickRemember: $('acct-pick-remember'),
  acctPickCancel: $('acct-pick-cancel'),
  acctPickOk: $('acct-pick-ok'),
  suPickModal: $('su-pick-modal'),
  suPickTarget: $('su-pick-target'),
  suPickList: $('su-pick-list'),
  suPickCancel: $('su-pick-cancel'),
  suPickOk: $('su-pick-ok'),
  fJumpHost: $('f-jump-host'),
  fJumpPort: $('f-jump-port'),
  fJumpUsername: $('f-jump-username'),
  fJumpPassword: $('f-jump-password'),
  fJumpPasswordToggle: $('f-jump-password-toggle'),
  fEncoding: $('f-encoding'),
  fOnConnect: $('f-on-connect'),
  fTestConn: $('f-test-conn'),
  fTestConnResult: $('f-test-conn-result'),
  fGroup: $('f-group'),
  modalSave: $('modal-save'),
  modalCancel: $('modal-cancel'),

  btnQuickConnect: $('btn-quick-connect'),
  quickConnect: $('quick-connect'),
  qcInput: $('qc-input'),
  qcGo: $('qc-go'),
  qcClose: $('qc-close'),

  btnNewGroup: $('btn-new-group'),
  vsGrid: $('vs-grid'),
  vsList: $('vs-list'),
  vsTree: $('vs-tree'),

  // 导入/导出已移到"文件"菜单,这里不再放按钮
  importModal: $('import-modal'),
  importResult: $('import-result'),
  importSave: $('import-save'),
  importCancel: $('import-cancel'),
  importExcel: $('import-excel'),
  importFile: $('import-file'),
  importTemplate: $('import-template'),
  importOverwrite: $('import-overwrite'),
  // 导出设密码 / 导入输密码(文件密码与 App 解锁密码无关)
  filePwdModal: $('file-pwd-modal'),
  filePwdTitle: $('file-pwd-title'),
  filePwdHint: $('file-pwd-hint'),
  filePwdLabel: $('file-pwd-label'),
  filePwdInput: $('file-pwd-input'),
  filePwdInput2: $('file-pwd-input2'),
  filePwdConfirmWrap: $('file-pwd-confirm-wrap'),
  filePwdMsg: $('file-pwd-msg'),
  filePwdOk: $('file-pwd-ok'),
  filePwdCancel: $('file-pwd-cancel'),

  // 新手引导向导
  onboardingModal: $('onboarding-modal'),
  obBack: $('ob-back'),
  obSkip: $('ob-skip'),
  obNext: $('ob-next'),
  obFinish: $('ob-finish'),
  obCloseX: $('ob-close-x'),
  obImportSsh: $('ob-import-ssh'),
  obImportBatch: $('ob-import-batch'),
  obNewSession: $('ob-new-session'),
  obQuick: $('ob-quick'),

  // 自定义输入弹窗 + 右键菜单
  promptModal: $('prompt-modal'),
  promptTitle: $('prompt-title'),
  promptLabel: $('prompt-label'),
  promptInput: $('prompt-input'),
  promptOk: $('prompt-ok'),
  promptCancel: $('prompt-cancel'),
  promptPaste: $('prompt-paste'),
  promptRememberRow: $('prompt-remember-row'),
  promptRemember: $('prompt-remember'),
  promptRememberLabel: $('prompt-remember-label'),
  ctxMenu: $('ctx-menu'),

  // 连接/中断二合一 + 锁定
  btnConnect: $('btn-connect'),
  btnLock: $('btn-lock'),
  // 堡垒机浏览器入口(常显,防新用户找不到入口)
  btnBastionBrowser: $('btn-bastion-browser'),
  // 端口探测
  btnPortProbe: $('btn-port-probe'),
  probeModal: $('probe-modal'),
  probeHost: $('probe-host'),
  probePorts: $('probe-ports'),
  probeTimeout: $('probe-timeout'),
  probeRun: $('probe-run'),
  probeResult: $('probe-result'),
  probeClose: $('probe-close'),
  jmsModal: $('jms-modal'),
  jmsServerSelect: $('jms-server-select'),
  jmsServerAdd: $('jms-server-add'),
  jmsServerDel: $('jms-server-del'),
  jmsName: $('jms-name'),
  jmsUrl: $('jms-url'),
  jmsSshHost: $('jms-ssh-host'),
  jmsSshPort: $('jms-ssh-port'),
  jmsUser: $('jms-user'),
  jmsPass: $('jms-pass'),
  jmsOtp: $('jms-otp'),
  jmsOtpWrap: $('jms-otp-wrap'),
  jmsAdvToggle: $('jms-adv-toggle'),
  jmsAdvBody: $('jms-adv-body'),
  jmsMsg: $('jms-msg'),
  jmsSaveBtn: $('jms-save'),
  jmsLoginBtn: $('jms-login'),
  jmsLogoutBtn: $('jms-logout'),
  jmsRefreshBtn: $('jms-refresh'),
  jmsClose: $('jms-close'),
  // H3C 堡垒机内置浏览器
  bastionPanel: $('bastion-panel'),
  bastionMini: $('bastion-mini'),
  bastionServerSelect: $('bastion-server-select'),
  bastionClear: $('bastion-clear'),
  bastionCfg: $('bastion-cfg'),
  bastionEmptyCfg: $('bastion-empty-cfg'),
  bastionEmptyTitle: $('bastion-empty-title'),
  bastionEmptySub: $('bastion-empty-sub'),
  bastionEmptyRetry: $('bastion-empty-retry'),
  bastionMore: $('bastion-more'),
  bastionCfgModal: $('bastion-cfg-modal'),
  bastionCfgType: $('bastion-cfg-type'),
  bastionCfgName: $('bastion-cfg-name'),
  bastionCfgUrl: $('bastion-cfg-url'),
  bastionCfgAccount: $('bastion-cfg-account'),
  bastionCfgPass: $('bastion-cfg-pass'),
  bastionCfgAdd: $('bastion-cfg-add'),
  bastionCfgX: $('bastion-cfg-x'),
  bastionCfgClose: $('bastion-cfg-close'),
  bastionCfgMsg: $('bastion-cfg-msg'),
  bastionUrl: $('bastion-url'),
  bastionGo: $('bastion-go'),
  bastionMin: $('bastion-min'),
  bastionBack: $('bastion-back'),
  bastionForward: $('bastion-forward'),
  bastionReload: $('bastion-reload'),
  bastionCurrent: $('bastion-current'),
  bastionEmpty: $('bastion-empty'),
  bastionClose: $('bastion-close'),
  bastionLoading: $('bastion-loading'),
  bastionZoomIn: $('bastion-zoom-in'),
  bastionZoomOut: $('bastion-zoom-out'),
  bastionZoomLabel: $('bastion-zoom-label'),
  bastionWebview: document.getElementById('bastion-webview'),
  bastionTabs: $('bastion-tabs'),
  bastionTabsList: $('bastion-tabs-list'),
  // 锁定覆盖层(临时锁定)
  lockOverlay: $('lock-overlay'),
  loPw: $('lo-pw'),
  loMsg: $('lo-msg'),
  loBtn: $('lo-btn'),
  // 广播模式(批量执行)
  btnBroadcast: $('btn-broadcast'),
  // 视图(分屏)下拉菜单
  btnView: $('btn-view'),
  viewMenu: $('view-menu'),
  // 设置
  btnSettings: $('btn-settings'),
  btnFilter: $('btn-filter'),
  filterModal: $('filter-modal'),
  filterNewKw: $('filter-new-kw'),
  filterAdd: $('filter-add'),
  filterList: $('filter-list'),
  filterStatus: $('filter-status'),
  filterClear: $('filter-clear'),
  filterApply: $('filter-apply'),
  filterCloseX: $('filter-close-x'),
  settingsModal: $('settings-modal'),
  // 终端调试日志
  btnDebug: $('btn-debug'),
  debugPanel: $('debug-panel'),
  debugBody: $('debug-body'),
  debugDownload: $('debug-download'),
  debugCopy: $('debug-copy'),
  debugSave: $('debug-save'),
  debugClear: $('debug-clear'),
  debugClose: $('debug-close'),
  setTheme: $('set-theme'),
  setBootIntro: $('set-bootintro'),
  setHighlight: $('set-highlight'),
  setCloseX: $('set-close-x'),
  setFontSize: $('set-font-size'),
  setUiFontSize: $('set-ui-font-size'),
  setUiFontFamily: $('set-ui-font-family'),
  setUiFontFamilyCustom: $('set-ui-font-family-custom'),
  setUiFontFamilyCustomWrap: $('set-ui-font-family-custom-wrap'),
  setFontFamily: $('set-font-family'),
  setFontFamilyCustom: $('set-font-family-custom'),
  setFontFamilyCustomWrap: $('set-font-family-custom-wrap'),
  setAutoReconnect: $('set-autoreconnect'),
  setVerify: $('set-verify'),
  setAutoTrust: $('set-autotrust'),
  setClose: $('set-close'),
  ansiEditor: $('ansi-editor'),
  ansiReset: $('ansi-reset'),
  setPwd: $('set-pwd'),
  pwdModal: $('pwd-modal'),
  pwdCurrent: $('pwd-current'),
  pwdNew: $('pwd-new'),
  pwdConfirm: $('pwd-confirm'),
  pwdMsg: $('pwd-msg'),
  pwdSave: $('pwd-save'),
  pwdCancel: $('pwd-cancel'),
  confirmPwdModal: $('confirm-pwd-modal'),
  confirmPwdDesc: $('confirm-pwd-desc'),
  confirmPwdInput: $('confirm-pwd-input'),
  confirmPwdMsg: $('confirm-pwd-msg'),
  confirmPwdOk: $('confirm-pwd-ok'),
  confirmPwdCancel: $('confirm-pwd-cancel'),
  kbdModal: $('kbd-modal'),
  kbdDesc: $('kbd-desc'),
  kbdFields: $('kbd-fields'),
  kbdOk: $('kbd-ok'),
  kbdCancel: $('kbd-cancel'),
  // AI 助手
  btnAi: $('btn-ai'),
  aiPanel: $('ai-panel'),
  aiHostDrop: $('ai-host-drop'),
  aiHostToggle: $('ai-host-toggle'),
  aiHostLabel: $('ai-host-label'),
  aiHostPanel: $('ai-host-panel'),
  aiChat: $('ai-chat'),
  aiInput: $('ai-input'),
  aiSend: $('ai-send'),
  aiStop: $('ai-stop'),
  aiClose: $('ai-close'),
  aiConfigToggle: $('ai-config-toggle'),
  aiConfig: $('ai-config'),
  aiUrl: $('ai-url'),
  aiModel: $('ai-model'),
  aiModelAdd: $('ai-model-add'),
  aiModelDel: $('ai-model-del'),
  aiFormat: $('ai-format'),
  aiKey: $('ai-key'),
  aiVendor: $('ai-vendor'),
  aiVendorSelect: $('ai-vendor-select'),
  aiVendorPreset: $('ai-vendor-preset'),
  aiVendorNew: $('ai-vendor-new'),
  aiVendorDel: $('ai-vendor-del'),
  aiConfigSave: $('ai-config-save'),
  // Agent Skill 技能库
  skillsList: $('skills-list'),
  skillsNew: $('skills-new'),
  skillsOpenFolder: $('skills-open-folder'),
  skillsEditor: $('skills-editor'),
  skillsEditName: $('skills-edit-name'),
  skillsEditDesc: $('skills-edit-desc'),
  skillsEditContent: $('skills-edit-content'),
  skillsEditEnabled: $('skills-edit-enabled'),
  skillsEditSave: $('skills-edit-save'),
  skillsEditCancel: $('skills-edit-cancel'),
  // 用户知识库
  kbList: $('kb-list'),
  kbImport: $('kb-import'),
  kbOpenFolder: $('kb-open-folder'),
  kbAiToggle: $('kb-ai-toggle'),
  kbSearch: $('kb-search'),
  kbResults: $('kb-results'),

  // 终端搜索
  termSearch: $('term-search'),
  termSearchInput: $('term-search-input'),
  termSearchPrev: $('term-search-prev'),
  termSearchNext: $('term-search-next'),
  termSearchCount: $('term-search-count'),
  termSearchClose: $('term-search-close'),

  // SFTP(交给本机 WinSCP)
  btnSftpToggle: $('btn-sftp-toggle'),
  btnTunnel: $('btn-tunnel'),
  tunnelModal: $('tunnel-modal'),
  tunnelList: $('tunnel-list'),
  tunnelNew: $('tunnel-new'),
  tunnelForm: $('tunnel-form'),
  tunnelSession: $('tunnel-session'),
  tunnelType: $('tunnel-type'),
  tunnelLocalport: $('tunnel-localport'),
  tunnelName: $('tunnel-name'),
  tunnelRemoteRow: $('tunnel-remote-row'),
  tunnelRemotehost: $('tunnel-remotehost'),
  tunnelRemoteport: $('tunnel-remoteport'),
  tunnelCreate: $('tunnel-create'),
  tunnelFormCancel: $('tunnel-form-cancel'),
  tunnelClose: $('tunnel-close'),
  btnCmd: $('btn-cmd'),
  cmdPanel: $('cmd-panel'),
  cmdList: $('cmd-list'),
  cmdCount: $('cmd-count'),
  cmdRecordToggle: $('cmd-record-toggle'),
  cmdArchive: $('cmd-archive'),
  cmdClear: $('cmd-clear'),
  cmdClose: $('cmd-close'),
  setCmdRecord: $('set-cmdrecord'),
  setSessionLog: $('set-sessionlog'),
  setAutoFillPw: $('set-autofillpw'),
  setWinScpProtocol: $('set-winscp-protocol'),
  setLockIdle: $('set-lock-idle'),
  lockNote: $('lock-note'),
  // 智能命令推荐
  btnRecommend: $('btn-recommend'),
  recommendMenu: $('recommend-menu'),
  recommendList: $('recommend-list'),
  recommendHost: $('recommend-host'),

  // 命令补全面板(输入提示)
  cmdCompletePanel: $('cmd-complete-panel'),

  // 快速命令
  btnQuick: $('btn-quick'),
  quickModal: $('quick-modal'),
  quickList: $('quick-list'),
  quickName: $('quick-name'),
  quickCommand: $('quick-command'),
  quickAddBtn: $('quick-add-btn'),
  quickCancelBtn: $('quick-cancel-btn'),
  quickClose: $('quick-close'),

  // 批量执行面板
  btnBatch: $('btn-batch'),
  batchPanel: $('batch-panel'),
  batchHosts: $('batch-hosts'),
  batchCmd: $('batch-cmd'),
  batchPanelCount: $('batch-panel-count'),
  batchRun: $('batch-run'),
  batchPanelClear: $('batch-panel-clear'),
  batchResults: $('batch-results'),
  batchPanelClose: $('batch-panel-close'),

  // 会话录制与回放(一个按钮 + 下拉菜单)
  btnRec: $('btn-rec'),
  recMenu: $('rec-menu'),
  recordingsModal: $('recordings-modal'),
  recordingsList: $('recordings-list'),
  recordingsEmpty: $('recordings-empty'),
  recordingsOpenDir: $('recordings-open-dir'),
  recordingsClose: $('recordings-close'),
  replayModal: $('replay-modal'),
  replayTitle: $('replay-title'),
  replayTerm: $('replay-term'),
  replayInputSide: $('replay-input-side'),
  replaySideToggle: $('replay-side-toggle'),
  replayInputList: $('replay-input-list'),
  replayPlay: $('replay-play'),
  replaySpeed: $('replay-speed'),
  replayProgress: $('replay-progress'),
  replayTime: $('replay-time'),
  replayAllsync: $('replay-allsync'),
  replayClose: $('replay-close'),

  // 可拖动分隔条
  sessionPanel: $('session-panel'),
  dividerV: $('divider-v'),
  dividerBastion: $('divider-bastion'),
  bastionSlot: $('bastion-slot'),
  btnTogglePanel: $('btn-toggle-panel'),

  // 批量操作条
  batchBar: $('batch-bar'),
  batchCount: $('batch-count'),
  batchConnect: $('batch-connect'),
  batchClose: $('batch-close'),
  batchDelete: $('batch-delete'),
  batchClear: $('batch-clear'),
  btnSelectAllFiltered: $('btn-select-all-filtered'),
  palette: $('palette'),
  paletteInput: $('palette-input'),
  paletteResults: $('palette-results'),
  btnAbout: $('btn-about'),
  aboutModal: $('about-modal'),
  aboutVersion: $('about-version'),
  aboutCheck: $('about-check'),
  aboutDownload: $('about-download'),
  aboutRelease: $('about-release'),
  aboutUpdateMsg: $('about-update-msg'),
  helpCloseX: $('help-close-x'),
  helpClose: $('help-close'),
};

// ---------- 应用状态 ----------
const state = {
  sessions: [],          // SQLite 里的全部会话
  tabs: new Map(),       // 终端标签:sessionId -> { ... }
  activeSessionId: null, // 当前激活的标签
  editingId: null,       // 弹窗正在编辑的会话 id(null = 新建)
  broadcast: false,      // 广播模式(参考 Xshell):输入同步到所有已连接会话
  splitMode: null,       // 分屏模式:null=单面板,'v'=垂直均分(等宽列),'h'=横向均分(等高行)
  splitSizes: {},        // 分屏面板拖动后的大小:sessionId -> { v: px, h: px }(重新渲染不丢)
  splitZoom: null,       // 分屏"放大"的面板 sessionId,null=正常网格(点 Cmd+Enter 或面板 ⤢ 切换)
  groups: [],            // 分组列表 [{ id, name }]
  collapsedGroups: new Set(), // 被折叠的分组 id 集合
  collapsedTopHost: true,    // 顶级"🖥 主机"分组是否折叠(默认收起)
  collapsedTopBastion: true, // 顶级"🛡 堡垒机"分组是否折叠(默认收起)
  searchScope: 'all',        // 搜索/显示范围:all=全部 | host=仅主机 | bastion=仅堡垒机
  recentCollapsed: false, // "最近连接"分组是否折叠(点三角切换)
  activeGroupId: null,   // 当前"选中"的分组(点了某个分组后,全选只针对该组;null=全选所有)
  selectedForBatch: new Set(), // 多选用于批量操作的会话 id 集合
  settings: {            // 应用设置(存 localStorage)
    theme: 'tango',      // 主题名(对应 THEMES 的键;默认与 cube-shell 一致;旧键经 THEME_ALIASES 迁移)
    highlight: true,     // 终端关键字高亮开关
    highlightKeywords: ['error', 'warning', 'fail', 'failed', 'fatal'],
    outputFilters: [],           // 终端输出过滤条件列表: [{ id, kw, on }],可多选启用
    aiKey: '',           // (兼容旧数据)AI API Key —— 新结构见 aiVendors
    aiVendor: '',        // (兼容旧数据)模型厂商名 —— 新结构见 aiVendors
    aiUrl: 'https://api.deepseek.com/anthropic', // (兼容旧数据)新默认:DeepSeek Anthropic 兼容端点
    aiModel: 'deepseek-v4-flash', // (兼容旧数据)
    aiModels: ['deepseek-v4-flash', 'deepseek-v4-pro'], // (兼容旧数据)
    aiFormat: 'anthropic',      // (兼容旧数据)
    aiVendors: {},       // 多厂商配置: 厂商名 -> { url, key, format, model, models[] },每家独立互不影响
    aiActiveVendor: '',  // 当前激活的厂商名(AI 对话用这家)
    fontSize: 14,               // 终端字体大小(cube-shell 默认 14)
    uiFontSize: 13,             // 界面字体大小(工具栏/会话列表等,与终端字号独立)
    uiFontFamily: '',           // 界面字体(''=自动栈:苹果 SF Pro/苹方 → Windows 雅黑 → Linux Noto)
    fontFamily: DEFAULT_FONT_FAMILY, // 终端字体(按平台:Windows=Consolas / macOS=Monaco / Linux=DejaVu Sans Mono 起头的候选链)
    autoReconnect: true,        // 断线自动重连开关
    verifyHostKey: true,        // 服务器指纹校验(known_hosts)
    sessionLog: true,           // 会话日志落盘开关(默认开)
    settingsVersion: 4,         // 设置结构版本(用于一次性的默认值迁移)
    cmdRecord: true,            // 命令记录开关(默认开)
    autoFillPassword: true,     // 自动填充密码:终端出现 Password: 提示时自动发会话保存的密码(默认开)
    // SFTP = 交给本机 WinSCP(v1.0.25 起无内置面板);winscpProtocol 决定 WinSCP 走 sftp 还是 scp
    lockIdleMin: 5,             // 闲置自动锁定分钟(0=关闭)
    customAnsi: null,           // 终端 ANSI 16 色自定义(null=用默认色板)
    panelCollapsed: false,      // 左侧会话列表是否折叠
    sessionView: 'tree',        // 会话列表视图: 'tree'树形 | 'list'列表 | 'grid'网格
    collapsedGroupIds: null,    // (已废弃)以前用来记住上次展开的分组;现在每次启动一律全部折叠
    debugPanelPos: null,        // 调试日志面板位置 {x, y}(null=默认右下角)
    bootIntro: 'short',         // 启动过场动画: 'full'完整2.4s | 'short'缩短0.8s | 'skip'跳过
  },
  winScp: { installed: false, path: '' }, // 本机 WinSCP 探测结果(winScp:detect IPC;没装则不显示入口)
  h3cClient: { installed: false, handler: '', supported: false }, // H3C AccessClient 探测结果(accessclient://;没装则非 SSH 资产只给说明)
  jmsServers: [],   // JumpServer 服务器列表: [{ id, name, baseUrl, sshHost, sshPort, account, password, token, user, assets, seq }]
  jmsActiveId: null, // 当前正在管理/登录的服务器 id
  jmsSeq: 0,         // 合成会话 id 全局计数器
  jmsRestoreDone: false, // 是否已做过持久登录恢复(避免重复登录)
  jmsAssetCache: new Map(), // JMS 资产缓存(origin → Map<assetId, cachedAsset>);从 SQLite 恢复,登录增量同步用
  bastionAssets: [], // H3C 堡垒机资产(从 webview 拦截的资产 API 捕获)
  bastionUrls: [], // 数据库里已有资产的堡垒机 URL(下拉/快捷加载用;从 SQLite 恢复 + 捕获时累计)
  bastionTree: [],   // H3C 堡垒机目录树(getAccessViewTree 捕获: [{name,id,path,empty,...}])
  bastionFavSet: new Set(), // 收藏设备 devId 集合(getFavoriteDevices / userFav 捕获;手动收藏也维护)
  bastionFavTree: null,     // 收藏夹树(userFav/getTree: {name, children:[{name}]})(仅历史捕获,手动收藏不再依赖)
  bastionFavGroups: [],     // 手动收藏分组(用户自建:[{id, name, parent_id}] from bastion_fav_groups 表)
  bastionDirCollapsed: new Set(), // 折叠的业务目录名(分组视图)
  bastionSavedGroupsExpanded: new Set(), // 已保存连接下资产分组的「展开」集合(key=connId::分组名);**默认空=全部折叠**
  collapsedOrphans: undefined, // 列表视图「未分组」兜底分组是否折叠(undefined=折叠,首次点三角才展开)
  bastionDirsInit: false,   // 分组视图是否已完成"首次默认折叠"初始化
  bastionGrouping: false,   // 是否正在后台逐目录补充分组
  bastionUrl: '',           // 当前资产对应的堡垒机地址 origin(持久化分组键,poll 持续同步)
  bastionAllFetched: false, // 是否已捕获到**真实设备**(有资产才置 true;poll 门控以 state.bastionAssets.length 为准)
  bastionLastAutoFetch: 0,  // 上次自动重试拉全量的时间戳(节流)
  bastionAutoFetchFails: 0, // 自动拉全量失败次数(上限 3,防止持续请求锁定账号;成功/手动拉/URL变化/页面重载重置)
  bastionLastUrl: '',       // 上次轮询看到的 webview URL(变化=登录跳转/切换页面 → 重置失败计数)
  bastionFavFetchAt: 0,     // 上次兜底拉收藏夹树(userFav/getTree)的时间戳(节流)
  bastionCollapsed: true, // H3C 堡垒机区默认折叠(打开堡垒机后左侧分组收起,需展开才看资产)
  collapsedBastionSaved: true, // 左侧"堡垒机连接"分组是否折叠(默认收起,登录后不自动展开)
  bastionSavedAutoExpanded: false, // 首次有已保存连接时自动展开一次(连接项可见,右键可编辑);用户手动折叠后不再干预
  bastionZoom: 1, // 堡垒机画面缩放(0.5~2.5,webview setZoomFactor)
  collapsedJms: new Set(), // 折叠的 JumpServer 服务器 id 集合
  cmdHistory: {},    // 命令记录: sessionId -> { host, commands: [{ time, command }] }
  cmdArchivesView: null,   // 命令面板视图: null=当前记录, 'files'=归档文件列表
  cmdArchiveFiles: [],     // 归档批次列表
  cmdArchiveHost: '',      // 当前查看归档的主机
  selectedArchiveFile: null, // 选中的归档批次(用于下载/删除)
  aiSelectedHosts: new Set(), // AI 选中的主机(sessionId 集合,可多选)
  batchHosts: new Set(),      // 批量执行面板选中的主机(sessionId 集合)
  recent: [],                 // 最近连接: [{ id, time }] 最近的在前(会话列表顶部展示)
  recording: new Map(),       // 录制中: sessionId -> true(工具栏录制按钮按当前标签查它)
};

let sessionSeq = 0;

// 回车键是否应触发"提交":中文输入法组合中(isComposing / keyCode 229)按回车是选字,
// 不算提交,否则输入法选字会误触发送/保存。
function isEnterSubmit(e) {
  return e.key === 'Enter' && !e.isComposing && e.keyCode !== 229;
}

function setStatus(text, color) {
  els.toolbarStatus.textContent = text;
  els.toolbarStatus.style.color = color || 'var(--green)';
}

// =====================================================================
// 设置:主题 + 终端关键字高亮(参考 Netcatty 的个性化)
// =====================================================================
function loadSettings() {
  try {
    const raw = localStorage.getItem('jms-settings');
    if (raw) Object.assign(state.settings, JSON.parse(raw));
  } catch { /* ignore */ }
  migrateAiVendors(); // 旧版单厂商配置 → 新版多厂商结构
  // v3 迁移:把"没配过 / 还是旧默认 Anthropic 地址"的厂商 url 修正为 DeepSeek Anthropic 兼容端点
  if (!state.settings.settingsVersion || state.settings.settingsVersion < 3) {
    migrateDeepSeekUrl();
    state.settings.settingsVersion = 3;
    saveSettings();
  }
  // v4 迁移:默认主题/终端字体对上 cube-shell(Tango + Monaco 14)
  if (!state.settings.settingsVersion || state.settings.settingsVersion < 4) {
    migrateCubeShellDefaults();
    state.settings.settingsVersion = 4;
    saveSettings();
  }
}

// v4:只把"还停在老默认值"的设置换成新默认,自己选过主题/字体/字号的用户一概不动
// (主题:老默认 tokyonight;字体:v3 的 SF Mono 链;字号:13)
function migrateCubeShellDefaults() {
  if (state.settings.theme === 'tokyonight') state.settings.theme = DEFAULT_THEME;
  if (LEGACY_DEFAULT_FONT_FAMILIES.has(state.settings.fontFamily)) state.settings.fontFamily = DEFAULT_FONT_FAMILY;
  if (Number(state.settings.fontSize) === 13) state.settings.fontSize = DEFAULT_FONT_SIZE;
}
function saveSettings() {
  try { localStorage.setItem('jms-settings', JSON.stringify(state.settings)); } catch { /* ignore */ }
}

// 解析最终生效主题:auto 跟随系统明暗
function resolveEffectiveThemeId() {
  const t = state.settings.theme;
  if (t !== 'auto') return normalizeThemeId(t);
  // 跟随系统:深色走默认深色主题(Tango),浅色走 GitHub 浅(键 = 主题表里的真实键,不经别名)
  return matchMedia('(prefers-color-scheme: dark)').matches ? DEFAULT_THEME : 'github';
}

// 应用主题:改终端配色 + 应用外壳的 CSS 变量(派生 + 预设 css 覆盖)
function applyTheme() {
  const th = currentTheme();
  const root = document.documentElement.style;
  const css = { ...deriveUiTokens(th.term, th.appearance), ...(th.css || {}) };
  for (const [k, v] of Object.entries(css)) root.setProperty(k, v);
  root.setProperty('--ui-font', (state.settings.uiFontSize || 13) + 'px'); // 界面字体大小(工具栏/列表等)
  // 界面字体族(''=用 styles.css 里的自动栈:苹果 SF Pro/苹方 → Windows 雅黑 → Linux Noto)
  if (state.settings.uiFontFamily) root.setProperty('--ui-font-family', state.settings.uiFontFamily);
  else root.removeProperty('--ui-font-family');
  const ansi = state.settings.customAnsi || th.ansi || DEFAULT_ANSI; // ANSI 16 色:用户自定义优先,否则用主题自带色板,兜底默认
  for (const t of state.tabs.values()) {
    try {
      t.term.options.theme = { ...th.term, ansi };
      t.term.options.background = th.term.background;
      t.term.refresh(0, t.term.rows - 1);
    } catch { /* ignore */ }
  }
}

function openSettingsModal() {
  // 主题下拉:auto(跟随系统) + 按明暗分组(v1.0.8 共 10 套:8 深 2 浅),平铺难扫
  els.setTheme.innerHTML = '';
  const addThemeOpt = (value, text) => {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = text;
    els.setTheme.appendChild(opt);
  };
  addThemeOpt('auto', '跟随系统 (自动明暗)');
  for (const [appearance, label] of [['dark', '深色'], ['light', '浅色']]) {
    const g = document.createElement('optgroup');
    g.label = label;
    for (const [key, th] of Object.entries(THEMES)) {
      if (th.appearance !== appearance) continue;
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = th.name;
      g.appendChild(opt);
    }
    if (g.children.length) els.setTheme.appendChild(g);
  }
  const cur = state.settings.theme;
  els.setTheme.value = cur === 'auto' ? 'auto' : normalizeThemeId(cur);
  els.setBootIntro.value = ['full', 'short', 'skip'].includes(state.settings.bootIntro) ? state.settings.bootIntro : 'short';
  els.setHighlight.checked = !!state.settings.highlight;
  els.setFontSize.value = state.settings.fontSize || DEFAULT_FONT_SIZE;
  els.setUiFontSize.value = state.settings.uiFontSize || 13;
  applyUiFontPresets(); // 界面字体下拉(按平台填充,幂等)
  syncUiFontFamilyControls();
  applyFontPresets(); // 终端字体下拉(按平台填充,幂等)
  syncFontFamilyControls();
  els.setAutoReconnect.checked = state.settings.autoReconnect !== false;
  els.setVerify.checked = state.settings.verifyHostKey !== false;
  els.setAutoTrust.checked = state.settings.autoTrustHostKey === true;
  els.setCmdRecord.checked = state.settings.cmdRecord !== false;
  els.setSessionLog.checked = state.settings.sessionLog !== false;
  els.setAutoFillPw.checked = state.settings.autoFillPassword !== false;
  if (els.setWinScpProtocol) els.setWinScpProtocol.value = winScpProtocol();
  els.setLockIdle.value = Number(state.settings.lockIdleMin) > 0 ? state.settings.lockIdleMin : 0;
  renderAnsiEditor();
  refreshLockNote();
  els.settingsModal.classList.remove('hidden');
}

// 闲置锁定依赖 App 密码:未设置密码时禁用输入并说明(否则会静默不生效)
function refreshLockNote() {
  window.api.lockHas().then((r) => {
    const has = !!(r && r.ok && r.has);
    els.setLockIdle.disabled = !has;
    els.lockNote.textContent = has ? '' : '⚠ 未设置 App 密码,闲置锁定不会生效,请先在下方设置密码';
  });
}

// 渲染 ANSI 16 色编辑器(颜色选择器,改色即时生效)
const ANSI_NAMES = ['黑', '红', '绿', '黄', '蓝', '紫', '青', '白', '亮黑', '亮红', '亮绿', '亮黄', '亮蓝', '亮紫', '亮青', '亮白'];
function renderAnsiEditor() {
  const box = els.ansiEditor;
  box.innerHTML = '';
  // 显示当前生效色板(用户自定义优先,否则当前主题自带色板,兜底默认);改动即写入 customAnsi 覆盖主题色
  const th = currentTheme();
  const colors = state.settings.customAnsi || th.ansi || DEFAULT_ANSI;
  colors.forEach((hex, i) => {
    const row = document.createElement('label');
    row.className = 'ansi-row';
    row.title = `${ANSI_NAMES[i]} (${i + 1})`;
    const picker = document.createElement('input');
    picker.type = 'color';
    picker.value = hex;
    picker.addEventListener('input', () => {
      if (!state.settings.customAnsi) state.settings.customAnsi = [...DEFAULT_ANSI];
      state.settings.customAnsi[i] = picker.value;
      saveSettings();
      applyTheme(); // 即时预览
    });
    const name = document.createElement('span');
    name.textContent = ANSI_NAMES[i];
    row.appendChild(picker);
    row.appendChild(name);
    box.appendChild(row);
  });
}
// 重置 ANSI 色板为默认
function resetAnsi() {
  state.settings.customAnsi = null;
  saveSettings();
  renderAnsiEditor();
  applyTheme();
}

// ---- 弹窗焦点锁(密码框“无法输入”的根因)----
// 原生菜单关闭、终端重新聚焦、堡垒机 webview 抢焦点,都可能把焦点从刚打开的弹窗
// 抢回终端;此后按键被 BODY 兜底转发进终端,密码框始终为空。
// Windows 上原生菜单/对话框关闭后的焦点恢复可能延迟,且可能滞留在窗口菜单栏:
// 渲染层 focus() 不够 → 额外让主进程 focus 窗口/webContents,并延长补聚焦重试。
let __lastWinFocusAt = 0;
// 多个弹窗叠加时(导入弹窗上面再开“输入备份密码”),DOM 中后出现的在上层。
// 焦点/按键守卫必须操作最上层弹窗,否则会把按键抢到背后的导入弹窗(导入备份密码无法输入的根因)。
function topVisibleModal() {
  const modals = document.querySelectorAll('.modal:not(.hidden)');
  return modals.length ? modals[modals.length - 1] : null;
}
function ensureWindowFocus() {
  if (document.hasFocus()) return;
  const now = Date.now();
  if (now - __lastWinFocusAt < 500) return; // 节流,避免连续重试刷 IPC
  __lastWinFocusAt = now;
  try { window.api && window.api.focusWindow && window.api.focusWindow(); } catch { /* ignore */ }
}
function focusModalInput(modalEl, inputEl) {
  if (!modalEl || !inputEl) return;
  const apply = () => {
    // 锁定期间不把焦点抢去弹窗输入框(否则看起来又是"锁定后输不了密码")
    if (lockOverlayVisible()) { focusLockInput(); return; }
    if (modalEl.classList.contains('hidden')) return;
    const ae = document.activeElement;
    if (ae && modalEl.contains(ae) && ae !== modalEl) return; // 用户正在弹窗内操作
    try { inputEl.focus(); } catch { /* ignore */ }
  };
  ensureWindowFocus(); // 只在弹窗刚打开时抢回 OS 焦点(用户刚发起操作)
  apply();
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(apply);
  // Windows 原生菜单/confirm 关闭后的焦点恢复可能晚于 250ms;多补几次,覆盖延迟恢复。
  setTimeout(apply, 50);
  setTimeout(apply, 250);
  setTimeout(apply, 500);
  setTimeout(apply, 1000);
  setTimeout(apply, 2000);
}

// ---- 修改密码(App 密码锁 + 数据库整库重新加密) ----
function openPwdModal() {
  els.pwdCurrent.value = els.pwdNew.value = els.pwdConfirm.value = '';
  els.pwdMsg.classList.add('hidden');
  els.pwdModal.classList.remove('hidden');
  focusModalInput(els.pwdModal, els.pwdCurrent);
}
function closePwdModal() { els.pwdModal.classList.add('hidden'); }
async function changePassword() {
  const cur = els.pwdCurrent.value;
  const n1 = els.pwdNew.value;
  const n2 = els.pwdConfirm.value;
  const showErr = (msg) => { els.pwdMsg.textContent = msg; els.pwdMsg.classList.remove('hidden'); };
  if (!cur || !n1) { showErr('请填写当前密码和新密码'); return; }
  if (n1 !== n2) { showErr('两次新密码不一致'); return; }
  const res = await window.api.lockChange(cur, n1);
  if (res && res.ok) {
    closePwdModal();
    refreshLockNote(); // 密码已设置 → 闲置锁定重新可用
    alert('✅ 密码已修改,数据库已用新密码重新加密');
  } else {
    showErr((res && res.error) || '修改失败');
  }
}

// 从 ~/.ssh/config 一键导入(读默认路径 → 主进程解析 → 打开导入弹窗预览,密码/私钥口令需重新填)
// 补充:导入窗内已不提供该按钮(导入窗只保留 Excel);入口在会话列表空态卡片/新手引导/命令面板。
async function importSshConfigSelected() {
  openImportModal(); // 先打开弹窗
  const res = await window.api.importSshConfig();
  if (res && res.ok) {
    els.importResult.innerHTML = '';
    setImportPreview(res.rows);
  } else {
    els.importResult.innerHTML = `<span class="bad">${escHtml((res && res.error) || '解析失败')}</span>`;
  }
}

// 把字体大小/字体应用到所有已打开的终端
// 终端字体下拉按平台填充:只列本平台自带的等宽字体,避免下拉里出现「本机根本没有」的字体名
// (Windows 上还看见 Monaco / SF Mono 这种,选择后实际落不到该字体,只会让人误解)。幂等:同一平台只建一次。
function applyFontPresets() {
  const sel = els.setFontFamily;
  if (!sel || sel.dataset.platformKey === APP_PLATFORM) return;
  const { options } = fontPresetsFor(APP_PLATFORM);
  sel.innerHTML = '';
  for (const [label, value] of options) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    sel.appendChild(opt);
  }
  const cust = document.createElement('option');
  cust.value = '__custom__';
  cust.textContent = '自定义…';
  sel.appendChild(cust);
  sel.dataset.platformKey = APP_PLATFORM;
}

// 界面字体下拉按平台填充(同 applyFontPresets:只列本平台自带的字体族)。幂等。
function applyUiFontPresets() {
  const sel = els.setUiFontFamily;
  if (!sel || sel.dataset.platformKey === APP_PLATFORM) return;
  sel.innerHTML = '';
  for (const [label, value] of uiFontPresetsFor(APP_PLATFORM)) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    sel.appendChild(opt);
  }
  const cust = document.createElement('option');
  cust.value = '__custom__';
  cust.textContent = '自定义…(直接输入 font-family)';
  sel.appendChild(cust);
  sel.dataset.platformKey = APP_PLATFORM;
}

function applyFontSettings() {
  for (const t of state.tabs.values()) {
    try {
      t.term.options.fontSize = state.settings.fontSize || DEFAULT_FONT_SIZE;
      t.term.options.fontFamily = state.settings.fontFamily || DEFAULT_FONT_FAMILY;
      t.term.refresh(0, t.term.rows - 1);
    } catch { /* ignore */ }
  }
}

// 同步字体下拉与自定义输入:当前 fontFamily 不在预设选项里 → 切到「自定义…」并回填输入框
function syncFontFamilyControls() {
  const cur = state.settings.fontFamily || '';
  const opts = [...els.setFontFamily.options].map((o) => o.value);
  if (opts.includes(cur) && cur !== '__custom__') {
    els.setFontFamily.value = cur;
    els.setFontFamilyCustomWrap.style.display = 'none';
  } else {
    els.setFontFamily.value = '__custom__';
    els.setFontFamilyCustom.value = cur;
    els.setFontFamilyCustomWrap.style.display = '';
  }
}

// 界面字体下拉 ↔ 自定义输入同步(与终端字体的 syncFontFamilyControls 同款逻辑)
function syncUiFontFamilyControls() {
  const cur = state.settings.uiFontFamily || '';
  const opts = [...els.setUiFontFamily.options].map((o) => o.value);
  if (opts.includes(cur) && cur !== '__custom__') {
    els.setUiFontFamily.value = cur;
    els.setUiFontFamilyCustomWrap.style.display = 'none';
  } else {
    els.setUiFontFamily.value = '__custom__';
    els.setUiFontFamilyCustom.value = cur;
    els.setUiFontFamilyCustomWrap.style.display = '';
  }
}

// 旧版只有单套 AI 配置 → 迁移成多厂商字典 aiVendors(老用户不丢配置)
function migrateAiVendors() {
  const s = state.settings;
  const vendors = s.aiVendors && typeof s.aiVendors === 'object' ? s.aiVendors : {};
  if (Object.keys(vendors).length === 0) {
    const name = (s.aiVendor || '').trim() || '默认厂商';
    const models = (Array.isArray(s.aiModels) && s.aiModels.length) ? s.aiModels : ['deepseek-v4-flash', 'deepseek-v4-pro'];
    vendors[name] = {
      url: s.aiUrl || '', key: s.aiKey || '', format: s.aiFormat || 'anthropic',
      model: s.aiModel || models[0], models,
    };
    s.aiVendors = vendors;
  }
  if (!s.aiActiveVendor || !vendors[s.aiActiveVendor]) {
    s.aiActiveVendor = Object.keys(vendors)[0] || '';
  }
}

// 常见服务商的"能直接跑通"配置模板(用户最常见的坑:新加厂商后地址为空 → 静默打到
// api.anthropic.com 拿 401/404,看起来就是"AI 用不了")。地址按 normalizeAiUrl 的口径填 base_url:
//   OpenAI 兼容: base 以 /v1 结尾(会自动拼 /chat/completions)
//   Anthropic : base 不带 /v1(会自动拼 /v1/messages,写成 .../v1 会变成 /v1/v1/messages)
const AI_VENDOR_PRESETS = {
  // DeepSeek 官方 OpenAI 兼容接口(推荐):base 以 /v1 结尾,会自动拼 /chat/completions。
  // 同一把 DeepSeek Key 也能走下面的 Anthropic 兼容端点(格式选错才会 401,不要混用)。
  deepseek:   { name: 'DeepSeek',  url: 'https://api.deepseek.com/v1', format: 'openai', models: ['deepseek-v4-flash', 'deepseek-v4-pro'] },
  'deepseek-anthropic': { name: 'DeepSeek', url: 'https://api.deepseek.com/anthropic', format: 'anthropic', models: ['deepseek-v4-flash', 'deepseek-v4-pro'] },
  openai:     { name: 'OpenAI',    url: 'https://api.openai.com/v1', format: 'openai', models: [] },
  dashscope:  { name: '通义千问',   url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', format: 'openai', models: [] },
  zhipu:      { name: '智谱 GLM',  url: 'https://open.bigmodel.cn/api/paas/v4', format: 'openai', models: [] },
  moonshot:   { name: 'Moonshot',  url: 'https://api.moonshot.cn/v1', format: 'openai', models: [] },
  anthropic:  { name: 'Anthropic', url: 'https://api.anthropic.com', format: 'anthropic', models: [] },
  openrouter: { name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', format: 'openai', models: [] },
};

// 把模板应用到"当前激活厂商"(不填 Key,Key 只能用户自己粘)
function applyAiPreset(key) {
  const p = AI_VENDOR_PRESETS[key];
  const v = activeAiVendor();
  if (!p || !v) return;
  v.url = p.url;
  v.format = p.format;
  if (p.models && p.models.length) { v.models = p.models.slice(); v.model = v.models[0]; }
  // 厂商名还停留在"默认厂商/自定义"这类占位名字时,顺手改成模板名
  if (!els.aiVendor.value.trim() || /^(默认厂商|自定义|新建厂商)$/.test(els.aiVendor.value.trim())) {
    els.aiVendor.value = p.name;
  }
  saveSettings();
  fillAiConfig();
  setStatus(`已填入「${p.name}」模板:地址 ${p.url} · ${p.format === 'openai' ? 'OpenAI 兼容' : 'Anthropic'} 格式${p.models.length ? ' · 模型 ' + v.model : ' · 模型请用「＋」自己加'}`);
}

// v3 迁移:默认厂商接入 DeepSeek。旧默认 url 指到 Anthropic 官网,模型却是 deepseek-*(对不上),
// 这里只修正"没配过 / 还是旧默认地址"的厂商 url,不碰用户自己填的其他厂商。
function migrateDeepSeekUrl() {
  const vendors = state.settings.aiVendors && typeof state.settings.aiVendors === 'object' ? state.settings.aiVendors : {};
  const OLD_ANTHROPIC = 'https://api.anthropic.com/v1/messages';
  for (const v of Object.values(vendors)) {
    const url = String(v.url || '').trim();
    if (!url || url === OLD_ANTHROPIC) {
      // 两个端点的路径不同:OpenAI 兼容是 https://api.deepseek.com/v1(/chat/completions),
      // Anthropic 兼容是 https://api.deepseek.com/anthropic(/v1/messages)。
      // 按厂商当前选的「接口格式」补对应地址,否则会出现 .../anthropic/chat/completions 这种 404。
      v.url = v.format === 'openai' ? 'https://api.deepseek.com/v1' : 'https://api.deepseek.com/anthropic';
    }
  }
}

// 取当前激活厂商的配置对象
function activeAiVendor() {
  return (state.settings.aiVendors || {})[state.settings.aiActiveVendor] || null;
}

// 填充厂商下拉框(头部那个)
function fillVendorSelect() {
  const vendors = state.settings.aiVendors || {};
  els.aiVendorSelect.innerHTML = '';
  for (const name of Object.keys(vendors)) {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    els.aiVendorSelect.appendChild(opt);
  }
  els.aiVendorSelect.value = state.settings.aiActiveVendor || '';
}

// 切换到某厂商:激活它并把它的配置填进 ⚙ 面板
function selectAiVendor(name) {
  if (!name || !(state.settings.aiVendors || {})[name]) return;
  state.settings.aiActiveVendor = name;
  saveSettings();
  fillVendorSelect();
  fillAiConfig();
}

// 把当前厂商的配置填进面板(展开 ⚙ 或打开面板/切换厂商时用)
function fillAiConfig() {
  const v = activeAiVendor() || {};
  els.aiVendor.value = state.settings.aiActiveVendor || '';
  els.aiUrl.value = v.url || '';
  els.aiFormat.value = v.format || 'anthropic';
  // 密文解密后显示明文供编辑;老明文(无 enc:v1: 前缀)原样显示
  els.aiKey.value = '';
  if (v.key) {
    decryptSecret(v.key).then((plain) => {
      if (els.aiKey.value === '' && activeAiVendor() === v) els.aiKey.value = plain || '';
    });
  }
  fillModelSelect();
}

// 填充模型下拉框:列出当前厂商的模型列表,当前选中的高亮
function fillModelSelect() {
  const v = activeAiVendor() || {};
  if (!Array.isArray(v.models)) v.models = [];
  // 注意:不再自动补默认模型 —— 否则删空后又会冒出来,看起来"删不掉"。
  // 默认模型只在新建厂商/迁移老配置时填一次。
  els.aiModel.innerHTML = '';
  for (const m of v.models) {
    const opt = document.createElement('option');
    opt.value = m;
    opt.textContent = m;
    els.aiModel.appendChild(opt);
  }
  els.aiModel.value = v.model || v.models[0];
  v.model = els.aiModel.value;
}

// 添加一个模型(加到当前厂商的列表)
function addAiModel() {
  showPrompt({
    title: '添加模型', label: '模型名', value: '',
    onOk: (name) => {
      if (!name) return;
      const v = activeAiVendor() || {};
      if (!Array.isArray(v.models)) v.models = [];
      if (!v.models.includes(name)) v.models.push(name);
      v.model = name;
      saveSettings();
      fillModelSelect();
    },
  });
}

// 删除当前选中的模型(只删当前厂商的)
function delAiModel() {
  const cur = els.aiModel.value;
  if (!cur) return;
  const v = activeAiVendor() || {};
  if (!Array.isArray(v.models)) v.models = [];
  v.models = v.models.filter((m) => m !== cur);
  v.model = v.models[0] || '';
  saveSettings();
  fillModelSelect();
}
function closeSettingsModal() {
  els.settingsModal.classList.add('hidden');
}

// =====================================================================
// AI 运维助手(参考 Netcatty 的 Catty Agent)
// =====================================================================

// ---- 凭据安全存储(与 JMS 密码一致,safeStorage 加密;enc:v1: 前缀标识密文)----
// 之前 H3C 堡垒机密码与 AI Key 明文存 localStorage(设置文件是明文 LevelDB,
// 任何能读 userData 的进程都能拿到)。这里统一:落盘前加密,读取时解密,老明文兼容。
async function encryptSecret(plain) {
  if (!plain) return '';
  if (plain.startsWith('enc:v1:')) return plain; // 已是密文,不重复加密
  try { const r = await window.api.cryptoEncrypt(plain); return (r && r.value) || plain; } catch { return plain; }
}
async function decryptSecret(secret) {
  if (secret && secret.startsWith('enc:v1:')) {
    try {
      const r = await window.api.cryptoDecrypt(secret);
      // 解密失败(main 返回空值)时返回空 —— 绝不能把 enc:v1 密文当密码拿去认证。
      // 跨平台/换机(如 macOS 密文到 Windows)safeStorage 解不开时,旧逻辑 `|| secret`
      // 会把密文字符串当密码发给 JumpServer/SSH → 认证必败且掩盖真实原因。
      if (!r || !r.value) console.warn('[凭据] enc:v1 密码解密失败(可能由其他平台/系统加密),按空密码处理');
      return (r && r.value) || '';
    } catch (e) { console.warn('[凭据] enc:v1 密码解密异常:', e); return ''; }
  }
  return secret || ''; // 老明文/空串原样返回
}

const aiHistory = []; // 对话历史 [{ role, content }]
// 历史上限:只留最近 100 条,防止长时间对话内存无限增长(性能优化)
function pushAiHistory(msg) {
  aiHistory.push(msg);
  if (aiHistory.length > 100) {
    const removed = aiHistory.length - 100;
    aiHistory.splice(0, removed);
    // 上下文截断提示(借鉴 Chaterm ContextManager):粗暴裁剪会让 AI 不知道历史被删,
    // 对早前内容产生幻觉。插入一条显式提示,并让 AI 在必要时请用户补充背景。
    // 用 role:'user' 而非 'system':Anthropic 的 system 走独立参数,混在 messages 里会报错。
    aiHistory.unshift({
      role: 'user',
      content: `[系统提示:为节省上下文,较早的 ${removed} 条对话已被截断。不要臆测截断前的内容;如果执行任务需要那些背景,请主动询问用户补充。]`,
    });
  }
}
let aiBusy = false;
let aiSentHistory = [];   // AI 输入框历史(用户发过的提问),↑↓ 调出
let aiHistoryIndex = -1;  // 当前浏览到的历史位置:-1=未在浏览

function toggleAiPanel() {
  hideWebviewDuringAiToggle();
  els.aiPanel.classList.toggle('hidden');
  if (!els.aiPanel.classList.contains('hidden')) {
    updateAiHostList();
    fillVendorSelect();
    fillAiConfig();
    els.aiInput.focus();
  }
  refitAll(); // 终端区域宽度变了,重新适配
  syncPanelButtons();
}

// AI 面板开关会让右侧 dock(堡垒机 webview 等)重新布局,Windows 软件渲染下
// webview 原生表面被平移可能拖垮合成器(整窗冻结/工具栏空白、JS 仍在跑)。
// 开关瞬间把 webview 隐藏一帧、布局稳定后再恢复,避开表面重定位的崩溃路径。
// 堡垒机面板没开(webview 本就 display:none)则无操作。
function hideWebviewDuringAiToggle() {
  const wv = els.bastionWebview;
  if (!wv || !wv.style || !els.bastionSlot) return;
  if (els.bastionSlot.classList.contains('hidden')) return; // 堡垒机面板收起,webview 不可见
  if (wv.style.display === 'none') return;                  // 已隐藏,无需处理
  const prev = wv.style.display;
  wv.style.display = 'none';
  // 等 2 帧布局稳定后再恢复;若合成器卡住 rAF 不触发,webview 保持隐藏(比冻结安全)
  let restored = false;
  const restore = () => { if (!restored) { restored = true; wv.style.display = prev; } };
  requestAnimationFrame(() => requestAnimationFrame(restore));
  setTimeout(restore, 100); // 兜底:rAF 因合成器卡住不触发时,100ms 后强制恢复
}

// 刷新 AI 面板的主机多选下拉:列出所有已连接主机(带复选框),可勾选多个
function updateAiHostList() {
  const panel = els.aiHostPanel;
  panel.innerHTML = '';
  const connected = [...state.tabs.values()].filter((t) => t.status === 'connected');
  if (connected.length === 0) {
    panel.innerHTML = '<div class="ai-host-empty">未连接主机</div>';
    state.aiSelectedHosts.clear();
    updateAiHostLabel();
    return;
  }
  // 首次(或没选)默认全选已连接主机
  if (state.aiSelectedHosts.size === 0) {
    for (const t of connected) state.aiSelectedHosts.add(t.sessionId);
  }
  for (const t of connected) {
    const label = document.createElement('label');
    label.className = 'ai-host-opt';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = state.aiSelectedHosts.has(t.sessionId);
    cb.addEventListener('change', () => {
      if (cb.checked) state.aiSelectedHosts.add(t.sessionId);
      else state.aiSelectedHosts.delete(t.sessionId);
      updateAiHostLabel();
    });
    const span = document.createElement('span');
    span.textContent = `${t.session.name} (${t.session.host})`;
    label.appendChild(cb);
    label.appendChild(span);
    panel.appendChild(label);
  }
  updateAiHostLabel();
}

// 更新主机下拉按钮的显示(已选数量 + 名称)
function updateAiHostLabel() {
  const names = [...state.aiSelectedHosts]
    .map((id) => { const t = state.tabs.get(id); return t && t.session ? t.session.name : null; })
    .filter(Boolean);
  const n = names.length;
  els.aiHostLabel.textContent = n ? `已选 ${n} 台: ${names.join(', ')}` : '未选择主机';
  els.aiHostLabel.title = names.join(', ') || '';
}

// 当前正在进行的流式 AI 会话(渲染层实时更新消息气泡用)
let activeAiStream = null;

// 是不是"清屏"类请求(本地拦截用,保证不依赖模型也能清屏)
function isClearRequest(text) {
  const t = String(text).trim();
  return /^(清屏|清除屏幕|清理屏幕|清一下屏|清下屏|clear|cls)\s*$/i.test(t) ||
    /^(请|帮我|麻烦|请帮我)(清屏|清除屏幕|清理屏幕)/.test(t);
}

// 清除 AI 相关终端的显示:优先清"AI 选中的主机"的终端,没选就清当前激活标签
function clearAiTerminals() {
  const tabs = [...state.aiSelectedHosts].map((id) => state.tabs.get(id)).filter((t) => t && t.term);
  const targets = tabs.length
    ? tabs
    : (state.tabs.get(state.activeSessionId) ? [state.tabs.get(state.activeSessionId)] : []);
  for (const t of targets) {
    try { t.term.clear(); } catch { /* ignore */ }
  }
  return targets.length;
}

async function aiSend() {
  const text = els.aiInput.value.trim();
  if (!text || aiBusy) return;
  // 本地兜底:用户直接说"清屏/clear"→ 不清模型,直接本地清屏。
  // 原因:小模型有时只在文字里说"已清屏"而不调用 clear_screen 工具,屏幕根本不会真的被清除。
  if (isClearRequest(text)) {
    const cleared = clearAiTerminals();
    els.aiInput.value = '';
    pushAiHistory({ role: 'user', content: text });
    appendAiMsg('user', text);
    const wrap = appendAiMsg('assistant', '');
    const bodyEl = wrap.querySelector('.ai-msg-body');
    const span = document.createElement('span');
    bodyEl.appendChild(span);
    span.textContent = cleared ? '已清除本地终端屏幕 ✅' : '没有可清屏的终端(请先连接主机)';
    pushAiHistory({ role: 'assistant', content: span.textContent });
    return;
  }
  const av = activeAiVendor(); // 用当前激活厂商的配置发请求
  if (!av || !av.key) {
    alert('请先在 AI ⚙ 里配置当前厂商的 API Key');
    return;
  }
  // 地址/模型为空是"AI 用不了"的头号原因(旧版会静默打到官方 Anthropic 地址拿 401/404),
  // 这里在发请求之前就把该改哪儿说清楚,并顺手展开 ⚙ 面板。
  if (!String(av.url || '').trim() || !String(av.model || '').trim()) {
    els.aiConfig.classList.remove('hidden');
    alert(!String(av.url || '').trim()
      ? '请先在 AI ⚙ 里填「接口地址」\n\nDeepSeek(OpenAI 兼容): https://api.deepseek.com/v1\nDeepSeek(Anthropic 兼容): https://api.deepseek.com/anthropic\n也可以直接用 ⚙ 顶部的「快速模板」一键填好'
      : '请先在 AI ⚙ 里的模型下拉选一个模型(下拉为空说明该厂商还没加模型,点「＋」添加,如 deepseek-v4-flash)');
    return;
  }
  // 记录发送的提问,供 ↑↓ 调出历史(连续重复只记一条,上限 100)
  if (aiSentHistory[aiSentHistory.length - 1] !== text) {
    aiSentHistory.push(text);
    if (aiSentHistory.length > 100) aiSentHistory.shift();
  }
  aiHistoryIndex = -1;
  els.aiInput.value = '';
  // 带上选中主机的上下文,让 AI 知道在操作哪些机器(可多选)
  const selTabs = [...state.aiSelectedHosts]
    .map((id) => state.tabs.get(id))
    .filter((t) => t && t.status === 'connected');
  const ctx = selTabs.length
    ? `(目标主机: ${selTabs.map((t) => `${t.session.name}(${t.session.username}@${t.session.host})`).join(', ')})`
    : '(未连接主机)';
  const hosts = selTabs.map((t) => ({
    host: t.session.host, port: t.session.port, username: t.session.username, password: t.session.password,
    privateKey: t.session.private_key || '', passphrase: t.session.passphrase || '',
    jump: t.session.jump && t.session.jump.host ? t.session.jump : null, // 内网主机:经跳板执行
    verifyHostKey: state.settings.verifyHostKey !== false, // 与主连接同口径:关了就不要再弹指纹框
    autoTrustHostKey: state.settings.autoTrustHostKey === true,
    sessionId: t.sessionId,
  }));
  pushAiHistory({ role: 'user', content: `${ctx}\n${text}` });
  appendAiMsg('user', text);

  // 流式消息容器:正文里放一个 span 实时追加文本;工具执行行作为独立 tool 消息
  const wrap = appendAiMsg('assistant', '');
  const bodyEl = wrap.querySelector('.ai-msg-body');
  const streamSpan = document.createElement('span');
  bodyEl.appendChild(streamSpan);
  const requestId = `ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  activeAiStream = { requestId, bodyEl, streamSpan, text: '' };

  aiBusy = true;
  els.aiSend.disabled = true;
  els.aiStop.classList.remove('hidden'); // 显示"停止"按钮

  let res = null;
  try {
    res = await window.api.aiChat({
      apiKey: await decryptSecret(av.key), // 存的是 safeStorage 密文,发送前解密成明文
      url: av.url,
      model: av.model,
      format: av.format,
      messages: aiHistory,
      hosts, // 多主机:每项含连接信息 + sessionId(命令同步到这些终端)
      requestId, // 流事件用它对应到本条消息
      kbEnabled: state.settings.kbEnabled !== false, // 知识库:AI 对话时注入相关文档片段
    });
  } catch (e) {
    // 主进程抛异常(invoke reject):必须复位 busy 与按钮,否则 AI 面板永久禁用
    aiBusy = false;
    els.aiSend.disabled = false;
    els.aiStop.classList.add('hidden');
    if (activeAiStream && activeAiStream.bodyEl) activeAiStream.bodyEl.textContent = `⚠️ 请求异常: ${(e && e.message) || '未知错误'}`;
    activeAiStream = null;
    return;
  }
  aiBusy = false;
  els.aiSend.disabled = false;
  els.aiStop.classList.add('hidden');

  const s = activeAiStream;
  activeAiStream = null;
  if (res && res.ok) {
    pushAiHistory({ role: 'assistant', content: res.text });
    if (s && s.text) fillAiBody(s.bodyEl, s.text); // 流结束用完整文本重渲染(带代码块"执行"按钮)
  } else if (s && !s.text) {
    s.bodyEl.textContent = `⚠️ ${res && res.error ? res.error : '请求失败'}`;
  }
}

// 主进程流式事件 → 实时更新消息气泡(文本逐字出现,工具执行实时显示)
window.api.onAiStream((evt) => {
  const s = activeAiStream;
  if (!s || evt.requestId !== s.requestId) return;
  if (evt.type === 'text') {
    s.text += evt.delta;
    s.streamSpan.textContent = s.text;
    els.aiChat.scrollTop = els.aiChat.scrollHeight;
  } else if (evt.type === 'tool') {
    appendAiMsg('tool', `▶ AI 执行: ${evt.command}`);
  } else if (evt.type === 'tool_result') {
    appendAiMsg('tool', `✓ ${evt.command}\n${String(evt.output).slice(0, 300)}`);
  } else if (evt.type === 'tool_rejected') {
    appendAiMsg('tool', `🚫 已拒绝危险命令: ${evt.command}`);
  } else if (evt.type === 'clear_screen') {
    // AI 要求清屏:清除"AI 选中的主机"的终端(没选就清当前激活标签)
    clearAiTerminals();
  } else if (evt.type === 'error') {
    // 中途出错:流式文本末尾打上错误标记(否则气泡无提示地停在半截)
    s.streamSpan.textContent = s.text + (s.text ? '\n' : '') + '⚠️ ' + (evt.message || '请求出错');
    s.text = s.streamSpan.textContent;
  }
});

// 停止按钮:告诉主进程中断当前 AI 执行
els.aiStop.addEventListener('click', () => {
  if (activeAiStream) window.api.aiStop(activeAiStream.requestId);
});

// 点进 AI 对话区 → 把焦点交给这个容器(tabindex=-1)。
// 不 preventDefault:否则拖选文字会失效。插在下面的消息渲染之前即可。
els.aiChat.addEventListener('mousedown', (e) => {
  const t = e.target;
  if (t && t.closest && t.closest('button, a, input, textarea, select')) return; // 别抢按钮/输入框的焦点
  try { els.aiChat.focus({ preventScroll: true }); } catch { /* ignore */ }
});

// 把文本填进消息体,解析 ```bash 代码块(带"执行"按钮)
function fillAiBody(body, text) {
  body.innerHTML = '';
  const parts = String(text).split(/```(\w*)\n?([\s\S]*?)```/g);
  for (let i = 0; i < parts.length; i++) {
    if (i % 3 === 0) {
      if (parts[i]) body.appendChild(document.createTextNode(parts[i]));
    } else if (i % 3 === 2) {
      const code = parts[i].trim();
      const pre = document.createElement('pre');
      pre.className = 'ai-code';
      pre.textContent = code;
      body.appendChild(pre);
      const actions = document.createElement('div');
      actions.className = 'ai-code-actions';
      const btn = document.createElement('button');
      btn.className = 'btn-mini ai-run';
      btn.textContent = '▶ 在当前终端执行';
      btn.addEventListener('click', () => runInActiveTerminal(code));
      actions.appendChild(btn);
      const cbtn = document.createElement('button');
      cbtn.className = 'btn-mini ai-copy';
      cbtn.textContent = '📋 复制命令';
      cbtn.addEventListener('click', () => {
        window.api.copyText(code);
        setStatus('已复制命令到剪贴板', 'var(--green)');
        cbtn.textContent = '✓ 已复制';
        setTimeout(() => { cbtn.textContent = '📋 复制命令'; }, 1200);
      });
      actions.appendChild(cbtn);
      body.appendChild(actions);
    }
  }
}

// 渲染一条消息;assistant 消息里的 ```bash 代码块会带"执行"按钮
function appendAiMsg(role, text) {
  const wrap = document.createElement('div');
  wrap.className = `ai-msg ${role}`;
  const label = document.createElement('div');
  label.className = 'ai-msg-label';
  const labelText = document.createElement('span');
  labelText.textContent = role === 'user' ? '你' : 'AI';
  label.appendChild(labelText);
  // 一键复制整条消息:选中文字不一定好拖(流式文本边滚边变),给个显式入口
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'ai-msg-copy';
  copyBtn.title = '复制这条消息(含代码块)';
  copyBtn.textContent = '📋';
  copyBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const body = wrap.querySelector('.ai-msg-body');
    const txt = (body ? body.innerText : wrap.innerText) || '';
    if (txt.trim()) window.api.copyText(txt.trim());
    setStatus('已复制 AI 消息到剪贴板', 'var(--green)');
    copyBtn.textContent = '✓';
    setTimeout(() => { copyBtn.textContent = '📋'; }, 1200);
  });
  label.appendChild(copyBtn);
  wrap.appendChild(label);
  const body = document.createElement('div');
  body.className = 'ai-msg-body';
  fillAiBody(body, text);
  wrap.appendChild(body);
  els.aiChat.appendChild(wrap);
  els.aiChat.scrollTop = els.aiChat.scrollHeight;
  return wrap;
}

// 把命令打到当前活动连接的终端里执行
function runInActiveTerminal(command) {
  const t = state.tabs.get(state.activeSessionId);
  if (!t || t.status !== 'connected') { alert('当前没有已连接的终端'); return; }
  if (!confirmDangerousOnTabs([t], command, 'AI 代码块 / 推荐项执行')) return; // 生产 + 危险 → 与手敲同规则
  sendOneShotCommand(t, command); // 先清远端残留行,避免与半条命令拼接
  setStatus(`已在终端执行: ${command.split('\n')[0]}`, 'var(--green)');
}

// 关键字高亮:把输出文本里的关键字用红色 ANSI 包起来
// 高亮正则缓存:关键词没变就不重新编译(原来每次收到数据都 new RegExp,很浪费)
let highlightPattern = null;
let highlightPatternKey = '';
let highlightHasKws = false;
let highlightRawRef = null;
function refreshHighlightCache() {
  const raw = state.settings.highlightKeywords;
  if (raw === highlightRawRef && highlightPattern !== null) return;
  const kws = Array.isArray(raw) ? raw.filter(Boolean) : [];
  const key = kws.join('\u0000'); // 关键词数组变成缓存 key
  highlightRawRef = raw;
  highlightHasKws = kws.length > 0;
  if (highlightPatternKey !== key || highlightPattern === null) {
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // 含中文的关键词用子串匹配(JS 的 \b 不认 CJK 边界,"失败"在"命令失败"里会被 \b 漏掉);
    // 纯 ASCII 关键词保留 \b 词边界(避免 "error" 匹配到 "outerror")。
    const parts = kws.map((k) => (/[一-鿿]/.test(k) ? esc(k) : `\\b${esc(k)}\\b`));
    // 百分比恒高亮(如 80%、100%、>80%、80.5%),无需用户配置;覆盖在关键词之后
    parts.push('\\d+(?:\\.\\d+)?%');
    highlightPattern = new RegExp(`(${parts.join('|')})`, 'gi'); // 整组捕获,替换 $1 = 命中的关键词
    highlightPatternKey = key;
  }
}
function getHighlightPattern() {
  refreshHighlightCache();
  return highlightPattern;
}

// 对已解码的字符串做关键字高亮(GBK 转码后走这里)
function highlightString(text) {
  if (!state.settings.highlight) return text;
  refreshHighlightCache();
  if (!highlightHasKws) return text;
  return text.replace(highlightPattern, '\x1b[31m$1\x1b[0m');
}

// UTF-8 字节流高亮:先流式解码成字符串再着色
function highlightText(tab, bytes) {
  return highlightString(tab.decoder.decode(bytes, { stream: true }));
}

// =====================================================================
// 会话列表(从 SQLite 读取并渲染)
// =====================================================================
let groupsCollapsedOnBoot = false; // 启动时全部分组折叠过一次后置位(只在首次 loadSessions 生效)
async function loadSessions() {
  const [res, gres] = await Promise.all([
    window.api.listSessions(),
    window.api.listGroups(),
  ]);
  if (res.ok) {
    state.sessions = res.sessions;
    state.groups = gres.ok ? gres.groups : [];
    // 默认全部折叠:每次打开 App,「🖥 主机 / 🛡 堡垒机」及其下所有分组都收起,
    // 只显示分组头(列表 / 树形两种视图一样)。只在本次运行内保留展开状态。
    if (!groupsCollapsedOnBoot) {
      state.collapsedGroups.clear();
      for (const g of state.groups) state.collapsedGroups.add(Number(g.id));
      // 无会话时展开「🖥 主机」分组(collapsed=false),露出首次使用空态卡片;有会话则按约定全部收起
      state.collapsedTopHost = state.sessions.length > 0;
      state.collapsedTopBastion = true;
      groupsCollapsedOnBoot = true;
    }
    renderSessionList(els.inputSessionSearch.value);
    maybeShowOnboarding(); // 首次使用(无会话且未完成引导)自动弹新手引导
    // 启动延迟加载:堡垒机资产恢复(读库+渲染)不阻塞首屏,等主界面先出来再异步做。
    // 资产含 4 位数+时对首帧无感知需求,晚 300ms 显示不影响使用。
    setTimeout(() => { try { restoreBastionAssets(); } catch { /* ignore */ } }, 300);
  } else {
    setStatus(`读取会话失败: ${res.error}`, 'var(--red)');
  }
}

// 从 SQLite 恢复上次捕获的堡垒机资产(重启不丢)。资产只含名称/IP/账号/目录/收藏,不含密码。
async function restoreBastionAssets() {
  try {
    // 手动收藏分组独立恢复:与堡垒机资产解耦,即使资产为空/加载失败也要读取分组
    // (否则 SQLite 里已持久化的收藏分组重启后不显示,被误认为"没持久化")
    try {
      const g = await window.api.bastionListFavGroups();
      if (g && g.ok && Array.isArray(g.groups)) state.bastionFavGroups = g.groups;
    } catch { /* 收藏分组读取失败不阻断 */ }
    const r = await window.api.bastionLoadAssets();
    if (!r || !r.ok || !r.byUrl) {
      console.log('[堡垒机] restore: 读取失败或空', r && r.error);
      return;
    }
    const urls = Object.keys(r.byUrl);
    if (!urls.length) {
      console.log('[堡垒机] restore: SQLite 里没有堡垒机资产(键:', JSON.stringify(state.bastionUrl), ')');
      return;
    }
    // 记下数据库里已有的堡垒机 URL:下拉/快捷加载据此列出这些站点(即便没建"保存的连接")
    state.bastionUrls = urls.filter(Boolean);
    // 多个堡垒机合并展示;键用 origin 归一(旧数据可能是深链接 URL 存的,读回来统一成 origin,
    // 这样 persist 时会写回归一后的键,不再分裂)
    const all = [];
    const seen = new Set(); // 跨 URL 按 devId 去重(S2:同一设备在多个键下重复显示)
    for (const u of urls) {
      const favs = new Set(r.byUrl[u].filter((a) => a.favorite).map((a) => a.devId));
      for (const a of r.byUrl[u]) {
        // JMS 资产走独立缓存(jmsAssetCache,登录增量同步用),不混进 H3C 主列表
        if (a.source === 'jms') {
          const byId = state.jmsAssetCache.get(u) || new Map();
          byId.set(a.devId, a);
          state.jmsAssetCache.set(u, byId);
          continue;
        }
        const key = a.devId || (a.name + a.ip);
        if (seen.has(key)) continue;
        seen.add(key);
        // 恢复时清洗历史脏 favGroup("undefinedxxx" 是早期映射 bug 产物,SQLite 里可能还有),
        // 否则重启后首次渲染收藏区会带垃圾分组名;干净的分组正常保留
        const fg = (a.favGroup && a.favGroup.indexOf('undefined') !== 0) ? a.favGroup : undefined;
        all.push({ ...a, bastionUrl: u, favorite: favs.has(a.devId) || !!a.favorite, favGroup: fg });
      }
      if (!state.bastionUrl) state.bastionUrl = bastionOrigin(u) || u;
    }
    // JMS 缓存回填到已配置的 JMS 服务器(state.jmsServers),重启后资产不空跑(不用先拉取)
    for (const s of state.jmsServers) {
      const origin = jmsOrigin(s);
      if (!origin) continue;
      const byId = state.jmsAssetCache.get(origin);
      if (byId && byId.size && (!s.assets || !s.assets.length)) {
        s.assets = [...byId.values()].map((c) => ({
          id: c.devId, name: c.name, address: c.ip, protocols: [{ name: c.proto || 'ssh', port: c.port }],
          accounts: c.accounts || [], nodes: (c.dirs || []).map((n) => ({ name: n })),
        }));
      }
    }
    // 载入手动收藏分组已在函数开头统一处理(与资产解耦)
    if (all.length && stableJson(all) !== stableJson(state.bastionAssets)) {
      // 恢复资产 → H3C 区块默认折叠(左侧分组收起,展开才看)
      state.bastionCollapsed = true;
      state.bastionDirsInit = false; // 目录分组待首次渲染时默认折叠
      state.bastionAssets = all;
      for (const a of all) if (a.favorite) state.bastionFavSet.add(a.devId);
      renderSessionList(els.inputSessionSearch.value);
      console.log('[堡垒机] 已从本地恢复资产:', all.length);
    }
  } catch (e) { console.log('[堡垒机] 恢复资产失败:', e && e.message); }
}

// ---------- 最近连接(一键重连) ----------
function loadRecent() {
  try { state.recent = JSON.parse(localStorage.getItem('polaris.recent')) || []; } catch { state.recent = []; }
}
function saveRecent() {
  try { localStorage.setItem('polaris.recent', JSON.stringify(state.recent)); } catch { /* ignore */ }
}
// 每次连上一个会话,把它记到"最近连接"最前面(去重,最多 8 条)
function recordRecent(sessionId) {
  const t = state.tabs.get(sessionId);
  if (!t || !t.session || !t.session.id) return;
  state.recent = state.recent.filter((r) => r.id !== t.session.id);
  state.recent.unshift({ id: t.session.id, time: Date.now() });
  if (state.recent.length > 8) state.recent.length = 8;
  saveRecent();
}

// 导出会话到 Excel(.xlsx):导出前必须单独设置「导出密码」,文件用该密码加密(ECMA-376 Agile)。
// 密码与 App 解锁密码无关、不落盘;Excel/WPS 打开或导回 Polaris 都要输入它。
function exportSessionsToXlsx(data, defaultName) {
  promptFilePwd('set', { type: 'export', data, defaultName }, `将导出 ${data.length} 个会话。`);
}

// 导出会话:选中分组→导该分组(含子分组);否则 勾选 > 搜索 > 全部(与选择逻辑同步)
async function exportSessions() {
  const checked = selectedSessions(); // 复选框勾选的会话
  const filter = (els.inputSessionSearch.value || '').trim();
  let rows;
  let defaultName = '';
  if (state.activeGroupId != null) {
    const g = state.groups.find((x) => Number(x.id) === Number(state.activeGroupId));
    const ids = new Set(collectGroupAndDescendants(Number(state.activeGroupId)));
    rows = state.sessions.filter((s) => ids.has(Number(s.group_id)));
    defaultName = g ? g.name : '';
  } else if (checked.length) {
    rows = checked;
  } else if (filter) {
    rows = filterSessions(filter);
  } else {
    rows = state.sessions;
  }
  if (!rows.length) { alert('没有可导出的会话'); return; }
  exportSessionsToXlsx(rows.map((s) => ({
    name: s.name, host: s.host, port: s.port, username: s.username,
    password: s.password || '', group: s.group_name || '默认分组',
    suPassword: s.su_password || '',
  })), defaultName);
}

// 导出指定分组的全部会话(分组右键菜单"导出此分组")
async function exportGroup(gid, groupName) {
  const ids = new Set(collectGroupAndDescendants(Number(gid)));
  const rows = state.sessions.filter((s) => ids.has(Number(s.group_id)));
  if (!rows.length) { alert(`分组「${groupName}」没有会话可导出`); return; }
  exportSessionsToXlsx(rows.map((s) => ({
    name: s.name, host: s.host, port: s.port, username: s.username,
    password: s.password || '', group: groupName || '默认分组',
    suPassword: s.su_password || '',
  })), groupName);
}

// 搜索词是完整 IP 地址(4 段点分十进制)→ 对主机 IP 精确匹配,避免子串误伤(搜 1.10 命中 1.100)
function termIsFullIp(t) {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(t);
}

// 堡垒机资产搜索:空格分隔多关键词(如多个 IP/名称),命中任意一个就显示
// 与 filterSessions 语义一致 —— 之前 JMS/H3C 用整体 includes(),空格分隔的多 IP 搜不出来
function bastionAssetMatch(a, filter) {
  const terms = (filter || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  // 资产 IP:JMS 资产用 address 字段(无 ip),H3C 资产用 ip 字段——两者都要搜,否则 JMS 按 IP 搜不到
  const ip = (a.ip || a.address || '').toLowerCase();
  // 账号:JMS 是 [{username}],H3C 是字符串数组,统一提取 username 再匹配
  const accts = (a.accounts || []).map((x) => (typeof x === 'string' ? x : (x && x.username) || '')).filter(Boolean).join(' ');
  const hay = (a.name + ' ' + ip + ' ' + accts).toLowerCase();
  return terms.some((t) => termIsFullIp(t) ? ip === t : hay.includes(t));
}

// 按关键词过滤会话(搜索框):空格分隔多关键词,命中任意一个就显示
function filterSessions(filter) {
  const terms = (filter || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return state.sessions;
  return state.sessions.filter((s) => {
    const hay = `${s.name} ${s.host} ${s.username}`.toLowerCase();
    return terms.some((t) => termIsFullIp(t) ? s.host.toLowerCase() === t : hay.includes(t));
  });
}

// 按视图渲染会话列表:树形(tree)/列表(list)/网格(grid)
// 顶层分成两个分组:「🖥 主机」(所有普通会话分组)+「🛡 堡垒机」(JMS/H3C 资产)
// 首次使用者的空态卡片:会话列表为空时给出行动入口(而非光秃秃一句“新建”)
function buildEmptyHostCard() {
  const card = document.createElement('div');
  card.className = 'session-empty-card';

  const title = document.createElement('div');
  title.className = 'sec-title';
  title.textContent = '👋 还没有任何会话';
  const sub = document.createElement('div');
  sub.className = 'sec-sub';
  sub.textContent = '从下面的入口开始，数据加密保存在本机，不出网。';
  const actions = document.createElement('div');
  actions.className = 'sec-actions';

  const mk = (label, titleAttr, onClick, primary) => {
    const b = document.createElement('button');
    b.className = 'btn-mini' + (primary ? ' sec-primary' : '');
    b.type = 'button';
    b.textContent = label;
    if (titleAttr) b.title = titleAttr;
    b.addEventListener('click', onClick);
    actions.appendChild(b);
  };
  mk('➕ 新建会话', '新建一台主机/堡垒机连接会话', () => openSessionModal(null), true);
  mk('📄 批量导入', '从 Excel(.xlsx) 批量导入主机', () => openImportModal());
  mk('🔑 导入 ~/.ssh/config', '直接读 ~/.ssh/config 生成会话(密码/口令需重新填)', () => importSshConfigSelected());
  mk('⚡ 快捷连接', '输入 user@host[:port] 临时直连,不保存会话', () => toggleQuickConnect());

  const guide = document.createElement('button');
  guide.type = 'button';
  guide.className = 'ob-guide-link';
  guide.textContent = '🚀 查看新手引导';
  guide.addEventListener('click', () => openOnboarding());

  card.appendChild(title);
  card.appendChild(sub);
  card.appendChild(actions);
  card.appendChild(guide);
  return card;
}

// ---- 新手引导向导(首次使用自动弹出,三步;空态卡片可重开) ----
let obStep = 0;
const OB_STEPS = 3;
function obStepsEls() { return document.querySelectorAll('.ob-step'); }
function obDotsEls() { return document.querySelectorAll('.ob-dot'); }
function obRender() {
  obStepsEls().forEach((s, i) => s.classList.toggle('hidden', i !== obStep));
  obDotsEls().forEach((d, i) => d.classList.toggle('active', i === obStep));
  els.obBack.classList.toggle('hidden', obStep === 0);
  const last = obStep === OB_STEPS - 1;
  els.obNext.classList.toggle('hidden', last);
  els.obNext.textContent = obStep === 0 ? '开始 →' : '下一步 →';
  els.obFinish.classList.toggle('hidden', !last);
  els.obSkip.classList.toggle('hidden', last); // 最后一步只剩「开始使用」
}
function openOnboarding() {
  obStep = 0;
  obRender();
  els.onboardingModal.classList.remove('hidden');
}
function closeOnboarding(markDone = true) {
  els.onboardingModal.classList.add('hidden');
  if (markDone && !state.settings.onboardingDone) { state.settings.onboardingDone = true; saveSettings(); }
}
function obNext() { if (obStep < OB_STEPS - 1) { obStep++; obRender(); } }
function obBack() { if (obStep > 0) { obStep--; obRender(); } }
// 首次使用自动弹出:无会话且未完成过引导时,弹一次(之后从空态卡片重开)。
function maybeShowOnboarding() {
  try {
    if (state.settings.onboardingDone || state.sessions.length > 0) return;
    const boot = new URLSearchParams(location.search).get('boot') === '1'; // 正式版有开机过场
    const mode = state.settings.bootIntro || 'short';
    // 过场动画 z-index 9999 会盖住弹窗,等它播完/被跳过再弹;dev/测试无过场几乎立即弹。
    const delay = boot ? (mode === 'full' ? 2000 : mode === 'skip' ? 0 : 1400) : 40;
    let waits = 0;
    const fire = () => {
      try {
        if (state.settings.onboardingDone || state.sessions.length > 0) return;
        // 已经有别的弹窗开着(新建会话/导入/配置…):不要叠上来抢焦点,等它关掉再弹
        if (document.querySelector('.modal:not(.hidden)')) {
          if (waits++ < 5) setTimeout(fire, 1500);
          return;
        }
        openOnboarding();
      } catch { /* ignore */ }
    };
    setTimeout(fire, delay);
  } catch { /* ignore */ }
}

function renderSessionList(filter) {
  const kbWasInside = els.sessionTree.contains(document.activeElement); // 重渲染后把键盘焦点还回去
  els.sessionTree.innerHTML = '';
  const f = (filter || '').toLowerCase();
  const sessions = filterSessions(filter);

  // ---- 虚拟顶级分组头:主机 / 堡垒机 ----
  // 注意:这是 UI 分类容器,不写入 groups 数据库(避免污染真实分组/全选逻辑)
  const topCollapsed = { host: state.collapsedTopHost, bastion: state.collapsedTopBastion };
  const mkTopHead = (label, which) => {
    const head = document.createElement('div');
    head.className = 'asset-group-head top-group';
    head.dataset.topGroup = which; // 键盘导航用:'host' | 'bastion'
    const caret = document.createElement('span');
    caret.className = 'asset-group-caret';
    caret.textContent = topCollapsed[which] ? '▶' : '▼';
    const name = document.createElement('span');
    name.className = 'asset-group-name';
    name.textContent = label;
    head.appendChild(caret);
    head.appendChild(name);
    head.addEventListener('click', () => {
      if (which === 'host') state.collapsedTopHost = !state.collapsedTopHost;
      else state.collapsedTopBastion = !state.collapsedTopBastion;
      renderSessionList(els.inputSessionSearch.value);
    });
    // 顶级分组右键:主机分组 → 创建主机会话;堡垒机分组 → 创建堡垒机连接
    head.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const items = which === 'host'
        ? [
            { label: '➕ 创建主机会话', action: () => openSessionModal(null) },
            { label: '📁 新建分组', action: () => newGroup(null) },
          ]
        : [
            { label: '➕ 创建堡垒机连接', action: () => { openBastionCfg(); els.bastionCfgUrl.focus(); } },
            { label: '🛡 JumpServer(API 对接)', action: openJmsModal },
            { label: '🌐 JumpServer Web 界面', action: openJmsWeb },
            { separator: true },
            { label: '🌐 H3C(浏览器登录)', action: openBastionPanel },
            { separator: true },
            { label: '⭐ 新建收藏分组', action: () => showPrompt({ title: '新建收藏分组', label: '分组名称', value: '', password: false, onOk: (name) => createFavGroup(name, null, state.bastionUrl || '') }) },
            { separator: true },
            { label: '🧹 清除堡垒机历史', action: () => els.bastionClear.click() },
          ];
      showCtxMenu(e.clientX, e.clientY, items);
    });
    return head;
  };

  // ---- 🖥 主机分组 ----
  if (state.searchScope !== 'bastion') {
    const hostContainer = document.createElement('div');
    hostContainer.className = 'top-group-container';
    els.sessionTree.appendChild(mkTopHead('🖥 主机', 'host'));
    if (!topCollapsed.host) {
      if (sessions.length === 0) {
        // 无普通会话:主机分组下提示。无筛选时给首次使用者行动卡片;筛选时只是“没匹配”
        if (f) {
          const empty = document.createElement('div');
          empty.className = 'asset-group';
          empty.textContent = '没有匹配的会话';
          hostContainer.appendChild(empty);
        } else {
          hostContainer.appendChild(buildEmptyHostCard());
        }
      } else {
        const view = state.settings.sessionView || 'tree';
        if (view === 'grid') renderSessionsGrid(sessions, hostContainer);
        else if (view === 'list') renderSessionsList(sessions, hostContainer, filter);
        else renderSessionsTree(sessions, hostContainer, filter);
      }
      els.sessionTree.appendChild(hostContainer);
    }
  }

  // ---- 🛡 堡垒机分组 ----
  if (state.searchScope !== 'host') {
    els.sessionTree.appendChild(mkTopHead('🛡 堡垒机', 'bastion'));
    if (!topCollapsed.bastion) {
      const bastionContainer = document.createElement('div');
      bastionContainer.className = 'top-group-container';
      // 已保存的堡垒机连接(配置弹窗创建)最前;JMS/H3C 资产随后。各渲染块 try/catch 隔离。
      try { renderBastionSavedSessions(bastionContainer, f); } catch (e) { console.warn('[堡垒机] 已保存连接渲染异常:', e); }
      try { renderJmsInSessionList(bastionContainer, f); } catch (e) { console.warn('[堡垒机] JMS 区块渲染异常:', e); }
      try { renderBastionInSessionList(bastionContainer, f); } catch (e) { console.warn('[堡垒机] H3C 区块渲染异常:', e); }
      els.sessionTree.appendChild(bastionContainer);
    }
  }
  refreshSelectAllBtn(); // 搜索词/勾选变化都同步"全选/取消全选"按钮文案
  kbSyncTabStop(kbWasInside); // 重建 DOM 后恢复 roving tabindex / 键盘焦点
}

// =====================================================================
// 会话列表键盘导航(参考 Xshell/FinalShell 的侧边栏树)
//   ↑↓ 上下移动、← 折叠/回到父分组、→ 展开/进入子项、Enter 连接或折叠、Shift+F10 右键菜单
//   Tab 进来只停一次(roving tabindex),不会把几十行逐个 Tab 一遍。
// =====================================================================
const KB_ROW_SEL = '.asset-group-head, .asset-item';
let kbRowKey = null; // 当前键盘焦点行:'t:<host|bastion>' / 'g:<分组id>' / 's:<会话id>'
function kbRowKeyOf(el) {
  if (!el || !el.dataset) return null;
  if (el.dataset.topGroup) return `t:${el.dataset.topGroup}`;
  if (el.dataset.groupId) return `g:${el.dataset.groupId}`;
  if (el.dataset.sessionId) return `s:${el.dataset.sessionId}`;
  return null;
}
// 可导航行:顶级分组头(🖥 主机 / 🛡 堡垒机) + 真实分组头 + 真实会话行
// (JMS/H3C 资产行不参与:它们是合成条目,键盘上没有稳定的定位键)
function kbRows() {
  return [...els.sessionTree.querySelectorAll(KB_ROW_SEL)].filter((el) => kbRowKeyOf(el));
}
function kbFocus(key) {
  if (!key) return false;
  const rows = kbRows();
  const el = rows.find((x) => kbRowKeyOf(x) === key) || null;
  if (!el) return false;
  kbRowKey = key;
  for (const r of rows) r.tabIndex = -1;
  el.tabIndex = 0;
  try { el.focus({ preventScroll: false }); } catch { /* ignore */ }
  return true;
}
function kbSyncTabStop(restoreFocus) {
  const rows = kbRows();
  if (!rows.length) { kbRowKey = null; return; }
  const cur = kbRowKey ? rows.find((x) => kbRowKeyOf(x) === kbRowKey) : null;
  if (!cur) kbRowKey = null;
  for (const r of rows) r.tabIndex = -1;
  (cur || rows[0]).tabIndex = 0;
  if (restoreFocus && cur) { try { cur.focus({ preventScroll: true }); } catch { /* ignore */ } }
}
function kbParentGroupId(el) {
  if (el.dataset.groupId) {
    const g = state.groups.find((x) => Number(x.id) === Number(el.dataset.groupId));
    return g && g.parent_id != null ? Number(g.parent_id) : null;
  }
  const s = state.sessions.find((x) => Number(x.id) === Number(el.dataset.sessionId));
  return s && s.group_id != null ? Number(s.group_id) : null;
}
function kbHandleKeydown(e) {
  const el = e.target;
  const key = kbRowKeyOf(el);
  if (!key) return;
  const rows = kbRows();
  const idx = rows.indexOf(el);
  if (idx < 0) return;
  const topWhich = el.dataset.topGroup || null; // 'host' | 'bastion'
  const isGroup = !topWhich && el.classList.contains('asset-group-head');
  const gid = isGroup ? Number(el.dataset.groupId) : null;
  const topCollapsedNow = () => (topWhich === 'host' ? state.collapsedTopHost : state.collapsedTopBastion);
  const setTopCollapsed = (v) => {
    if (topWhich === 'host') state.collapsedTopHost = v;
    else state.collapsedTopBastion = v;
  };
  const collapsed = topWhich ? topCollapsedNow() : (isGroup && state.collapsedGroups.has(gid));
  const rerender = () => { renderSessionList(els.inputSessionSearch.value); kbFocus(key); };
  const go = (target) => { if (target) { e.preventDefault(); kbFocus(kbRowKeyOf(target)); } };
  switch (e.key) {
    case 'ArrowDown': go(rows[idx + 1]); break;
    case 'ArrowUp': go(rows[idx - 1]); break;
    case 'Home': go(rows[0]); break;
    case 'End': go(rows[rows.length - 1]); break;
    case 'ArrowRight': {
      if (!topWhich && !isGroup) break;
      e.preventDefault();
      if (collapsed) {
        if (topWhich) setTopCollapsed(false); else state.collapsedGroups.delete(gid);
        rerender();
      } else {
        // 已展开 → 进入第一个子项(子项深度必然大于本行;顶级分组没有 depth,直接取下一行)
        const next = rows[idx + 1];
        if (next && (topWhich || Number(next.dataset.depth) > Number(el.dataset.depth))) kbFocus(kbRowKeyOf(next));
      }
      break;
    }
    case 'ArrowLeft': {
      if (!topWhich && !isGroup && !el.dataset.sessionId) break;
      e.preventDefault();
      if (topWhich) {
        if (!collapsed) { setTopCollapsed(true); rerender(); }
        break;
      }
      if (isGroup && !collapsed) { state.collapsedGroups.add(gid); rerender(); break; }
      const pid = kbParentGroupId(el); // 折叠分组 / 会话行 → 跳到父分组头
      if (pid != null) kbFocus(`g:${pid}`);
      break;
    }
    case 'Enter':
    case ' ': {
      e.preventDefault();
      if (topWhich) { setTopCollapsed(!collapsed); rerender(); break; }
      if (isGroup) {
        // 同鼠标点击分组头:选中该组为"全选"目标并展开
        state.activeGroupId = Number(state.activeGroupId) === gid ? null : gid;
        state.collapsedGroups.delete(gid);
        scopeSelectionToTarget();
        rerender();
      } else {
        const s = state.sessions.find((x) => Number(x.id) === Number(el.dataset.sessionId));
        if (s) connectToServer(s); // 同双击
      }
      break;
    }
    case 'ContextMenu': // Shift+F10 / 菜单键 → 同右键
    case 'F10': {
      if (e.key === 'F10' && !e.shiftKey) break;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 24, clientY: r.bottom }));
      break;
    }
    default: break;
  }
}
els.sessionTree.addEventListener('keydown', kbHandleKeydown);
els.sessionTree.addEventListener('focusin', (e) => { const k = kbRowKeyOf(e.target); if (k) kbRowKey = k; });

// 折叠状态只在本次运行内有效:启动时一律全部折叠(见 loadSessions),不再写 localStorage。
// (曾经做过"记住上次展开状态",但产品要求打开 App 默认全收起来 → 已移除)

// ---- 分组层级:树形/列表共用 ----
// 旧版列表视图按 group_name 平铺,子分组会被拆成互不相干的顶级节标题,
// 导致「列表模式看不到层级、和树形模式目录结构不一致」。这里统一按 parent_id 建树。
function buildGroupHierarchy() {
  const ids = new Set(state.groups.map((g) => Number(g.id)));
  const childrenOf = new Map(); // parent id|null → [group]
  for (const g of state.groups) {
    const pid = g.parent_id != null && ids.has(Number(g.parent_id)) ? Number(g.parent_id) : null;
    if (!childrenOf.has(pid)) childrenOf.set(pid, []);
    childrenOf.get(pid).push(g);
  }
  return { ids, childrenOf };
}

function groupSessionsByGroupId(sessions) {
  const by = new Map();
  for (const s of sessions) {
    const gid = Number(s.group_id);
    if (!by.has(gid)) by.set(gid, []);
    by.get(gid).push(s);
  }
  return by;
}

// 分组层级缩进:前 3 层每层 18px(层次清楚),更深每层收为 10px。
// 不收紧的话 5 层缩进就要 90px,窄侧边栏里主机名直接被省略号吃掉。
function groupIndent(depth) {
  const d = Math.max(0, Number(depth) || 0);
  // 默认侧边栏才 240px:每层 14px(前 3 层)+8px(更深)足够看出层级,又不会把主机名挤成省略号
  return Math.min(d, 3) * 14 + Math.max(0, d - 3) * 8;
}

// 渲染整棵分组树。opts.flat=true → 列表模式(与树形共用折叠状态与右键/拖拽/选中,仅保留 list-head 类名做样式区分)
// 搜索时剪枝:只渲染"自身或后代里有命中主机"的分组(保留命中路径)。
// 否则搜一个 IP 会把全部分组头连同 (0) 一起渲染出来,十几行全是空文件夹。
function renderGroupHierarchy(sessions, container, opts = {}) {
  const { ids, childrenOf } = buildGroupHierarchy();
  const byGroup = groupSessionsByGroupId(sessions);
  const flat = !!opts.flat;
  const prune = !!opts.prune;
  const matchMemo = new Map();
  const subtreeHasMatch = (gid) => {
    if (matchMemo.has(gid)) return matchMemo.get(gid);
    let hit = (byGroup.get(gid) || []).length > 0;
    if (!hit) {
      for (const c of childrenOf.get(gid) || []) {
        if (subtreeHasMatch(Number(c.id))) { hit = true; break; }
      }
    }
    matchMemo.set(gid, hit);
    return hit;
  };
  const renderNode = (g, depth) => {
    const gid = Number(g.id);
    if (prune && !subtreeHasMatch(gid)) return; // 无命中后代 → 整个子树跳过
    // 搜索时忽略折叠状态:命中路径自动展开(否则命中的主机被藏在折叠的分组里,搜了等于没搜)
    // 列表/树形共用同一套折叠状态:两种视图切换时展开/折叠一致
    const collapsed = !prune && state.collapsedGroups.has(gid);
    container.appendChild(makeGroupHead(g, depth, collapsed, { flat }));
    if (collapsed) return;
    for (const child of childrenOf.get(gid) || []) renderNode(child, depth + 1);
    for (const s of byGroup.get(gid) || []) {
      const row = makeSessionRow(s);
      row.classList.add('host-item'); // 紧凑小条:左侧竖线分隔+右侧留白+宽度贴合主机名
      row.style.paddingLeft = `${20 + groupIndent(depth)}px`;
      row.dataset.depth = String(depth); // 键盘导航靠它判断父子关系
      container.appendChild(row);
    }
  };
  for (const g of childrenOf.get(null) || []) renderNode(g, 0);
  // 兜底:group_id 已失效/为空的会话不能凭空消失(正常会被迁移到「默认分组」,极少触发)
  const orphans = sessions.filter((s) => !ids.has(Number(s.group_id)));
  if (orphans.length) {
    const head = document.createElement('div');
    head.className = 'asset-group-head list-head';
    head.style.paddingLeft = '8px';
    // 兜底分组也给三角(用户反馈「分组都要有三角」):默认折叠,点三角展开
    const oCollapsed = state.collapsedOrphans !== false;
    const oCaret = document.createElement('span');
    oCaret.className = 'asset-group-caret';
    oCaret.textContent = oCollapsed ? '▶' : '▼';
    const oName = document.createElement('span');
    oName.className = 'asset-group-name';
    oName.textContent = `未分组 (${orphans.length})`;
    head.appendChild(oCaret);
    head.appendChild(oName);
    head.title = `未分组 (${orphans.length})\n点三角折叠/展开`;
    head.addEventListener('click', () => {
      state.collapsedOrphans = !(state.collapsedOrphans !== false);
      renderSessionList(els.inputSessionSearch.value);
    });
    container.appendChild(head);
    if (oCollapsed) return;
    for (const s of orphans) {
      const row = makeSessionRow(s);
      row.classList.add('host-item');
      container.appendChild(row);
    }
  }
}

// 建一个会话行(名称 + 悬停地址;拖拽/双击/右键)
function makeSessionRow(s) {
  const item = document.createElement('div');
  const prod = isSessionProd(s); // 生产分组会话:红色警示
  const isTelnet = (s.protocol || 'ssh') === 'telnet';
  item.className = 'asset-item' + (prod ? ' prod' : '');
  const extraAccts = normalizeAccounts(s.accounts).length;
  item.title = `${s.name}\n${s.username}@${s.host}:${s.port}${extraAccts ? `\n另有 ${extraAccts} 个账号(连接时可选择)` : ''}${prod ? '\n🔴 生产环境!' : ''}`;
  const check = document.createElement('input');
  check.type = 'checkbox';
  check.className = 'asset-check';
  check.checked = state.selectedForBatch.has(s.id);
  if (isTelnet) { check.disabled = true; check.title = 'Telnet 会话不支持批量执行/SFTP(仅 SSH)'; }
  check.addEventListener('change', () => {
    if (check.checked) state.selectedForBatch.add(s.id);
    else state.selectedForBatch.delete(s.id);
    updateBatchBar();
  });
  const icon = document.createElement('span');
  icon.className = 'icon';
  icon.textContent = isTelnet ? '🔧' : '🖥';
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = s.name;
  item.dataset.sessionId = s.id; // 键盘导航/自动化测试定位用
  item.appendChild(check);
  item.appendChild(icon);
  item.appendChild(name);
  if (isTelnet) {
    const badge = document.createElement('span');
    badge.className = 'proto-badge';
    badge.textContent = 'TEL';
    item.appendChild(badge);
  }

  // 点会话行 = 用户改在操作会话:已打开的切到对应标签(SFTP 跟着走);
  // 没打开的 → 下方收起 SFTP(没有连接,不显示文件面板)。勾选框点击只做批量勾选,不切换。
  item.addEventListener('click', (e) => {
    if (e.target === check) return;
    if (state.activeGroupId != null) {
      state.activeGroupId = null;
      renderSessionList(els.inputSessionSearch.value);
    }
    const openTab = findTabBySessionId(s.id);
    if (openTab) {
      activateTab(openTab.sessionId); // 会应用该标签自己的 SFTP 状态
    }
    // 点未打开的会话:不关闭当前标签的 SFTP(各标签 SFTP 独立,互不影响)
  });

  item.draggable = true;
  item.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData('text/plain', String(s.id));
    e.dataTransfer.effectAllowed = 'move';
    item.classList.add('dragging');
  });
  item.addEventListener('dragend', () => item.classList.remove('dragging'));
  item.addEventListener('dblclick', () => connectToServer(s));
  item.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showCtxMenu(e.clientX, e.clientY, [
      { label: '✏️ 编辑', action: () => openSessionModal(s) },
      { label: '📋 克隆', action: () => cloneSession(s) },
      { label: '🗑 删除', danger: true, action: () => removeSession(s.id) },
    ]);
  });
  return item;
}

// 树形视图:分组 = 可折叠文件夹(所有连接都挂在某个分组下,无"未分组"概念)
// 找某分组的"顶级祖先"分组 id(沿 parent_id 一直往上;孤儿返回 null)
function topLevelGroupId(gid) {
  let g = state.groups.find((x) => Number(x.id) === Number(gid));
  if (!g) return null;
  while (g.parent_id != null) {
    const parent = state.groups.find((p) => Number(p.id) === Number(g.parent_id));
    if (!parent) break;
    g = parent;
  }
  return Number(g.id);
}
// 收集某分组及其全部后代分组的 id(全选/导出/删除联动用)
function collectGroupAndDescendants(gid) {
  const out = [Number(gid)];
  for (const g of state.groups) {
    if (Number(g.parent_id) === Number(gid)) out.push(...collectGroupAndDescendants(g.id));
  }
  return out;
}

// 渲染一个分组头(支持缩进);depth 越深缩进越多
// opts.flat=true:列表模式(无折叠三角,层级只用缩进表达;右键菜单/拖拽/选中行为与树形一致)
function makeGroupHead(g, depth, collapsed, opts) {
  const flat = !!(opts && opts.flat);
  const gid = Number(g.id);
  const isProd = !!g.is_prod;
  const directCount = state.sessions.filter((s) => Number(s.group_id) === gid).length;
  // 含子分组的合计:父分组下 0 台直属但子分组里有主机时,只显示 (0) 会让人以为里面是空的
  const scopeIds = new Set(collectGroupAndDescendants(gid));
  const totalCount = state.sessions.filter((s) => scopeIds.has(Number(s.group_id))).length;
  const head = document.createElement('div');
  head.className = 'asset-group-head' + (isProd ? ' prod' : '') + (flat ? ' list-head' : '');
  head.style.paddingLeft = `${6 + groupIndent(depth)}px`;
  head.dataset.depth = String(depth); // 键盘导航靠它判断父子关系
  const caret = document.createElement('span');
  caret.className = 'asset-group-caret';
  // 两种视图都能折叠(列表模式以前没有三角,只能全展开一个巨大列表)
  caret.textContent = collapsed ? '▶' : '▼';
  const gname = document.createElement('span');
  gname.className = 'asset-group-name';
  gname.textContent = g.name + (isProd ? ' 🔴' : '');
  const gcount = document.createElement('span');
  gcount.className = 'asset-group-count';
  // 直属/合计不同时写成 (直属/合计),如「华东 (0/3)」
  gcount.textContent = totalCount > directCount ? `(${directCount}/${totalCount})` : `(${directCount})`;
  head.appendChild(caret);
  head.appendChild(gname);
  head.appendChild(gcount);
  // 悬停提示:完整路径(深层同名分组靠缩进区分不够)+ 主机数 + 操作提示
  const path = groupPathLabel(g);
  head.title = `${path}\n`
    + (totalCount > directCount ? `直属 ${directCount} 台 · 含子分组共 ${totalCount} 台` : `${directCount} 台主机`)
    + `\n点三角折叠/展开 · 拖动主机到此处可移入 · 右键管理`;
  // 小三角:折叠/展开,同时把该组设为"全选"目标(用户点开分组=想操作这组)
  caret.addEventListener('click', (e) => {
    e.stopPropagation();
    if (collapsed) state.collapsedGroups.delete(gid);
    else state.collapsedGroups.add(gid);
    state.activeGroupId = gid;
    renderSessionList(els.inputSessionSearch.value);
  });
  // 点分组头(除小三角):选中该组作为"全选"目标(并展开它),再点一次取消选中
  head.addEventListener('click', () => {
    state.activeGroupId = (Number(state.activeGroupId) === gid) ? null : gid;
    state.collapsedGroups.delete(gid);
    scopeSelectionToTarget(); // 选中分组后:清除其他分组的勾选
    renderSessionList(els.inputSessionSearch.value);
  });
  head.classList.toggle('active-group', Number(state.activeGroupId) === gid);
  head.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showCtxMenu(e.clientX, e.clientY, [
      { label: '➕ 创建主机会话', action: () => openSessionModal(null, gid) },
      { label: '✏️ 重命名分组', action: () => renameGroup(gid, g.name) },
      { label: '📁 新建子分组', action: () => newGroup(gid) },
      { label: isProd ? '🔴 取消生产标记' : '🚨 标记为生产环境', action: () => toggleGroupProd(gid, g.name) },
      { label: '📤 导出此分组', action: () => exportGroup(gid, g.name) },
      { label: '🗑 删除分组', danger: true, action: () => deleteGroup(gid, g.name) },
    ]);
  });
  head.dataset.groupId = gid;
  // ---- 分组拖拽:① 拖到分组头「中间」= 变成它的子分组;② 拖到上/下边缘 = 插到同级的它前/后 ----
  head.draggable = true;
  head.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData('application/x-polaris-group', String(gid));
    e.dataTransfer.effectAllowed = 'move';
    head.classList.add('dragging');
  });
  head.addEventListener('dragend', () => {
    head.classList.remove('dragging');
    head.classList.remove('drag-over', 'drop-before', 'drop-after', 'drop-inside');
  });
  const isGroupDrag = (e) => {
    try { return e.dataTransfer && [...e.dataTransfer.types].includes('application/x-polaris-group'); }
    catch { return false; }
  };
  // 拖到分组头的哪个区:上 28% = 插到前面、下 28% = 插到后面、中间 = 成为子分组
  const dropZoneOf = (e) => {
    const r = head.getBoundingClientRect();
    const y = e.clientY - r.top;
    if (y < r.height * 0.28) return 'before';
    if (y > r.height * 0.72) return 'after';
    return 'inside';
  };
  head.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    head.classList.remove('drag-over', 'drop-before', 'drop-after', 'drop-inside');
    if (isGroupDrag(e)) head.classList.add('drop-' + dropZoneOf(e));
    else head.classList.add('drag-over'); // 会话拖进来 = 移进本分组
  });
  head.addEventListener('dragleave', () => head.classList.remove('drag-over', 'drop-before', 'drop-after', 'drop-inside'));
  head.addEventListener('drop', (e) => {
    e.preventDefault();
    const zone = isGroupDrag(e) ? dropZoneOf(e) : null;
    head.classList.remove('drag-over', 'drop-before', 'drop-after', 'drop-inside');
    if (isGroupDrag(e)) {
      const from = parseInt(e.dataTransfer.getData('application/x-polaris-group'), 10);
      if (from && gid && from !== gid) moveGroupTo(from, gid, zone);
      return;
    }
    const sid = parseInt(e.dataTransfer.getData('text/plain'), 10);
    if (sid && gid) moveSessionToGroup(sid, gid);
  });
  return head;
}

// 树形视图:支持分组嵌套(子分组缩进显示),父折叠时整棵子树隐藏
function renderSessionsTree(sessions, container, filter) {
  // 最近连接:只在未搜索时显示在列表最顶部,点击/双击可一键重连
  if (!(els.inputSessionSearch.value || '').trim()) {
    const recentSessions = state.recent
      .map((r) => state.sessions.find((s) => s.id === r.id))
      .filter(Boolean);
    if (recentSessions.length) {
      const head = document.createElement('div');
      head.className = 'asset-group-head';
      const caret = document.createElement('span');
      caret.className = 'asset-group-caret';
      caret.textContent = state.recentCollapsed ? '▶' : '▼';
      const label = document.createElement('span');
      label.className = 'asset-group-name';
      label.textContent = '🕘 最近连接';
      head.appendChild(caret);
      head.appendChild(label);
      // 点三角或整行:折叠/展开"最近连接"(和普通分组的三角行为一致)
      const toggleRecent = (e) => {
        e.stopPropagation();
        state.recentCollapsed = !state.recentCollapsed;
        renderSessionList(els.inputSessionSearch.value);
      };
      caret.addEventListener('click', toggleRecent);
      head.addEventListener('click', toggleRecent);
      container.appendChild(head);
      if (!state.recentCollapsed) {
        for (const s of recentSessions) {
          const r = makeSessionRow(s);
          r.classList.add('host-item'); // 紧凑小条:左侧竖线分隔+右侧留白+宽度贴合主机名
          container.appendChild(r);
        }
      }
    }
  }
  // 与列表模式共用同一套 parent_id 分组层级,保证两种视图的目录结构一致
  // 搜索时 prune:没有命中主机(含子分组)的分组头不渲染
  renderGroupHierarchy(sessions, container, { flat: false, prune: !!String(filter || '').trim() });
}

// 列表视图:与树形模式完全同一套分组层级 + 折叠状态(都能点三角收起来);
// 保留 list-head 类名,便于样式/自动化测试区分视图。
function renderSessionsList(sessions, container, filter) {
  renderGroupHierarchy(sessions, container, { flat: true, prune: !!String(filter || '').trim() });
}

// 网格视图:会话卡片
function renderSessionsGrid(sessions, container) {
  const wrap = document.createElement('div');
  wrap.className = 'session-grid';
  for (const s of sessions) {
    const card = document.createElement('div');
    card.className = 'session-card';
    card.dataset.sessionId = s.id; // 标签右键"定位到会话列表"靠它找到卡片
    const isTelnet = (s.protocol || 'ssh') === 'telnet';
    card.title = `${s.name}\n${s.username}@${s.host}:${s.port}${isTelnet ? '\n(Telnet)' : ''}`;
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.className = 'card-check';
    check.checked = state.selectedForBatch.has(s.id);
    if (isTelnet) { check.disabled = true; check.title = 'Telnet 会话不支持批量执行/SFTP(仅 SSH)'; }
    check.addEventListener('change', () => {
      if (check.checked) state.selectedForBatch.add(s.id);
      else state.selectedForBatch.delete(s.id);
      updateBatchBar();
    });
    const icon = document.createElement('div');
    icon.className = 'card-icon';
    icon.textContent = isTelnet ? '🔧' : '🖥';
    const name = document.createElement('div');
    name.className = 'card-name';
    name.textContent = s.name;
    const addr = document.createElement('div');
    addr.className = 'card-addr dim';
    addr.textContent = `${isTelnet ? 'telnet' : s.username}@${s.host}`;
    card.appendChild(check);
    card.appendChild(icon);
    card.appendChild(name);
    card.appendChild(addr);
    card.addEventListener('dblclick', () => connectToServer(s));
    card.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showCtxMenu(e.clientX, e.clientY, [
        { label: '✏️ 编辑', action: () => openSessionModal(s) },
        { label: '📋 克隆', action: () => cloneSession(s) },
        { label: '🗑 删除', danger: true, action: () => removeSession(s.id) },
      ]);
    });
    wrap.appendChild(card);
  }
  container.appendChild(wrap);
}

// 切换会话列表视图(网格/列表/树形)
function setSessionView(view) {
  state.settings.sessionView = view;
  saveSettings();
  syncViewButtons();
  renderSessionList(els.inputSessionSearch.value);
}
function syncViewButtons() {
  const v = state.settings.sessionView || 'tree';
  els.vsGrid.classList.toggle('active', v === 'grid');
  els.vsList.classList.toggle('active', v === 'list');
  els.vsTree.classList.toggle('active', v === 'tree');
}

// =====================================================================
// 会话多选 + 批量操作(连接/关闭/SFTP上传下载)
// =====================================================================
function updateBatchBar() {
  const n = state.selectedForBatch.size;
  els.batchBar.classList.toggle('hidden', n === 0);
  els.batchCount.textContent = `已选 ${n} 台`;
  refreshSelectAllBtn(); // 勾选变化时同步"全选/取消全选"按钮文案
}

// 刷新搜索行"全选"按钮:当前搜索结果全被勾选 → 显示"取消全选",否则显示"全选"
// 计算"全选"的目标会话:有搜索词按搜索结果;没搜索且选中了某个分组 → 只针对该组;否则全部
function selectAllTarget() {
  const f = (els.inputSessionSearch.value || '').trim();
  if (f) return filterSessions(f);
  if (state.activeGroupId != null) {
    // 选中分组 → 含它及全部子分组的会话(Number() 兜底防类型错乱)
    const ids = new Set(collectGroupAndDescendants(Number(state.activeGroupId)));
    return state.sessions.filter((s) => ids.has(Number(s.group_id)));
  }
  return state.sessions;
}

function refreshSelectAllBtn() {
  const target = selectAllTarget();
  if (target.length === 0) {
    els.btnSelectAllFiltered.textContent = '全选';
    els.btnSelectAllFiltered.classList.remove('active');
    return;
  }
  const all = target.every((s) => state.selectedForBatch.has(s.id));
  // 选中了分组 → 按钮文案提示作用范围
  const isGroup = state.activeGroupId != null;
  els.btnSelectAllFiltered.textContent = isGroup ? (all ? '取消本组全选' : '全选本组') : (all ? '取消全选' : '全选');
  els.btnSelectAllFiltered.classList.toggle('active', all);
}

// 选中某分组/未分组后:清除"其他分组"里已勾选的主机(选择只针对当前目标)
function scopeSelectionToTarget() {
  if (state.activeGroupId == null) return;
  const targetIds = new Set(selectAllTarget().map((s) => s.id));
  for (const id of [...state.selectedForBatch]) {
    if (!targetIds.has(id)) state.selectedForBatch.delete(id);
  }
  updateBatchBar();
}

// 点"全选":把目标会话全部勾选;再点一次取消
function toggleSelectAllFiltered() {
  const target = selectAllTarget();
  if (target.length === 0) return;
  const allSelected = target.every((s) => state.selectedForBatch.has(s.id));
  if (allSelected) {
    for (const s of target) state.selectedForBatch.delete(s.id);
  } else {
    for (const s of target) state.selectedForBatch.add(s.id);
  }
  updateBatchBar();
  renderSessionList(els.inputSessionSearch.value); // 重绘刷新勾选框和按钮
}
function selectedSessions() {
  return [...state.selectedForBatch]
    .map((id) => state.sessions.find((s) => s.id === id))
    .filter(Boolean);
}
// 按数据库会话 id 找已打开的标签
function findTabBySessionId(dbId) {
  for (const t of state.tabs.values()) {
    if (t.session && t.session.id === dbId) return t;
  }
  return null;
}

function batchClear() {
  state.selectedForBatch.clear();
  updateBatchBar();
  renderSessionList(els.inputSessionSearch.value);
}

// 批量连接:打开所有选中的、尚未打开的会话
function batchConnect() {
  for (const s of selectedSessions()) {
    if (!findTabBySessionId(s.id)) connectToServer(s, { background: true }); // 批量:后台开标签,不抢焦点
  }
  batchClear();
}

// 批量关闭:关闭选中会话里已打开的终端
function batchClose() {
  for (const id of [...state.selectedForBatch]) {
    const t = findTabBySessionId(id);
    if (t) closeTab(t.sessionId);
  }
  batchClear();
}

// 菜单「连接选中会话」:连接勾选的会话;若没勾选但当前标签已断开,则重新连接它
function menuConnect() {
  const list = selectedSessions();
  if (list.length) { for (const s of list) if (!findTabBySessionId(s.id)) connectToServer(s, { background: true }); batchClear(); return; }
  const active = state.tabs.get(state.activeSessionId);
  if (active && active.session && active.status !== 'connected' && active.status !== 'connecting') {
    reconnectTab(state.activeSessionId);
    return;
  }
  alert('请先勾选要连接的会话(可点搜索框旁「全选」)');
}

// 菜单「断开当前终端」:断开当前激活标签的连接但保留标签(可重新连接);无激活则断开勾选里已连接的
function menuDisconnect() {
  const activeId = state.activeSessionId;
  if (activeId && state.tabs.get(activeId)) { disconnectTab(activeId); return; }
  const checked = [...state.selectedForBatch];
  let done = 0;
  for (const id of checked) {
    const t = findTabBySessionId(id);
    if (t) { disconnectTab(t.sessionId); done++; }
  }
  if (!done) alert('当前没有可断开的连接');
}

// 锁定中?(闲置自动锁定 / 菜单「锁定」都走覆盖层)
function lockOverlayVisible() {
  return !!els.lockOverlay && !els.lockOverlay.classList.contains('hidden');
}
// 锁定期间把键盘焦点强制抓回密码框:
// 用户常见的操作是"点一下窗口任意位置再敲密码",点空白处会把 activeElement 变成 body,
// 而全局 keydown 里有"BODY 兜底转发给终端"的逻辑 → 密码字符被发到远端 shell,界面看起来
// 就是"输不进密码"(用户报的 bug)。这里三道保险:
//   ① 全局 keydown 最前面:锁定时一律路由到密码框,绝不进终端/快捷键/命令补全;
//   ② 密码框 blur 后立刻抓回;
//   ③ 点覆盖层空白处(非输入框/按钮)不改变焦点。
function focusLockInput() {
  try {
    if (document.activeElement !== els.loPw) els.loPw.focus();
  } catch { /* ignore */ }
}

// 锁定覆盖层(临时锁定):铺满主窗口,保留窗口按钮;会话在底层保持,解锁后原样恢复
function showLockOverlay() {
  els.lockOverlay.classList.remove('hidden');
  // 锁定后窗口收成小卡片(美观),解锁再恢复原尺寸
  if (window.api.lockResize) window.api.lockResize(true).catch(() => {});
  // Windows 上原生菜单栏(文件/编辑/…)在 DOM 之外,覆盖层盖不住,锁定必须显式隐藏
  if (window.api.lockMenu) window.api.lockMenu(false);
  // webview 是原生层,会盖在锁定覆盖层之上(参见 bastion-resize-fix),必须显式隐藏;用 display:none(Windows 上 visibility 不可靠)
  if (els.bastionWebview && els.bastionWebview.style.display !== 'none') els.bastionWebview.style.display = 'none';
  els.loMsg.textContent = '';
  els.loPw.value = '';
  els.loBtn.disabled = false;
  els.loPw.disabled = false;
  els.loPw.focus();
  // 若正处暴力破解锁定,直接进入倒计时
  window.api.lockStatus().then((st) => {
    if (st && st.ok && st.locked) lockOverlayCountdown(st.remainingSec);
  });
}
function hideLockOverlay() {
  els.lockOverlay.classList.add('hidden');
  if (window.api.lockMenu) window.api.lockMenu(true);
  // 解锁后恢复窗口原尺寸/最大化/全屏
  if (window.api.lockResize) window.api.lockResize(false).catch(() => {});
  if (els.bastionWebview && els.bastionWebview.style.display === 'none') {
    els.bastionWebview.style.display = '';
    setTimeout(bastionFitToWidth, 200); // display:none→显示 后重新适配画面宽度
  }
  els.loPw.value = '';
  resetIdleLock(); // 解锁后重新武装闲置自动锁定
}
// 暴力破解锁定倒计时:禁用输入框/按钮,每秒刷新,到 0 恢复
let loCountdownTimer = null;
function lockOverlayCountdown(sec) {
  clearInterval(loCountdownTimer);
  els.loBtn.disabled = true;
  els.loPw.disabled = true;
  let left = Math.max(1, sec);
  els.loMsg.textContent = `尝试次数过多,请 ${left} 秒后再试`;
  loCountdownTimer = setInterval(() => {
    left -= 1;
    if (left <= 0) {
      clearInterval(loCountdownTimer);
      els.loBtn.disabled = false;
      els.loPw.disabled = false;
      els.loMsg.textContent = '';
      els.loPw.focus();
    } else {
      els.loMsg.textContent = `尝试次数过多,请 ${left} 秒后再试`;
    }
  }, 1000);
}
// 提交解锁密码(带防暴力:失败显示剩余次数,锁定显示倒计时)
async function submitLock() {
  const p = els.loPw.value;
  if (!p) { els.loMsg.textContent = '请输入密码'; return; }
  const v = await window.api.lockVerify(p);
  if (!v.ok) {
    if (v.locked) lockOverlayCountdown(v.remainingSec);
    else els.loMsg.textContent = `密码错误,还剩 ${v.attemptsLeft} 次机会`;
    els.loPw.value = '';
    els.loPw.focus();
    return;
  }
  hideLockOverlay();
}

// 菜单/工具栏「锁定」:临时锁定(需已设置 App 密码)
function requestLock() {
  window.api.lockHas().then((r) => {
    if (!r || !r.ok || !r.has) { alert('请先在设置 → 安全 里设置 App 密码'); return; }
    showLockOverlay();
  });
}

// 连接/断开二合一按钮:跟随"当前激活标签"的状态
//   激活标签已连接 → 断开它(保留标签);激活标签已断开 → 重新连接它;无激活标签 → 连接勾选会话
function toggleConnectDisconnect() {
  const t = state.tabs.get(state.activeSessionId);
  if (t) {
    if (t.status === 'connecting') return; // 连接中:不可操作,避免"断开无效"的竞态
    if (t.status === 'connected') { disconnectTab(t.sessionId); return; }
    if (t.session) { reconnectTab(t.sessionId); return; } // 已断开 → 重新连接
  }
  menuConnect(); // 无激活标签 → 连接勾选会话
}
// 刷新二合一按钮的状态:按"当前激活标签"判断
// 高亮规则:有激活标签 → 按钮常亮;文字随状态:已连接→"断开"、连接中→"连接中…"、已断开→"连接"。
//           无激活标签 → 不亮,显示"连接"(连接勾选会话)
function updateConnectBtn() {
  const t = state.tabs.get(state.activeSessionId);
  const st = t ? t.status : null;
  els.btnConnect.classList.toggle('active', !!t);
  if (st === 'connecting') {
    els.btnConnect.textContent = '连接中…';
    els.btnConnect.title = '正在连接…';
  } else if (st === 'connected') {
    els.btnConnect.textContent = '断开';
    els.btnConnect.title = '断开当前终端(标签保留,可重新连接) (⌘Enter)';
  } else {
    els.btnConnect.textContent = '连接';
    els.btnConnect.title = (t && t.session ? '重新连接当前终端' : '连接选中会话') + ' (⌘Enter)';
  }
}

// ---- 闲置自动锁定:一段时间无操作(鼠标/键盘/滚轮)自动锁定;设置分钟数=0 则关闭 ----
let idleLockTimer = null;
function resetIdleLock() {
  clearTimeout(idleLockTimer);
  if (!els.lockOverlay.classList.contains('hidden')) return; // 已锁定,不重复计时
  const min = Number(state.settings.lockIdleMin) || 0;
  if (min <= 0) return;
  idleLockTimer = setTimeout(maybeAutoLock, min * 60 * 1000);
}
// 闲置到点:有密码则弹锁定覆盖层,没设密码就继续计时(不打扰)
async function maybeAutoLock() {
  const r = await window.api.lockHas();
  if (!r || !r.ok || !r.has) { resetIdleLock(); return; }
  showLockOverlay();
}
// capture=true 确保 xterm 内部按键/点击也能重置计时
['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart'].forEach((ev) =>
  document.addEventListener(ev, resetIdleLock, { capture: true, passive: true })
);
// 窗口重新获得焦点(如解锁恢复后)重新计时,保证坐下不动也会再锁定
window.addEventListener('focus', resetIdleLock);

// 批量删除选中会话:一次密码验证后全部删除
async function batchDelete() {
  const list = selectedSessions();
  if (!list.length) return;
  // 安全门槛(与"删分组一次只能删一个顶级分组"一致):
  // 选中的主机若横跨多个顶级分组 → 拒绝,防止"全选所有分组→一次删光"
  const topLevels = new Set();
  for (const s of list) topLevels.add(topLevelGroupId(Number(s.group_id)));
  if (topLevels.size > 1) {
    alert('⚠️ 选中的主机横跨多个顶级分组,为安全起见,请逐个分组删除。');
    return;
  }
  requirePassword(
    `确定删除选中的 ${list.length} 个主机吗?此操作不可恢复,需要验证 App 密码。`,
    async () => {
      for (const s of list) {
        const res = await window.api.removeSession(s.id);
        if (!res.ok) alert(`删除「${s.name}」失败: ${res.error}`);
      }
      batchClear();
      loadSessions();
    }
  );
}

// 右键菜单:动态填充菜单项(会话的 编辑/删除,分组的 重命名/删除,标签的 关闭/复制/重命名…)
// items 每项: { label, action, danger? } 或 { separator: true } 分隔线
let ctxMenuOpenedAt = 0; // 菜单最近打开时间:用于忽略"右键后紧跟的残留 click"
function showCtxMenu(x, y, items) {
  els.ctxMenu.innerHTML = '';
  for (const it of items) {
    if (it.separator) {
      const sep = document.createElement('div');
      sep.className = 'ctx-sep';
      els.ctxMenu.appendChild(sep);
      continue;
    }
    if (it.separatorLabel) {
      // 分组小标题(如"🎨 标记颜色"):纯展示,不响应点击、不收起菜单
      const lbl = document.createElement('div');
      lbl.className = 'ctx-sep-label';
      lbl.textContent = it.label;
      els.ctxMenu.appendChild(lbl);
      continue;
    }
    const div = document.createElement('div');
    div.className = `ctx-item${it.danger ? ' danger' : ''}`;
    div.textContent = it.label;
    // 点菜单项:执行动作并收起菜单。右键(contextmenu)后系统常紧跟一个残留 click,
    // 若菜单第一项正好覆盖右键位置,残留 click 会"点中"菜单项 → 误触发动作 + 菜单一闪而过。
    // 打开后 250ms 内的 click 一律视为残留,忽略(与 window click 防抖一致)。
    div.addEventListener('click', () => {
      if (Date.now() - ctxMenuOpenedAt < 250) return;
      try { it.action(); } catch (e) { console.warn('菜单动作异常:', e); }
      closeCtxMenu('item');
    });
    els.ctxMenu.appendChild(div);
  }
  els.ctxMenu.style.left = `${x}px`;
  els.ctxMenu.style.top = `${y}px`;
  // 记录打开时刻放在菜单构建/测量之后：250ms 防抖只用于忽略"右键残留 click"，
  // 不应当把左键按钮打开菜单的同一 click 也算进去（大列表/慢机器上构建可能耗时）。
  ctxMenuOpenedAt = Date.now();
  els.ctxMenu.classList.remove('hidden');
  // 菜单不能超出视口:搜索出的主机在屏幕最下方/最右侧时,若 x/y 靠近边缘,
  // 菜单会跑到屏幕外 → 用户看不到功能项。测尺寸后往上/往左翻,保证完整可见。
  try {
    const rect = els.ctxMenu.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight;
    if (rect.right > vw - 4) els.ctxMenu.style.left = `${Math.max(4, x - rect.width)}px`;
    if (rect.bottom > vh - 4) els.ctxMenu.style.top = `${Math.max(4, y - rect.height)}px`;
  } catch { /* 测量失败忽略,保持原位置 */ }
  dlog('MENU', `open: ${items.map((i) => (i.separator ? '---' : i.label)).join(' | ')}`);
  // 诊断:排查"菜单一闪而过"(close:blur)时,记录打开瞬间的焦点/面板状态
  const wv = els.bastionWebview;
  dlog('FOCUS', `menu open: hasFocus=${document.hasFocus()} active=${(document.activeElement && (document.activeElement.tagName + (document.activeElement.id ? '#' + document.activeElement.id : ''))) || 'null'} ${wv && wv.executeJavaScript ? ('wv:' + (wv.src ? '有src' : '无src') + (els.bastionSlot.classList.contains('hidden') ? '/隐藏' : '/显示')) : 'wv:无'} menuOpen=true`);
}
function closeCtxMenu(from) {
  // 只在菜单确实开着时记日志:window click/blur 会频繁触发本函数,
  // 若无条件 dlog 会让调试日志被一堆"空关"刷屏(看不到真正的 open/close 配对)
  // from: 记录关闭来源(item=菜单项点击 / click=窗口点击 / blur=窗口失焦),便于排查"一闪而过"
  if (!els.ctxMenu.classList.contains('hidden')) dlog('MENU', `close${from ? ':' + from : ''}`);
  els.ctxMenu.classList.add('hidden');
}

// ---------- 终端调试日志 ----------
// 排查"终端/vim 按键不生效、粘贴后打不出空格"这类问题:常驻记录 按键(含当时焦点)、
// 焦点迁移、收/发数据、连接状态。菜单栏「调试 → 终端调试日志」打开面板(⌘⇧D 同效);内容可能含敏感输入,排查完请清空。
const termDebug = { lines: [], max: 2000 };
// dlog 批量落盘:攒 500ms 的行一次 IPC 发给主进程写文件(高频 dlog 不逐条 IPC,降低开销)
let dlogFlushTimer = null;
let dlogFlushBuf = [];
function dlogFlushToDisk() {
  if (!dlogFlushBuf.length) return;
  const batch = dlogFlushBuf;
  dlogFlushBuf = [];
  try { if (window.api && window.api.appLogDlog) window.api.appLogDlog(batch); } catch { /* ignore */ }
}
function dlog(kind, msg) {
  const d = new Date();
  const ts = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}.${String(d.getMilliseconds()).padStart(3, '0')}`;
  const line = `[${ts}] ${kind} ${msg}`;
  termDebug.lines.push(line);
  if (termDebug.lines.length > termDebug.max) termDebug.lines.splice(0, termDebug.lines.length - termDebug.max);
  // 落盘(默认开启):攒批发送,避免高频 dlog 的 IPC 风暴
  try {
    dlogFlushBuf.push(line);
    if (!dlogFlushTimer) dlogFlushTimer = setTimeout(() => { dlogFlushTimer = null; dlogFlushToDisk(); }, 500);
  } catch { /* ignore */ }
  if (els.debugPanel && !els.debugPanel.classList.contains('hidden')) renderDebugBody();
}
function renderDebugBody() {
  if (els.debugBody) { els.debugBody.textContent = termDebug.lines.join('\n'); els.debugBody.scrollTop = els.debugBody.scrollHeight; }
}
// 未捕获异常 / Promise 拒绝 → 也进调试日志(排查 bug 的关键来源;任何时刻都记录,不受面板开关影响)
window.addEventListener('error', (e) => {
  dlog('ERROR', `未捕获异常: ${e.message || e}${e.filename ? ' @ ' + e.filename + ':' + e.lineno : ''}`);
});
window.addEventListener('unhandledrejection', (e) => {
  const r = e.reason;
  dlog('ERROR', `未处理Promise拒绝: ${(r && r.message) || String(r)}`);
});
function toggleDebugPanel() {
  const hidden = els.debugPanel.classList.contains('hidden');
  els.debugPanel.classList.toggle('hidden', !hidden);
  // 工具栏按钮已按用户要求移出(改由菜单栏「调试」菜单打开),这里保留空值兜底
  if (els.btnDebug) els.btnDebug.classList.toggle('active', hidden);
  if (!hidden) {
    positionDebugPanel(); // 打开时放到记忆位置(默认右下角)
    renderDebugBody();
  }
}
// 把调试面板放到记忆位置 / 默认右下角,并钳回可见区域内
function positionDebugPanel() {
  const panel = els.debugPanel;
  if (!panel || panel.classList.contains('hidden')) return;
  const saved = state.settings.debugPanelPos;
  const w = panel.offsetWidth, h = panel.offsetHeight;
  const vw = window.innerWidth, vh = window.innerHeight;
  let x, y;
  if (saved) {
    x = Math.min(Math.max(0, saved.x), Math.max(0, vw - w));
    y = Math.min(Math.max(0, saved.y), Math.max(0, vh - h));
  } else {
    x = Math.max(0, vw - w - 12);
    y = Math.max(0, vh - h - 12);
  }
  panel.style.left = x + 'px';
  panel.style.top = y + 'px';
}
// 调试面板:按住头部可拖动(点按钮不触发),位置记忆到设置;窗口尺寸变化时钳回可见区
function initDebugPanelDrag() {
  const panel = els.debugPanel;
  const head = panel && panel.querySelector('.debug-head');
  if (!head) return;
  head.addEventListener('mousedown', (e) => {
    if (e.target.closest('button')) return; // 头部按钮不触发拖拽
    const startX = e.clientX, startY = e.clientY;
    const startLeft = panel.offsetLeft, startTop = panel.offsetTop;
    const move = (ev) => {
      const x = Math.min(Math.max(0, startLeft + ev.clientX - startX), Math.max(0, window.innerWidth - panel.offsetWidth));
      const y = Math.min(Math.max(0, startTop + ev.clientY - startY), Math.max(0, window.innerHeight - panel.offsetHeight));
      panel.style.left = x + 'px';
      panel.style.top = y + 'px';
    };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      state.settings.debugPanelPos = { x: panel.offsetLeft, y: panel.offsetTop };
      saveSettings();
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
    e.preventDefault();
  });
  window.addEventListener('resize', positionDebugPanel);
}
function termElInfo(el) {
  if (!el) return 'null';
  const tag = el.tagName || '';
  const id = el.id ? `#${el.id}` : '';
  const cls = typeof el.className === 'string' ? el.className.trim() : '';
  return tag + id + (cls ? '.' + cls.split(/\s+/).join('.') : '');
}

// ---------- 复制辅助:终端以外的可选中区域(AI 对话 / SFTP 日志 / 调试日志…) ----------
// 判定"当前有没有终端以外的文字选中":全局按键兜底会 preventDefault(否则 BODY 焦点按键进不了终端),
// 但那样连 ⌘C 的原生复制也一起吞掉了 —— AI 对话里的文字因此复制不出来。
function hasSelectionOutsideTerm() {
  const sel = window.getSelection && window.getSelection();
  if (!sel || !sel.rangeCount || sel.isCollapsed) return false;
  const node = sel.anchorNode;
  if (!node) return false;
  const el = node.nodeType === 1 ? node : node.parentElement;
  if (!el || !el.closest) return false;
  return !el.closest('.xterm, .xterm-helper-textarea');
}
// ⌘A 在 AI 对话区 = 全选整个对话记录(而不是把按键丢给终端)
function selectAllInRegion(el) {
  const sel = window.getSelection && window.getSelection();
  if (!sel || !el) return;
  const r = document.createRange();
  r.selectNodeContents(el);
  sel.removeAllRanges();
  sel.addRange(r);
}

// ---------- 全局快捷键:⌘K 命令面板 + 高频面板开关 ----------
// 必须注册在下方 window keydown(2459)之前:该 handler 在 BODY 焦点会把按键转发给终端,
// 新快捷键命中组合时要 stopImmediatePropagation 阻断它,否则 ⌘K 等会被当普通键转发。
// mac 用 Cmd,其他平台用 Ctrl(与 xterm 的 isMac 判断一致)。
const PLATFORM_IS_MAC = navigator.platform.toUpperCase().includes('MAC');
window.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  const mod = PLATFORM_IS_MAC ? e.metaKey : e.ctrlKey;
  if (!mod) return;
  const k = e.key ? e.key.toLowerCase() : '';
  if (k === 'k' && !e.shiftKey && !e.altKey) {
    e.preventDefault(); e.stopImmediatePropagation();
    if (els.palette.classList.contains('hidden')) openPalette(); else closePalette(); // ⌘K 开/关命令面板
    return;
  }
  if (!e.shiftKey || e.altKey) return; // 以下均为 Cmd/Ctrl+Shift+字母
  const runShortcut = (fn) => { closePalette(); fn(); }; // 命令面板开着时按快捷键 = 关面板并执行
  switch (k) {
    case 's': e.preventDefault(); e.stopImmediatePropagation(); runShortcut(openSftpEntry); break;
    case 'b': e.preventDefault(); e.stopImmediatePropagation(); runShortcut(toggleBatchPanel); break;
    case 'm': e.preventDefault(); e.stopImmediatePropagation(); runShortcut(toggleCmdPanel); break;
    case 'a': e.preventDefault(); e.stopImmediatePropagation(); runShortcut(toggleAiPanel); break;
    case 't': e.preventDefault(); e.stopImmediatePropagation(); runShortcut(openTunnelModal); break;
    case 'd': e.preventDefault(); e.stopImmediatePropagation(); runShortcut(toggleDebugPanel); break;
    case 'f': e.preventDefault(); e.stopImmediatePropagation(); runShortcut(openFilterModal); break;
  }
}, true);

// 按键捕获:记录"按键 + 此刻焦点",区分按键正常送达终端(xterm textarea)还是被吞(焦点在 BODY/菜单)。
// 同时兜底:BODY 焦点(点面板空白/滚动/切面板后焦点被顶掉)时,把按键转发给当前活跃终端,
// 而不是吞掉 —— 否则"点一下别处(列表/面板/工具栏空白) → 回终端敲 Cmd+A/普通键"会全部失效。
window.addEventListener('keydown', (e) => {
  // 本 handler 自己合成的"转发给终端"按键(见下方 BODY 兜底)不要再被自己处理一遍 ——
  // 否则焦点没真正落到终端(容器不可聚焦/测试桩)时会无限递归转发。
  if (e.__polarisSynthetic) return;
  // 锁定中:所有按键只归密码框(哪怕焦点被顶到 body/终端),绝不转发给 SSH 会话或触发快捷键
  if (lockOverlayVisible()) {
    if (document.activeElement === els.loPw) return; // 焦点正确 → 交给输入框自己处理
    e.preventDefault(); // 防止默认动作把字符插到别处
    focusLockInput();
    // 把这次按键补进密码框(与 BODY 兜底同思路:焦点刚抓回来,这次 keydown 不会再派发一次)
    if (e.key === 'Enter') { submitLock(); return; }
    if (e.key === 'Backspace') { els.loPw.value = els.loPw.value.slice(0, -1); return; }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) els.loPw.value += e.key;
    return;
  }
  // 弹窗打开时绝不允许按键漏进终端(焦点被抢走 → 用户看到的是“密码框无法输入”)
  // 注意:必须取“最上层”弹窗。导入时导入弹窗仍开着、密码弹窗叠在上面,
  // 用 querySelector 会拿到先出现的导入弹窗,把按键/焦点抢到背后的输入框。
  const openModal = topVisibleModal();
  if (openModal) {
    const ae0 = document.activeElement;
    if (!ae0 || !openModal.contains(ae0) || ae0 === openModal) {
      const inp = openModal.querySelector('input:not([type="hidden"]):not([disabled]),textarea:not([disabled]),select:not([disabled])');
      if (inp) { e.preventDefault(); try { inp.focus(); } catch { /* ignore */ } }
      return;
    }
  }
  if (!state.tabs || !state.tabs.size) return;
  const k = e.key;
  if (k === 'Shift' || k === 'Control' || k === 'Alt' || k === 'Meta' || k === 'CapsLock' || k === 'Escape') return;
  const ae = document.activeElement;
  const cls = ae && typeof ae.className === 'string' ? ae.className : '';
  const inTerm = !!cls && cls.indexOf('xterm-helper-textarea') >= 0;
  const isBody = ae === document.body;
  const onMenu = !!cls && cls.indexOf('ctx-menu') >= 0;
  // AI 对话区(可聚集的滚动容器):点进来后焦点在这里,按键既不该被兜底转给终端,
  // 也不该把 ⌘C/⌘A 吞掉 —— 见下方 inAiChat 分支。
  const inAiChat = !!ae && ae.id === 'ai-chat';
  if (!inTerm && !isBody && !onMenu && !inAiChat) return; // 焦点在普通输入框/按钮等 UI 上,与终端无关,不记
  const mod = (e.ctrlKey ? '^' : '') + (e.altKey ? '⌥' : '') + (e.metaKey ? '⌘' : '') + (e.shiftKey ? '⇧' : '');
  const key = k.length === 1 ? (k === ' ' ? '␣' : k) : k;
  const isMod = PLATFORM_IS_MAC ? e.metaKey : e.ctrlKey;
  // 焦点兜底只为了"按键进终端",复制快捷键(⌘C)例外:界面上已经选中了文字(AI 对话/日志/SFTP 路径)
  // 就把这次按键原样交给浏览器做原生复制,否则用户永远复制不出 AI 的回答。
  if ((isBody || inAiChat) && isMod && !e.altKey && !e.shiftKey && k.toLowerCase() === 'c' && hasSelectionOutsideTerm()) {
    dlog('KEY', `'${key}' ${mod} active=${inAiChat ? 'AI-对话区' : 'BODY'} →有选中文字,放行原生复制`);
    return; // 不 preventDefault、不转给终端
  }
  // AI 对话区:⌘A = 全选这段对话(方便整段复制);其它按键才按"用户其实想敲终端"还给终端
  if (inAiChat && isMod && !e.altKey && !e.shiftKey && k.toLowerCase() === 'a') {
    e.preventDefault();
    selectAllInRegion(ae);
    dlog('KEY', `'${key}' ${mod} active=AI-对话区 →全选对话内容`);
    return;
  }
  if (isBody || inAiChat) {
    // AI 对话区里的"组合键"一律留给界面/系统(尤其 Ctrl+C 没选中文字时):否则会静默给远端发 ^C,
    // 把正在跑的命令打断 —— 用户只是想复制/安静待着。只有普通打字才还给终端(见下)。
    if (inAiChat && (e.ctrlKey || e.metaKey || e.altKey)) {
      dlog('KEY', `'${key}' ${mod} active=AI-对话区 →组合键留给界面`);
      return;
    }
    // BODY 焦点兜底:把键盘焦点还给当前活跃终端,并阻止默认行为,让按键真正进终端。
    // Cmd+A(全选)在 BODY 上会被浏览器当"全选页面"吞掉,这里显式交给 xterm。
    const t = state.activeSessionId ? state.tabs.get(state.activeSessionId) : null;
    if (t && t.term && !onMenu) {
      e.preventDefault();
      try {
        t.term.focus();
        // 焦点刚还回 textarea,当前这次 keydown 不会再派发第二次(它已到 window 捕获层),
        // 需要把按键喂给 xterm:合成 KeyboardEvent dispatch 到 textarea(xterm 5 接受合成事件,
        // 且原始事件已 preventDefault,不会双重输入)。Cmd+A 特判为终端全选。
        const ta = t.term.textarea;
        if (e.metaKey && k.toLowerCase() === 'a' && t.term.selectAll) {
          try { t.term.selectAll(); } catch { /* 部分 xterm 版本无 selectAll */ }
        } else if (ta) {
          const ne = new KeyboardEvent('keydown', {
            key: k, code: e.code || '', bubbles: true, cancelable: true,
            ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, metaKey: e.metaKey,
          });
          ne.__polarisSynthetic = true; // 防递归(见 handler 开头的同名判断)
          // 关键:把原事件的 keyCode/which 补回去。KeyboardEvent 构造函数不接受这两个字段,
          // 不补的话合成事件 keyCode=0(线上日志特征 `KEY 'c' ^ ime=0 kc=0`),xterm 的按键映射
          // 拿不到键码就直接吞掉 → Ctrl+C/Ctrl+D/Tab 在 BODY 焦点下全部失效(用户报"ctrl+C 不生效")。
          const kc = e.keyCode || e.which || (k.length === 1 ? k.toUpperCase().charCodeAt(0) : 0);
          try { Object.defineProperty(ne, 'keyCode', { get: () => kc, configurable: true }); } catch { /* ignore */ }
          try { Object.defineProperty(ne, 'which', { get: () => kc, configurable: true }); } catch { /* ignore */ }
          try { Object.defineProperty(ne, 'charCode', { get: () => 0, configurable: true }); } catch { /* ignore */ }
          ta.dispatchEvent(ne);
        }
      } catch { /* ignore */ }
      dlog('KEY', `'${key}' ${mod || '-'} active=${inAiChat ? 'AI-对话区' : 'BODY'} →已兜底转发终端`);
      return;
    }
    dlog('KEY', `'${key}' ${mod || '-'} active=${termElInfo(ae)} ⚠️BODY 按键被吞`);
    return;
  }
  dlog('KEY', `'${key}' ${mod || '-'} ime=${e.isComposing ? 1 : 0} kc=${e.keyCode || 0} active=${termElInfo(ae)} ${inTerm ? '→终端' : (onMenu ? '⚠️菜单' : '⚠️BODY 按键被吞')}`);
  // 空格键组合卡死防御:vim 等 TUI 退出(备用屏切回)后 xterm 内部 _isComposing 可能残留卡死,
  // 之后的空格被当输入法组合吞掉(现象:打不出空格,其他字符键正常;日志特征:KEY '␣' 出现但无 SEND)。
  // 在 xterm 处理本 keydown 之前(本 handler 是 window 捕获层,先于 textarea)复位组合态,让空格正常输出。
  // 只复位"真卡住"的终端,且复位前清空隐藏 textarea —— 否则 xterm 会把 textarea 里的残留字符
  // 当用户输入发给服务器(症状:敲空格后命令行多出 " T" 之类字符,见 resetTermComposition)。
  // 真实中文输入(e.isComposing=true)一律不干预。
  if (inTerm && k === ' ' && !e.isComposing && e.keyCode !== 229) {
    for (const t of state.tabs.values()) {
      if (t.term && t.term.textarea === e.target) {
        // 先按原有逻辑复位“确认卡住”的组合态；若状态检测不到但空格仍被吞，
        // 由 250ms 看门狗兜底（重建输入法会话），避免每次空格额外发一条空 SEND。
        resetTermComposition(t.term);
        // 第二道(实测 v1.0.29):xterm 5.3 有时**不认为**自己在组合(isComposing=false),
        // 但隐藏 textarea 里仍留有 preedit 残留(如 " T")→ 敲空格时被一并发给服务器,
        // 把命令行改成 `df -Th T`。真实组合(e.isComposing)已在上面排除,这里直接丢弃残留,
        // 保证空格只发一个 " "。
        try { if (t.term.textarea && t.term.textarea.value) t.term.textarea.value = ''; } catch { /* ignore */ }
        armSpaceWatchdog(t);
        break;
      }
    }
  }
}, true);

// 焦点迁移:终端 textarea / BODY / 菜单 之间的变化(右键菜单点一下把焦点顶掉就是元凶)
document.addEventListener('focusin', (e) => {
  const ae = e.target;
  const cls = ae && typeof ae.className === 'string' ? ae.className : '';
  const isTerm = !!cls && cls.indexOf('xterm-helper-textarea') >= 0;
  const isBody = ae === document.body;
  const onMenu = ae && (ae.id === 'ctx-menu' || (!!cls && cls.indexOf('ctx-item') >= 0));
  if (isTerm || isBody || onMenu) dlog('FOCUS', `→ ${termElInfo(ae)}${isTerm ? ' (终端)' : isBody ? ' (BODY!)' : ' (菜单)'}`);
}, true);

// ---- xterm 组合态复位(唯一入口)----
// 为什么单独抽出来:xterm 5.x 的 CompositionHelper._finalizeComposition 会把**隐藏 textarea 里的内容**
// 当成"用户刚输入的文字" triggerDataEvent 发给 SSH(异步分支 substring(start)、同步分支 substring(start,end));
// 而 textarea 平时就残留着按键字符(实测:敲一次空格后 textarea.value === " "),组合位置 start/end 又可能
// 是上一次输入法组合留下的旧值 —— 于是"复位组合态"这个动作本身会把残留字符插进命令行。
// 实测(v1.0.40):敲 `df -Th` 回车 → 服务端收到 `df -Th T` → `df: T: 没有那个文件或目录`
// (日志特征:空格键出现两条 SEND —— 一条 ""/" T",一条正常的 " ")。
// 两道保险:① 只在 xterm 真的卡在组合态(isComposing / _isSendingComposition)时才派发 compositionend;
//          ② 派发前先清空 textarea,保证冲刷内容为空(xterm 内部结构即便变动也发不出脏数据)。
function termCompositionStuck(term) {
  // xterm 5.3 把 CompositionHelper 挂在 Terminal 上(_compositionHelper),两处内部字段都用上
  try {
    const ch = term && term._compositionHelper;
    if (ch) return !!(ch.isComposing || ch._isSendingComposition);
  } catch { /* ignore */ }
  try {
    // 退回 DOM 信号:组合视图带 active 类 ⇔ xterm 认为正在组合(compositionstart 加、finalize 去)
    const view = term && term.element && term.element.querySelector('.composition-view');
    if (view) return view.classList.contains('active');
  } catch { /* ignore */ }
  return true; // 两个信号都取不到 → 保守复位(此时 textarea 已清空,不会发脏数据)
}
function resetTermComposition(term, force) {
  const ta = term && term.textarea;
  if (!ta) return false;
  if (!force && !termCompositionStuck(term)) return false;
  try { ta.value = ''; } catch { /* ignore */ }
  try { ta.dispatchEvent(new CompositionEvent('compositionend', { data: '', bubbles: true })); return true; } catch { return false; }
}
// 空格看门狗：空格 keydown 已到达窗口，但 250ms 内 xterm 一个 onData 都没产生
// （日志特征：KEY '␣' 有、SEND 没有；失焦再聚焦才恢复）。
// 说明 xterm/输入法组合态卡住 → 主动重建输入法会话；**不自动补发空格**，避免真组合时双空格。
function armSpaceWatchdog(tab) {
  if (!tab || !tab.term) return;
  const seq = (tab.__spaceSeq = (tab.__spaceSeq || 0) + 1);
  tab.__spacePending = seq;
  setTimeout(() => {
    if (!state.tabs.has(tab.sessionId)) return;
    if (tab.__spacePending !== seq) return; // 又按了新的空格，交给新的看门狗
    if ((tab.__spaceHandledSeq || 0) >= seq) return; // 本次空格已产生输入数据
    try { tab.term.textarea.blur(); tab.term.textarea.focus(); } catch { /* ignore */ }
    try { resetTermComposition(tab.term, true); } catch { /* ignore */ }
    dlog('RECOVER', '空格未送达 → 已重建输入法会话');
  }, 250);
}

// ---- 中文输入法不定时失效修复 ----
// 症状:拼音候选窗偶尔弹不出来,按键直接以纯字母形式上屏/发到服务器。
// 根因:fcitx5/ibus 等输入法在「切标签 / 终端失焦 / 窗口失焦」时不会触发 xterm 隐藏
//       textarea 的 compositionend,导致 xterm 内部一直认为"组合中"(_isComposing=true),
//       之后的按键不再走组合流程 → 打不出中文。
// 修法:setupImeGuard 跟踪每个终端的组合状态;在「失焦 / 重新聚焦 / 窗口失焦 / 页面隐藏」
//       时若组合未正常结束,先清掉残留 preedit 再派发一次 compositionend,强制 xterm 复位。
//       下次聚焦终端时 Chromium 会向输入法申请全新会话,输入法恢复。
function setupImeGuard(term) {
  const ta = term.textarea;
  if (!ta || typeof ta.addEventListener !== 'function') return null;
  let composing = false;
  let timer = null;
  const clearTimer = () => { if (timer) { clearTimeout(timer); timer = null; } };
  const resetStuck = () => {
    clearTimer();
    const wasComposing = composing;
    composing = false;
    try {
      if (wasComposing) ta.value = ''; // 真实组合的残留 preedit 才清空,避免把拼音误提交
      // 清除 xterm 内部 _isComposing 卡死状态(vim 等全屏 TUI 退出后可能残留,键盘输入被当组合吞掉)。
      // 走统一入口:内部先清空 textarea,否则 xterm 会把残留字符当输入发给服务器。
      resetTermComposition(term);
    } catch { /* ignore */ }
  };
  ta.addEventListener('compositionstart', () => {
    composing = true;
    clearDeadKeys(); // 真组合开始 ⇒ 之前的 229 都是正常输入法,死键统计作废
    clearTimer();
    // 兜底:组合若卡死(长时间无任何输入),10s 后强制复位,避免候选窗永久弹不出。
    // 正常打字时每次 compositionupdate 都会重置计时;10s 足够慢速拼音(边想边打)不被误杀
    // (旧版 3s 会打断候选窗停留 >3s 的输入)。
    timer = setTimeout(resetStuck, 10000);
  });
  ta.addEventListener('compositionupdate', () => {
    if (composing) { clearTimer(); timer = setTimeout(resetStuck, 10000); }
  });
  ta.addEventListener('compositionend', () => { composing = false; clearTimer(); });
  ta.addEventListener('blur', resetStuck); // 切标签 / 焦点被 UI 顶掉 时组合未结束 → 复位
  // 回到终端时上轮组合未正常结束 → 复位。注意:xterm 的 term.onFocus/onBlur 是事件对象
  // getter(返回 IEvent,不是可调用函数),直接 term.onFocus(fn) 会 TypeError 崩掉,必须用
  // textarea 的 DOM focus 事件(与上面 blur 一致)。
  ta.addEventListener('focus', resetStuck);
  // macOS/Windows 输入法"假组合"守卫:key='Process'/keyCode 229 连发,但本终端并没有真正在组合
  // (composing=false,即 compositionstart 从未触发)→ 是输入法残留的死键状态拦截了字符键
  // (日志:KEY 'Process' 刷屏,命令打不进去,只剩 Enter/Backspace 能发)。
  // 旧实现按"**连续** N 个死键"计数,门槛 3;实测用户是「2 连发 → 敲退格 → 2 连发」,
  // 计数器被普通按键复位,永远到不了 3 → 死键状态一直挂着、字符一直吞(v1.0.9 线上日志即此)。
  // 现在改成「**时间窗 + 延迟判定**」:
  //   ① keydown 时先按老规矩派发空 compositionend(让 xterm 复位);
  //   ② **150ms 后再确认**:真输入法按下的第一次按键同样带 229,但紧接着就有 compositionstart;
  //      等不到 compositionstart 才算死键 —— 延迟判定保证正常拼音输入不被误伤;
  //   ③ 3s 窗口内累计 ≥2 个死键 ⇒ blur+focus 重建输入法会话(Chromium 向系统申请全新 IME
  //      session,OS 层的拦截才真正解除);跨窗口的死键不累计,避免长期零散死键把会话炸掉。
  const DEAD_KEY_WINDOW = 3000; // 死键统计窗口(ms)
  const DEAD_KEY_THRESHOLD = 2; // 窗口内累计到几个就重建(2:一次"连打两键没反应"即救)
  const DEAD_KEY_SETTLE = 150;  // 延迟判定:这段时间内没来 compositionstart 才算死键
  const deadKeyHits = [];       // 已确认的死键时间戳
  const deadKeyProbes = new Set(); // 待结算的死键(每个死键各排一个,连发不会漏计)
  let imeHintShown = false;
  const clearDeadKeyProbes = () => {
    for (const timer of deadKeyProbes) clearTimeout(timer);
    deadKeyProbes.clear();
  };
  const clearDeadKeys = () => { deadKeyHits.length = 0; clearDeadKeyProbes(); };
  const noteDeadKey = () => {
    const now = Date.now();
    // 只保留窗口内的累计:跨窗口的死键不叠加,避免长期零散死键把会话炸掉
    while (deadKeyHits.length && now - deadKeyHits[0] >= DEAD_KEY_WINDOW) deadKeyHits.shift();
    deadKeyHits.push(now);
    if (deadKeyHits.length < DEAD_KEY_THRESHOLD) return;
    deadKeyHits.length = 0;
    try { ta.blur(); ta.focus(); } catch { /* ignore */ } // 重建输入法会话
    dlog('RECOVER', `输入法死键 ×${DEAD_KEY_THRESHOLD}(${DEAD_KEY_WINDOW}ms 内)→ 已重建输入法会话`);
    // 连续死键说明输入法(IME)持续激活拦截字符键(命令打不进、空格被选字吞)。
    // 终端里输命令应切英文输入法;每个终端提示一次,不刷屏。
    if (!imeHintShown) {
      imeHintShown = true;
      try { setStatus('⚠️ 输入法一直处于激活状态,字符键被吞了:请切到英文输入法再输命令(⌘/Ctrl+Space)', 'var(--orange)'); } catch { /* ignore */ }
    }
  };
  ta.addEventListener('keydown', (e) => {
    if (e.key !== 'Process' && e.keyCode !== 229) return;
    if (composing) { clearDeadKeys(); return; } // 真实组合中,让 IME 正常走
    try { resetTermComposition(term); } catch { /* ignore */ }
    // 每个死键单独排一个延迟结算:150ms 内没等到 compositionstart 才算真的死键。
    // 不用单个共享句柄,否则"2 连发"只算 1 次(两次按键落在同一个结算周期里)。
    const timer = setTimeout(() => {
      deadKeyProbes.delete(timer);
      if (composing) return; // 期间来了 compositionstart ⇒ 正常输入法,不是死键
      noteDeadKey();
    }, DEAD_KEY_SETTLE);
    deadKeyProbes.add(timer);
  });
  // 真实字符到达 ⇒ 这条链路是通的,清空死键统计(避免跨场景累计误触发)。
  // 不能挂在 ta 的 keydown 上清:普通按键被 xterm 处理完会 stopImmediatePropagation,
  // 后注册的监听根本收不到(实测:只有 229 能收到),会误以为"一直没通过、一直死键"。
  // term.onData 对真实字符必定触发(它就是送进 SSH 的那条路),语义正好。
  try { term.onData(clearDeadKeys); } catch { /* ignore */ }
  return resetStuck;
}

// ---- 命令补全(输入提示) ----
// 数据源:内置常用命令 + 该主机历史高频(recommendCmds) + 快捷命令。
// 只在"命令词"(第一个词,无空格)且本地输入可信(!inputDirty)时触发;
// Tab 补全第一个匹配候选(不自动执行,用户自己回车);点击候选直接补全。
const COMPLETE_CMDS = ['ls','cd','pwd','cat','less','more','head','tail','grep','find','sed','awk','wc','echo','printf','cp','mv','rm','mkdir','rmdir','touch','ln','chmod','chown','tar','gzip','gunzip','zip','unzip','ps','top','htop','free','df','du','uptime','uname','whoami','id','who','w','last','date','cal','sudo','su','useradd','usermod','passwd','groupadd','apt','apt-get','yum','dnf','dpkg','rpm','systemctl','service','journalctl','docker','docker-compose','kubectl','git','vi','vim','nano','ssh','scp','rsync','curl','wget','ping','traceroute','netstat','ss','ip','ifconfig','route','nslookup','dig','kill','killall','pkill','nohup','screen','tmux','crontab','history','clear','exit','shutdown','reboot','mount','umount','fdisk','blkid','lsof','watch','tailf','mkdir','ln'];

// 候选结构 [{cmd, desc}]:内置常用命令(无描述) + 该主机历史高频(带 desc) + 快捷命令
function cmdCompCandidates(tab) {
  const map = new Map();
  for (const c of COMPLETE_CMDS) map.set(c, '');
  for (const c of (tab.cmdCompCmds || [])) map.set(c.cmd, c.desc || '');
  for (const q of (tab.cmdCompQuick || [])) { const w = String(q.command || '').trim().split(/\s+/)[0]; if (w && !map.has(w)) map.set(w, ''); }
  return [...map.entries()].map(([cmd, desc]) => ({ cmd, desc }));
}
function maybeShowCmdComplete(tab, term) {
  const comp = tab.cmdComp;
  if (!comp) return;
  const input = tab.inputBuf || '';
  // 只在命令词前缀(无空格)且≥2字符时提示;dirty(行被服务器改写/方向键历史)不提示;
  // 密码提示后输入的是密码,绝不提示(避免 Tab/点击把密码改写成命令)
  if (!input || input.length < 2 || input.includes(' ') || tab.inputDirty || tab.atPasswordPrompt) { hideCmdComplete(tab); return; }
  const cands = cmdCompCandidates(tab)
    .filter((c) => c.cmd.startsWith(input) && c.cmd !== input)
    .sort((a, b) => a.cmd.localeCompare(b.cmd))
    .slice(0, 8);
  if (!cands.length) { hideCmdComplete(tab); return; }
  comp.candidates = cands;
  comp.selected = 0;
  comp.visible = true;
  renderCmdComplete(tab, term);
}
function hideCmdComplete(tab) {
  if (!tab || !tab.cmdComp) return;
  if (tab.cmdComp.visible) {
    tab.cmdComp.visible = false;
    if (els.cmdCompletePanel) els.cmdCompletePanel.classList.add('hidden');
  }
}
function renderCmdComplete(tab, term) {
  const comp = tab.cmdComp;
  const panel = els.cmdCompletePanel;
  if (!panel) return;
  panel.innerHTML = '';
  comp.candidates.forEach((item, i) => {
    const it = document.createElement('div');
    it.className = 'cc-item' + (i === comp.selected ? ' cc-selected' : '');
    const t = document.createElement('span');
    t.textContent = item.cmd;
    it.appendChild(t);
    if (item.desc) { const d = document.createElement('span'); d.className = 'cc-desc'; d.textContent = item.desc; it.appendChild(d); }
    it.addEventListener('mousedown', (e) => { e.preventDefault(); comp.selected = i; applyCmdComplete(tab, term); });
    panel.appendChild(it);
  });
  // 定位到当前终端面板底部上方(输入行附近)
  const pane = tab.paneEl;
  if (pane) {
    const r = pane.getBoundingClientRect();
    panel.style.left = Math.max(4, r.left + 8) + 'px';
    panel.style.bottom = Math.max(4, window.innerHeight - r.bottom) + 'px';
  }
  panel.classList.remove('hidden');
}
// 补全:退格删掉已输入前缀 + 发送命令(带空格)。合并一次发送;不执行,用户自己回车。
function applyCmdComplete(tab, term) {
  const comp = tab.cmdComp;
  if (!comp || !comp.visible || tab.atPasswordPrompt) return false;
  const item = comp.candidates[comp.selected];
  if (!item || !item.cmd) return false;
  hideCmdComplete(tab);
  const len = tab.inputBuf.length;
  const payload = (len > 0 ? '\x7f'.repeat(len) : '') + item.cmd + ' ';
  sendInput(tab.sessionId, payload);
  tab.inputBuf = item.cmd + ' ';
  return true;
}
// 点击面板外任意处 → 关闭补全(切标签/点别处也走这里)
document.addEventListener('mousedown', (e) => {
  if (els.cmdCompletePanel && !els.cmdCompletePanel.contains(e.target)) {
    for (const t of state.tabs.values()) hideCmdComplete(t);
  }
});

// 全局兜底:窗口失焦 / 页面隐藏 时,把所有终端未结束的组合强制复位
window.addEventListener('blur', () => {
  if (!state.tabs) return;
  for (const t of state.tabs.values()) { try { t.__imeReset && t.__imeReset(); } catch { /* ignore */ } }
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden || !state.tabs) return;
  for (const t of state.tabs.values()) { try { t.__imeReset && t.__imeReset(); } catch { /* ignore */ } }
});

// ---------- 标签右键菜单(关闭/复制/重命名/定位) ----------
function showTabMenu(e, sessionId) {
  const t = state.tabs.get(sessionId);
  if (!t) return;
  e.preventDefault();
  const items = [
    { label: `⤴ 激活「${t.title}」`, action: () => activateTab(sessionId) },
  ];
  // 已断开的标签:提供"重新连接"
  if (t.status !== 'connected' && t.status !== 'connecting') {
    items.push({ label: '🔃 重新连接', action: () => reconnectTab(sessionId) });
  }
  // 多账号主机:当前标签用的不是默认账号时,随时能换一个账号重连
  if (t.session && normalizeAccounts(t.session.accounts).length) {
    items.push({ label: '👤 以其他账号重连…', action: () => switchAccountReconnect(sessionId) });
  }
  // 已连接的 SSH 会话:su 到 root / 到已保存的另一个账号(不重连,保留当前终端现场)
  if (t.status === 'connected' && t.session && (t.session.protocol || 'ssh') !== 'telnet') {
    items.push({ label: '🔐 切换 root（su - root）', action: () => switchToRoot(sessionId) });
    if (normalizeAccounts(t.session.accounts).length) {
      items.push({ label: '👤 切换账号（su）…', action: () => switchAccountViaSu(sessionId) });
    }
  }
  // 用本机 WinSCP 打开这个会话的 SFTP(没装 WinSCP / telnet 时点了给提示)
  if (state.winScp.installed && t.session && (t.session.protocol || 'ssh') !== 'telnet') {
    items.push({ label: '🪟 用 WinSCP 打开 SFTP', action: () => openSftpEntry(sessionId) });
  }
  items.push(
    { separator: true },
    { label: '✂️ 关闭此标签', action: () => closeTab(sessionId) },
    { label: '🗕 关闭其他标签', action: () => closeOtherTabs(sessionId) },
    { label: '🗑 关闭全部标签', action: () => closeAllTabs(), danger: true },
    { separator: true },
    { label: '⧉ 复制会话', action: () => duplicateTab(sessionId) },
    { label: '✏️ 重命名标签', action: () => renameTab(sessionId) },
    { label: '🔍 定位到会话列表', action: () => locateInSessionList(sessionId) },
    { separator: true },
    { label: '🎨 标记颜色', separatorLabel: true },
    { label: '🟥 红色', action: () => setTabColor(sessionId, 'red') },
    { label: '🟩 绿色', action: () => setTabColor(sessionId, 'green') },
    { label: '🟨 黄色', action: () => setTabColor(sessionId, 'yellow') },
    { label: '🟦 蓝色', action: () => setTabColor(sessionId, 'blue') },
    { label: '⬜ 清除标记', action: () => setTabColor(sessionId, '') },
  );
  showCtxMenu(e.clientX, e.clientY, items);
}

// 关闭除指定标签外的所有标签
function closeOtherTabs(sessionId) {
  for (const sid of [...state.tabs.keys()]) {
    if (sid !== sessionId) closeTab(sid);
  }
}
function closeAllTabs() {
  for (const sid of [...state.tabs.keys()]) closeTab(sid);
}

// 复制会话:用同一个会话配置再开一个标签
function duplicateTab(sessionId) {
  const t = state.tabs.get(sessionId);
  if (!t || !t.session) return;
  connectToServer(t.session, { accountId: t.activeAccountId, defaultCreds: t.defaultCreds, skipAccountPicker: true });
  setStatus(`已复制会话: ${t.session.name}`, 'var(--green)');
}

// 关掉当前标签并按"其他账号"重新连接(选择框里默认预选上次用的账号)
function switchAccountReconnect(sessionId) {
  const t = state.tabs.get(sessionId);
  if (!t || !t.session) return;
  const s = { ...t.session };
  closeTab(sessionId);
  connectToServer(s, { forcePicker: true, defaultCreds: t.defaultCreds });
}

// 重命名标签:只改当前标签的显示名(不改会话配置)
function renameTab(sessionId) {
  const t = state.tabs.get(sessionId);
  if (!t) return;
  showPrompt({
    title: '重命名标签', label: '标签显示名(仅当前标签)',
    value: t.customTitle || t.title,
    onOk: (name) => {
      t.customTitle = (name || '').trim();
      const span = t.titleSpan;
      if (span) span.textContent = t.customTitle || t.session.name;
      setStatus(t.customTitle ? `标签已重命名: ${t.customTitle}` : '已恢复会话名', 'var(--green)');
    },
  });
}

// 设置/清除标签颜色:存进会话(DB),同时更新标签左边框样式
async function setTabColor(sessionId, color) {
  const t = state.tabs.get(sessionId);
  if (!t || !t.session) return;
  const s = t.session;
  // 只改颜色:数据层保留其余字段(包括默认账号凭据与其他账号,别拿当前账号覆盖默认账号)
  const res = await window.api.updateSession(s.id, { tagColor: color });
  if (res && res.ok) {
    s.tag_color = color; // 本地记住,重连后标签还有颜色
    for (const c of ['red', 'green', 'yellow', 'blue']) t.el.classList.remove(`tab-color-${c}`);
    if (color) t.el.classList.add(`tab-color-${color}`);
    setStatus(color ? `已标记 ${color} 色标签` : '已清除标签颜色', 'var(--green)');
  } else {
    alert(res && res.error ? res.error : '标记失败');
  }
}

// 定位到会话列表:左侧列表滚动到该会话并闪烁提示
function locateInSessionList(sessionId) {
  const t = state.tabs.get(sessionId);
  if (!t || !t.session) return;
  activateTab(sessionId);
  // 树形模式下会话可能藏在折叠的分组里 → 先展开它所在分组和全部祖先,否则根本闪不到
  const s = state.sessions.find((x) => Number(x.id) === Number(t.session.id));
  let needRender = false;
  if (s && s.group_id != null) {
    let gid = Number(s.group_id);
    for (let guard = 0; gid && guard < 64; guard++) {
      if (state.collapsedGroups.delete(gid)) needRender = true;
      const g = state.groups.find((x) => Number(x.id) === gid);
      gid = g && g.parent_id != null ? Number(g.parent_id) : null;
    }
    if (state.collapsedTopHost) { state.collapsedTopHost = false; needRender = true; }
    if (needRender) renderSessionList(els.inputSessionSearch.value);
  }
  // 限定在会话树内查:分屏面板也带 data-session-id,不能闪错地方
  const el = document.querySelector(`#session-tree [data-session-id="${t.session.id}"]`);
  if (el) {
    el.scrollIntoView({ block: 'center' });
    el.classList.add('flash');
    setTimeout(() => el.classList.remove('flash'), 1400);
  }
}

// =====================================================================
// 分组管理(参考 Xshell)
// =====================================================================
// 新建分组(重名时友好提示,而不是报数据库 UNIQUE 错误)
// 新建分组;传了 parentId 就建为它的子分组(右键"新建子分组"),否则用当前选中的分组作父级
function newGroup(parentId) {
  const pid = parentId != null ? parentId : (state.activeGroupId != null ? state.activeGroupId : null);
  const parent = pid != null ? state.groups.find((g) => Number(g.id) === Number(pid)) : null;
  showPrompt({
    title: '新建分组',
    label: parent ? `在分组「${parent.name}」下新建子分组名` : '分组名',
    value: '',
    onOk: async (name) => {
      name = (name || '').trim();
      if (!name) return;
      // 只要求**同一父级**下不重名:不同父组下可以都叫「生产」
      const pid = parent ? Number(parent.id) : null;
      const exists = state.groups.some((g) => g.name === name &&
        (pid == null ? g.parent_id == null : Number(g.parent_id) === pid));
      if (exists) { alert(`同一级下已存在分组「${name}」`); return; }
      const res = await window.api.createGroup(name, pid);
      if (!res.ok) { alert(`新建分组失败: ${res.error}`); return; }
      loadSessions();
    },
  });
}

// 重命名分组
function renameGroup(id, oldName) {
  showPrompt({
    title: '重命名分组', label: '分组名', value: oldName,
    onOk: async (name) => {
      if (!name || name === oldName) return;
      const res = await window.api.renameGroup(id, name);
      if (!res.ok) { alert(`重命名失败: ${res.error}`); return; }
      loadSessions();
    },
  });
}

// 删除分组(其下会话移到"默认分组")
// 危险操作需要密码确认:验证 App 密码通过后才执行 onOk;未设置密码则直接执行
function requirePassword(description, onOk) {
  window.api.lockHas().then((r) => {
    if (!r || !r.has) { onOk(); return; } // 没设密码锁 → 无需验证
    confirmPwdAction = onOk;
    els.confirmPwdDesc.textContent = description;
    els.confirmPwdInput.value = '';
    els.confirmPwdMsg.classList.add('hidden');
    els.confirmPwdModal.classList.remove('hidden');
    focusModalInput(els.confirmPwdModal, els.confirmPwdInput);
  });
}
let confirmPwdAction = null;
async function confirmPwdOk() {
  const action = confirmPwdAction;
  const res = await window.api.lockVerify(els.confirmPwdInput.value);
  if (res && res.ok) {
    confirmPwdAction = null;
    els.confirmPwdModal.classList.add('hidden');
    if (action) action();
  } else {
    els.confirmPwdMsg.textContent = '密码不正确';
    els.confirmPwdMsg.classList.remove('hidden');
    els.confirmPwdInput.select();
  }
}
function confirmPwdCancel() { confirmPwdAction = null; els.confirmPwdModal.classList.add('hidden'); }

// 删除分组:分组下有主机 → 需验证密码,并连同主机一起删除;空分组 → 普通确认
async function deleteGroup(id, name) {
  // 安全校验:必须是对应真实分组(防止误传会话 id 等导致误删)
  const g = state.groups.find((x) => Number(x.id) === Number(id));
  if (!g) { alert('分组不存在,已取消删除'); return; }
  // 默认分组是系统保留(所有无组连接都归它),不可删除(只限制根级)
  if (g.name === '默认分组' && g.parent_id == null) { alert('「默认分组」是系统保留分组,不能删除'); return; }
  const affected = collectGroupAndDescendants(Number(id));
  // 安全门槛:一次删除最多只能涉及 1 个顶级分组(防父链错乱/异常时误删多个顶级树)
  const topLevelInvolved = affected.filter((gid) => {
    const gg = state.groups.find((x) => Number(x.id) === Number(gid));
    if (!gg) return false; // 组已不存在的会话归属不算
    const hasParent = gg.parent_id != null && state.groups.some((p) => Number(p.id) === Number(gg.parent_id));
    return !hasParent;
  });
  if (topLevelInvolved.length > 1) {
    alert('⚠️ 本次删除会涉及多个顶级分组,已取消。\n请逐个顶级分组删除。');
    return;
  }
  const ids = new Set(affected);
  const groupSessions = state.sessions.filter((s) => ids.has(Number(s.group_id)));
  const doDelete = async () => {
    // 先关闭该分组下已打开的终端标签(否则连接还挂着)
    for (const s of groupSessions) {
      const tab = findTabBySessionId(s.id);
      if (tab) closeTab(tab.sessionId);
    }
    const res = await window.api.deleteGroup(id);
    if (!res.ok) { alert(`删除分组失败: ${res.error}`); return; }
    loadSessions();
  };
  if (groupSessions.length > 0) {
    requirePassword(
      `删除分组「${name}」吗?其下 ${groupSessions.length} 台主机将一并删除(不可恢复)。\n此操作需要验证 App 密码。`,
      doDelete
    );
  } else {
    if (!confirm(`删除空分组「${name}」吗?`)) return;
    await doDelete();
  }
}

// 把会话拖拽移动到另一个分组(拖到分组文件夹头触发)
async function moveSessionToGroup(sessionId, groupId) {
  const s = state.sessions.find((x) => Number(x.id) === Number(sessionId));
  const gid = Number(groupId);
  if (!s || !gid) return;
  if (Number(s.group_id) === gid) return; // 已在同组
  // 数据层 2026-12 起是「给了才改」:只传 groupId,私钥/口令/其他账号/root 密码原样保留
  const res = await window.api.updateSession(s.id, { groupId: gid });
  if (!res.ok) { alert(`移动失败: ${res.error}`); return; }
  setStatus(`已将「${s.name}」移动到分组`, 'var(--green)');
  loadSessions();
}

// 拖拽移动分组(参考 Xshell 的文件夹拖拽):
//   zone='inside' → 变成目标分组的子分组
//   zone='before'/'after' → 插到目标分组的同级的它前/后
async function moveGroupTo(fromId, targetId, zone) {
  const from = state.groups.find((x) => Number(x.id) === Number(fromId));
  const target = state.groups.find((x) => Number(x.id) === Number(targetId));
  if (!from || !target) return;
  const inside = zone === 'inside';
  const parentId = inside ? Number(target.id) : (target.parent_id != null ? Number(target.parent_id) : null);
  const beforeId = inside ? null : (zone === 'before' ? Number(target.id) : nextSiblingId(target));
  if (inside && (Number(from.id) === Number(target.id) || isGroupDescendant(target.id, from.id))) {
    setStatus('不能把分组移动到它自己或它的子分组里', 'var(--orange)');
    return;
  }
  // 父级不变且顺序也不变 → 不用发请求
  if (Number(from.parent_id == null ? -1 : from.parent_id) === Number(parentId == null ? -1 : parentId)
    && Number(from.id) === Number(beforeId)) return;
  const res = await window.api.moveGroup(Number(from.id), parentId, beforeId);
  if (!res.ok) { setStatus(`移动失败: ${res.error}`, 'var(--red)'); return; }
  setStatus(inside ? `已将「${from.name}」移到「${target.name}」里` : `已调整「${from.name}」的顺序`, 'var(--green)');
  if (inside) state.collapsedGroups.delete(Number(target.id)); // 新子分组要看得见
  await loadSessions();
}

// target 同一父级下的下一个分组 id(没有就 null = 排到最后)
function nextSiblingId(target) {
  const pid = target.parent_id != null ? Number(target.parent_id) : null;
  const sibs = state.groups.filter((g) => (g.parent_id != null ? Number(g.parent_id) : null) === pid);
  const i = sibs.findIndex((g) => Number(g.id) === Number(target.id));
  const next = i >= 0 ? sibs[i + 1] : null;
  return next ? Number(next.id) : null;
}

// rootId 是否在 ancestorId 的子树里(防拖拽成环)
function isGroupDescendant(rootId, ancestorId) {
  let cur = Number(rootId);
  for (let guard = 0; cur && guard < 128; guard++) {
    if (cur === Number(ancestorId)) return true;
    const g = state.groups.find((x) => Number(x.id) === cur);
    cur = g && g.parent_id != null ? Number(g.parent_id) : 0;
  }
  return false;
}

// 切换分组的"生产环境"标记(生产分组红色警示 + 危险命令确认)
async function toggleGroupProd(gid, groupName) {
  const g = state.groups.find((x) => x.id === gid);
  const next = !(g && g.is_prod);
  const res = await window.api.setGroupProd(gid, next);
  if (!res.ok) { alert(`设置失败: ${res.error}`); return; }
  if (g) g.is_prod = next ? 1 : 0;
  syncAllProdUi();
  setStatus(
    next ? `🚨 「${groupName}」已标记为生产环境(该分组所有会话红色警示 + 危险命令确认)` : `「${groupName}」已取消生产标记`,
    next ? 'var(--red)' : 'var(--green)'
  );
  await loadSessions(); // 重新拉分组/会话并重渲染
  syncAllProdUi();
}

// 分组下拉框显示完整路径,不同父级下的同名分组(如 生产/网络、测试/网络)可区分
function groupPathLabel(g) {
  const byId = new Map(state.groups.map((x) => [Number(x.id), x]));
  const parts = [];
  const seen = new Set();
  let cur = g;
  while (cur && !seen.has(Number(cur.id))) {
    seen.add(Number(cur.id));
    parts.unshift(cur.name);
    cur = cur.parent_id != null ? byId.get(Number(cur.parent_id)) : null;
  }
  return parts.join(' / ');
}

// 填充会话弹窗的分组下拉框(所有分组 + "新建分组..."入口)
function fillGroupSelect() {
  els.fGroup.innerHTML = '';
  for (const g of state.groups) {
    const opt = document.createElement('option');
    opt.value = g.id;
    opt.textContent = groupPathLabel(g);
    els.fGroup.appendChild(opt);
  }
  const opt = document.createElement('option');
  opt.value = '__new__';
  opt.textContent = '＋ 新建分组...';
  els.fGroup.appendChild(opt);
}

// =====================================================================
// 一个连接多套登录账号(SESSION-ACCOUNTS)
// =====================================================================
// 默认账号 = 会话表里的 username/password(老会话天然就是单账号);
// 其他账号 = sessions.accounts 里的 JSON 数组 [{id,label,username,password}]。
// 下面几个是纯逻辑:verify-session-accounts.js 直接切这段 eval —— 改逻辑必须保留 marker 与函数签名。
// ===== SESSION-ACCOUNTS:BEGIN =====
function normalizeAccounts(list) {
  const out = [];
  const seen = new Set();
  for (const [i, a] of (Array.isArray(list) ? list : []).entries()) {
    if (!a || typeof a !== 'object') continue;
    const username = String(a.username == null ? '' : a.username).trim();
    if (!username) continue; // 账号必须有用户名(密码可以留空=密钥认证)
    const id = String(a.id == null ? '' : a.id).trim() || `acc${i + 1}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      label: String(a.label == null ? '' : a.label).trim(),
      username,
      password: String(a.password == null ? '' : a.password),
      // su 到该账号时用的密码(可留空=用上面的登录密码)。单独存:登录密码≠su 密码很常见。
      suPassword: String(a.suPassword != null ? a.suPassword : (a.su_password == null ? '' : a.su_password)),
      privateKey: String(a.privateKey || a.private_key || '').trim(),
      passphrase: String(a.passphrase == null ? '' : a.passphrase),
    });
    if (out.length >= 20) break; // 上限防弹窗被刷爆
  }
  return out;
}
// 连接用的账号清单:第一条永远是默认账号(不在 accounts 数组里)
function accountOptionsFor(session, defaultCreds) {
  const s = session || {};
  const d = defaultCreds || {};
  const def = {
    id: '__default__',
    label: '默认账号',
    username: d.username != null ? String(d.username) : String(s.username || ''),
    password: d.password != null ? String(d.password) : String(s.password || ''),
    isDefault: true,
  };
  return [def, ...normalizeAccounts(s.accounts).map((a) => ({ ...a, isDefault: false }))];
}
// 选账号:显式指定 > 上次记住 > 默认账号
function pickAccountOption(options, wantedId, rememberedId) {
  const list = Array.isArray(options) ? options : [];
  for (const id of [wantedId, rememberedId]) {
    if (!id) continue;
    const hit = list.find((a) => a.id === id);
    if (hit) return hit;
  }
  return list[0] || null;
}
// 把选中的账号合并进连接配置(不改 session 本身;账号私钥/口令可选,没配就沿用连接的)
function applyAccountToSession(session, account) {
  const s = { ...(session || {}) };
  if (!account) return s;
  s.username = String(account.username || '');
  s.password = String(account.password == null ? '' : account.password);
  if (account.privateKey) s.private_key = account.privateKey;
  if (account.passphrase != null && account.passphrase !== '') s.passphrase = account.passphrase;
  return s;
}
// su 切换目标:root 永远可切 + 保存过的其他账号。root 优先用会话级 su_password，
// 再退到名为 root 的账号的 suPassword/登录密码；其他账号优先账号自己的 suPassword。
// 纯逻辑(verify-session-accounts.js 会 eval)。
function suTargetOptions(session, defaultCreds, activeAccountId) {
  const s = session || {};
  const accounts = accountOptionsFor(s, defaultCreds);
  const rootAccount = accounts.find((a) => a.username === 'root') || null;
  const root = {
    id: '__root__',
    label: 'root',
    username: 'root',
    password: rootAccount ? String(rootAccount.password == null ? '' : rootAccount.password) : '',
    suPassword: String(s.su_password || (rootAccount && rootAccount.suPassword) || ''),
    isRoot: true,
    isDefault: !!(rootAccount && rootAccount.isDefault),
    sourceAccountId: rootAccount ? rootAccount.id : '',
    isCurrent: rootAccount ? rootAccount.id === activeAccountId : false,
  };
  const others = accounts
    .filter((a) => a.username !== 'root')
    .map((a) => ({
      ...a,
      isRoot: false,
      isCurrent: a.id === activeAccountId,
      sourceAccountId: a.id,
      suPassword: String(a.suPassword || ''),
    }));
  return [root, ...others];
}
function suTargetPassword(target) {
  if (!target) return '';
  return String(target.suPassword || target.password || '');
}
// 动态拼 `su - <user>`：用户名来自数据库/用户输入，必须校验+引号，禁止命令注入。
// 普通用户名原样；含空格/特殊字符用单引号包裹；换行/首字符 - 直接拒绝。
function suCommandFor(username) {
  const u = String(username == null ? '' : username).trim();
  if (!u || u.startsWith('-') || /[\x00-\x1f\x7f]/.test(u)) return '';
  if (/^[A-Za-z0-9._-]+$/.test(u)) return `su - ${u}`;
  return `su - '${u.replace(/'/g, "'\\''")}'`;
}
// 从刚敲的 su 命令行推断目标用户（只用来选“用哪份密码”，不用来执行）。
function parseSuTargetName(cmd) {
  const s = String(cmd == null ? '' : cmd).trim();
  if (!s) return '';
  const m = s.match(/^\s*(?:sudo\s+(?:-\S+\s+|\S+\s+){0,3})?(?:\S*\/)?su(?:\s+([\s\S]*))?$/);
  if (!m) return '';
  const rawArgs = (m[1] || '').trim();
  if (!rawArgs) return 'root';
  const tokens = [];
  const re = /(?:'([^']*)'|"([^"]*)"|([^\s]+))/g;
  let t;
  while ((t = re.exec(rawArgs))) tokens.push(t[1] != null ? t[1] : (t[2] != null ? t[2] : t[3]));
  const takesArg = new Set(['-c', '--command', '-s', '--shell', '-g', '--group', '-G', '--supp-group', '-w', '--whitelist-environment', '-u', '--user']);
  let target = '';
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === '--') continue;
    if (tok.startsWith('-') && tok !== '-') {
      const name = tok.includes('=') ? tok.split('=')[0] : tok;
      if (!tok.includes('=') && takesArg.has(name)) i++;
      continue;
    }
    if (tok === '-') continue;
    if (!target) target = tok;
  }
  return target || 'root';
}
// ===== SESSION-ACCOUNTS:END =====

const LAST_ACCOUNT_PREFIX = 'polaris.lastAccount.';
function rememberedAccountId(sessionId) {
  try { return localStorage.getItem(LAST_ACCOUNT_PREFIX + sessionId) || ''; } catch { return ''; }
}
function rememberAccountId(sessionId, accountId, remember) {
  try {
    if (remember && accountId && accountId !== '__default__') localStorage.setItem(LAST_ACCOUNT_PREFIX + sessionId, accountId);
    else localStorage.removeItem(LAST_ACCOUNT_PREFIX + sessionId);
  } catch { /* ignore */ }
}

let acctRowSeq = 0;
function makeAccountRow(acc) {
  const a = acc || {};
  const row = document.createElement('div');
  row.className = 'acct-row';
  row.dataset.id = String(a.id || `acc_${Date.now()}_${++acctRowSeq}`);
  // 账号级私钥/口令不在弹窗里直接展示,但编辑会话保存时必须原样带回(否则被 normalizeAccounts 丢成空)
  row.dataset.privateKey = a.privateKey || '';
  row.dataset.passphrase = a.passphrase || '';
  const label = document.createElement('input');
  label.type = 'text';
  label.className = 'acct-label';
  label.placeholder = '备注(如 运维账号,可留空)';
  label.value = a.label || '';
  const user = document.createElement('input');
  user.type = 'text';
  user.className = 'acct-username';
  user.placeholder = '用户名';
  user.value = a.username || '';
  const pwdWrap = document.createElement('div');
  pwdWrap.className = 'pwd-row';
  const pw = document.createElement('input');
  pw.type = 'password';
  pw.className = 'acct-password';
  pw.placeholder = '密码(留空=私钥认证)';
  pw.value = a.password || '';
  pw.id = `acct-pw-${++acctRowSeq}`;
  const eye = document.createElement('button');
  eye.type = 'button';
  eye.className = 'btn-mini pwd-eye';
  eye.textContent = '👁';
  eye.title = '显示/隐藏密码';
  eye.id = `acct-pw-eye-${acctRowSeq}`;
  eye.addEventListener('click', () => togglePwdEye(pw.id, eye.id));
  pwdWrap.appendChild(pw);
  pwdWrap.appendChild(eye);
  // su 到该账号时用的密码(可留空=上面的登录密码;单独存,避免把登录密码当 su 密码发出去)
  const suWrap = document.createElement('div');
  suWrap.className = 'pwd-row acct-su-row';
  const su = document.createElement('input');
  su.type = 'password';
  su.className = 'acct-su-password';
  su.placeholder = 'su 密码(留空=用上面的登录密码)';
  su.value = a.suPassword || '';
  su.id = `acct-su-pw-${++acctRowSeq}`;
  const suEye = document.createElement('button');
  suEye.type = 'button';
  suEye.className = 'btn-mini pwd-eye';
  suEye.textContent = '👁';
  suEye.title = '显示/隐藏 su 密码';
  suEye.id = `acct-su-eye-${acctRowSeq}`;
  suEye.addEventListener('click', () => togglePwdEye(su.id, suEye.id));
  suWrap.appendChild(su);
  suWrap.appendChild(suEye);
  const rm = document.createElement('button');
  rm.type = 'button';
  rm.className = 'acct-remove';
  rm.title = '删除这个账号';
  rm.textContent = '✕';
  rm.addEventListener('click', () => { row.remove(); syncAccountsEmpty(); });
  row.appendChild(label);
  row.appendChild(rm);
  row.appendChild(user);
  row.appendChild(pwdWrap);
  row.appendChild(suWrap);
  return row;
}
function syncAccountsEmpty() {
  const n = els.fAccountsList.querySelectorAll('.acct-row').length;
  els.fAccountsEmpty.classList.toggle('hidden', n > 0);
}
function renderAccountRows(list) {
  els.fAccountsList.innerHTML = '';
  for (const a of normalizeAccounts(list)) els.fAccountsList.appendChild(makeAccountRow(a));
  syncAccountsEmpty();
}
function addAccountRow(focus) {
  if (els.fAccountsList.querySelectorAll('.acct-row').length >= 20) return;
  const row = makeAccountRow({});
  els.fAccountsList.appendChild(row);
  syncAccountsEmpty();
  if (focus !== false) { const u = row.querySelector('.acct-username'); if (u) u.focus(); }
}
function collectAccountRows() {
  const rows = [...els.fAccountsList.querySelectorAll('.acct-row')];
  return normalizeAccounts(rows.map((row) => ({
    id: row.dataset.id,
    label: (row.querySelector('.acct-label') || {}).value || '',
    username: (row.querySelector('.acct-username') || {}).value || '',
    password: (row.querySelector('.acct-pw input.acct-password') || row.querySelector('.acct-password') || {}).value || '',
    suPassword: (row.querySelector('.acct-su-password') || {}).value || '',
    privateKey: row.dataset.privateKey || '',
    passphrase: row.dataset.passphrase || '',
  })));
}

// 选择登录账号(一个连接有多个账号时,连接前弹这个;返回 null=用户取消)
let accountPickCancel = null;
function pickLoginAccount(session, options, rememberedId) {
  return new Promise((resolve) => {
    if (accountPickCancel) { const prev = accountPickCancel; accountPickCancel = null; prev(null); }
    const done = (val) => {
      accountPickCancel = null;
      els.acctPickModal.classList.add('hidden');
      resolve(val);
    };
    accountPickCancel = done;
    els.acctPickTarget.textContent = `${session.name} · ${session.host}:${session.port || 22}`;
    els.acctPickList.innerHTML = '';
    const selected = pickAccountOption(options, '', rememberedId);
    for (const a of options) {
      const item = document.createElement('label');
      item.className = 'acct-pick-item' + (selected && a.id === selected.id ? ' selected' : '');
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'acct-pick';
      radio.value = a.id;
      radio.checked = !!(selected && a.id === selected.id);
      const main = document.createElement('div');
      main.className = 'acct-pick-main';
      const u = document.createElement('div');
      u.className = 'acct-pick-user';
      u.textContent = `${a.username || '(免登录/telnet)'}${a.isDefault ? ' · 默认账号' : ''}`;
      main.appendChild(u);
      const hintText = [a.label, a.password ? '密码' : '无密码'].filter(Boolean).join(' · ');
      if (hintText) {
        const l = document.createElement('div');
        l.className = 'acct-pick-label';
        l.textContent = hintText;
        main.appendChild(l);
      }
      item.appendChild(radio);
      item.appendChild(main);
      item.addEventListener('click', () => {
        for (const x of els.acctPickList.querySelectorAll('.acct-pick-item')) x.classList.remove('selected');
        item.classList.add('selected');
      });
      els.acctPickList.appendChild(item);
    }
    els.acctPickRemember.checked = true;
    els.acctPickModal.classList.remove('hidden');
    try {
      const first = els.acctPickList.querySelector('input[type=radio]:checked') || els.acctPickList.querySelector('input[type=radio]');
      if (first) first.focus();
    } catch { /* ignore */ }
    els.acctPickOk.onclick = () => {
      const hit = els.acctPickList.querySelector('input[type=radio]:checked');
      const chosen = options.find((a) => a.id === (hit && hit.value)) || options[0] || null;
      if (chosen) rememberAccountId(session.id, chosen.id, els.acctPickRemember.checked);
      done(chosen);
    };
    els.acctPickCancel.onclick = () => done(null);
    els.acctPickModal.onkeydown = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); }
      else if (e.key === 'Enter') { e.preventDefault(); els.acctPickOk.onclick(); }
    };
  });
}

// 选择 su 目标(当前标签已连接;root 永远在,另加保存过的账号)
let suPickCancel = null;
function pickSuTarget(tab, options) {
  return new Promise((resolve) => {
    if (suPickCancel) { const prev = suPickCancel; suPickCancel = null; prev(null); }
    const done = (val) => {
      suPickCancel = null;
      els.suPickModal.classList.add('hidden');
      resolve(val);
    };
    suPickCancel = done;
    const s = tab.session || {};
    els.suPickTarget.textContent = `${s.name || '会话'} · ${s.username || '(未知)'}@${s.host || ''}:${s.port || 22}`;
    els.suPickList.innerHTML = '';
    // 「切换账号」默认选另一个已保存账号(不是 root,也不是当前登录账号);
    // 只有 root 可切时才落到 root/首项,用户仍可手动选它。
    const selected = options.find((a) => !a.isCurrent && !a.isRoot) || options.find((a) => !a.isCurrent) || options[0];
    for (const a of options) {
      const item = document.createElement('label');
      item.className = 'acct-pick-item' + (selected && a.id === selected.id ? ' selected' : '');
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'su-pick';
      radio.value = a.id;
      radio.checked = !!(selected && a.id === selected.id);
      const main = document.createElement('div');
      main.className = 'acct-pick-main';
      const u = document.createElement('div');
      u.className = 'acct-pick-user';
      u.textContent = `${a.username}${a.isRoot ? ' · root' : ''}${a.isDefault && !a.isRoot ? ' · 默认账号' : ''}${a.isCurrent ? ' · 当前' : ''}`;
      main.appendChild(u);
      const bits = [];
      if (a.label && a.label !== a.username) bits.push(a.label);
      if (a.isRoot) bits.push(String(s.su_password || '').trim() ? '已保存 root 密码' : (a.password ? '用 root 账号的登录密码' : '切换时输入密码'));
      else bits.push(a.suPassword ? '已保存 su 密码' : (a.password ? '用该账号的登录密码' : '切换时输入密码'));
      const l = document.createElement('div');
      l.className = 'acct-pick-label';
      l.textContent = bits.join(' · ');
      main.appendChild(l);
      item.appendChild(radio);
      item.appendChild(main);
      item.addEventListener('click', () => {
        for (const x of els.suPickList.querySelectorAll('.acct-pick-item')) x.classList.remove('selected');
        item.classList.add('selected');
      });
      els.suPickList.appendChild(item);
    }
    els.suPickModal.classList.remove('hidden');
    try {
      const first = els.suPickList.querySelector('input[type=radio]:checked') || els.suPickList.querySelector('input[type=radio]');
      if (first) first.focus();
    } catch { /* ignore */ }
    els.suPickOk.onclick = () => {
      const hit = els.suPickList.querySelector('input[type=radio]:checked');
      const chosen = options.find((a) => a.id === (hit && hit.value)) || options[0] || null;
      done(chosen);
    };
    els.suPickCancel.onclick = () => done(null);
    els.suPickModal.onkeydown = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); }
      else if (e.key === 'Enter') { e.preventDefault(); els.suPickOk.onclick(); }
    };
  });
}

// 连接前解析账号:多账号才需要选择;批量/重连/复制用记住的账号(不打断后台任务)
async function resolveConnectAccount(session, opts, defaultCreds, background) {
  const extras = normalizeAccounts(session.accounts);
  if (!extras.length) return accountOptionsFor(session, defaultCreds)[0];
  const options = accountOptionsFor(session, defaultCreds);
  const o = opts || {};
  if (o.accountId) return pickAccountOption(options, o.accountId, '');
  const remembered = rememberedAccountId(session.id);
  if (background || o.skipAccountPicker || o.background) return pickAccountOption(options, '', remembered);
  return pickLoginAccount(session, options, remembered);
}

// =====================================================================
// 新建 / 编辑会话弹窗
// =====================================================================
function openSessionModal(session, presetGroupId) {
  state.editingId = session ? session.id : null;
  els.sessionModalTitle.textContent = session ? `编辑会话: ${session.name}` : '新建会话';
  const proto = (session && session.protocol) || 'ssh';
  els.fProtocol.value = proto;
  els.fName.value = session ? session.name : '';
  els.fHost.value = session ? session.host : '';
  els.fPort.value = session ? session.port : (proto === 'telnet' ? 23 : 22);
  els.fUsername.value = session ? session.username : '';
  els.fPassword.value = session ? (session.password || '') : '';
  els.fPrivateKey.value = session ? (session.private_key || '') : '';
  els.fPassphrase.value = session ? (session.passphrase || '') : '';
  els.fSuPassword.value = session ? (session.su_password || '') : '';
  // 解密失败的字段给出明确提示(Windows safeStorage 主密钥变化/数据从其他机器拷来时):
  // 此时输入框为空,但保存时主进程会保留原密文,不会把还能恢复的密文覆盖成空
  const decFail = (session && Array.isArray(session.decrypt_failed)) ? session.decrypt_failed : [];
  els.fPassword.placeholder = decFail.includes('password') ? '已保存的密码无法在本机解密(请重新输入)' : '登录密码';
  els.fPassphrase.placeholder = decFail.includes('passphrase') ? '已保存的私钥口令无法在本机解密(请重新输入)' : '私钥 passphrase';
  els.fSuPassword.placeholder = decFail.includes('su_password') ? '已保存的 root 密码无法在本机解密(请重新输入)' : '如 root 的密码(留空则每次切换时输入)';
  els.fJumpPassword.placeholder = decFail.includes('jump') ? '已保存的跳板密码无法在本机解密(请重新输入)' : '跳板机登录密码';
  renderAccountRows(session ? session.accounts : []);
  // 若其他账号密文在本机解不开,必须明确提示(否则用户以为列表为空,新增账号保存会覆盖旧密文)
  els.fAccountsEmpty.textContent = decFail.includes('accounts')
    ? '已保存的其他账号无法在本机解密(不新增保存将保留原密文;新增账号保存会覆盖原密文)。'
    : '连接时可选择默认账号(上面填的用户名/密码)或其他账号;密码留空 = 私钥认证。';
  const jump = session && session.jump ? session.jump : null;
  els.fJumpHost.value = jump ? (jump.host || '') : '';
  els.fJumpPort.value = jump ? (jump.port || 22) : 22;
  els.fJumpUsername.value = jump ? (jump.username || '') : '';
  els.fJumpPassword.value = jump ? (jump.password || '') : '';
  // 跳板机私钥/口令不在弹窗里直接展示,但编辑保存(host/username 未改)时必须原样带回
  els.fJumpHost.dataset.origHost = jump ? (jump.host || '') : '';
  els.fJumpHost.dataset.origUsername = jump ? (jump.username || '') : '';
  els.fJumpHost.dataset.privateKey = jump ? (jump.private_key || '') : '';
  els.fJumpHost.dataset.passphrase = jump ? (jump.passphrase || '') : '';
  els.fEncoding.value = session ? (session.encoding || 'utf8') : 'utf8';
  els.fOnConnect.value = session ? (session.on_connect || '') : '';
  applySessionProtocol(proto); // 按协议切换字段可见性/标签
  // 高级选项默认收起(新建时只看到 名称/主机/端口/用户名/密码/分组);
  // 编辑已有会话时,只要有任一高级设置就自动展开,避免"明明配了却看不到"
  els.sessionAdvanced.open = !!(session && (
    (session.protocol && session.protocol !== 'ssh')
    || session.private_key
    || session.passphrase
    || session.su_password
    || (Array.isArray(session.accounts) && session.accounts.length > 0)
    || (session.encoding && session.encoding !== 'utf8')
    || session.on_connect
    || (session.jump && session.jump.host)
  ));
  fillGroupSelect();
  els.fGroup.value = session && session.group_id != null
    ? String(session.group_id)
    : (presetGroupId != null ? String(presetGroupId)
      : (state.groups[0] ? String(state.groups[0].id) : ''));
  els.sessionModal.classList.remove('hidden');
  els.fName.focus();
}

// 会话弹窗按协议切换:Telnet 隐藏私钥/跳板等 SSH 专属字段,端口/账号密码标签改说明
function applySessionProtocol(proto) {
  const isTelnet = proto === 'telnet';
  els.fSshOnly.classList.toggle('hidden', isTelnet);
  els.fPortLabel.textContent = isTelnet ? '端口(默认 23)' : '端口(默认 22)';
  els.fUsernameLabel.textContent = isTelnet ? '账号(可选,登录提示时自动发送)' : '用户名';
  els.fPasswordLabel.textContent = isTelnet ? '密码(可选,登录提示时自动发送)' : '密码';
  els.fPort.placeholder = isTelnet ? '23' : '22';
  els.fUsername.placeholder = isTelnet ? '如 admin' : 'root';
  if (isTelnet && !els.fPort.value) els.fPort.value = 23;
}

function closeSessionModal() {
  state.editingId = null;
  els.sessionModal.classList.add('hidden');
}

// =====================================================================
// 端口探测:批量 TCP 连通性检查(会话面板 🔎 按钮)
// =====================================================================
// 展开端口输入:"22,80,1000-1010" → [22, 80, 1000..1010];去重、去非法、上限 200 个
function parsePorts(str) {
  const out = [];
  const seen = new Set();
  for (const part of String(str || '').split(',')) {
    const m = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!m) continue;
    const a = Number(m[1]);
    const b = m[2] != null ? Number(m[2]) : a;
    for (let p = Math.min(a, b); p <= Math.max(a, b) && out.length < 200; p++) {
      if (p > 0 && p < 65536 && !seen.has(p)) { seen.add(p); out.push(p); }
    }
  }
  return out;
}

// HTML 转义(探测结果里的 banner 是远端文本,不能直接 innerHTML 拼接)
function escHtml(x) {
  return String(x == null ? '' : x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function openProbeModal() {
  els.probeHost.value = ''; // 每次打开留空,避免误探旧主机
  els.probePorts.value = '';
  els.probeTimeout.value = 3000;
  els.probeResult.innerHTML = '<div class="probe-empty">填主机和端口后点「开始探测」</div>';
  els.probeModal.classList.remove('hidden');
  els.probeHost.focus();
}

function closeProbeModal() {
  els.probeModal.classList.add('hidden');
}

async function runPortProbe() {
  const host = els.probeHost.value.trim();
  const ports = parsePorts(els.probePorts.value);
  const timeout = Math.min(10000, Math.max(500, parseInt(els.probeTimeout.value || '3000', 10)));
  if (!host) { alert('请填写主机'); return; }
  if (!ports.length) { alert('请填写端口(如 22,80,1000-1010)'); return; }
  els.probeRun.disabled = true;
  els.probeRun.textContent = `探测中...`;
  els.probeResult.innerHTML = `<div class="probe-empty">正在探测 ${escHtml(host)} 的 ${ports.length} 个端口...</div>`;
  try {
    const res = await window.api.probePorts({ host, ports, timeoutMs: timeout });
    const rows = (res && res.length ? res : []).map((r) => {
      const statusText = { open: '开放', closed: '关闭', timeout: '超时', error: '错误' }[r.status] || r.status;
      const cls = `p-${r.status}`;
      return `<div class="probe-row"><span class="p-port">${r.port}</span>` +
        `<span class="p-status ${cls}">${statusText}</span>` +
        `<span class="p-banner">${escHtml(r.banner || (r.error || ''))}</span></div>`;
    }).join('');
    els.probeResult.innerHTML = rows || '<div class="probe-empty">无结果</div>';
  } catch (err) {
    els.probeResult.innerHTML = `<div class="probe-empty">探测失败: ${escHtml(err.message || String(err))}</div>`;
  } finally {
    els.probeRun.disabled = false;
    els.probeRun.textContent = '开始探测';
  }
}

// 真正保存会话(传分组 id)
async function doSaveSession(groupId) {
  const proto = els.fProtocol.value === 'telnet' ? 'telnet' : 'ssh';
  const data = {
    name: els.fName.value.trim(),
    host: els.fHost.value.trim(),
    port: parseInt(els.fPort.value || (proto === 'telnet' ? '23' : '22'), 10),
    username: els.fUsername.value.trim(),
    password: els.fPassword.value,
    privateKey: els.fPrivateKey.value.trim(),
    passphrase: els.fPassphrase.value,
    suPassword: els.fSuPassword.value,
    accounts: collectAccountRows(),
    jump: els.fJumpHost.value.trim()
      ? (() => {
          const jHost = els.fJumpHost.value.trim();
          const jUser = els.fJumpUsername.value.trim();
          const sameJump = jHost === (els.fJumpHost.dataset.origHost || '') && jUser === (els.fJumpHost.dataset.origUsername || '');
          const out = {
            host: jHost,
            port: parseInt(els.fJumpPort.value || '22', 10),
            username: jUser,
            password: els.fJumpPassword.value,
          };
          if (sameJump) {
            if (els.fJumpHost.dataset.privateKey) out.private_key = els.fJumpHost.dataset.privateKey;
            if (els.fJumpHost.dataset.passphrase) out.passphrase = els.fJumpHost.dataset.passphrase;
          }
          return out;
        })()
      : null,
    encoding: els.fEncoding.value,
    onConnect: els.fOnConnect.value,
    protocol: proto,
    groupId,
  };

  // 简单校验:必填项(telnet 的账号是可选自动登录,不强制)
  if (!data.name || !data.host || (proto !== 'telnet' && !data.username)) {
    alert(proto === 'telnet' ? '名称、主机不能为空' : '名称、主机、用户名不能为空');
    return;
  }

  // 会话名称唯一:已存在同名会话(排除正在编辑的这条)则拒绝
  const nameDup = state.sessions.some((s) => s.name === data.name && s.id !== state.editingId);
  if (nameDup) { alert(`已存在同名会话「${data.name}」,请换个名称`); return; }

  if (state.editingId) {
    const res = await window.api.updateSession(state.editingId, data);
    if (!res.ok) alert(`保存失败: ${res.error}`);
  } else {
    const res = await window.api.createSession(data);
    if (!res.ok) alert(`保存失败: ${res.error}`);
  }
  closeSessionModal();
  loadSessions(); // 刷新列表
}

// 保存会话:分组下拉框选了"＋ 新建分组..."时,先建组再保存
function saveSession() {
  const groupVal = els.fGroup.value;
  if (groupVal === '__new__') {
    showPrompt({
      title: '新建分组', label: '分组名', value: '',
      onOk: async (gname) => {
        gname = (gname || '').trim();
        if (!gname) return;
        // 这里新建的是**根级**分组:只复用根级同名分组,子分组同名不冲突
        const exist = state.groups.find((g) => g.name === gname && g.parent_id == null);
        if (exist) { await doSaveSession(exist.id); return; }
        const gres = await window.api.createGroup(gname);
        if (!gres.ok) { alert(`新建分组失败: ${gres.error}`); return; }
        await doSaveSession(gres.id);
      },
    });
    return;
  }
  doSaveSession(groupVal ? Number(groupVal) : null);
}

// 删除单个主机:需要密码验证(和删分组一致的安全级别,防误删)
async function removeSession(id) {
  const s = state.sessions.find((x) => x.id === id);
  requirePassword(
    `确定删除主机「${s ? s.name : id}」吗?此操作不可恢复,需要验证 App 密码。`,
    async () => {
      const res = await window.api.removeSession(id);
      if (!res.ok) alert(`删除失败: ${res.error}`);
      // 单删会话后清掉批量勾选残留,否则批量条计数虚高、与勾选框不符
      state.selectedForBatch.delete(id);
      updateBatchBar();
      loadSessions();
    }
  );
}

// 克隆会话:复制全部配置(含私钥/口令/编码/分组),名字加"副本"
async function cloneSession(s) {
  const newName = `${s.name} 副本`;
  const res = await window.api.createSession({
    name: newName,
    host: s.host,
    port: s.port || 22,
    username: s.username,
    password: s.password || '',       // 已是解密后的明文,主进程会再加密入库
    privateKey: s.private_key || '',
    passphrase: s.passphrase || '',
    suPassword: s.su_password || '',  // 切换 root 密码(已解密明文,主进程再加密入库)
    accounts: s.accounts || [],       // 其他登录账号(已解密,主进程整段加密入库)
    encoding: s.encoding || 'utf8',
    protocol: s.protocol || 'ssh',
    groupId: s.group_id != null ? s.group_id : undefined,
  });
  if (!res.ok) { alert(`克隆失败: ${res.error}`); return; }
  setStatus(`已克隆 → ${newName}`, 'var(--green)');
  loadSessions();
}

// =====================================================================
// 批量导入主机(第 5 课)
// =====================================================================
// 把"二维数组行"(每行 = [名称,主机,端口,用户名,密码,分组,root密码])转成会话对象并校验。
// Excel(.xlsx)文件解析完就是这种行,再走这里统一处理(导入只支持 xlsx)。
// 第 7 列 root密码 可选(旧 6 列文件 ⇒ undefined ⇒ '');对应会话级 su_password(切换 root 时使用)。
function rowsToSessions(rows) {
  const out = [];
  for (const [idx, row] of rows.entries()) {
    const parts = row.map((c) => String(c == null ? '' : c).trim());
    if (parts.every((p) => !p)) continue; // 整行空白(如 ,,,,, 或末尾空行)→ 跳过,不算格式错误
    // 跳过表头行(名称,主机,端口,...)——防止被当成"主机叫 主机"的假会话导进来
    if (/^(名称|name)$/i.test(parts[0])) continue;
    const [name, host, port, username, password, group, suPassword] = parts;
    if (!host || !username) {
      out.push({ error: `第 ${idx + 1} 行缺少主机或用户名(当前: ${parts.join('|')})` });
      continue;
    }
    out.push({
      name: name || host, // 没填名称就用主机地址当名称
      host,
      port: parseInt(port || '22', 10) || 22,
      username,
      password: password || '',
      group: group || '默认分组',
      suPassword: suPassword || '',
    });
  }
  return out;
}

function openImportModal() {
  els.importResult.innerHTML = '';
  els.importFile.value = ''; // 清空上次选的文件
  pendingImport = null;      // 重新打开导入弹窗,待导入列表清空
  pendingUpdate = [];
  importDone = false;        // 重置完成状态
  els.importSave.textContent = '导入';
  els.importModal.classList.remove('hidden');
  els.importExcel.focus();
}

function closeImportModal() {
  els.importModal.classList.add('hidden');
}

// ---- 会话文件密码弹窗(导出设密码 set / 导入输密码 enter) ----
// 密码只用于这一个导出文件,与 App 解锁密码无关;明文不落盘、不写日志。
let filePwdAction = null; // { type:'export', data } | { type:'import', buf }
let filePwdBusy = false;  // 解密/导出进行中:防止连按 Enter 触发两次
const FILE_PWD_MAX = 255; // 与 officecrypto-tool 的 255 位上限一致
function promptFilePwd(mode, action, detail) {
  filePwdAction = action;
  filePwdBusy = false;
  // 放到 DOM 末尾 → topVisibleModal()（焦点锁/按键路由取最后一个可见 .modal）一定认到它，
  // 避免「新手引导/设置窗还开着时导出，密码键被别的弹窗抢走」。
  try { document.body.appendChild(els.filePwdModal); } catch { /* ignore */ }
  const isSet = mode === 'set';
  els.filePwdTitle.textContent = isSet ? '设置导出密码' : '输入文件密码';
  els.filePwdHint.textContent = isSet
    ? (detail ? detail + ' ' : '') + '导出的 Excel 会用这个密码加密(与 App 解锁密码无关),在 Excel/WPS 打开或导入 Polaris 时都要输入它。'
    : (detail ? detail + ' ' : '') + '该 Excel 文件已加密,请输入导出时设置的密码。';
  els.filePwdLabel.textContent = isSet ? '导出密码(至少 8 位,不要用 App 解锁密码)' : '导出密码';
  els.filePwdConfirmWrap.classList.toggle('hidden', !isSet);
  els.filePwdInput.value = '';
  els.filePwdInput2.value = '';
  els.filePwdMsg.classList.add('hidden');
  els.filePwdOk.disabled = false;
  els.filePwdModal.classList.remove('hidden');
  focusModalInput(els.filePwdModal, els.filePwdInput);
}
function closeFilePwd() {
  filePwdAction = null;
  filePwdBusy = false;
  els.filePwdModal.classList.add('hidden');
  // 密码只服务这一次导出/导入:关闭就清掉,别让明文继续躺在隐藏输入框里
  els.filePwdInput.value = '';
  els.filePwdInput2.value = '';
  els.filePwdMsg.textContent = '';
  els.filePwdMsg.classList.add('hidden');
  els.filePwdOk.disabled = false;
}
async function confirmFilePwd() {
  if (filePwdBusy) return;
  const action = filePwdAction;
  const isSet = !els.filePwdConfirmWrap.classList.contains('hidden');
  const p1 = els.filePwdInput.value;
  const showErr = (m) => {
    els.filePwdMsg.textContent = m;
    els.filePwdMsg.classList.remove('hidden');
    try { els.filePwdInput.focus(); els.filePwdInput.select(); } catch { /* ignore */ }
  };
  if (!p1.trim()) { showErr('请输入密码'); return; }
  if (p1.length > FILE_PWD_MAX) { showErr(`密码最多 ${FILE_PWD_MAX} 位`); return; }
  if (isSet) {
    if (p1.length < 8) { showErr('导出密码至少 8 位'); return; }
    if (p1 !== els.filePwdInput2.value) { showErr('两次密码不一致'); return; }
  }
  if (!action) { closeFilePwd(); return; }
  if (action.type === 'export') {
    closeFilePwd(); // 关闭后再拉起原生保存框(避免密码框被对话框抢焦点的问题)
    const res = await window.api.exportSessions(action.data, p1, action.defaultName);
    if (res && res.ok) {
      setStatus(`已导出 ${res.count} 个会话(密码加密) → ${res.path}`, 'var(--green)');
    } else if (res && !res.canceled) {
      alert((res && res.error) || '导出失败');
    }
  } else if (action.type === 'import') {
    // 密码错时不要关弹窗:把错误显示在弹窗里让用户重输
    filePwdBusy = true;
    els.filePwdOk.disabled = true;
    try {
      const res = await window.api.openXlsx(action.buf, p1);
      // 解密期间用户点了取消/关了弹窗:结果直接丢弃,别把刚取消的文件继续导进去
      if (filePwdAction !== action) return;
      if (res && res.ok) {
        closeFilePwd();
        els.importResult.innerHTML = '';
        await applyImportedXlsx(res.data);
      } else {
        showErr((res && res.error) || '密码错误,请重新输入');
      }
    } finally {
      filePwdBusy = false;
      els.filePwdOk.disabled = false;
    }
  }
}

// 重名清单预览:去重后最多列 20 个,超出的用"…等 N 条"收尾(防止几百条刷屏)
function dupNamesPreview(names) {
  const uniq = [...new Set(names)];
  // 返回的是要直接拼进 innerHTML 的片段:名字来自 Excel/配置,必须转义
  const shown = uniq.slice(0, 20).map(escHtml).join('、');
  return uniq.length > 20 ? `${shown} 等共 ${uniq.length} 条` : shown;
}

// ---- 导入:先解析预览,点"导入"才真正落库 ----
let pendingImport = null; // 待新增的会话列表
let pendingUpdate = [];   // 待覆盖更新的会话 [{ id, data }]
let importDone = false;   // 是否已导入完成(完成按钮=关闭弹窗)

// 解析 + 名称去重(勾了"覆盖更新"则同名改为更新而不是跳过) → { errors, toImport, toUpdate, skippedDup }
function buildImportList(sessions) {
  const errors = sessions.filter((r) => r.error);
  const valid = sessions.filter((r) => !r.error);
  const overwrite = !!els.importOverwrite.checked;
  const existing = new Map(state.sessions.map((s) => [s.name, s])); // name → 已存在的会话
  const toImport = [];
  const toUpdate = [];
  const skippedDup = [];
  for (const s of valid) {
    const ex = existing.get(s.name);
    if (ex) {
      if (overwrite) {
        toUpdate.push({
          id: ex.id,
          data: {
            // 只写导入表里有的列;私钥/口令/编码/其他账号/root 密码由数据层保留原值
            name: s.name, host: s.host, port: s.port, username: s.username, password: s.password,
            groupId: ex.group_id, // 保留原有分组
            // root 密码:Excel 里显式填了(非空)才覆盖;留空保留库里原值(避免只改主机/密码就把 root 密码清空)
            ...(s.suPassword ? { suPassword: s.suPassword } : {}),
            jump: s.jump || ex.jump || null, // 导入行带跳板(ProxyJump)就用新的,否则保留原来的
          },
        });
      } else skippedDup.push(s.name);
    } else toImport.push(s);
  }
  return { errors, toImport, toUpdate, skippedDup };
}

// 预览:解析结果展示出来,但不导入,等用户点"导入"
// 导入行的非致命提示(目前只有 ProxyJump/ProxyCommand 推不出跳板机)——照常导入,只告诉用户要手动补
function validWarns(sessions) {
  // 返回值直接拼进 innerHTML(名称/原因可能来自 ~/.ssh/config),先转义
  return (sessions || []).filter((r) => r && !r.error && r.warn)
    .map((r) => `⚠ ${escHtml(r.name)}: ${escHtml(r.warn)}`).slice(0, 8);
}

function setImportPreview(sessions) {
  const { errors, toImport, toUpdate, skippedDup } = buildImportList(sessions);
  pendingImport = toImport;
  pendingUpdate = toUpdate;
  importDone = false;                    // 预览后按钮回到"导入"
  els.importSave.textContent = '导入';
  let html = '';
  if (toImport.length || toUpdate.length) {
    const names = toImport.map((s) => escHtml(s.name)).slice(0, 15).join('、');
    const suNew = toImport.filter((x) => x.suPassword).length;
    const suUpd = toUpdate.filter((u) => u.data && u.data.suPassword).length;
    html = `<div class="ok">已解析 <b>${toImport.length}</b> 台新增` + (toUpdate.length ? `, <b>${toUpdate.length}</b> 台将覆盖更新` : '') + `:</div>`;
    if (suNew || suUpd) html += `<div class="ok">其中含 root 密码:新增 ${suNew} 台` + (suUpd ? `, 更新 ${suUpd} 台` : '') + `</div>`;
    if (toImport.length) html += `<div class="ok">新增:${toImport.length > 15 ? `${names} 等` : names}</div>`;
    if (toUpdate.length) html += `<div class="ok">覆盖更新:${toUpdate.map((u) => escHtml(u.data.name)).slice(0, 10).join('、')}${toUpdate.length > 10 ? ' 等' : ''}</div>`;
    html += `<div class="ok">确认无误后,点下方「导入」按钮提交。</div>`;
  } else {
    const reason = [];
    if (skippedDup.length) reason.push(`${skippedDup.length} 条已存在(重名)`);
    if (errors.length) reason.push(`${errors.length} 条格式错误`);
    html = `<div class="bad">没有可导入的新条目${reason.length ? `: ${reason.join(', ')}` : ''}。</div>`;
    if (skippedDup.length) html += `<div class="bad">重名跳过: ${dupNamesPreview(skippedDup)}</div>`;
    if (errors.length) html += `<div class="bad">格式错误行:<br/>${errors.map((e) => escHtml(e.error)).join('<br/>')}</div>`;
    els.importResult.innerHTML = html;
    return;
  }
  if (errors.length) html += `<div class="bad">${errors.map((e) => escHtml(e.error)).join('<br/>')}</div>`;
  const warns = validWarns(sessions);
  if (warns.length) html += `<div class="bad">${warns.join('<br/>')}</div>`;
  if (skippedDup.length) html += `<div class="bad">重名跳过: ${dupNamesPreview(skippedDup)}</div>`;
  els.importResult.innerHTML = html;
}

// 点"导入":导入完成后再点=关闭弹窗;否则提交 Excel 文件解析出的待导入列表
async function doImport() {
  if (importDone) { closeImportModal(); return; } // 已完成 → 按钮变"完成",点了关弹窗
  if (pendingImport == null && !pendingUpdate.length) {
    els.importResult.innerHTML = '<span class="bad">请先点「从 Excel 文件导入(.xlsx)」选择文件。</span>';
    return;
  }
  // Excel 解析好的待导入列表(新增 + 覆盖更新)
  await commitImport(pendingImport || [], pendingUpdate);
  pendingImport = null;
  pendingUpdate = [];
}

// 真正落库(新增 importMany + 覆盖 updateSession)+ 显示结果
async function commitImport(toImport, toUpdate) {
  const toImportList = (toImport || []).filter(Boolean);
  const toUpdateList = (toUpdate || []).filter(Boolean);
  let imported = 0, updated = 0, failCount = 0;
  let html = '';
  if (!toImportList.length && !toUpdateList.length) {
    els.importResult.innerHTML = '<span class="bad">没有可导入/更新的条目(都重名且未勾选覆盖?)</span>';
    return;
  }
  if (toImportList.length) {
    const res = await window.api.importSessions(toImportList);
    if (!res.ok) { els.importResult.innerHTML = `<span class="bad">导入失败: ${escHtml(res.error)}</span>`; return; }
    const fail = (res.results || []).filter((r) => !r.ok);
    imported = res.imported || 0;
    failCount += fail.length;
    if (fail.length) html += `<div class="bad">${fail.map((f) => `${escHtml(f.name || '?')}: ${escHtml(f.error)}`).join('<br/>')}</div>`;
  }
  if (toUpdateList.length) {
    for (const u of toUpdateList) {
      const res = await window.api.updateSession(u.id, u.data);
      if (res && res.ok) updated++;
      else failCount++;
    }
  }
  html = `<div class="ok">导入完成:新增 ${imported} 条,更新 ${updated} 条,失败 ${failCount} 条</div>` + html;
  els.importResult.innerHTML = html;
  // 全部成功 → 主按钮变"完成"关闭弹窗;有失败 → 保持"导入"可重试
  if (failCount === 0 && (imported + updated) > 0) {
    importDone = true;
    els.importSave.textContent = '完成';
  } else {
    importDone = false;
    els.importSave.textContent = '导入';
  }
  loadSessions(); // 刷新会话列表
}

// 下载导入模板:主进程生成带表头和示例行的 Excel,弹保存对话框写盘
async function saveTemplate() {
  const res = await window.api.saveTemplate();
  if (!res.ok) {
    if (res.error !== '已取消') alert(`保存模板失败: ${res.error}`);
    return;
  }
  els.importResult.innerHTML = `<div class="ok">模板已保存: ${escHtml(res.path)}</div>`;
}

// Excel(.xlsx)文件导入:导入只支持这一种格式
// xlsx(930KB)不随首屏加载:只有真正选 Excel 导入时才注入脚本,减少 Windows 冷启动解析开销。
let xlsxLoader = null;
function loadXlsx() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (!xlsxLoader) {
    xlsxLoader = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = '../node_modules/xlsx/dist/xlsx.full.min.js';
      s.onload = () => (window.XLSX ? resolve(window.XLSX) : reject(new Error('Excel 解析库未初始化')));
      s.onerror = () => { xlsxLoader = null; reject(new Error('Excel 解析库加载失败')); };
      document.head.appendChild(s);
    });
  }
  return xlsxLoader;
}

async function importFromExcel() {
  const file = els.importFile.files[0];
  if (!file) return;
  if (!/\.xlsx$/i.test(file.name)) {
    els.importResult.innerHTML = '<span class="bad">只支持 .xlsx 文件(请在 Excel/WPS 里另存为 .xlsx 后再导入)</span>';
    return;
  }
  try {
    const buf = new Uint8Array(await file.arrayBuffer()); // 把文件读成二进制
    // 允许输错密码后重新选同一个文件(change 事件才会再次触发)
    els.importFile.value = '';
    // 加密的文件走主进程解密(密码错误时弹窗保留,让用户重输);明文模板直接解析
    const res = await window.api.openXlsx(buf, '');
    if (res && res.ok) { els.importResult.innerHTML = ''; await applyImportedXlsx(res.data); return; }
    if (res && res.needPassword) {
      els.importResult.innerHTML = '<span class="dim">该文件已加密,请在弹窗里输入导出密码…</span>';
      promptFilePwd('enter', { type: 'import', buf });
      return;
    }
    els.importResult.innerHTML = `<span class="bad">${escHtml((res && res.error) || '读取 Excel 失败')}</span>`;
  } catch (err) {
    els.importResult.innerHTML = `<span class="bad">读取 Excel 失败: ${escHtml(err.message)}</span>`;
  }
}

// 明文 xlsx 字节(手工整理/模板，或已用导出密码解密后的会话包) → 行数组 → 导入预览。
// 首行若是表头就跳过;真正的落库仍要用户点「导入」。
async function applyImportedXlsx(data) {
  try {
    const XLSX = await loadXlsx();
    const wb = XLSX.read(new Uint8Array(data), { type: 'array' }); // SheetJS 解析成工作簿
    const sheet = wb.Sheets[wb.SheetNames[0]]; // 只读第一个 sheet
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' }); // 转二维数组
    // 首行若是表头就跳过
    const first = rows[0] || [];
    const hasHeader = /名称|主机|host/i.test(String(first[0] || '')) && first.length <= 6;
    setImportPreview(rowsToSessions(hasHeader ? rows.slice(1) : rows)); // 先预览,点"导入"才提交
  } catch (err) {
    els.importResult.innerHTML = `<span class="bad">读取 Excel 失败: ${escHtml(err.message)}</span>`;
  }
}

// =====================================================================
// 标签页 + 终端
// =====================================================================
// ---- 生产环境保护:危险命令确认(参考 Xshell/SecureCRT 的保命功能) ----
// 注意:此副本必须与 lib/dangerous.js 保持同步(回车确认是同步交互,不能走 IPC)。
// v2:命令解析(引号/转义/复合命令拆分)+ 分级(critical 直接拦 / high 必问)。
function splitCommands(line) {
  const parts = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
    if (ch === '\\') { cur += ch; i++; if (i < line.length) cur += line[i]; continue; }
    if (ch === '"' || ch === "'") { cur += ch; quote = ch; continue; }
    if (ch === ';' || ch === '\n') { if (cur.trim()) parts.push(cur.trim()); cur = ''; continue; }
    if (ch === '&' || ch === '|') {
      if (cur.trim()) parts.push(cur.trim());
      cur = '';
      if (i + 1 < line.length && line[i + 1] === ch) i++;
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}
function stripQuotes(s) {
  return s.replace(/\\(.)/g, '$1').replace(/"([^"]*)"/g, '$1').replace(/'([^']*)'/g, '$1');
}
const DANGEROUS_CMDS = [
  // critical:根目录破坏 / 整盘写 / 分区格式化 / fork 炸弹
  // 根目录判定要严格:rm 的目标必须是"独立参数 /"(行尾/空白后)、/* 或 --no-preserve-root,
  // 否则 `rm -rf /tmp/x`、`rm /tmp/x.txt` 这种普通路径会被误判为删根
  { level: 'critical', name: '删除根目录', re: /\brm\b[\s\S]*?(\s\/\s*$|\s\/\*\s*|\s--no-preserve-root\b)/i },
  { level: 'critical', name: '整盘写入(dd)', re: /\bdd\s+.*\bof=\/dev\/(sd|nvme|vd|hd)[a-z]+\d*/i },
  { level: 'critical', name: '格式化分区', re: /\bmkfs(\.\w+)?(\s|\b)/i },
  { level: 'critical', name: '分区操作(fdisk/parted)', re: /\b(fdisk|parted|gdisk|sfdisk)\b/i },
  { level: 'critical', name: '写入块设备', re: />\s*\/dev\/(sd|nvme|vd|hd)[a-z]+\d*/i },
  { level: 'critical', name: 'fork 炸弹', re: /:\s*\(\s*\)\s*\{|:\s*\|\s*:/i },
  // Windows / PowerShell(客户端在 Windows 上连接 Windows 目标时同样要有保护)。
  // stripQuotes 会把 \ 当转义删掉(C:\ → C:),盘根判断要接受结尾的 "C:"。
  { level: 'critical', name: '删除盘根(Windows)', re: /\b(del|erase|rd|rmdir)\b[^\n]*\s[a-z]:(\s*$|[\\/]|\*)/i },
  { level: 'critical', name: '递归删除盘根(PowerShell)', re: /\bRemove-Item\b[^\n]*-Recurse[^\n]*\s[a-z]:(\s*$|[\\/]|\*)/i },
  // high:必须询问
  { level: 'high', name: '递归强制删除(rm -rf)', re: /\brm\s+-[a-zA-Z]*[rf][a-zA-Z]*\b/i },
  { level: 'high', name: '关机/重启', re: /\b(shutdown|reboot|halt|poweroff)\b/i },
  { level: 'high', name: '切换运行级别(init)', re: /\binit\s+[06]\b/i },
  { level: 'high', name: '格式化命令', re: /\bformat\b/i },
  { level: 'high', name: '强制递归删除(del/rd)', re: /\b(del|erase|rd|rmdir)\b[^\n]*\/[sfq]\b/i },
  { level: 'high', name: 'PowerShell 递归删除', re: /\bRemove-Item\b[^\n]*-Recurse\b/i },
  { level: 'high', name: '关机/重启(PowerShell)', re: /\b(Stop-Computer|Restart-Computer)\b/i },
  { level: 'high', name: '磁盘/引导配置(diskpart/bcdedit)', re: /\b(diskpart|bcdedit)\b/i },
];
function analyzeCommand(line) {
  const segments = splitCommands(String(line || ''));
  const findings = [];
  let worst = 'safe';
  for (const seg of segments) {
    const norm = stripQuotes(seg);
    for (const rule of DANGEROUS_CMDS) {
      if (rule.re.test(norm)) {
        findings.push({ command: seg, level: rule.level, name: rule.name });
        if (rule.level === 'critical') worst = 'critical';
        else if (rule.level === 'high' && worst !== 'critical') worst = 'high';
      }
    }
  }
  return { level: worst, segments, findings };
}
function isDangerousCommand(line) {
  return analyzeCommand(line).level !== 'safe';
}
// 危险级别 → 提示文案
function dangerousLabel(level) {
  return level === 'critical' ? '🔴 严重危险' : (level === 'high' ? '🟠 危险' : (level === 'medium' ? '🟡 注意' : ''));
}
// 会话所在分组是否标记为生产
function isSessionProd(s) {
  if (!s) return false;
  const g = state.groups.find((x) => x.id === s.group_id);
  return !!(g && g.is_prod);
}
// 同步单个标签及其终端面板的生产环境视觉隔离状态
let _termAreaEl = null;
function syncTabProdUi(t) {
  if (!t || !t.el) return;
  const prod = isSessionProd(t.session);
  t.el.classList.toggle('tab-prod', prod);
  if (t.paneEl) t.paneEl.classList.toggle('term-prod', prod);
  const baseTitle = t.el.dataset.baseTitle || t.el.title || '';
  if (baseTitle) t.el.title = prod ? `${baseTitle} [生产环境]` : baseTitle;
}
function syncAllProdUi() {
  for (const t of state.tabs.values()) syncTabProdUi(t);
  if (!_termAreaEl) _termAreaEl = document.querySelector('.terminal-area');
  const active = state.tabs.get(state.activeSessionId);
  if (_termAreaEl) {
    _termAreaEl.classList.toggle('prod-active', !!(active && isSessionProd(active.session)));
  }
}
// 是否开着至少一个生产环境会话(广播模式用)
function hasProdSession() {
  for (const t of state.tabs.values()) {
    if (t.status === 'connected' && isSessionProd(t.session)) return true;
  }
  return false;
}
// ---- 一键执行入口的生产环境保护(与手敲同一套判定) ----
// 手敲路径在 term.onData 里判定;快捷命令 / 命令推荐 / 代码块执行 / 命令重发 / 批量执行 /
// 登录宏 这些"一键入口"以前绕过它 —— 生产标记主机上点一下 `rm -rf /` 就直接执行了。
// 统一走这里:任一目标会话属生产分组 且 命令非 safe → 弹一次确认;返回 false = 用户拒绝。
function dangerousConfirmText(tabs, command, label) {
  const prod = (tabs || []).filter((t) => t && t.session && isSessionProd(t.session));
  const an = analyzeCommand(command);
  if (!prod.length || an.level === 'safe') return null; // null = 无需确认
  const reasons = an.findings.map((f) => `  · ${f.name}`).join('\n');
  const target = prod.length === 1
    ? `目标: ${prod[0].session.host}`
    : `目标: ${prod.length} 台生产会话: ${prod.map((t) => t.session.name).slice(0, 5).join('、')}${prod.length > 5 ? ' 等' : ''}`;
  return `${dangerousLabel(an.level)}!确定要在生产环境执行吗?\n\n${command}\n\n命中: \n${reasons}\n\n(${label})\n${target}`;
}
function confirmDangerousOnTabs(tabs, command, label) {
  const text = dangerousConfirmText(tabs, command, label);
  return text == null ? true : confirm(text);
}

// 把输入发给服务器(单会话 / 广播模式统一走这里)
function sendInput(sessionId, data, opts) {
  // ---- 多行粘贴保护:一次贴入多行(如整段脚本)时先确认,防止误贴进生产 ----
  const lineCount = (String(data).match(/\r|\n/g) || []).length;
  if (lineCount > 1) {
    const targets = state.broadcast
      ? [...state.tabs.values()].filter((t) => t.status === 'connected')
      : [state.tabs.get(sessionId)].filter(Boolean);
    const isProd = state.broadcast ? hasProdSession() : targets.some((t) => t.session && isSessionProd(t.session));
    const lines = String(data).split(/\r|\n/).filter(Boolean);
    const preview = lines.slice(0, 5).join('\n') + (lines.length > 5 ? '\n…' : '');
    const targetName = state.broadcast ? `广播到 ${targets.length} 台` : (targets[0] && targets[0].session.name);
    const ok = confirm(
      `⚠️ 检测到多行粘贴(${lineCount} 行)!\n\n` +
      `目标:${isProd ? ' ⚠️ 生产环境' : ' ' + (targetName || '')}\n\n` +
      `内容预览:\n${preview}\n\n` +
      `确认要发送吗?`
    );
    if (!ok) return; // 拒绝则整段不发送
  }

  if (state.broadcast) {
    for (const t of state.tabs.values()) {
      if (t.status === 'connected') window.api.sshWrite(t.sessionId, data, opts);
    }
  } else {
    window.api.sshWrite(sessionId, data, opts);
  }
}

// 一键执行入口(快捷命令/AI 代码块/命令重发)统一发送:先 Ctrl+U 清掉远端当前行。
// 远端 readline 里可能残留用户敲了一半的命令(本地镜像外的状态也算):直接发 `cmd\r`
// 会拼成 `cd /tmpls -l` 这类意外命令;更严重的是危险命令确认只看本次要发的命令,
// 残留的危险命令会借一条"安全命令"的确认被一起执行(确认机制被绕过)。
function sendOneShotCommand(tab, command) {
  if (!tab || !tab.sessionId) return;
  tab.inputBuf = '';
  tab.inputDirty = false; // 远端行已被强制清空,本地镜像重新可信
  hideCmdComplete(tab);
  // Ctrl+U(删光标前)+ Ctrl+K(删光标后):光标停在行中间时也能把整行清干净,
  // 只发 Ctrl+U 会留下光标之后的残留,与一键命令拼在一起。
  window.api.sshWrite(tab.sessionId, '\x15\x0b' + command + '\r');
}

// =====================================================================
// 命令记录(记录每台终端执行过的命令,可查看/重发/清空/导出)
// =====================================================================
// 显示完整日期+时间(如 2026-08-05 09:31:02),跨年跨天都分得清
function fmtTime() {
  const now = new Date();
  const p = (x) => String(x).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}`;
}

// 从终端缓冲区还原被"历史回显"的命令:当前行内容 − 已学习的提示符
// 只在学习到提示符且匹配时才返回,否则返回空(宁可不记,也不记错)
function recoverRecalledCommand(tab, term) {
  try {
    const buf = term.buffer.active;
    const prompt = tab.promptText || '';
    if (!prompt) return '';
    // 长命令会在终端里换行成多行:从光标行往回找"以提示符开头"的那一行(命令起始行),
    // 再把起始行到光标行拼接起来还原完整命令。
    let start = buf.cursorY;
    for (let y = buf.cursorY; y >= 0; y--) {
      const line = buf.getLine(y);
      if (!line) break;
      if (line.translateToString(true).trim().startsWith(prompt)) { start = y; break; }
    }
    let joined = '';
    for (let y = start; y <= buf.cursorY; y++) {
      const line = buf.getLine(y);
      if (!line) continue;
      joined += line.translateToString(true).trim();
    }
    if (joined.startsWith(prompt)) return joined.slice(prompt.length).trim();
    return '';
  } catch { return ''; }
}
// 兜底:还原终端光标所在的整条"逻辑行"(xterm 用 isWrapped 标记自动换行的续行)。
// 用于还没学到提示符时(首次连接 / 提示符格式特殊)仍能做危险命令判定 —— 返回文本可能
// 带提示符前缀,但危险正则按词匹配,不影响命中;宁可多问一次,也不能放过危险命令。
function lastBufferLineText(term) {
  try {
    const buf = term.buffer.active;
    let start = buf.cursorY;
    while (start > 0) {
      const line = buf.getLine(start);
      if (!line || !line.isWrapped) break;
      start--;
    }
    let joined = '';
    for (let y = start; y <= buf.cursorY; y++) {
      const line = buf.getLine(y);
      if (line) joined += line.translateToString(true);
    }
    return joined.trim();
  } catch { return ''; }
}

// 命令历史/推荐用的"主机标识":堡垒机会话的 session.host 是网关地址(同一网关下
// 所有资产都一样),必须用 displayHost(真实目标 IP)区分。否则 A 资产的命令会出现在
// B 资产的历史里,点"重发"时还可能落到另一台已连接的同网关资产上(危险命令会跑错机器)。
function cmdHostKey(session) {
  if (!session) return '';
  return String(session.displayHost || session.host || '');
}

// 记录一条命令(回车时调用);每次执行都记录(连续相同命令也逐条记);按主机聚合
// 同时持久化到 SQLite(cmd_history 表),重启不丢。
function recordCommand(host, line) {
  line = (line || '').trim();
  if (!line) return;
  const key = host || '未知主机';
  if (!state.cmdHistory[key]) state.cmdHistory[key] = { host: key, commands: [] };
  const rec = state.cmdHistory[key];
  rec.commands.push({ time: fmtTime(), command: line });
  if (rec.commands.length > 1000) rec.commands.shift();
  window.api.addCmdHistory(key, line); // 持久化(失败不影响使用)
  if (!els.cmdPanel.classList.contains('hidden')) renderCmdPanel();
}

// 启动时从 SQLite 加载已持久化的命令记录
async function loadCmdHistory() {
  try {
    const res = await window.api.listCmdHistory();
    if (!res || !res.ok || !Array.isArray(res.cmds)) return;
    state.cmdHistory = {}; // 先清空再加载,避免重复调用导致重复
    for (const row of res.cmds) {
      const h = row.host || '未知主机';
      if (!state.cmdHistory[h]) state.cmdHistory[h] = { host: h, commands: [] };
      state.cmdHistory[h].commands.push({
        time: (row.created_at || '').slice(0, 19), // "YYYY-MM-DD HH:MM:SS" → 完整含年份
        command: row.command,
      });
    }
    if (!els.cmdPanel.classList.contains('hidden')) renderCmdPanel();
  } catch { /* 忽略 */ }
}

// 渲染命令记录面板:归档文件视图 / 当前记录
function renderCmdPanel() {
  const list = els.cmdList;
  list.innerHTML = '';
  // 归档文件视图
  if (state.cmdArchivesView === 'files') {
    renderArchiveFiles(list);
    els.cmdCount.textContent = '归档文件';
    list.scrollTop = list.scrollHeight;
    return;
  }
  let total = 0;
  for (const key of Object.keys(state.cmdHistory)) {
    const rec = state.cmdHistory[key];
    const cmds = rec.commands || [];
    if (!cmds.length) continue;
    total += cmds.length;
    const group = document.createElement('div');
    group.className = 'cmd-group';
    const title = document.createElement('div');
    title.className = 'cmd-group-title';
    title.textContent = `🖥 ${rec.host || key}`;
    group.appendChild(title);
    for (const c of cmds) {
      const item = document.createElement('div');
      item.className = 'cmd-item';
      item.title = `点击重发到 ${rec.host}`;
      const time = document.createElement('span');
      time.className = 'cmd-time';
      time.textContent = c.time;
      const text = document.createElement('span');
      text.className = 'cmd-text';
      text.textContent = c.command;
      item.appendChild(time);
      item.appendChild(text);
      item.addEventListener('click', () => resendCommand(key, c.command));
      group.appendChild(item);
    }
    list.appendChild(group);
  }
  els.cmdCount.textContent = total ? `共 ${total} 条` : '';
  if (!total) list.innerHTML = '<div class="dim" style="padding:12px">还没有命令记录,在终端里敲命令试试</div>';
  // 自动滚到底部,让最新命令始终可见
  list.scrollTop = list.scrollHeight;
}

// 点击命令 → 重发到对应主机(找到该主机任一已连接终端)
function resendCommand(host, command) {
  let target = null;
  for (const t of state.tabs.values()) {
    // 按"命令历史标识"(堡垒机用真实目标 displayHost)匹配,不能只比网关 host
    if (t.status === 'connected' && t.session && cmdHostKey(t.session) === host) { target = t; break; }
  }
  if (!target) { alert('该主机未连接,无法重发'); return; }
  if (!confirmDangerousOnTabs([target], command, '命令记录重发')) return; // 生产 + 危险 → 先确认
  // 切到目标标签并聚焦,让命令立刻可见、生效
  if (state.activeSessionId !== target.sessionId) activateTab(target.sessionId);
  sendOneShotCommand(target, command); // 先清远端残留行,避免与半条命令拼接
  target.term.focus();
  // 重发的命令也算执行了一次 → 同样记录(开关开启时)
  if (state.settings.cmdRecord !== false) recordCommand(host, command);
  setStatus(`已重发到 ${target.session.name}: ${command.split('\n')[0]}`, 'var(--green)');
}

// 清空:内存 + SQLite 一起清
function clearCmdHistory() {
  if (!confirm('确定清空所有命令记录吗?')) return;
  state.cmdHistory = {};
  window.api.clearCmdHistoryDb(); // 同步清掉数据库里的持久化记录
  renderCmdPanel();
}

// 显示归档文件视图:列出 archives 文件夹里的归档文件,选中可下载/删除
// 当前活动主机(用于归档/查看归档)
function activeCmdHost() {
  const t = state.tabs.get(state.activeSessionId);
  return t && t.session ? cmdHostKey(t.session) : '';
}
function basename(p) { return String(p || '').split(/[\\/]/).pop(); }

// 显示归档视图:列出"当前主机"的归档批次,选中可下载/删除
async function showCmdArchiveFiles(host) {
  const h = host || activeCmdHost();
  const res = await window.api.listCmdArchives(h);
  if (!res || !res.ok) { alert(`读取归档失败: ${res && res.error}`); return; }
  state.cmdArchiveFiles = res.archives || [];
  state.selectedArchiveFile = null;
  state.cmdArchivesView = 'files';
  state.cmdArchiveHost = h;
  renderCmdPanel();
}
// 返回当前记录视图
function showCmdCurrent() {
  state.cmdArchivesView = null;
  state.selectedArchiveFile = null;
  renderCmdPanel();
}
// 渲染"当前主机"的归档批次列表(文件名用标签页名_时间戳,点击选中可下载/删除)
function renderArchiveFiles(list) {
  const back = document.createElement('div');
  back.className = 'cmd-arch-back';
  back.textContent = '← 返回当前记录';
  back.addEventListener('click', showCmdCurrent);
  list.appendChild(back);
  const title = document.createElement('div');
  title.className = 'cmd-group-title';
  title.textContent = `🖥 归档 · ${state.cmdArchiveHost || '当前主机'}`;
  list.appendChild(title);
  const files = state.cmdArchiveFiles || [];
  if (!files.length) {
    list.appendChild(Object.assign(document.createElement('div'), { className: 'dim', textContent: '该主机还没有归档文件,点「归档」创建', style: 'padding:12px' }));
    return;
  }
  for (const f of files) {
    const row = document.createElement('div');
    row.className = 'cmd-item' + (state.selectedArchiveFile && state.selectedArchiveFile.archiveId === f.archive_id ? ' sel' : '');
    row.title = '点击选中,可下载/删除';
    const name = document.createElement('span');
    name.className = 'cmd-text';
    name.textContent = basename(f.file) || f.archive_id;
    const meta = document.createElement('span');
    meta.className = 'cmd-time';
    meta.textContent = `${f.count} 条 · ${(f.created_at || '').slice(5, 16)}`;
    row.appendChild(name);
    row.appendChild(meta);
    row.addEventListener('click', () => {
      state.selectedArchiveFile = { archiveId: f.archive_id, file: f.file, name: basename(f.file) || f.archive_id };
      renderCmdPanel();
    });
    list.appendChild(row);
  }
  // 底部操作条
  const bar = document.createElement('div');
  bar.className = 'cmd-arch-actions';
  if (state.selectedArchiveFile) {
    const sel = document.createElement('span');
    sel.className = 'cmd-text';
    sel.textContent = `已选: ${state.selectedArchiveFile.name}`;
    bar.appendChild(sel);
    const dl = document.createElement('button');
    dl.className = 'btn-mini'; dl.textContent = '⬇ 下载';
    dl.addEventListener('click', () => downloadArchiveFile(state.selectedArchiveFile));
    const del = document.createElement('button');
    del.className = 'btn-mini danger'; del.textContent = '🗑 删除';
    del.addEventListener('click', () => deleteArchiveFile(state.selectedArchiveFile));
    bar.appendChild(dl);
    bar.appendChild(del);
  } else {
    bar.appendChild(Object.assign(document.createElement('span'), { className: 'dim', textContent: '点击上面的归档文件可选中,然后下载或删除' }));
  }
  list.appendChild(bar);
}

// 下载选中的归档文件(主进程弹保存对话框复制一份)
async function downloadArchiveFile(sel) {
  const res = await window.api.downloadArchive(sel.file);
  if (!res || !res.ok) { if (res && res.error !== '已取消') alert(`下载失败: ${res.error}`); return; }
  setStatus(`归档已下载 → ${res.path}`, 'var(--green)');
}

// 删除选中的归档(文件 + 数据库批次一起删)
async function deleteArchiveFile(sel) {
  if (!confirm(`确定删除归档「${sel.name}」吗?`)) return;
  const res = await window.api.deleteArchive(sel.archiveId, sel.file);
  if (!res || !res.ok) { alert(`删除失败: ${res && res.error}`); return; }
  setStatus(`已删除归档: ${sel.name}`, 'var(--orange)');
  await showCmdArchiveFiles(); // 刷新列表(保持当前主机)
}

// 「归档」按钮:归档当前主机的命令记录(存数据库+文件,不自动打开),然后进入该主机的归档视图
async function archiveAndView() {
  const host = activeCmdHost();
  const t = state.tabs.get(state.activeSessionId);
  const sessionName = t && t.session ? t.session.name : '归档';
  const recs = host && state.cmdHistory[host] ? state.cmdHistory[host].commands : [];
  if (recs.length > 0) {
    if (!confirm('归档后当前主机的命令记录会存入归档文件并从面板清空,继续?')) return;
    const res = await window.api.archiveCmdHistory(host, sessionName);
    if (!res || !res.ok) { alert(`归档失败: ${res && res.error ? res.error : '未知错误'}`); return; }
    if (res.archived) {
      delete state.cmdHistory[host]; // 只清该主机的内存记录
      setStatus(`已归档 ${res.archived} 条命令 → ${res.path}`, 'var(--green)');
    }
  }
  await showCmdArchiveFiles(host); // 进入该主机的归档视图
}

// 开关命令记录面板
function toggleCmdPanel() {
  els.cmdPanel.classList.toggle('hidden');
  if (!els.cmdPanel.classList.contains('hidden')) {
    els.batchPanel.classList.add('hidden'); // 命令记录与批量执行互斥:共用右侧面板位,开一个收另一个,防终端被挤没
    renderCmdPanel();
  }
  syncPanelButtons();
  refitAll(); // 面板打开/收起后终端区宽度变了,重新适配 xterm,避免输出越过竖直分割线
}

// =====================================================================
// 批量执行结果面板:一条命令发多台主机,结果统一看
// =====================================================================
function toggleBatchPanel() {
  els.batchPanel.classList.toggle('hidden');
  if (!els.batchPanel.classList.contains('hidden')) {
    els.cmdPanel.classList.add('hidden'); // 与命令记录互斥:共用右侧面板位,开一个收另一个,防终端被挤没
    renderBatchHosts(); // 打开时刷新主机勾选列表
    els.batchCmd.focus();
  }
  syncPanelButtons();
  refitAll();
}

// 渲染主机勾选列表(来自当前已打开的所有标签)
function renderBatchHosts() {
  const box = els.batchHosts;
  box.innerHTML = '';
  for (const t of state.tabs.values()) {
    const connected = t.status === 'connected';
    const label = document.createElement('label');
    label.className = 'batch-host';
    label.title = connected ? `${t.session.username}@${t.session.host}` : '未连接,不会执行';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = state.batchHosts.has(t.sessionId);
    cb.addEventListener('change', () => {
      if (cb.checked) state.batchHosts.add(t.sessionId);
      else state.batchHosts.delete(t.sessionId);
      updateBatchCount();
    });
    const name = document.createElement('span');
    name.textContent = `${t.session.name} (${t.session.host})`;
    if (!connected) name.classList.add('dim');
    label.appendChild(cb);
    label.appendChild(name);
    box.appendChild(label);
  }
  updateBatchCount();
}

function updateBatchCount() {
  els.batchPanelCount.textContent = `已选 ${state.batchHosts.size} 台`;
}

// 执行:把命令发到勾选的已连接主机,渲染逐台结果
async function runBatchExec() {
  const cmd = els.batchCmd.value.trim();
  if (!cmd) { alert('先输入要执行的命令'); return; }
  const selTabs = [...state.batchHosts].map((id) => state.tabs.get(id)).filter((t) => t && t.status === 'connected');
  if (!selTabs.length) { alert('请先勾选已连接的主机'); return; }
  // 生产保护:批量会把同一条命令打到多台(风险更集中),任一台属生产分组 + 危险 → 一次确认
  if (!confirmDangerousOnTabs(selTabs, cmd, '批量执行(batch:exec)')) { setStatus('已取消:生产环境危险命令未确认', 'var(--orange)'); return; }
  const hosts = selTabs.map((t) => ({
    name: t.session.name, host: t.session.host, port: t.session.port,
    username: t.session.username, password: t.session.password,
    privateKey: t.session.private_key || '', passphrase: t.session.passphrase || '',
    jump: t.session.jump && t.session.jump.host ? t.session.jump : null, // 内网主机:经跳板执行
    verifyHostKey: state.settings.verifyHostKey !== false, // 与主连接同口径:关了就不要再弹指纹框
    autoTrustHostKey: state.settings.autoTrustHostKey === true,
  }));
  els.batchRun.disabled = true;
  els.batchRun.textContent = '⏳ 执行中…';
  try {
    const res = await window.api.batchExec({ hosts, command: cmd });
    if (res && res.ok) renderBatchResults(res.results);
    else alert(res && res.error ? res.error : '执行失败');
  } catch (e) {
    alert('批量执行异常: ' + ((e && e.message) || '未知错误'));
  } finally {
    els.batchRun.disabled = false;
    els.batchRun.textContent = '▶ 执行'; // 异常也要复位按钮,否则永久卡在"执行中…"
  }
}

// =====================================================================
// 快速命令(命令收藏)
// =====================================================================
async function openQuickModal() {
  await refreshQuickList();
  els.quickModal.classList.remove('hidden');
}
function closeQuickModal() { els.quickModal.classList.add('hidden'); }

async function refreshQuickList() {
  const res = await window.api.quickList();
  renderQuickList(res && res.ok ? res.cmds : []);
}

// 渲染命令列表:每行 名称+命令 + [发送到当前][批量][删除]
function renderQuickList(cmds) {
  const box = els.quickList;
  box.innerHTML = '';
  if (!cmds.length) {
    const empty = document.createElement('div');
    empty.className = 'quick-empty dim';
    empty.textContent = '还没有收藏。填下面「名称 + 命令」保存一个。';
    box.appendChild(empty);
    return;
  }
  for (const c of cmds) {
    const row = document.createElement('div');
    row.className = 'quick-item';
    const main = document.createElement('div');
    main.className = 'quick-main';
    const title = document.createElement('div');
    title.className = 'quick-title';
    title.textContent = c.name;
    const cmd = document.createElement('div');
    cmd.className = 'quick-cmd dim';
    cmd.textContent = c.command;
    main.appendChild(title);
    main.appendChild(cmd);
    const actions = document.createElement('div');
    actions.className = 'quick-actions';
    const b1 = document.createElement('button');
    b1.className = 'btn-mini';
    b1.textContent = '▶ 当前';
    b1.title = '发送到当前激活的终端';
    b1.addEventListener('click', () => sendQuickCurrent(c.name, c.command));
    const b2 = document.createElement('button');
    b2.className = 'btn-mini';
    b2.textContent = '⚡ 批量';
    b2.title = '批量执行到所有已连接主机';
    b2.addEventListener('click', () => sendQuickBatch(c.command));
    const b3 = document.createElement('button');
    b3.className = 'btn-mini';
    b3.textContent = '编辑';
    b3.title = '修改名称/命令';
    b3.addEventListener('click', () => editQuick(c));
    const b4 = document.createElement('button');
    b4.className = 'btn-mini danger';
    b4.textContent = '删除';
    b4.addEventListener('click', async () => {
      if (confirm(`删除快速命令「${c.name}」?`)) { await window.api.quickDel(c.id); refreshQuickList(); }
    });
    actions.appendChild(b1);
    actions.appendChild(b2);
    actions.appendChild(b3);
    actions.appendChild(b4);
    row.appendChild(main);
    row.appendChild(actions);
    box.appendChild(row);
  }
}

// ---- 编辑已存快速命令:复用下方"名称+命令"表单(保存按钮变"保存修改") ----
let editingQuickId = null;
function editQuick(c) {
  editingQuickId = c.id;
  els.quickName.value = c.name;
  els.quickCommand.value = c.command;
  els.quickAddBtn.textContent = '✓ 保存修改';
  els.quickCancelBtn.classList.remove('hidden');
  els.quickName.focus();
}
function cancelEditQuick() {
  editingQuickId = null;
  els.quickName.value = '';
  els.quickCommand.value = '';
  els.quickAddBtn.textContent = '＋ 保存命令';
  els.quickCancelBtn.classList.add('hidden');
}

// 保存新命令 / 保存修改(名称+命令)
async function addQuickCommand() {
  const name = els.quickName.value.trim();
  const command = els.quickCommand.value.trim();
  if (!command) { alert('命令不能为空'); return; }
  const editing = editingQuickId;
  const res = editing
    ? await window.api.quickUpdate(editing, name || '未命名', command)
    : await window.api.quickAdd(name || '未命名', command);
  if (res && res.ok) {
    const shown = name || command.split('\n')[0].slice(0, 30) || '未命名';
    cancelEditQuick();
    refreshQuickList();
    setStatus(editing ? `已修改快速命令: ${shown}` : `已保存快速命令: ${shown}`, 'var(--green)');
  } else {
    alert(res && res.error ? res.error : '保存失败');
  }
}

// 发送到当前激活终端(状态提示只显示名称,不显示整条命令,避免状态栏被撑爆)
function sendQuickCurrent(name, command) {
  const t = state.tabs.get(state.activeSessionId);
  if (!t || t.status !== 'connected') { alert('请先连接一个会话'); return; }
  if (!confirmDangerousOnTabs([t], command, `快捷命令「${name}」`)) return; // 生产 + 危险 → 先确认
  sendOneShotCommand(t, command); // 先清远端残留行,避免与半条命令拼接
  setStatus(`已发送: ${name}`, 'var(--green)');
  closeQuickModal();
}

// 批量执行到所有已连接主机(复用批量面板)
async function sendQuickBatch(command) {
  const connected = [...state.tabs.values()].filter((t) => t.status === 'connected');
  if (!connected.length) { alert('没有已连接的主机'); return; }
  if (els.batchPanel.classList.contains('hidden')) toggleBatchPanel();
  state.batchHosts.clear();
  connected.forEach((t) => state.batchHosts.add(t.sessionId));
  renderBatchHosts();
  els.batchCmd.value = command;
  await runBatchExec();
  closeQuickModal();
}

// =====================================================================
// SSH 隧道 / 端口转发
// =====================================================================
// =====================================================================
// JumpServer 资产(堡垒机):登录 → 列资产 → 选资产连 SSH / SFTP(经 KoKo 网关)
// =====================================================================
function jmsFind(id) { return state.jmsServers.find((s) => s.id === id); }
function jmsActive() { return jmsFind(state.jmsActiveId); }

// ===== JMS-AUTH-GUARD:BEGIN（纯逻辑，verify-jms-auth-guard.js 直接切这段 eval，改动请保持 marker 与纯函数签名）=====
// 为什么要有「登录熔断」：JumpServer 同一账号密码错累计 **8 次即临时锁定 30 分钟**（服务端 msg 会带「您还可以尝试 N 次」），
// 锁定期间 Web 控制台 / API / KoKo 网关**全拒**，用户观感是「和堡垒机网络都不通了」（现场事故：清除历史掉登录 →
// 自动重登用错账号(Admin≠admin) → 每点一次资产/拉取扣一次 → 锁号）。ensureJmsLogin 是**自动路径**，必须熔断。
// 只记在内存里（不落 localStorage/文件）：重启 = 重新给一次机会（用户可能已在网页端改好密码）。
const JMS_AUTH_LOCK_MIN = 30;                 // 与 JumpServer 默认锁号窗口一致（仅文案/冷却用）
const JMS_AUTH_NET_COOLDOWN_MS = 60 * 1000;   // 网络/5xx 类失败：1 分钟内不再自动重登（恢复后自动重来）
const jmsAuthGuard = new Map();               // key → { kind, msg, until, failCount, at }
function jmsGuardKey(s) {
  return String((s && (s.id || s.id === 0 ? s.id : (s.url || s.baseUrl || '')) || '') + '|' + ((s && s.account) || ''));
}
// 失败分类：凭据错（永久熔断，重试只会扣服务端次数）/ 账号被锁（等锁定窗口）/ 网络类（短冷却）/ 需要 MFA（永不自愈）
function jmsAuthKind(msg) {
  const m = String(msg || '');
  if (/password_failed|invalid_login|用户名或密码|账号或密码|密码不正确|认证失败|authentication_failed/i.test(m)) return 'credentials';
  if (/user_locked|account_locked|账号已(被)?锁定|已被锁定|您已被锁定/i.test(m)) return 'locked';
  return 'network';
}
function jmsGuardRecord(s, msg, opts) {
  const o = opts || {};
  const now = o.now == null ? Date.now() : o.now;
  const key = jmsGuardKey(s);
  const prev = jmsAuthGuard.get(key);
  const kind = o.kind || jmsAuthKind(msg);
  const entry = {
    kind,
    msg: String(msg || ''),
    // credentials / mfa 永不自动过期（until=0），locked 等 30 分钟，network 等 60 秒
    until: kind === 'locked' ? now + JMS_AUTH_LOCK_MIN * 60000 : (kind === 'network' ? now + JMS_AUTH_NET_COOLDOWN_MS : 0),
    failCount: o.failCount != null ? o.failCount : ((prev && prev.failCount) || 0) + 1,
    at: now,
  };
  jmsAuthGuard.set(key, entry);
  return entry;
}
function jmsGuardClear(s) { jmsAuthGuard.delete(jmsGuardKey(s)); }
function jmsGuardClearById(id) {
  const p = String(id || '') + '|';
  if (!id) return 0;
  let n = 0;
  for (const k of Array.from(jmsAuthGuard.keys())) if (k.startsWith(p)) { jmsAuthGuard.delete(k); n++; }
  return n;
}
// 是否已被熔断拦截：返回命中的 guard 条目；network/locked 过期即自动解除
function jmsGuardBlocked(s, now) {
  const key = jmsGuardKey(s);
  const g = jmsAuthGuard.get(key);
  if (!g) return null;
  const t = now == null ? Date.now() : now;
  if (g.kind === 'network' || g.kind === 'locked') {
    if (t >= g.until) { jmsAuthGuard.delete(key); return null; }
  }
  return g;
}
const JMS_TOKEN_MARGIN_MS = 5 * 60 * 1000;   // 到期前 5 分钟就换票(服务端默认 24h,跨天必现;别等它真失效白失败一次)
// 登录响应的 date_expired(ISO) → 毫秒时间戳;解析不了返回 0 = "不知道过期时间"
function jmsTokenExpiry(dateExpired) {
  const t = Date.parse(String(dateExpired || ''));
  return Number.isFinite(t) ? t : 0;
}
// 现有 token 还能不能用:没有过期信息(服务端没给 / 老数据)按可用处理,与旧行为一致
function jmsTokenValid(s, now) {
  if (!s || !s.token || !s.user) return false;
  const exp = Number(s && s.tokenExpiredAt) || 0;
  if (!exp) return true;
  const t = now == null ? Date.now() : now;
  return t < exp - JMS_TOKEN_MARGIN_MS;
}
// 登录成功回填 token/用户/过期时间(所有拿 token 的地方都走这里,免得漏掉有效期)
function jmsApplyLogin(s, r) {
  if (!s || !r || !r.token) return false;
  s.token = r.token;
  s.user = r.user;
  s.tokenExpiredAt = jmsTokenExpiry(r.dateExpired);
  return true;
}
// 登录单飞:同一服务器并发重登只发一条请求(轮询 + 手动刷新 + 双击资产会同时进来,
// 每条都发一次 = 一次失败被扣成好几次,7 次就到锁定)
const jmsLoginInflight = new Map();
function jmsLoginOnce(s, fn) {
  const key = jmsGuardKey(s);
  const cur = jmsLoginInflight.get(key);
  if (cur) return cur;
  const p = Promise.resolve().then(fn).finally(() => {
    if (jmsLoginInflight.get(key) === p) jmsLoginInflight.delete(key);
  });
  jmsLoginInflight.set(key, p);
  return p;
}
// 拉资产失败是不是"token 失效"类:只有这类才值得强制重登(网络/5xx 重登只会白扣失败次数)
function jmsAuthError(msg) {
  return /401|403|NotAuthenticated|authenticat|token|认证|登录已(过期|失效)|已过期|expired/i.test(String(msg || ''));
}
// 熔断原因说人话（弹窗/状态栏统一走这里）
function jmsGuardHint(g, now) {
  if (!g) return '';
  const t = now == null ? Date.now() : now;
  if (g.kind === 'credentials') {
    const left = (/还可以尝试\s*(\d+)\s*次/.exec(String(g.msg || '')) || [])[1];
    return `账号或密码不正确${left ? `（该账号还可错 ${left} 次，打满 8 次会被锁 30 分钟）` : ''}，已停止自动重登（改对密码后自动恢复）`;
  }
  if (g.kind === 'mfa') return '该账号开启了双因素认证，自动重登不可用（请右键「🔑 登录」输入验证码）';
  if (g.kind === 'locked') {
    const m = Math.max(1, Math.ceil((g.until - t) / 60000));
    return `账号已被 JumpServer 临时锁定，约 ${m} 分钟后自动恢复（也可管理员解锁/重置密码）`;
  }
  const sec = Math.max(1, Math.ceil((g.until - t) / 1000));
  return `最近一次登录失败（网络/服务端异常），${sec} 秒后自动重试`;
}
// ===== JMS-AUTH-GUARD:END =====

// 确保已登录：token 过期（JumpServer token 默认 24h）或未登录时，用已保存的账号+密码**静默重登**。
// 历史行为：双击资产/批量连接遇到 token 失效会直接弹「请先登录该 JumpServer」，用户得自己去右键登录；
// 而跳板机 token 是过期的必然事件（第二天再来必现）。现在改为自动重登，失败才提示原因。
// 约定：
//   · s.loggedOut（用户主动退出登录）不自动重登，尊重用户意图；
//   · 密码是 enc:v1: 密文时先 decryptSecret，解不开就放弃（不能把密文当密码发去认证）；
//   · 重登成功顺手刷新资产列表（失败不阻断连接）。
async function ensureJmsLogin(s, baseUrl, opts) {
  const force = !!(opts && opts.force); // force=忽略现有 token 强制重登（token 失效但字段还在时用）
  if (!s) return false;
  // 有效 token（且离过期还有 5 分钟以上）直接放行；临近/已过期就静默换票。
  // 旧版只看 s.token 有没有、不看 24h 有效期 ⇒ 跨天第一次请求必失败一次才重登（白扣服务端失败次数）
  if (!force && jmsTokenValid(s)) return true;
  if (s.loggedOut) return false;
  const url = String(baseUrl || s.baseUrl || s.url || '').trim();
  if (!url || !s.account) return false;
  const stale = !!(s.token && s.user); // 走到这儿 = token 过期(或调用方要求强刷)
  // 单飞：并发进来的调用共用同一条登录请求（否则一次重登被扣成好几次失败次数）
  return jmsLoginOnce(s, () => jmsAutoLogin(s, url, stale));
}

async function jmsAutoLogin(s, url, stale) {
  // 熔断（连 force 也拦：密码错时重试只会扣 JumpServer 的失败次数 → 锁号 30 分钟）
  const guard = jmsGuardBlocked(s);
  if (guard) {
    s.jmsLoginError = guard.msg || s.jmsLoginError;
    setStatus(`未自动重登「${s.name || url}」：${jmsGuardHint(guard)}`, 'var(--red)');
    dlog('JMS', `自动重登已熔断(${guard.kind}, 失败${guard.failCount || 1}次): ${s.account || ''}@${url}`);
    return false;
  }
  let pw = '';
  try { pw = await decryptSecret(s.password || ''); } catch { pw = ''; }
  if (!pw) {
    s.jmsLoginError = '没有可用的保存密码（可能未填，或密文在本机解不开）';
    return false;
  }
  setStatus(`正在自动登录「${s.name || url}」…`, 'var(--accent)');
  try {
    const r = await window.api.jmsLogin({ baseUrl: url, username: s.account, password: pw });
    if (!r || !r.ok || !r.token) {
      // MFA 账号走不了自动路径（要人工输验证码）；密码错则永久熔断；锁定等窗口；网络类短冷却
      const raw = (r && r.error) || '账号或密码不正确';
      const g = jmsGuardRecord(s, raw, { kind: (r && r.mfaRequired) ? 'mfa' : undefined });
      s.jmsLoginError = raw;
      setStatus(`自动登录「${s.name || url}」失败：${jmsGuardHint(g)}`, 'var(--red)');
      dlog('JMS', `自动重登失败(${g.kind}, 第${g.failCount}次): ${s.account || ''}@${url} | ${raw}`);
      return false;
    }
    jmsApplyLogin(s, r);
    s.jmsLoginError = null;
    jmsGuardClear(s); // 登录成功 → 解除熔断
    try {
      const ar = await window.api.jmsAssets({ baseUrl: url, token: s.token });
      if (ar && ar.ok) s.assets = ar.assets || [];
    } catch { /* 资产拉取失败不阻断本次连接 */ }
    try { renderSessionList(els.inputSessionSearch.value); } catch { /* 非列表渲染期忽略 */ }
    setStatus(`已自动登录「${s.name || url}」`, 'var(--green)');
    dlog('JMS', `${stale ? 'token 过期 → 换票成功' : '自动重登成功'}: ${s.account || ''}@${url}`
      + (s.tokenExpiredAt ? `(新 token 到期 ${new Date(s.tokenExpiredAt).toLocaleString()})` : ''));
    return true;
  } catch (e) {
    const g = jmsGuardRecord(s, e.message, { kind: 'network' });
    s.jmsLoginError = e.message;
    setStatus(`自动登录「${s.name || url}」失败：${jmsGuardHint(g)}`, 'var(--red)');
    return false;
  }
}

// 未登录时的统一提示（自动重登已失败/熔断/没有可用的保存密码）
function jmsNeedLoginMsg(s) {
  const name = (s && (s.name || s.baseUrl || s.url)) || '该 JumpServer';
  const g = s ? jmsGuardBlocked(s) : null;
  if (g) {
    if (g.kind === 'credentials' || g.kind === 'mfa') {
      return `「${name}」未登录：${jmsGuardHint(g)}；请右键「✏️ 编辑连接」改好账号密码，或用「🔑 登录(拉取资产)」手动登录`;
    }
    return `「${name}」未登录：${jmsGuardHint(g)}`;
  }
  const why = s && s.jmsLoginError ? `：${s.jmsLoginError}` : '';
  return `「${name}」未登录${why}；请在会话列表右键 →「🔑 登录(拉取资产)」，或「✏️ 编辑服务器」补全账号密码`;
}

// 持久化服务器配置(名称/地址/账号/密码;token 不持久化,重启后静默重登)
// 落盘前用主进程 safeStorage 加密密码(异步;调用处不 await,持久化是最终一致的)
async function jmsPersistConfig() {
  const servers = await Promise.all(state.jmsServers.map(async (s) => {
    // 解密失败时保留原密文(存在 __encPassword),避免用空密码把还能恢复的密文覆盖掉
    let enc = s.password || s.__encPassword || '';
    try { if (enc && !enc.startsWith('enc:v1:')) enc = (await window.api.cryptoEncrypt(enc)).value || enc; } catch { /* 加密失败保留原值 */ }
    return { id: s.id, name: s.name, baseUrl: s.baseUrl, sshHost: s.sshHost, sshPort: s.sshPort, account: s.account, password: enc, loggedOut: !!s.loggedOut };
  }));
  state.settings.jmsServers = servers;
  saveSettings();
  // 双写:主进程落一份 jms-servers.json(localStorage 偶发丢失,文件保证重启不丢)
  try { await window.api.jmsPersist(servers); } catch { /* 落盘失败不阻断 */ }
}

function openJmsModal() {
  jmsRenderServerSelect();
  els.jmsOtpWrap.style.display = 'none';
  els.jmsOtp.value = '';
  els.jmsModal.classList.remove('hidden');
}
function closeJmsModal() { els.jmsModal.classList.add('hidden'); }

// 在堡垒机面板 webview 中打开 JumpServer Web 控制台
// 打开 JumpServer 控制台首页(v3/v4 在 /ui/,登录后显示工作台/首页),不再直达 Luna Web 终端页:
// 站点根 / 会(登录后)被 JumpServer 重定向到 /luna/?token=xxx —— 那正是用户不需要的 Web 终端内容。
// 登录页则自动填凭据提交(MFA 等手输验证码)。
async function openJmsWeb() {
  const s = state.jmsServers.find((x) => x.token && x.user) || jmsActive();
  if (!s || !s.baseUrl) { showJmsMsg('请先配置并连接 JumpServer(🛡 → JumpServer(API 对接))'); openJmsModal(); return; }
  openBastionPanel();
  const base = s.baseUrl.replace(/\/+$/, '');
  const home = `${base}/ui/`;
  els.bastionUrl.value = home;
  loadBastion(home);
  setStatus('打开 JumpServer Web 控制台', 'var(--green)');
  // 等页面起来:停在登录页则自动填账号密码并提交(登录后即到控制台首页)
  setTimeout(async () => {
    try { await jmsWebEnsureLogin(s, base); } catch { /* 自动登录失败不打断,用户可手动操作 */ }
  }, 800);
}

function showJmsMsg(text) {
  els.jmsMsg.textContent = text;
  els.jmsMsg.classList.toggle('hidden', !text);
}

// 填充服务器下拉,并回显当前服务器配置
function jmsRenderServerSelect() {
  const sel = els.jmsServerSelect;
  sel.innerHTML = '';
  for (const s of state.jmsServers) {
    const opt = document.createElement('option');
    opt.value = s.id;
    opt.textContent = `${s.name}${s.token ? ' ✓' : ''}`;
    sel.appendChild(opt);
  }
  if (state.jmsServers.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '(暂无服务器,点 ＋ 新增)';
    sel.appendChild(opt);
  }
  if (!state.jmsActiveId && state.jmsServers.length) state.jmsActiveId = state.jmsServers[0].id;
  sel.value = state.jmsActiveId || '';
  jmsFillForm(jmsActive());
}

function jmsFillForm(s) {
  els.jmsName.value = s ? s.name : '';
  els.jmsUrl.value = s ? s.baseUrl : '';
  els.jmsSshHost.value = s ? s.sshHost : '';
  els.jmsSshPort.value = s ? s.sshPort : 2222;
  els.jmsUser.value = s ? s.account : '';
  els.jmsPass.value = s ? s.password : '';
  els.jmsOtpWrap.style.display = 'none';
  els.jmsOtp.value = '';
  const loggedIn = !!(s && s.token);
  els.jmsLoginBtn.classList.toggle('hidden', loggedIn);
  els.jmsLogoutBtn.classList.toggle('hidden', !loggedIn);
  els.jmsRefreshBtn.classList.toggle('hidden', !loggedIn);
}

function jmsSelectServer(id) {
  state.jmsActiveId = id || null;
  jmsFillForm(jmsActive());
}

// 编辑某个已创建的 JumpServer 服务器:选中并打开配置弹窗
function jmsEditServer(id) {
  state.jmsActiveId = id || null;
  openJmsModal();
}

// 新增服务器
function jmsAddServer() {
  const s = { id: `jms-server-${++state.jmsSeq}`, name: '新服务器', baseUrl: '', sshHost: '', sshPort: 2222, account: '', password: '', token: null, user: null, assets: [] };
  state.jmsServers.push(s);
  state.jmsActiveId = s.id;
  jmsPersistConfig();
  jmsRenderServerSelect();
  try { bastionRenderServerSelect(); } catch { /* ignore */ } // 浏览器下拉同步新 JMS 服务器
  els.jmsName.focus();
}

// 删除当前服务器
function jmsDeleteServer() {
  const s = jmsActive();
  if (!s) return;
  if (!confirm(`删除服务器「${s.name}」的配置吗?`)) return;
  jmsGuardClearById(s.id); // 删配置同时清熔断记录
  state.jmsServers = state.jmsServers.filter((x) => x.id !== s.id);
  state.jmsActiveId = state.jmsServers.length ? state.jmsServers[0].id : null;
  jmsPersistConfig();
  jmsRenderServerSelect();
  try { bastionRenderServerSelect(); } catch { /* ignore */ } // 浏览器下拉同步删除后的 JMS 服务器
  renderSessionList(els.inputSessionSearch.value);
}

// 保存当前服务器配置(不登录;之后可随时点"连接 JumpServer")
function jmsDoSave() {
  const s = jmsActive();
  const name = els.jmsName.value.trim() || 'JumpServer';
  let baseUrl = els.jmsUrl.value.trim();
  const sshHost = els.jmsSshHost.value.trim();
  const sshPort = parseInt(els.jmsSshPort.value || '2222', 10);
  const account = els.jmsUser.value.trim();
  const password = els.jmsPass.value;
  if (!baseUrl) { showJmsMsg('请填 Web 地址'); return; }
  if (!/^https?:\/\//i.test(baseUrl)) baseUrl = 'http://' + baseUrl;
  const server = s || { id: `jms-server-${++state.jmsSeq}`, assets: [], token: null, user: null };
  Object.assign(server, { name, baseUrl, sshHost, sshPort, account, password });
  if (password) delete server.__encPassword; // 用户重新填了密码 → 不再保留旧密文
  if (!state.jmsServers.includes(server)) state.jmsServers.push(server);
  state.jmsActiveId = server.id;
  jmsGuardClearById(server.id); // 用户刚改过账号/密码 → 解除登录熔断，下次自动重登重新给机会
  jmsPersistConfig();
  jmsRenderServerSelect();
  // 左侧保存后:右侧堡垒机下拉 + 左侧会话列表都要同步(新建时 baseUrl 还是空,会被右侧下拉过滤;
  // 旧版只刷新左侧 JMS 弹窗下拉,导致右侧一直拿不到左侧刚创建的连接)
  try { bastionRenderServerSelect(); } catch { /* ignore */ }
  renderSessionList(els.inputSessionSearch.value);
  showJmsMsg(`✅ 已保存「${name}」(尚未连接,点"连接 JumpServer"登录)`);
}

async function jmsDoLogin() {
  const s = jmsActive();
  const name = els.jmsName.value.trim() || (s && s.name) || 'JumpServer';
  let baseUrl = els.jmsUrl.value.trim();
  let sshHost = els.jmsSshHost.value.trim();
  let sshPort = parseInt(els.jmsSshPort.value || '2222', 10);
  const account = els.jmsUser.value.trim();
  const password = els.jmsPass.value;
  if (!baseUrl || !account || !password) { showJmsMsg('请填 Web 地址、账号、密码'); return; }
  // 智能推导:Web 地址 → API 地址(同源);SSH 网关留空 = Web 地址主机;端口留空 = 2222
  if (!/^https?:\/\//i.test(baseUrl)) baseUrl = 'http://' + baseUrl;
  let webUrl;
  try { webUrl = new URL(baseUrl); } catch { showJmsMsg('Web 地址无效'); return; }
  if (!sshHost) sshHost = webUrl.hostname;
  if (!sshPort) sshPort = 2222;
  const server = s || { id: `jms-server-${++state.jmsSeq}`, assets: [] };
  Object.assign(server, { name, baseUrl, sshHost, sshPort, account, password });
  if (password) delete server.__encPassword; // 用户重新填了密码 → 不再保留旧密文
  if (!state.jmsServers.includes(server)) state.jmsServers.push(server);
  state.jmsActiveId = server.id;
  showJmsMsg('');
  els.jmsLoginBtn.disabled = true;
  els.jmsLoginBtn.textContent = '登录中…';
  try {
    const r = await window.api.jmsLogin({ baseUrl, username: account, password });
    if (!r.ok) {
      // 手动登录也记一笔：用户看到的是能照明白色错误，但后续自动路径不能接着扣服务端失败次数
      const g = jmsGuardRecord(server, r.error);
      showJmsMsg(`登录失败: ${r.error}${g.kind === 'credentials' ? '(已停止自动重试)' : ''}`);
      els.jmsLoginBtn.disabled = false;
      els.jmsLoginBtn.textContent = '连接 JumpServer';
      return;
    }
    if (r.mfaRequired) {
      server.mfaCookie = r.cookie; server.mfaUrl = r.challengeUrl; server.mfaType = (r.choices && r.choices[0]) || 'otp';
      jmsPersistConfig();
      jmsRenderServerSelect(); // 先刷新下拉(会重置表单),再显示 OTP
      try { bastionRenderServerSelect(); } catch { /* ignore */ }
      els.jmsOtpWrap.style.display = '';
      els.jmsOtp.value = '';
      els.jmsOtp.focus();
      els.jmsLoginBtn.disabled = false;
      els.jmsLoginBtn.textContent = '验证并登录';
      showJmsMsg('该账号开启了双因素认证,请输入验证码');
      return;
    }
    jmsApplyLogin(server, r);
    server.loggedOut = false; // 手动登录成功 → 恢复自动登录
    jmsGuardClear(server); // 同时解除熔断
    els.jmsOtpWrap.style.display = 'none';
    els.jmsLoginBtn.disabled = false;
    els.jmsLoginBtn.textContent = '连接 JumpServer';
    // 登录成功 → 展开「🛡 堡垒机」顶级分组,让服务器区块头(含资产数)立刻可见
    // (区块内部仍默认折叠,避免资产列表弹出;但用户不会再误以为"列表没了")
    state.collapsedTopBastion = false;
    // 该服务器区块默认折叠(左侧分组收起,展开才看资产)
    state.collapsedJms.add(server.id);
    jmsPersistConfig();
    jmsRenderServerSelect();
    try { bastionRenderServerSelect(); } catch { /* ignore */ }
    await jmsLoadAssets();
  } catch (e) {
    showJmsMsg('登录异常: ' + ((e && e.message) || '未知错误'));
    els.jmsLoginBtn.disabled = false;
    els.jmsLoginBtn.textContent = '连接 JumpServer'; // 异常也要复位,否则永久卡在"登录中…"
  }
}

// 提交双因素验证码 → 完成登录 → 拉资产
async function jmsDoMfa() {
  const s = jmsActive();
  if (!s) return;
  const code = els.jmsOtp.value.trim();
  if (!code) { showJmsMsg('请输入验证码'); return; }
  if (!s.mfaCookie) { showJmsMsg('会话已失效,请重新登录'); return; }
  showJmsMsg('');
  els.jmsLoginBtn.disabled = true;
  els.jmsLoginBtn.textContent = '验证中…';
  try {
    const r = await window.api.jmsMfa({
      baseUrl: s.baseUrl, cookie: s.mfaCookie, challengeUrl: s.mfaUrl,
      type: s.mfaType, code, username: s.account, password: s.password,
    });
    if (!r.ok) {
      showJmsMsg(`验证失败: ${r.error}`);
      els.jmsLoginBtn.disabled = false;
      els.jmsLoginBtn.textContent = '验证并登录';
      els.jmsOtp.select();
      return;
    }
    jmsApplyLogin(s, r); s.mfaCookie = null; s.mfaUrl = null;
    jmsGuardClear(s); // MFA 验证通过 → 解除熔断
    els.jmsOtpWrap.style.display = 'none';
    els.jmsOtp.value = '';
    els.jmsLoginBtn.disabled = false;
    els.jmsLoginBtn.textContent = '连接 JumpServer';
    state.collapsedTopBastion = false; // 登录成功 → 展开顶级分组,资产区块头可见
    jmsPersistConfig();
    jmsRenderServerSelect();
    try { bastionRenderServerSelect(); } catch { /* ignore */ }
    await jmsLoadAssets();
  } catch (e) {
    showJmsMsg('验证异常: ' + ((e && e.message) || '未知错误'));
    els.jmsLoginBtn.disabled = false;
    els.jmsLoginBtn.textContent = '验证并登录'; // 异常也要复位按钮
  }
}

// ---- JMS 资产缓存(SQLite,source='jms'):登录增量同步 + 重启恢复 ----
// 缓存形状与 H3C bastion_assets 一致:devId=asset.id、ip=address、dirs/dirPath=业务目录 nodes
function jmsOrigin(s) { const b = (s && (s.baseUrl || s.url)) || ''; try { return bastionOrigin(b); } catch { return b.replace(/\/+$/, ''); } }

function jmsAssetsToCacheShape(assets) {
  return (assets || []).map((a) => ({
    devId: String(a.id != null ? a.id : ''),
    name: a.name || '',
    ip: a.address || a.ip || '',
    port: (a.protocols && a.protocols[0] && a.protocols[0].port) || 22,
    proto: (a.protocols && a.protocols[0] && a.protocols[0].name) || 'ssh',
    accounts: Array.isArray(a.accounts) ? a.accounts : [],
    recentAccount: '',
    dir: (a.nodes && a.nodes[0] && a.nodes[0].name) || '',
    dirs: (a.nodes || []).map((n) => n.name).filter(Boolean),
    dirPath: (a.nodes || []).map((n) => n.name).filter(Boolean),
    favorite: !!a.favorite,
    favGroup: a.favGroup || '',
  }));
}

// 把 JMS 资产写进 SQLite 缓存 + 更新内存 jmsAssetCache(整批覆盖:已消失的主机自然从缓存清除)
async function cacheJmsAssets(s, assets) {
  try {
    const origin = jmsOrigin(s);
    if (!origin) return;
    const shape = jmsAssetsToCacheShape(assets);
    await window.api.bastionSaveAssets(origin, shape, 'jms');
    const byId = new Map();
    for (const c of shape) byId.set(c.devId, c);
    state.jmsAssetCache.set(origin, byId);
  } catch (e) { console.log('[JMS] 缓存资产失败:', e && e.message); }
}

// 增量同步:已缓存且有账号的主机 → 传给 jms:assets 跳过 N+1 详情(减少对 JMS 的请求)
function jmsCachedById(s) {
  const origin = jmsOrigin(s);
  const map = origin && state.jmsAssetCache.get(origin);
  if (!map || !map.size) return undefined;
  const out = new Map();
  for (const [id, c] of map) if (c && Array.isArray(c.accounts) && c.accounts.length) out.set(id, { accounts: c.accounts });
  return out.size ? out : undefined;
}

async function jmsLoadAssets() {
  const s = jmsActive();
  if (!s || !s.token) return;
  // 增量:有缓存账号的主机跳过详情;登录后自动刷新只拉新/变
  const r = await window.api.jmsAssets({ baseUrl: s.baseUrl, token: s.token, cachedById: jmsCachedById(s) });
  if (!r.ok) { showJmsMsg(`拉取资产失败: ${r.error}`); return; }
  s.assets = r.assets || [];
  collapseJmsGroupsState(s); // 登录后节点分组默认折叠
  cacheJmsAssets(s, s.assets); // 缓存落 SQLite(整批覆盖,删缓存中已消失的主机)
  els.jmsModal.classList.add('hidden'); // 登录成功 → 资产整合进会话列表
  jmsPersistConfig();
  jmsRenderServerSelect();
  renderSessionList(els.inputSessionSearch.value);
}

async function jmsRefreshActive() {
  const s = jmsActive();
  if (!s || !s.token) return;
  // 手动刷新=全量重拉(不传 cachedById,详情全部重取)
  const r = await window.api.jmsAssets({ baseUrl: s.baseUrl, token: s.token });
  if (!r.ok) { showJmsMsg(`刷新失败: ${r.error}`); return; }
  s.assets = r.assets || [];
  cacheJmsAssets(s, s.assets);
  renderSessionList(els.inputSessionSearch.value);
}

function jmsLogout() {
  const s = jmsActive();
  if (!s) return;
  s.token = null; s.user = null; s.assets = [];
  s.loggedOut = true; // 标记已退出:重启后不自动重登
  jmsPersistConfig();
  jmsRenderServerSelect();
  renderSessionList(els.inputSessionSearch.value);
  jmsWebLogoutServer(s); // 同步退出右侧 webview 的网页登录态
}

// 连接资产(经 KoKo 网关):用户名 = JMS用户@协议@账号@资产地址
// accountName 可选:多账号时指定;不传用第一个
async function jmsConnect(serverId, asset, accountName, openSftp, opts) {
  const s = jmsFind(serverId);
  if (!s) return;
  // 未登录 / token 过期 → 先自动重登（不再直接弹「请先登录」；只有真的登不上才提示）
  if (!(await ensureJmsLogin(s))) { alert(jmsNeedLoginMsg(s)); return; }
  const protocol = (asset.protocols && asset.protocols[0] && asset.protocols[0].name) || 'ssh';
  const account = accountName || (asset.accounts && asset.accounts[0] && asset.accounts[0].username) || 'root';
  const username = `${s.user.username}@${protocol}@${account}@${asset.address}`;
  const session = {
    id: `jms-${++state.jmsSeq}`,
    name: asset.name,
    host: s.sshHost,
    port: s.sshPort || 2222,
    username,
    password: s.password,
    encoding: 'utf8',
    tag_color: '',
    // 标记来源:供会话列表按资产「断开连接」
    jmsKey: `${s.id}|${asset.address}|${account}`,
    // 真实目标主机(资产地址):host/port 是堡垒机网关,同堡垒机所有资产都一样,
    // SFTP/标签展示用它区分是哪台主机(否则两台堡垒主机分不清 SFTP 是谁的)
    displayHost: asset.address || asset.ip || '',
    displayPort: (asset.protocols && asset.protocols[0] && asset.protocols[0].port) || 22,
  };
  connectToServer(session, opts);
  if (openSftp) setTimeout(() => openSftpEntry(), 800);
}

// 断开该 JumpServer 资产已打开的连接(标签保留,显示"已断开")
function jmsDisconnectAsset(serverId, asset, accountName) {
  const prefix = `${serverId}|${asset.address}|`;
  let n = 0;
  for (const t of state.tabs.values()) {
    if (t.session && t.session.jmsKey && t.session.jmsKey.startsWith(prefix) &&
        (!accountName || t.session.jmsKey === prefix + accountName)) {
      if (t.status === 'connected' || t.status === 'connecting') { disconnectTab(t.sessionId); n++; }
    }
  }
  setStatus(n ? `已断开「${asset.name}」的连接` : `「${asset.name}」无进行中的连接`, n ? 'var(--green)' : 'var(--orange)');
}

// =====================================================================
// JumpServer 网页版文件管理:webview 打开 JMS,自动登录,进入资产节点连接对话框选 SFTP 方式
// =====================================================================
const jmsWebSleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 在堡垒机 webview 里执行 JS;executeJavaScript 可能长期不 settle(页面导航中),加超时兜底防挂死
function jmsWebExec(expr, timeout = 8000) {
  const wv = els.bastionWebview;
  if (!wv || !wv.executeJavaScript) return Promise.resolve(null);
  return Promise.race([
    wv.executeJavaScript(expr).then((r) => (r === undefined ? null : r)).catch(() => null),
    new Promise((r) => setTimeout(() => r(null), timeout))
  ]);
}
function jmsWebUrl() {
  try { return els.bastionWebview.getURL && els.bastionWebview.getURL() ? els.bastionWebview.getURL() : ''; } catch { return ''; }
}

// 导航 webview 到 url,等待到达同一 origin(最多 ~15s);页面是否加载完由后续轮询兜底
function jmsWebGo(url) {
  return new Promise((resolve) => {
    try { els.bastionWebview.src = url; } catch { /* ignore */ }
    const origin = url.replace(/^https?:\/\//, '').split('/')[0];
    const t0 = Date.now();
    const poll = setInterval(() => {
      const cur = jmsWebUrl();
      const curHost = cur.replace(/^https?:\/\//, '').split('/')[0];
      if (curHost === origin) { clearInterval(poll); resolve(); }
      else if (Date.now() - t0 > 15000) { clearInterval(poll); resolve(); }
    }, 200);
  });
}

// 确保 webview 已登录 JMS:登录页则填账号密码并提交;MFA 账号提交后停手等用户在页面里输验证码
async function jmsWebEnsureLogin(s, base) {
  // 等 webview 初始化(executeJavaScript 就绪 = 已 attach;真实 URL 加载后 ~0.5s 内可用)
  const t0 = Date.now();
  let ready = false;
  for (let i = 0; i < 40; i++) {
    if (await jmsWebExec(`1`) === 1) { ready = true; break; }
    if (Date.now() - t0 > 20000) break;
    await jmsWebSleep(500);
  }
  if (!ready) return false;
  // 轮询到已登录(资产树出现),最长 60s;期间若停在登录页则填账号密码并提交(MFA 账号提交后停在验证码页,等用户手输)
  const t1 = Date.now();
  let submitted = false;
  for (let i = 0; i < 120; i++) {
    // 用 pathname 判断是否已到 Luna 资产页(登录页 URL 带 next=/luna/ 会误命中 href 里的 /luna)
    const path = await jmsWebExec(`location.pathname`);
    const tree = await jmsWebExec(`document.querySelectorAll('span.node_name').length`);
    if ((path || '').indexOf('/luna') === 0 || (tree || 0) > 0) return true;
    // 登录页:自动填账号密码并提交(页面未就绪时每次重试,直到提交成功或超时)
    // JMS 登录表单:密码是双字段 —— #password(可见,type=password,无 name)+ #password-hidden(name=password),
    // 表单真正提交后者;故两个都要填,并点「登录」按钮走页面 JS 登录逻辑
    if (!submitted && (s.account || s.password)) {
      const r = await jmsWebExec(`(function(){
        const u = document.getElementById('id_username') || document.querySelector('input[name="username"], input[type=text]');
        const pws = [...document.querySelectorAll('input[name="password"], input[type=password]')];
        if (!pws.length && !u) return 'no-form';
        if (u) { u.value = ${JSON.stringify(s.account || '')}; u.dispatchEvent(new Event('input', {bubbles:true})); }
        for (const p of pws) { p.value = ${JSON.stringify(s.password || '')}; p.dispatchEvent(new Event('input', {bubbles:true})); }
        const btn = [...document.querySelectorAll('button, input[type=submit]')].find((x) => /登录|login/i.test((x.textContent || x.value || '').trim()));
        if (btn) { try { btn.click(); return 'submitted'; } catch(e) { return 'fail'; } }
        const f = document.querySelector('#login-form') || document.querySelector('#form_login') || document.querySelector('form');
        if (f) { try { f.submit(); return 'submitted'; } catch(e) { return 'fail'; } }
        return 'no-form';
      })()`);
      if (r === 'submitted') submitted = true;
    }
    if (Date.now() - t1 > 60000) break;
    await jmsWebSleep(500);
  }
  return false;
}


// 已保存堡垒机连接下的资产分组头:带折叠三角,默认折叠(两个分支 JMS/H3C 共用)
// key 形如 `saved:<connId>:<分组名>`;展开态存 state.bastionSavedGroupsExpanded(仅本次运行,不落盘)
function makeBastionGroupHead(label, key, opts) {
  const o = opts || {};
  const expanded = o.forceExpand || state.bastionSavedGroupsExpanded.has(key);
  const head = document.createElement('div');
  head.className = 'bastion-asset-group-head' + (expanded ? ' expanded' : '');
  head.dataset.groupKey = key;
  head.dataset.expanded = expanded ? '1' : '0';
  const caret = document.createElement('span');
  caret.className = 'asset-group-caret';
  caret.textContent = expanded ? '▼' : '▶';
  const nm = document.createElement('span');
  nm.className = 'bastion-group-name';
  nm.textContent = label;
  head.appendChild(caret);
  head.appendChild(nm);
  head.title = `${label}\n点三角折叠/展开(默认折叠)`;
  const toggle = () => {
    if (state.bastionSavedGroupsExpanded.has(key)) state.bastionSavedGroupsExpanded.delete(key);
    else state.bastionSavedGroupsExpanded.add(key);
    renderSessionList(els.inputSessionSearch.value);
  };
  caret.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
  // 整行也可点(三角太小不易点中);资产行是另一层元素,不会误触连接
  head.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
  if (typeof o.onContextMenu === 'function') head.addEventListener('contextmenu', o.onContextMenu);
  return head;
}

// 会话列表"工具区"节点头:小三角折叠/展开 + 右键菜单(与分组头行为一致)
function makeSectionHead(label, collapsed, onToggle, menuItems) {
  const head = document.createElement('div');
  head.className = 'asset-group-head jms-head';
  const caret = document.createElement('span');
  caret.className = 'asset-group-caret';
  caret.textContent = collapsed ? '▶' : '▼';
  const name = document.createElement('span');
  name.className = 'asset-group-name';
  name.textContent = label;
  head.appendChild(caret);
  head.appendChild(name);
  caret.addEventListener('click', (e) => { e.stopPropagation(); onToggle(); });
  // 无菜单项(如纯分组头)时绑定右键 = 弹空白菜单,表现为"一闪而过的空菜单"、
  // 日志里 `MENU open: `(空)刷屏。只在有菜单项时才注册 contextmenu。
  if (menuItems && menuItems.length) {
    head.addEventListener('contextmenu', (e) => { e.preventDefault(); showCtxMenu(e.clientX, e.clientY, menuItems); });
  }
  return head;
}

// 批量打开连接:依次连接一组 JMS 资产(走 KoKo 网关,300ms 错峰避免压网关)
function batchJmsConnect(s, assets) {
  if (!s) return;
  const list = (assets || []).filter(Boolean);
  if (!list.length) return;
  // 批量连接同样走自动重登（一次登录，再开 N 个标签）
  ensureJmsLogin(s).then((ok) => {
    if (!ok) { alert(jmsNeedLoginMsg(s)); return; }
    setStatus(`批量连接「${s.name}」${list.length} 台…`, 'var(--accent)');
    list.forEach((a, i) => setTimeout(() => jmsConnect(s.id, a, undefined, undefined, { background: true }), i * 300));
  });
}

// 批量打开连接:依次连接一组 H3C 资产(走 accessclient,500ms 错峰)
function batchBastionConnect(assets) {
  const list = (assets || []).filter(Boolean);
  if (!list.length) return;
  if (!els.bastionWebview || !els.bastionWebview.src) { alert('请先在堡垒机浏览器打开 H3C 控制台并登录'); openBastionPanel(); return; }
  // 只批量连 SSH/SFTP 资产:RDP/存储 Web 资产扔进批量只会一条条弹「不支持」
  const sshList = list.filter((a) => bastionAssetSupportsSsh(a));
  const skipped = list.length - sshList.length;
  if (!sshList.length) { alert(`选中的 ${list.length} 台资产都不是 SSH 类型(RDP/Web 图形客户端),无法批量连接`); return; }
  setStatus(`批量连接 H3C 资产 ${sshList.length} 台…${skipped ? `(跳过 ${skipped} 台非 SSH)` : ''}`, 'var(--accent)');
  sshList.forEach((a, i) => setTimeout(() => bastionConnect(a, null, 'ssh', false, { background: true }), i * 500));
}

// 批量打开连接:依次连接一组「已保存堡垒机连接」的资产（未登录/token 过期先自动登）
async function batchSavedAssetConnect(s, assets) {
  const list = (assets || []).filter(Boolean);
  if (!list.length) return;
  if (!(await ensureJmsLogin(s, s.url))) { alert(jmsNeedLoginMsg(s)); return; }
  setStatus(`批量连接「${s.name}」${list.length} 台…`, 'var(--accent)');
  list.forEach((a, i) => setTimeout(() => bastionConnectAsset(s, a, undefined, { background: true }), i * 300));
}

function renderJmsInSessionList(container, f) {
  // 显示全部已配置的 JMS 服务器:未登录的也显示(标记「未登录」,右键可登录/编辑/删除)
  const servers = state.jmsServers.filter((s) => s && s.baseUrl);
  if (!servers.length) return;
  const kw = (f || '').toLowerCase();
  for (const s of servers) {
    const loggedIn = !!(s.token && s.user);
    const allAssets = s.assets || [];
    // 搜索:按 名称/IP/账号 过滤 JMS 资产;空搜索 = 全显示;空格分隔多关键词
    const list = allAssets.filter((a) => bastionAssetMatch(a, kw));
    const nameHit = !kw || (s.name || '').toLowerCase().includes(kw);
    if (kw && !nameHit && (!loggedIn || !list.length)) continue;
    const collapsed = state.collapsedJms.has(s.id);
    const label = loggedIn ? `🛡 ${s.name}(${list.length}${kw ? '/' + allAssets.length : ''})` : `🛡 ${s.name} ·未登录`;
    const menu = loggedIn
      ? [
          { label: '🔗 批量连接全部', action: () => batchJmsConnect(s, list) },
          { label: '✏️ 编辑服务器', action: () => jmsEditServer(s.id) },
          { label: '🔄 刷新资产', action: () => jmsRefreshServer(s.id) },
          { label: '🗑 删除服务器', danger: true, action: () => jmsDeleteServerCompletely(s.id) },
          { label: '🚪 退出登录', danger: true, action: () => jmsLogoutServer(s.id) },
        ]
      : [
          { label: '🔗 登录(拉取资产)', action: () => jmsRefreshServer(s.id) },
          { label: '✏️ 编辑服务器', action: () => jmsEditServer(s.id) },
          { label: '🗑 删除服务器', danger: true, action: () => jmsDeleteServerCompletely(s.id) },
        ];
    container.appendChild(makeSectionHead(label, collapsed,
      () => { collapsed ? state.collapsedJms.delete(s.id) : state.collapsedJms.add(s.id); renderSessionList(els.inputSessionSearch.value); },
      menu));
    if (collapsed || !loggedIn || !list.length) continue;
    if (kw) {
      // 搜索:平铺匹配项
      for (const a of list) container.appendChild(makeJmsAssetRow(s, a));
      continue;
    }
    // 空搜索:按 JumpServer 节点分组——资产可能挂在多个节点下(如生产三+堡垒机),
    // 在它所属的每个分组里都显示;无节点的归「未分组」(只出现一次)。
    const groups = new Map();
    const ungroupedSeen = new Set();
    for (const a of list) {
      const dirs = (a.nodes && a.nodes.length) ? a.nodes.map((n) => n.name).filter(Boolean) : [];
      if (!dirs.length) {
        if (!ungroupedSeen.has(a.id)) {
          if (!groups.has('')) groups.set('', []);
          groups.get('').push(a);
          ungroupedSeen.add(a.id);
        }
        continue;
      }
      for (const dir of dirs) {
        if (!groups.has(dir)) groups.set(dir, []);
        groups.get(dir).push(a);
      }
    }
    const keys = [...groups.keys()].sort((x, y) => {
      if (!x) return 1; if (!y) return -1;
      return x.localeCompare(y, 'zh');
    });
    // 所有资产都没有节点(未分组):直接平铺,省掉「🗂 未分组(N)」这一层
    if (keys.length === 1 && !keys[0]) {
      for (const a of (groups.get('') || [])) container.appendChild(makeJmsAssetRow(s, a));
      continue;
    }
    for (const dir of keys) {
      const arr = groups.get(dir);
      const key = 'jms:' + s.id + ':' + (dir || '__ungrouped__');
      const c2 = state.bastionDirCollapsed.has(key);
      container.appendChild(makeSectionHead(`${dir ? '📁 ' + dir : '🗂 未分组'}(${arr.length})`, c2,
        () => { c2 ? state.bastionDirCollapsed.delete(key) : state.bastionDirCollapsed.add(key); renderSessionList(els.inputSessionSearch.value); },
        [{ label: '🔗 批量连接', action: () => batchJmsConnect(s, arr) }]));
      if (c2) continue;
      for (const a of arr) container.appendChild(makeJmsAssetRow(s, a));
    }
  }
}

function makeJmsAssetRow(s, a) {
  const item = document.createElement('div');
  item.className = 'asset-item jms-asset-item';
  item.title = `双击连 SSH → ${a.address}`;
  const icon = document.createElement('span');
  icon.className = 'icon';
  icon.textContent = '🖥';
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = a.name;
  const addr = document.createElement('span');
  addr.className = 'addr jms-a-addr';
  addr.textContent = a.address;
  item.appendChild(icon);
  item.appendChild(name);
  item.appendChild(addr);
  item.addEventListener('dblclick', () => jmsConnect(s.id, a));
  item.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const items = [{ label: `🔗 连接 SSH(${s.name})`, action: () => jmsConnect(s.id, a) }];
    const accts = (a.accounts || []).map((x) => x.username).filter(Boolean);
    if (accts.length > 1) {
      items.push({ label: '账号', separatorLabel: true });
      for (const un of accts) items.push({ label: `🔑 ${un}`, action: () => jmsConnect(s.id, a, un) });
      items.push({ separator: true });
      for (const un of accts) items.push({ label: `🔌 断开 ${un}`, action: () => jmsDisconnectAsset(s.id, a, un) });
    }
    items.push({ separator: true });
    items.push({ label: '🔌 断开连接', action: () => jmsDisconnectAsset(s.id, a) });
    items.push({ separator: true });
    items.push({ label: `🔄 刷新「${s.name}」资产`, action: () => jmsRefreshServer(s.id) });
    items.push({ label: `🗑 删除「${s.name}」服务器`, danger: true, action: () => jmsDeleteServerCompletely(s.id) });
    items.push({ label: `🚪 退出「${s.name}」登录`, danger: true, action: () => jmsLogoutServer(s.id) });
    showCtxMenu(e.clientX, e.clientY, items);
  });
  return item;
}

async function jmsRefreshServer(serverId) {
  const s = jmsFind(serverId);
  if (!s) return;
  const wasLoggedIn = !!(s.token && s.user); // 未登录时点刷新=走登录流程 → 登录后分组折叠
  setStatus(`刷新「${s.name}」资产…`, 'var(--accent)');
  let r = s.token ? await window.api.jmsAssets({ baseUrl: s.baseUrl, token: s.token }) : { ok: false };
  // token 失效/未登录 → 统一走 ensureJmsLogin 强制重登（顺带解密 enc:v1: 密码）后再拉；
  // 否则刷新会静默失败、或把密文当密码发去认证（用户以为“刷新没生效”）
  // 只有 token 失效类错误才强制重登；网络/5xx 重登只会白扣失败次数(7 次就锁 30 分钟)
  const authFail = !r.ok && jmsAuthError(r.error) && (await ensureJmsLogin(s, s.baseUrl, { force: true }));
  if (authFail) {
    r = await window.api.jmsAssets({ baseUrl: s.baseUrl, token: s.token });
  }
  if (r.ok) {
    s.assets = r.assets || [];
    if (!wasLoggedIn) { // 本次是登录(而非普通刷新):服务器区块 + 节点分组都回到默认折叠
      state.collapsedJms.add(s.id);
      collapseJmsGroupsState(s);
    }
    renderSessionList(els.inputSessionSearch.value);
    setStatus(`已刷新「${s.name}」资产(${s.assets.length} 台)`, 'var(--green)');
  } else {
    setStatus(`刷新「${s.name}」失败:${r.error || '未登录'}(请退出重登)`, 'var(--red)');
  }
}

function jmsLogoutServer(serverId) {
  const s = jmsFind(serverId);
  if (!s) return;
  // 退出登录:断开该服务器所有已连接会话 + 清登录态 + 标记"已退出"
  // (标记持久化:否则 app 重启后 jmsRestore 会用保存的密码静默重登,
  //  表现就是"退出登录后还是存在"。配置保留,想再用需手动重新登录)
  for (const t of state.tabs.values()) {
    if (t.session && t.session.jmsKey && String(t.session.jmsKey).startsWith(serverId + '|') &&
        (t.status === 'connected' || t.status === 'connecting')) {
      closeTab(t.sessionId);
    }
  }
  s.token = null; s.user = null; s.assets = [];
  s.loggedOut = true; // 已退出:jmsRestore 跳过,不再自动重登
  jmsPersistConfig();
  renderSessionList(els.inputSessionSearch.value);
  // 同步退出右侧 webview 里该堡垒机的网页登录态(否则左侧退出了,右侧浏览器标签还登录着)
  jmsWebLogoutServer(s);
}

// 彻底删除一个 JumpServer 服务器(用户要求:清除保存的信息 + 浏览器信息):
//   1. 断开该服务器所有已连接会话
//   2. 从配置里移除(内存 + localStorage + jms-servers.json 文件)
//   3. 清除该堡垒机站点的浏览器登录态(cookie)+ 持久化资产
function jmsDeleteServerCompletely(serverId) {
  const s = jmsFind(serverId);
  if (!s) return;
  if (!confirm(`彻底删除服务器「${s.name}」吗?\n将清除:保存的配置、该服务器的全部连接、浏览器登录态与资产记录。此操作不可恢复。`)) return;
  // 1. 断开所有已连接会话
  for (const t of state.tabs.values()) {
    if (t.session && t.session.jmsKey && String(t.session.jmsKey).startsWith(serverId + '|') &&
        (t.status === 'connected' || t.status === 'connecting')) {
      closeTab(t.sessionId);
    }
  }
  // 2. 从配置移除
  const base = s.baseUrl || '';
  state.jmsServers = state.jmsServers.filter((x) => x.id !== serverId);
  if (state.jmsActiveId === serverId) state.jmsActiveId = state.jmsServers.length ? state.jmsServers[0].id : null;
  jmsPersistConfig(); // localStorage + jms-servers.json 同步删除
  jmsRenderServerSelect();
  try { bastionRenderServerSelect(); } catch { /* ignore */ }
  renderSessionList(els.inputSessionSearch.value);
  // 3. 清除浏览器登录态 + 持久化资产(该站点 origin)
  const origin = (() => { try { return base ? new URL(base).origin : ''; } catch { return ''; } })();
  if (origin) {
    // webview 若正显示该站点 → 清空导航到空白页
    try {
      const cur = jmsWebUrl();
      const curOrigin = (() => { try { return new URL(cur).origin; } catch { return ''; } })();
      if (curOrigin === origin) els.bastionWebview.src = 'about:blank';
    } catch { /* ignore */ }
    // 清 cookie + 清持久化资产
    window.api.jmsWebLogout(origin).catch(() => {});
    if (window.api.bastionDeleteAssets) window.api.bastionDeleteAssets(origin).catch(() => {});
  }
  setStatus(`已彻底删除「${s.name}」及其浏览器信息`, 'var(--green)');
}

// 让右侧 webview 退出指定 JumpServer 的网页登录:
//   1. webview 若正显示该站点 → 导航到 JMS 登出端点(/core/auth/logout/)
//   2. 清除该域名的 cookie(双保险;即使退出端点没跳到,登录态也被清掉)
async function jmsWebLogoutServer(s) {
  try {
    const wv = els.bastionWebview;
    if (!wv || !wv.executeJavaScript) return;
    const base = String(s.baseUrl || '').replace(/\/+$/, '');
    if (!base) return;
    const cur = jmsWebUrl();
    const curOrigin = (() => { try { return new URL(cur).origin; } catch { return ''; } })();
    const baseOrigin = (() => { try { return new URL(base).origin; } catch { return ''; } })();
    // webview 正显示该堡垒机站点 → 先导航到登出页(带完整清理)
    if (curOrigin === baseOrigin) {
      try { wv.src = base + '/core/auth/logout/'; } catch { /* ignore */ }
    }
    // 清该域 cookie(无论 webview 是否显示它,都清掉登录态)
    if (baseOrigin) {
      try { await window.api.jmsWebLogout(baseOrigin); } catch { /* ignore */ }
    }
    dlog('JMS', `已同步退出 webview 登录: ${baseOrigin}`);
  } catch { /* ignore */ }
}

// 启动时恢复:从设置加载服务器配置,对已登录过的服务器静默重登(MFA 账号则等用户手动登录)
async function jmsRestore() {
  if (state.jmsRestoreDone) return;
  state.jmsRestoreDone = true;
  let saved = state.settings.jmsServers || [];
  // 文件备份优先:localStorage 实测偶发丢失 jmsServers,主进程落盘的 jms-servers.json 更可靠
  try {
    const fb = await window.api.jmsRestore();
    if (fb.ok && fb.servers && fb.servers.length) saved = fb.servers;
  } catch { /* 文件读取失败回退 localStorage */ }
  if (!saved.length) return;
  for (const c of saved) {
    let pw = c.password;
    let encFailed = false;
    try {
      if (pw && pw.startsWith('enc:v1:')) {
        const dr = await window.api.cryptoDecrypt(pw);
        encFailed = !!(dr && dr.ok === false);
        pw = (dr && dr.value) || '';
      }
    } catch { encFailed = true; }
    // 解密失败(本机 safeStorage 密钥变化/数据来自其他机器)→ 原密文留作 __encPassword,
    // 任何后续保存都写回原密文而不是空串;用户重新输入新密码后才替换
    const s = { id: c.id || `jms-server-${++state.jmsSeq}`, name: c.name || 'JumpServer', baseUrl: c.baseUrl, sshHost: c.sshHost, sshPort: c.sshPort || 2222, account: c.account, password: pw, token: null, user: null, assets: [], loggedOut: !!c.loggedOut };
    if (encFailed && c.password) s.__encPassword = c.password;
    state.jmsServers.push(s);
    state.jmsActiveId = state.jmsActiveId || s.id;
  }
  jmsRenderServerSelect();
  // 同步刷新右侧浏览器的下拉/标签:JMS 服务器是异步从文件备份恢复的(localStorage 偶发丢失),
  // 若用户在此之前已打开浏览器面板,下拉会停留在空 → 必须在此补一次渲染。
  try { bastionRenderServerSelect(); bastionRenderTabs(); } catch { /* ignore */ }
  for (const s of state.jmsServers) {
    // 用户主动退出过登录的服务器:不自动重登(配置保留,需手动登录)
    if (s.loggedOut) continue;
    if (!s.password) continue;
    try {
      const r = await window.api.jmsLogin({ baseUrl: s.baseUrl, username: s.account, password: s.password });
      if (r.ok && r.token) {
        jmsApplyLogin(s, r);
        // 恢复登录成功 → 展开「🛡 堡垒机」顶级分组(区块头含资产数可见),区块内部仍默认折叠
        state.collapsedTopBastion = false;
        // 该服务器区块默认折叠(左侧分组收起,展开才看资产)
        state.collapsedJms.add(s.id);
        const ar = await window.api.jmsAssets({ baseUrl: s.baseUrl, token: s.token });
        if (ar.ok) s.assets = ar.assets || [];
        collapseJmsGroupsState(s); // 重登成功 → 节点分组默认折叠
      }
      // MFA 账号:静默登录返回 mfa_required,不打扰用户,等手动登录
    } catch { /* 网络/超时,忽略 */ }
  }
  renderSessionList(els.inputSessionSearch.value);
}

// =====================================================================
// 堡垒机客户端:右侧停靠面板 + 内置浏览器登录,拦截 accessclient://,解码后用 Polaris 连 SSH
// =====================================================================
// 面板默认宽度:未手动拖过(无持久化宽度)时默认占屏一半,保证堡垒机完整页面不被右侧遮挡
// 最大宽度随窗口动态算:面板在最右,不能超过窗口(否则最小化/关闭按钮被挤出屏幕外)。
// 会话面板可缩到 min-width(200),所以上限只扣它的最小宽、不扣当前宽 ——
// 否则无终端时会话面板撑满空间,上限被压到很小,面板拖不宽(回归)。
function bastionMaxWidth() {
  const hidden = els.sessionPanel.classList.contains('hidden');
  const sessionMin = hidden ? 0 : (parseInt(getComputedStyle(els.sessionPanel).minWidth, 10) || 200);
  return Math.max(300, Math.min(1200, window.innerWidth - sessionMin - 26));
}
function applyBastionDefaultWidth() {
  const saved = Number(state.settings.bastionWidth) || 0;
  const maxW = bastionMaxWidth();
  if (saved >= 300) els.bastionPanel.style.width = `${Math.min(saved, maxW)}px`;
  else els.bastionPanel.style.width = `${Math.min(Math.max(420, Math.round(window.innerWidth * 0.5)), maxW)}px`;
}
// 会话列表宽度:拖动后持久化,启动时恢复(与堡垒机宽度持久化一致)
function applySessionPanelWidth() {
  const saved = Number(state.settings.sessionPanelWidth) || 0;
  if (saved >= 160) els.sessionPanel.style.width = `${saved}px`;
}
function openBastionPanel() {
  els.bastionSlot.classList.remove('hidden');
  els.bastionMini.classList.add('hidden');
  applyBastionDefaultWidth();
  // 登录模式判定:未登录 或 资产为空 → 打开面板目的就是登录(登录成功自动收起);
  // 已登录且有资产(用户主动打开浏览控制台) → 浏览模式(不自动收起)。
  // needLogin 自动弹出时 bastionHandleLoginSignal 已置 true;手动浏览打开按此规则判定。
  bastionLoginMode = (bastionLoginState !== 'loggedIn' || !(state.bastionAssets && state.bastionAssets.length));
  // 渲染各自 try/catch 隔离:一个环节异常(如损坏的堡垒机条目)不拖垮整块面板
  try { bastionRenderTabs(); } catch (e) { console.warn('[堡垒机] 标签栏渲染异常:', e); }
  try { bastionRenderServerSelect(); } catch (e) { console.warn('[堡垒机] 下拉渲染异常:', e); }
  const saved = state.settings.bastionUrl || '';
  if (saved) els.bastionUrl.value = saved;
  // 有已保存堡垒机且无激活标签 → 自动选第一个(像主机连接一样开箱即用)
  try {
    const first = (bastionServers() || []).find((s) => s && s.id);
    if (!bastionActiveTabId && first) bastionSwitchTab(first.id);
  } catch (e) { console.warn('[堡垒机] 自动选标签异常:', e); }
  // 键盘焦点:webview 已加载 → 焦点给 webview(否则点击 guest 页面时,宿主焦点停在地址框,
  // 按键会被地址框吞掉、输入框"打不进去";见 bastion-focus-fix)。空 webview 才聚焦地址框让用户输地址。
  if (!els.bastionWebview.src && saved) loadBastion(saved);
  else if (els.bastionWebview.src) els.bastionWebview.focus();
  else els.bastionUrl.focus();
  refitAll(); // 面板打开后终端区变窄,重排 xterm(否则旧宽度 canvas 外溢盖到面板区)
  // 面板重新展开 → 立即同步一次资产:后台隐藏期间(最小化/连接资产自动收起)webview 捕获的
  // 资产积在 guest 里,poll 因「面板已收起」跳过不合并;这里主动读一次,左侧不用等下一轮 15s。
  setTimeout(() => { try { if (!bastionWebviewLoading()) pollBastionAssets(true); } catch { /* ignore */ } }, 400);
}
// 渲染堡垒机 web 标签页专属的资产列表:显示当前 web 标签页对应堡垒机(JMS)的资产,
// 双击直接连 SSH(与左侧会话树 JMS 区块一致)。无登录的 JMS 服务器时隐藏侧边栏。
// 头部显示服务器名 + 连接状态;资产行带连接状态点(●绿=该资产有已连接会话)。
// 最小化(收起面板,在会话列表显示入口;webview 会话保留,展开不用重登)
function minimizeBastion() {
  els.bastionSlot.classList.add('hidden');
  updateBastionMini();
  els.bastionMini.classList.remove('hidden');
  refitAll(); // 面板收起后终端区恢复全宽,重排 xterm
}
// 关闭:彻底收起面板,连会话列表里的小入口也不留(与「— 最小化」区分)。
// webview 会话保留,之后用工具栏 🛡 堡垒机 → H3C 重新打开无需重登。
function closeBastionPanel() {
  els.bastionSlot.classList.add('hidden');
  els.bastionMini.classList.add('hidden');
  refitAll(); // 面板收起后终端区恢复全宽,重排 xterm
}
function restoreBastion() { openBastionPanel(); }

// 堡垒机会话 id:accessclient 解码连的用 bastion-*,JumpServer API 资产连的用 jms-*
function isBastionSessionId(id) {
  const s = String(id);
  return s.startsWith('bastion-') || s.startsWith('jms-');
}

// 更新最小化入口:显示从堡垒机连了几台终端
function updateBastionMini() {
  const n = [...state.tabs.values()].filter((t) => t.session && isBastionSessionId(t.session.id)).length;
  els.bastionMini.textContent = n ? `🌐 堡垒机(${n})` : '🌐 堡垒机';
}

// ---- 堡垒机(H3C)配置:保存/管理常用 Web 地址 ----
function bastionServers() {
  const arr = state.settings.bastionServers || (state.settings.bastionServers = []);
  // 自愈:清除损坏条目(曾出现 null 项导致堡垒机浏览器整块空白)
  if (arr.some((s) => !s || !s.id)) state.settings.bastionServers = arr.filter((s) => s && s.id);
  return state.settings.bastionServers;
}
// 已保存堡垒机连接持久化到文件:localStorage 在 Windows 偶发丢失(与 jmsServers 同因,
// 此前 bastionServers 只有 localStorage → 重启后连接消失)。创建/删除后落盘,
// 启动时 bastionRestoreFromFile 文件优先恢复。
function persistBastionServers() {
  try { window.api.bastionPersist(bastionServers()); } catch { /* ignore */ }
}
// 启动时从文件恢复已保存的堡垒机连接(文件优先,防 localStorage 丢失导致连接消失)
async function bastionRestoreFromFile() {
  try {
    const r = await window.api.bastionRestore();
    if (r.ok && r.servers && r.servers.length) {
      state.settings.bastionServers = r.servers;
      saveSettings();
      try { renderSessionList(els.inputSessionSearch.value); } catch { /* ignore */ }
      try { bastionRenderTabs(); bastionRenderServerSelect(); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

// 当前激活的堡垒机标签 id(与 bastionServers 的 id 对应;null=手动地址模式)
let bastionActiveTabId = null;

// 渲染堡垒机标签栏:每个已保存堡垒机一个标签
function bastionRenderTabs() {
  const list = els.bastionTabsList;
  if (!list) return;
  list.innerHTML = '';
  for (const s of bastionServers()) {
    if (!s || !s.id) continue; // 跳过损坏/空条目,防整块渲染崩溃(曾出现 null 项导致面板全空白)
    const tab = document.createElement('div');
    tab.className = 'bastion-tab' + (s.id === bastionActiveTabId ? ' active' : '');
    tab.title = s.url || s.name;
    const name = document.createElement('span');
    name.textContent = s.name || s.url || '堡垒机';
    tab.appendChild(name);
    // 关闭按钮:移除该堡垒机连接(同时清它的登录态)
    const close = document.createElement('span');
    close.className = 'bt-close';
    close.textContent = '×';
    close.title = '关闭此堡垒机(清除其登录)';
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      bastionRemoveTab(s.id);
    });
    tab.appendChild(close);
    // 点标签:切换加载该堡垒机
    tab.addEventListener('click', () => bastionSwitchTab(s.id));
    // 右键:编辑 / 删除该堡垒机连接
    tab.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showCtxMenu(e.clientX, e.clientY, [
        { label: '✏️ 编辑连接', action: () => bastionCfgEdit(s.id) },
        { label: '🗑 删除连接', danger: true, action: () => bastionRemoveTab(s.id) },
      ]);
    });
    list.appendChild(tab);
  }
  if (!bastionServers().length) {
    const hint = document.createElement('span');
    hint.className = 'bastion-tab-hint';
    hint.textContent = '点 ⚙ 添加堡垒机站点';
    list.appendChild(hint);
  }
  // 一个站点都没有 → 整条标签栏收起(空态里已有「＋ 添加站点」,别再多占一行)
  const row = document.getElementById('bastion-tabs');
  if (row) row.classList.toggle('hidden', bastionServers().length === 0);
}

// 切换到指定堡垒机标签:填地址并加载(用保存的凭据自动登录)
function bastionSwitchTab(id) {
  const s = bastionServers().find((x) => x.id === id);
  if (!s) return;
  bastionActiveTabId = id;
  els.bastionUrl.value = s.url || '';
  if (s.url) loadBastion(s.url);
  startBastionAutoFill((s.account || s.password) ? { url: s.url, account: s.account, password: s.password } : null); // 加载后自动填充账号密码(SPA 轮询重试)
  bastionRenderTabs();
}

// 移除一个堡垒机连接:清除其登录态(cookie)+ 关闭标签;若它是当前标签,回退到第一个
async function bastionRemoveTab(id) {
  const s = bastionServers().find((x) => x.id === id);
  bastionServers().splice(bastionServers().findIndex((x) => x.id === id), 1);
  saveSettings();
  persistBastionServers(); // 文件备份同步删除
  // 清除该堡垒机站点的登录态
  if (s && s.url) {
    try {
      const origin = (() => { try { return new URL(s.url).origin; } catch { return ''; } })();
      if (origin) await window.api.jmsWebLogout(origin);
    } catch { /* ignore */ }
  }
  if (bastionActiveTabId === id) {
    bastionActiveTabId = bastionServers().length ? bastionServers()[0].id : null;
    if (bastionActiveTabId) bastionSwitchTab(bastionActiveTabId);
    else {
      els.bastionWebview.src = 'about:blank';
      els.bastionCurrent.textContent = '';
      els.bastionLoading.classList.add('hidden');
      setBastionEmptyState('idle', '堡垒机浏览器', '在上方选择/输入堡垒机 Web 地址,点「打开」开始');
    }
  }
  bastionRenderTabs();
  bastionRenderServerSelect();
  renderSessionList(els.inputSessionSearch.value); // 左侧堡垒机分组同步移除
  updateBastionMini();
}

// 渲染地址栏的服务器下拉
// 可以“选一个站点并加载”的来源(内部统一清单,双击资产/代码路径都用它):
//   ① 已保存的堡垒机配置(cfg)② 左侧建的 JumpServer 服务器(jms)③ 库里已有资产的堡垒机 URL(url)
// 下拉里**只展示 ②③**:① 已由上方标签栏覆盖,不再重复列一遍(同一批站点在三处各摆一份 → A2 冗余)。
function bastionSelectableServers() {
  const list = [];
  for (const s of bastionServers()) {
    if (!s || !s.id) continue; // 跳过损坏/空条目
    list.push({ id: 'B:' + s.id, name: s.name || s.url, url: s.url, account: s.account, password: s.password, src: 'cfg' });
  }
  for (const j of state.jmsServers) {
    if (!j || !j.baseUrl) continue; // 跳过损坏/空条目(与 bastionServers 一致,防整个下拉被拖空)
    list.push({ id: 'JMS:' + j.id, name: (j.name || 'JMS') + ' (JMS)', url: j.baseUrl, account: j.account, password: j.password, src: 'jms', jmsId: j.id });
  }
  // 数据库里已有资产的堡垒机 URL(即便没建"保存的连接",也能从下拉加载该站点):
  // 与上面已出现的 url 去重(尾部 / 归一),避免重复项。
  const known = new Set(list.map((x) => (x.url || '').replace(/\/+$/, '')));
  for (const u of state.bastionUrls) {
    const norm = String(u || '').trim().replace(/\/+$/, '');
    if (!norm || known.has(norm)) continue;
    known.add(norm);
    list.push({ id: 'URL:' + norm, name: norm, url: norm, src: 'url' });
  }
  return list;
}

function bastionRenderServerSelect() {
  const sel = els.bastionServerSelect;
  sel.innerHTML = '';
  // 已保存的堡垒机配置由上方标签栏(tabs)直接覆盖 → 下拉只放标签栏覆盖不到的站点:
  //   ① 左侧建的 JumpServer 服务器 ② 库里已有资产、但没建“保存连接”的堡垒机 URL。
  // 占位选项放最前(默认选中):避免“打开”误用第一个站点而忽略用户手输的地址。
  const all = bastionSelectableServers();
  const jms = all.filter((s) => s.src === 'jms');
  const urls = all.filter((s) => s.src === 'url');
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = '其他站点…';
  sel.appendChild(placeholder);
  const addGroup = (label, items) => {
    if (!items.length) return;
    const og = document.createElement('optgroup');
    og.label = label;
    for (const s of items) {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = s.name;
      og.appendChild(opt);
    }
    sel.appendChild(og);
  };
  addGroup('JumpServer（左侧服务器）', jms);
  addGroup('已有资产的堡垒机', urls);
  // 两个分组都空 → 整个下拉收起(标签栏 + 地址栏已够用,不再摆一个只有占位项的空下拉)
  sel.classList.toggle('hidden', !(jms.length + urls.length));
  sel.value = '';
}

// 选择保存的服务器 → 填地址并加载(页面加载完自动填充账号密码)
let bastionPendingFill = null;
function bastionSelectServer(id) {
  const s = bastionSelectableServers().find((x) => x.id === id);
  if (!s) return;
  els.bastionUrl.value = s.url;
  loadBastion(s.url);
  // JMS 服务器用其保存的账号密码自动登录;堡垒机配置同前
  startBastionAutoFill((s.account || s.password) ? { url: s.url, account: s.account, password: s.password } : null);
  closeBastionCfg();
  // 选的是已保存的堡垒机配置 → 同步标签栏高亮(双击资产/下拉进入时标签与内容保持一致)
  if (s.src === 'cfg') {
    const cfgId = String(id).slice(2); // 'B:' + id
    if (bastionActiveTabId !== cfgId) { bastionActiveTabId = cfgId; bastionRenderTabs(); }
  }
  // 下拉复位到占位项:下次还能重复选同一个站点(否则 value 未变不触发 change)
  try { els.bastionServerSelect.value = ''; } catch { /* ignore */ }
}

// 工具栏「加载」:加载当前选中的已保存堡垒机并自动填充账号密码;无选中则加载地址栏输入的地址
function bastionLoadSelected() {
  const id = els.bastionServerSelect.value;
  if (id) { bastionSelectServer(id); return; }
  const url = els.bastionUrl.value.trim();
  if (url) loadBastion(url);
  else alert('请先选一个已保存的堡垒机,或输入 Web 地址');
}

// 在堡垒机登录页自动填充账号密码(尽力而为:H3C 等浏览器登录)。
// 返回是否真的填进了密码框 —— SPA 登录页(JumpServer)表单渲染得晚,调用方据此决定是否重试。
async function bastionAutoFill(s) {
  if (!els.bastionWebview || !els.bastionWebview.executeJavaScript) return false;
  // 存的密码是 safeStorage 密文,填充前先解密(老明文无前缀直接通过)
  const password = await decryptSecret(s.password || '');
  // 用 jmsWebExec 带超时兜底:executeJavaScript 在页面导航中可能长期不 settle,裸调用会挂死
  const filled = await jmsWebExec(`(function(){
      try {
        const pwList = document.querySelectorAll('input[type=password]');
        if (!pwList.length) return false;
        const pw = pwList[0];
        let user = null;
        const cands = document.querySelectorAll('input[type=text], input:not([type])');
        for (const u of cands) {
          const n = (u.name + ' ' + u.id).toLowerCase();
          if (n.includes('user') || n.includes('account') || n.includes('login')) { user = u; break; }
        }
        if (!user && cands.length) user = cands[0]; // 退而求其次:第一个文本框
        if (user) { user.value = ${JSON.stringify(s.account || '')}; user.dispatchEvent(new Event('input', {bubbles:true})); }
        pw.value = ${JSON.stringify(password || '')};
        pw.dispatchEvent(new Event('input', {bubbles:true}));
        // 二次认证:填完账号密码自动点登录按钮(常见 H3C 登录页;找不到按钮则用户手点,不误点)。
        // 有验证码的登录页不自动点:缺验证码提交必失败,服务端重渲染会清空已填输入,等用户输完验证码手动登录。
        if (!document.querySelector('input[name*=captcha], input[id*=captcha], input[name*=verify]')) {
          try {
            const btns = Array.from(document.querySelectorAll('button, input[type=button], input[type=submit]'));
            const lb = btns.find(function(b){
              var t = String(b.textContent || b.value || '').replace(/\\s+/g, '').toLowerCase();
              return t.indexOf('登录') !== -1 || t.indexOf('login') !== -1 || t.indexOf('登入') !== -1 || t.indexOf('logon') !== -1;
            });
            if (lb) lb.click();
          } catch (e) {}
        }
        return true;
      } catch(e) { return false; }
    })()`, 3000);
  if (filled) console.log('[堡垒机] 已自动填充账号密码');
  return !!filled;
}

// 自动填充账号密码:SPA 登录页(如 JumpServer)首屏先加载 /ui/ 再跳 /core/auth/login/,登录表单
// 渲染得晚。一次性填充会落在无密码框的中间页 → 账号密码永远填不进去(实测 2026-08-27)。这里
// 轮询重试直到真的填进密码框(或 ~45s 超时放弃);期间切到别的堡垒机/手动导航到其他站点会取消。
let bastionFillTimer = null;
let bastionFillToken = 0;
function startBastionAutoFill(s) {
  if (!s || (!s.account && !s.password)) { bastionPendingFill = null; return; }
  bastionPendingFill = s;
  clearTimeout(bastionFillTimer);
  const token = ++bastionFillToken;
  let tries = 0;
  const attempt = async () => {
    if (token !== bastionFillToken || bastionPendingFill !== s) return; // 已切换目标/被取消 → 停
    if (++tries > 30) { if (bastionPendingFill === s) bastionPendingFill = null; return; } // ~45s 超时放弃
    // 只在同源页面填充;异源(用户手动导航到别的站点)跳过本次继续等 —— 避免往无关页面塞账号密码,
    // 也避免切换瞬间 getURL 还是旧页/空白页时误停。
    const curOrigin = (() => { try { return new URL(jmsWebUrl()).origin; } catch { return ''; } })();
    const wantOrigin = (() => { try { return new URL(s.url).origin; } catch { return ''; } })();
    if (curOrigin && wantOrigin && curOrigin !== wantOrigin) {
      bastionFillTimer = setTimeout(attempt, 1500);
      return;
    }
    const ok = await bastionAutoFill(s).catch(() => false);
    if (ok) { if (bastionPendingFill === s) bastionPendingFill = null; return; }
    bastionFillTimer = setTimeout(attempt, 1500);
  };
  attempt();
}

// webview 是 Electron guest view，会覆盖宿主 DOM（弹窗/下拉等）。打开配置弹窗时先隐藏，
// 关闭时若没有其它可见弹窗再恢复，避免弹窗被 webview 盖住（尤其是右上角 ✕ 和底部按钮）。
function setBastionWebviewForModal(hide) {
  try {
    if (!els.bastionWebview) return;
    if (hide) { els.bastionWebview.style.visibility = 'hidden'; return; }
    if (document.querySelector('.modal:not(.hidden)')) return; // 还有别的弹窗开着
    els.bastionWebview.style.visibility = '';
  } catch { /* ignore */ }
}
function openBastionCfg() {
  els.bastionCfgName.value = '';
  els.bastionCfgUrl.value = '';
  els.bastionCfgType.value = 'jms';
  els.bastionCfgAccount.value = '';
  els.bastionCfgPass.value = '';
  delete els.bastionCfgPass.dataset.enc;
  els.bastionCfgPass.placeholder = '密码';
  els.bastionCfgMsg.classList.add('hidden');
  delete els.bastionCfgAdd.dataset.editingId;
  els.bastionCfgAdd.textContent = '＋ 保存堡垒机';
  els.bastionCfgModal.classList.remove('hidden');
  setBastionWebviewForModal(true);
}
function closeBastionCfg() {
  els.bastionCfgModal.classList.add('hidden');
  setBastionWebviewForModal(false);
}

// 配置弹窗里的服务器列表已移除(已保存堡垒机连接现在展示在左侧堡垒机分组根目录下)

async function bastionCfgAdd() {
  const name = els.bastionCfgName.value.trim();
  let url = els.bastionCfgUrl.value.trim();
  const account = els.bastionCfgAccount.value.trim();
  let password = els.bastionCfgPass.value;
  // 从"现有堡垒机"选择且密码留空 → 沿用已保存的加密密码
  if (!password && els.bastionCfgPass.dataset.enc) password = els.bastionCfgPass.dataset.enc;
  if (!url) { showBastionCfgMsg('请填 Web 地址'); return; }
  if (!/^https?:\/\//i.test(url)) url = 'http://' + url;
  // 密码 safeStorage 加密落盘(与 JMS 一致;之前明文存 localStorage,任何能读 userData 的进程可窃取)
  const encPw = await encryptSecret(password);
  // 编辑模式:更新现有连接;否则新增
  const editingId = els.bastionCfgAdd.dataset.editingId;
  if (editingId) {
    const s = bastionServers().find((x) => x.id === editingId);
    if (s) {
      s.name = name || url; s.url = url; s.account = account;
      s.type = els.bastionCfgType.value || 'jms';
      if (password) s.password = encPw; // 留空 = 保留原密码
      jmsGuardClearById(s.id); // 改过账号/密码 → 解除登录熔断（否则用户改对了也仍被拦）
    }
    delete els.bastionCfgAdd.dataset.editingId;
  } else {
    bastionServers().push({ id: `bastion-cfg-${++state.jmsSeq}`, name: name || url, url, account, password: encPw, type: els.bastionCfgType.value || 'jms' });
  }
  state.settings.bastionServers = bastionServers();
  saveSettings();
  persistBastionServers(); // 文件备份(Windows localStorage 偶发丢失)
  bastionRenderServerSelect();
  bastionRenderTabs(); // 标签栏同步新堡垒机
  state.collapsedTopBastion = false; // 展开「🛡 堡垒机」分组,让新建的连接立刻可见
  state.collapsedBastionSaved = false; // 同时展开「已保存堡垒机连接」子区:连接项可见,右键才能编辑/管理
  renderSessionList(els.inputSessionSearch.value); // 左侧堡垒机分组同步显示新连接
  closeBastionCfg(); // 保存后直接关闭弹窗
  // 新增成功即打开右侧浏览器并加载该站点;编辑则回到列表
  if (editingId) {
    setStatus(`已更新堡垒机「${name || url}」`, 'var(--green)');
  } else {
    openBastionPanel();
    bastionSelectServer('B:' + bastionServers()[bastionServers().length - 1].id);
    setStatus(`已保存并打开「${name || url}」`, 'var(--green)');
  }
}
// 编辑堡垒机连接:把该连接填入表单,保存时更新(增删改查的"改")
async function bastionCfgEdit(id) {
  const s = bastionServers().find((x) => x.id === id);
  if (!s) return;
  els.bastionCfgName.value = s.name || '';
  els.bastionCfgUrl.value = s.url || '';
  els.bastionCfgType.value = s.type === 'h3c' ? 'h3c' : 'jms';
  els.bastionCfgAccount.value = s.account || '';
  els.bastionCfgPass.value = '';
  delete els.bastionCfgPass.dataset.enc;
  if (s.password && s.password.startsWith('enc:v1:')) {
    els.bastionCfgPass.placeholder = '已保存密码,留空沿用';
    els.bastionCfgPass.dataset.enc = s.password;
  }
  els.bastionCfgAdd.dataset.editingId = id;
  els.bastionCfgAdd.textContent = '💾 保存修改';
  els.bastionCfgModal.classList.remove('hidden');
  els.bastionCfgMsg.classList.add('hidden');
  els.bastionCfgName.focus();
}
function bastionCfgDelete(id) {
  const s = bastionServers().find((x) => x.id === id);
  jmsGuardClearById(id); // 连接删了,熔断记录也一起清(删了重建同名连接不该背着旧熔断)
  state.settings.bastionServers = bastionServers().filter((x) => x.id !== id);
  saveSettings();
  bastionRenderServerSelect();
  // 顺手清掉该堡垒机的持久化资产(重启后不再出现)。删除键与保存键统一用 origin ——
  // 旧版删除用配置 URL、保存用深链接 URL,键对不上导致删了也"复活"。
  if (s && s.url && window.api.bastionDeleteAssets) {
    window.api.bastionDeleteAssets(bastionOrigin(s.url)).catch(() => {});
  }
  // 若删的是当前展示来源,清空内存里的资产与折叠状态
  const cur = state.bastionUrl || '';
  const delOrigin = bastionOrigin(s && s.url);
  if (delOrigin && cur && cur === delOrigin) {
    state.bastionAssets = [];
    state.bastionTree = [];
    state.bastionFavSet = new Set();
    state.bastionFavTree = null;
    state.bastionDirCollapsed.clear();
    state.bastionAllFetched = false;
    renderSessionList(els.inputSessionSearch.value);
  }
  bastionRenderTabs(); // 标签栏同步移除
  if (bastionActiveTabId === s.id) {
    bastionActiveTabId = bastionServers().length ? bastionServers()[0].id : null;
    if (bastionActiveTabId) bastionSwitchTab(bastionActiveTabId);
  }
}
function showBastionCfgMsg(text) {
  els.bastionCfgMsg.textContent = text;
  els.bastionCfgMsg.classList.toggle('hidden', !text);
}

// ---- H3C 堡垒机资产捕获(原生):webview 只做登录会话载体,资产/连接走主进程 h3c:* IPC ----
// 历史版本在 webview 里注入 XHR/fetch 钩子捕获 /shterm/api/* 响应(正则被模板解码破坏、注入
// 死锁、导航竞态 —— "获取不到资产"历史最高频 bug 的根因)。现在改用 lib/h3c-api.js 原生客户端
// (persist:bastion 会话 cookie),注入只剩一个键盘焦点桥(webview 浏览控制台时焦点修复)。
function injectBastionFocusBridge(requireStable) {
  const wv = els.bastionWebview;
  if (!wv || !wv.executeJavaScript) return;
  // requireStable 语义与旧注入一致:false = 无条件尝试(页面加载后/轮询);默认要求页面稳定 2s
  if (requireStable !== false) {
    if (bastionWebviewLoading()) return;
    if (!bastionPageStable(2000)) return;
  }
  try {
    wv.executeJavaScript(`(function(){
      try {
        if (window.__bastionFocusBridgeInjected) return;
        window.__bastionFocusBridgeInjected = true;
        window.__bastionFocusTs = 0;
        // 键盘焦点桥:记录"用户最后交互发生在 guest"的时间戳(click 时 webview guest 的
        // focus/focusin 被 Chromium 抑制、不发;pointerdown/mousedown 正常)。宿主据此判断
        // 该把键盘焦点补到 webview 元素上,否则按键会被宿主当前焦点(如地址框)吞掉。
        // 只记录 isTrusted=true:脚本/SPA 自动请求触发的模拟事件会持续刷新时间戳 →
        // 宿主误以为用户一直在操作 guest → 每 500ms 抢焦点(假 blur/焦点被吞)。
        ['pointerdown', 'mousedown'].forEach(function (ev) {
          document.addEventListener(ev, function (e) { if (e && e.isTrusted) window.__bastionFocusTs = Date.now(); }, true);
        });
      } catch (e) {}
    })()`).then(() => {
      // 注入成功:复位退避与禁用标记
      bastionInjectFails = 0;
      bastionInjectBackoff = 8000;
      bastionInjectDisabled = false;
      bastionInjectErr = '';
    }).catch((err) => {
      // 帧层面失败(页面导航/卸载中):指数退避;连续失败过多暂停自动注入
      bastionInjectErr = String((err && err.message) || err || '').slice(0, 120);
      bastionInjectFails++;
      bastionInjectBackoff = Math.min(60000, 8000 * Math.pow(2, Math.min(bastionInjectFails, 3)));
      if (bastionInjectFails >= 3) {
        bastionInjectDisabled = true;
        console.warn('[堡垒机] 焦点桥注入连续失败,暂停注入(页面不稳定);重新加载页面或手动刷新后恢复');
      } else {
        console.warn('[堡垒机] 焦点桥注入失败(页面导航中?),' + Math.round(bastionInjectBackoff / 1000) + 's 后重试');
      }
    });
  } catch { /* ignore */ }
}

// ---- H3C 资产解析/合并(从注入模板抽出的纯函数,操作普通数组,不再依赖 window.__bastion*) ----
// 目录归属:getAccessViewDevs 请求体 paths 就是设备所在业务目录。一台设备可属多个分组
// (根查询返回全部、父目录前缀匹配也返回子目录设备)—— 与右侧堡垒机浏览器显示一致,不去重。
// dirs 记录设备实际出现过的每个目录段(含根/父),左侧按此分组展示。
function bastionTagPaths(d2, paths) {
  if (!paths || !paths.length) return;
  const clean = [];
  for (let i = 0; i < paths.length; i++) if (paths[i]) clean.push(String(paths[i]));
  if (!clean.length) return;
  d2.dirPath = clean.slice();
  d2.dir = clean[clean.length - 1] || '';
  d2.dirs = d2.dir ? [d2.dir] : [];
}
// 解析资产接口响应:getAccessViewDevs/getLoginUserRecentDevs → { content:[{id,dev,recent}] } →
// [{name,ip,id,devId,port,proto,accounts,recentAccount,favorite,dir,dirs}]。兼容树结构 {children}。
function bastionParseDevs(j, paths) {
  const out = [];
  try {
    if (j.content) {
      out.push(...j.content.map((c) => {
        const d = c.dev || {};
        const srv = (d.services && d.services.services) || {};
        // services 的键**就是** H3C 的 proto 名(ssh / rdp / Device_Storage_web …),
        // 以前只认 srv.ssh / srv.sftp,其余类型(RDP、存储 Web 客户端)一律被当成 ssh:
        // 点这种资产会拿 proto='ssh' 去请求 accessUrl → 堡垒机报协议不匹配,或回一个
        // 没有 pw/pn 的图形客户端凭证,前端只能报「连接信息不完整」(真实 HAR 见 -5.har)。
        const svcKeys = Object.keys(srv).filter(Boolean);
        const sshKey = svcKeys.find((k) => /^ssh$/i.test(k)) || svcKeys.find((k) => /^sftp$/i.test(k)) || '';
        const webKey = svcKeys.find((k) => /web/i.test(k)) || '';
        const accts = ((d.accounts && d.accounts.accounts) || []).map((a) => a.name).filter(Boolean);
        const d2 = {
          name: d.name || c.name,
          ip: d.ip || '',
          id: d.id || c.id || '',
          devId: String(d.id != null ? d.id : c.id || ''),
          port: (sshKey && srv[sshKey] && srv[sshKey].port) || 22,
          proto: sshKey || svcKeys[0] || 'ssh',
          // 全部可用协议(H3C 原始键,如 ['ssh'] / ['rdp'] / ['Device_Storage_web'])
          protocols: svcKeys.length ? svcKeys : ['ssh'],
          // 存储/Web 类资产带浏览器入口(services.<web>.url),可在系统浏览器直接打开
          webUrl: (webKey && srv[webKey] && /^https?:\/\//i.test(String(srv[webKey].url || '')) ? String(srv[webKey].url) : ''),
          accounts: accts,
          recentAccount: (c.recent && c.recent.account) || '',
          favorite: false, dir: '', dirs: [],
        };
        bastionTagPaths(d2, paths);
        return d2;
      }).filter((d) => d.name));
    } else if (j.children) { // 树结构:递归收集设备(有 ip 的节点)
      (function walk(nodes) {
        for (let i = 0; i < (nodes || []).length; i++) {
          const n = nodes[i];
          if (n.ip) { const d3 = { name: n.name, ip: n.ip, id: n.id, devId: String(n.id != null ? n.id : ''), port: 22, proto: 'ssh', protocols: ['ssh'], webUrl: '', accounts: [], recentAccount: '', favorite: false, dir: '', dirs: [] }; bastionTagPaths(d3, paths); out.push(d3); }
          if (n.children) walk(n.children);
        }
      })(j.children);
    }
  } catch { /* ignore */ }
  return out;
}

// ---------- 资产协议识别(H3C services 键 = proto 名) ----------
// 只有含 ssh/sftp 服务的资产能交给 Polaris 终端;RDP(mstsc)、存储 Web 客户端等图形
// 会话没有 SSH 网关凭证(pw/pn),强行请求只会得到「连接信息不完整」的误报。
function bastionAssetProtos(a) {
  const p = (a && a.protocols && a.protocols.length) ? a.protocols : [(a && a.proto) || 'ssh'];
  return p.map((k) => String(k)).filter(Boolean);
}
function bastionAssetSupportsSsh(a) {
  return bastionAssetProtos(a).some((k) => /^(ssh|sftp)$/i.test(k));
}
// 列表行标签:SSH 不标(默认;标了反而噪声),非终端资产标 RDP / Web / 原始键
function bastionProtoLabels(a) {
  const out = [];
  for (const k of bastionAssetProtos(a)) {
    const label = /^(ssh|sftp)$/i.test(k) ? 'SSH' : (/rdp|mstsc/i.test(k) ? 'RDP' : (/web/i.test(k) ? 'Web' : k));
    if (out.indexOf(label) === -1) out.push(label);
  }
  return out;
}
// 非 SSH 资产的说明文案(告诉用户为什么点不动、替代路径是什么)
function bastionUnsupportedAssetMsg(a, opts) {
  const o = opts || {};
  const labels = bastionProtoLabels(a).join('/') || '非 SSH';
  const lines = [`「${a && a.name || ''}」是通过 ${labels} 接入的资产,Polaris 只能打开 SSH/SFTP 终端。`];
  if (o.clientMissing) {
    lines.push('本机没有检测到 H3C 堡垒机客户端(AccessClient.exe),没法直接把这类会话交给它;可以先在 H3C 控制台页面安装,再回来双击打开。');
  }
  if (a && a.webUrl) lines.push(`也可以在右键菜单「🌐 用系统浏览器打开」里直接访问: ${a.webUrl}`);
  else lines.push('请在 H3C 堡垒机网页里打开它。');
  return lines.join('\n');
}
// 非 SSH 资产的入口文案(装了 H3C 客户端 = 直接交给它打开;没装 = 查看说明)
function bastionNonSshEntry(a, clientInstalled) {
  const labels = bastionProtoLabels(a).join('/') || '非 SSH';
  return clientInstalled
    ? { menu: `🖥 用堡垒机客户端打开(${labels})`, title: `用 H3C 客户端打开(${labels})` }
    : { menu: `ℹ️ 非 SSH 资产(${labels}),点此查看说明`, title: `查看说明(${labels} 资产)` };
}
// accessclient token 类型:ssh(可接管) / graphic(RDP、VNC 等图形客户端) / incomplete
// 真实 HAR(bastion-5.har)里 RDP token 形如 {app:'mstsc', fa:'网关:3389', as:'…OTP:…'},
// 没有 pw/pn —— 旧代码会落到「堡垒机连接信息不完整」,用户完全不知道是资产类型不支持。
function accessClientSessionKind(info) {
  const app = String((info && info.app) || '').toLowerCase();
  if (/mstsc|rdp|vnc|guacamole|xfreerdp|spice/.test(app)) return { kind: 'graphic', app: app };
  if (!info || !info.pw || !(info.hn || info.pn)) return { kind: 'incomplete', app: app };
  return { kind: 'ssh', app: app };
}
// 合并:按 devId 去重(保留已有 dir/收藏标记,新数据覆盖),返回新数组
function bastionMergeDevs(prevList, list) {
  const map = new Map((prevList || []).map((d) => [d.devId || d.name + d.ip, d]));
  (list || []).forEach((d) => {
    const k = d.devId || d.name + d.ip;
    const old = map.get(k);
    // 主目录(dir/dirPath)以首次捕获为准(多目录设备展示稳定);dirs 取并集记录全部业务目录
    if (old && old.dir) d.dir = old.dir;
    if (old && old.dirPath && old.dirPath.length) d.dirPath = old.dirPath;
    if (old && old.dirs && old.dirs.length && d.dirs && d.dirs.length) {
      const dirUnion = new Set(old.dirs);
      d.dirs.forEach((x) => { if (x) dirUnion.add(x); });
      d.dirs = Array.from(dirUnion);
    } else if (old && old.dirs && old.dirs.length && (!d.dirs || !d.dirs.length)) {
      d.dirs = old.dirs;
    }
    // 保留旧 favGroup 前先剔除历史脏数据("undefinedxxx" 是早期版本映射 bug 产物)
    if (old && old.favGroup && !d.favGroup && old.favGroup.indexOf('undefined') !== 0) d.favGroup = old.favGroup;
    if (old && old.favorite) d.favorite = true;
    map.set(k, d);
  });
  return Array.from(map.values());
}
// 逐目录合并:一个目录的 content 归到资产集(设备可属多目录;缺失设备补进资产集)
function bastionMergeDirBatch(prevList, content, dirName, dirPath) {
  const map = new Map((prevList || []).map((x) => [x.devId || x.name + x.ip, x]));
  const ids = {};
  const newDevs = [];
  (content || []).forEach((c) => {
    const d = c.dev || {};
    const key = String(d.id != null ? d.id : c.id || (d.name + d.ip));
    if (key) {
      ids[key] = 1;
      if (!map.has(key)) newDevs.push({ name: d.name || c.name, ip: d.ip || '', devId: key, port: 22, proto: 'ssh', accounts: [], recentAccount: (c.recent && c.recent.account) || '', favorite: false, dir: '', dirs: [] });
    }
  });
  map.forEach((x) => {
    const k = x.devId || x.name + x.ip;
    if (ids[k]) {
      // 一台设备可属多个业务目录(H3C 目录树是重叠的):全部记录到 dirs;dir 保留最后一个匹配的作主目录
      if (!x.dirs) x.dirs = [];
      if (x.dirs.indexOf(dirName) === -1) x.dirs.push(dirName);
      x.dir = dirName; x.dirPath = dirPath;
    }
  });
  // 把缺失设备补进资产集并归入本目录(不依赖扁平根查询覆盖全部设备)
  newDevs.forEach((nd) => { if (!map.has(nd.devId)) { nd.dirs = [dirName]; nd.dir = dirName; nd.dirPath = dirPath; map.set(nd.devId, nd); } });
  return Array.from(map.values());
}

// ---- H3C 原生拉取与登录状态机(替代 guest __bastionFetchAll/__bastionFetchDirs) ----
let bastionLoginState = 'unknown';     // unknown|loggedIn|loggedOut
let bastionLoginMode = false;          // 面板处于"登录模式"(登录成功才自动最小化)
let bastionAutoMinimized = false;      // 本次登录已自动最小化过
let bastionNeedLoginNotified = false;  // "会话已过期"提示只报一次
let bastionPollBusy = false;           // poll 防重入
let bastionFetchRunning = false;       // 全量拉取防重入(多入口并发双拉)
let bastionGroupRunning = false;       // 逐目录分组是否在跑(替代 guest fetchState.dirRunning)
let bastionLastHiddenProbe = 0;        // 隐藏态探活节流(60s)
let bastionLastRenderedJson = '';      // 已渲染的资产 JSON(判变化,避免每轮重建 870 资产 DOM)
let bastionNativeDiag = [];            // 原生请求日志(替代 guest __bastionDiag)
let bastionObservedPaths = new Set();  // 观察到的业务目录(getAccessViewDevs 请求体 paths),无树接口补拉用

// 当前要打 H3C API 的 baseUrl(origin;webview 只是登录载体,资产请求与 webview 页面解耦)
function bastionNativeBaseUrl() {
  if (state.bastionUrl) return state.bastionUrl;
  let cu = '';
  try { const wv = els.bastionWebview; if (wv && wv.getURL) cu = wv.getURL() || ''; } catch { /* ignore */ }
  if (!cu && els.bastionCurrent) cu = els.bastionCurrent.textContent.split(' — ').pop() || '';
  const o = bastionOrigin(cu);
  if (o) return o;
  return bastionOrigin(state.settings.bastionUrl);
}
// 原生请求诊断日志(替代 guest __bastionDiag;导出诊断包用)
function bastionNativeLog(ev, extra) {
  bastionNativeDiag.push(Object.assign({ ts: Date.now(), ev }, extra || {}));
  if (bastionNativeDiag.length > 200) bastionNativeDiag.splice(0, bastionNativeDiag.length - 200);
}
// 登录信号状态机:needLogin → 弹面板让用户重登;ok 且处于登录模式 → 自动最小化
function bastionHandleLoginSignal({ needLogin, ok }) {
  if (needLogin) {
    const was = bastionLoginState;
    bastionLoginState = 'loggedOut';
    bastionAutoMinimized = false;
    bastionLoginMode = true;
    if (was !== 'loggedOut') { // 仅状态翻转时动作,轮询期不重复
      const miniVisible = els.bastionMini && !els.bastionMini.classList.contains('hidden');
      // 从未登录(首次打开/清历史)只翻状态;已登录后过期才自动弹面板 + 提示重登
      if (miniVisible || !els.bastionSlot.classList.contains('hidden')) openBastionPanel();
      if (was === 'loggedIn' && !bastionNeedLoginNotified) {
        bastionNeedLoginNotified = true;
        setStatus('会话已过期,请重新登录', 'var(--orange)');
      }
    }
    return;
  }
  if (ok && bastionLoginState !== 'loggedIn') {
    bastionLoginState = 'loggedIn';
    bastionNeedLoginNotified = false; // 登录成功 → 下次过期可再提示
    // 登录成功:分组默认折叠(含缓存里已有的资产目录),避免登录瞬间一屏铺开几百台
    collapseBastionGroupsState();
    try { renderSessionList(els.inputSessionSearch.value); } catch { /* 列表未就绪,忽略 */ }
    // 自动最小化:仅"登录模式"+ 面板当前可见 + 本次登录未收过。首次登录(unknown→loggedIn)
    // 与重新登录(loggedOut→loggedIn)都算;已登录用户主动开面板浏览(登录模式=false)不收起。
    if (bastionLoginMode && !els.bastionSlot.classList.contains('hidden') && !bastionAutoMinimized) {
      bastionAutoMinimized = true;
      bastionLoginMode = false;
      minimizeBastion();
      setStatus('已登录,面板已收起(会话保持)', 'var(--green)');
    }
  }
}
// 单个目录分页拉全(镜像旧 __bastionFetchAll.fetchPathDevs:串行 150ms,单页失败跳过不阻塞)
async function bastionNativeFetchPathDevs(baseUrl, paths) {
  let acc = [];
  let page = 0;
  for (;;) {
    const r = await window.api.h3cDevs({ baseUrl, paths, page }).catch((e) => ({ ok: false, error: e && e.message }));
    if (r && !r.ok) { if (r.needLogin) return { ok: false, needLogin: true }; break; }
    const j = r && r.data;
    if (!j || !j.content) break; // 该页失败:跳过(已有结果保留,不阻塞整体)
    const devs = bastionParseDevs(j, paths);
    if (devs.length) acc = bastionMergeDevs(acc, devs);
    if (paths && paths.length) bastionObservedPaths.add(JSON.stringify(paths));
    if (j.last === false && j.totalPages && page + 1 < j.totalPages) { page++; await new Promise((res) => setTimeout(res, 150)); }
    else break;
  }
  return { ok: true, data: acc };
}
// 最近设备(登录后必可用,不依赖 webview 停在哪个页面):兜底确保左侧有资产
async function bastionNativeFetchRecent(baseUrl) {
  let acc = [];
  let page = 0;
  for (;;) {
    const r = await window.api.h3cRecent({ baseUrl, page }).catch((e) => ({ ok: false, error: e && e.message }));
    if (r && !r.ok) { if (r.needLogin) return { ok: false, needLogin: true }; break; }
    const j = r && r.data;
    if (!j || !Array.isArray(j.content)) break;
    const devs = bastionParseDevs(j, null);
    if (devs.length) acc = bastionMergeDevs(acc, devs);
    if (j.last === false && j.totalPages && page + 1 < j.totalPages) { page++; await new Promise((res) => setTimeout(res, 150)); }
    else break;
  }
  return { ok: true, data: acc };
}
// 全量拉取(镜像旧 __bastionFetchAll):树 → 逐根拉 → 最近设备;无树接口用空 paths + 观察目录。
// 合并进 state.bastionAssets(按 devId 去重,保留旧 dir/收藏);调用方负责持久化/渲染。
async function bastionNativeFetchAll(baseUrl) {
  if (bastionFetchRunning) return { ok: true }; // 已在拉取:跳过(防并发双拉)
  bastionFetchRunning = true;
  bastionNativeLog('full-fetch-start', { url: baseUrl });
  try {
    const treeR = await window.api.h3cTree(baseUrl).catch((e) => ({ ok: false, error: e && e.message }));
    if (treeR && treeR.needLogin) return { ok: false, needLogin: true };
    const tree = (treeR && treeR.ok && treeR.data && treeR.data.children) || null;
    if (tree) {
      state.bastionTree = tree;
      const roots = {};
      (function walk(ns) { (ns || []).forEach((n) => { roots[(n.path && n.path[0]) || n.name] = 1; walk(n.children); }); })(tree);
      const rootNames = Object.keys(roots);
      let acc = [];
      for (const rn of rootNames) {
        const r = await bastionNativeFetchPathDevs(baseUrl, [rn]);
        if (r && r.needLogin) return { ok: false, needLogin: true };
        if (r && r.ok) acc = bastionMergeDevs(acc, r.data);
      }
      state.bastionAssets = bastionMergeDevs(state.bastionAssets, acc);
    } else {
      // 无树接口:先空 paths 拉全量(不依赖资产视图,部分版本返回全部设备),
      // 再用观察到的目录逐个补拉(给设备补业务目录分组)
      const r0 = await bastionNativeFetchPathDevs(baseUrl, []);
      if (r0 && r0.needLogin) return { ok: false, needLogin: true };
      state.bastionAssets = bastionMergeDevs(state.bastionAssets, r0 && r0.ok ? r0.data : []);
      for (const pth of [...bastionObservedPaths]) {
        const rp = await bastionNativeFetchPathDevs(baseUrl, JSON.parse(pth));
        if (rp && rp.needLogin) return { ok: false, needLogin: true };
        if (rp && rp.ok) state.bastionAssets = bastionMergeDevs(state.bastionAssets, rp.data);
      }
    }
    const recentR = await bastionNativeFetchRecent(baseUrl);
    if (recentR && recentR.needLogin) return { ok: false, needLogin: true };
    if (recentR && recentR.ok) state.bastionAssets = bastionMergeDevs(state.bastionAssets, recentR.data);
    // 资产戳上持久化键 origin(旧捕获路径在合并时打;收藏/保存连接按 bastionUrl 隔离)
    if (state.bastionAssets.length) {
      state.bastionAssets = state.bastionAssets.map((a) => ({ ...a, bastionUrl: a.bastionUrl || baseUrl }));
    }
    // 拿到树 → 后台按目录补充分组(渐进式,完成前资产显示在"未分组";只跑一次)
    if (tree && !state.bastionGrouping && !bastionGroupRunning) {
      state.bastionGrouping = true;
      bastionNativeFetchDirs(baseUrl, tree);
    }
    bastionNativeLog('full-fetch-done', { got: state.bastionAssets.length });
    return { ok: true };
  } finally {
    bastionFetchRunning = false;
  }
}
// 后台按目录补充分组(镜像旧 __bastionFetchDirs:串行 + 120ms 间隔渐进式;树节点 empty=true 跳过)
async function bastionNativeFetchDirs(baseUrl, tree) {
  if (bastionGroupRunning) return;
  bastionGroupRunning = true;
  const dirs = [];
  // path.length >= 2 才算目录(根节点 path=[根] 只有 1 段,不是目录)
  (function walk(ns) { (ns || []).forEach((n) => { if (n.path && n.path.length >= 2 && !n.empty) dirs.push(n); walk(n.children); }); })(tree || []);
  // 无树接口:用观察到的 getAccessViewDevs 请求体 paths 作为目录清单
  if (!dirs.length) {
    const seen2 = {};
    [...bastionObservedPaths].forEach((s) => {
      try {
        const a = JSON.parse(s);
        if (a && a.length >= 2) { const nm2 = String(a[a.length - 1]); if (nm2 && !seen2[JSON.stringify(a)]) { seen2[JSON.stringify(a)] = 1; dirs.push({ path: a, name: nm2, empty: false }); } }
      } catch { /* ignore */ }
    });
  }
  if (dirs.length) {
    bastionNativeLog('dir-fetch-start', { dirs: dirs.length });
    for (const n of dirs) {
      let rawContent = [];
      let page = 0;
      for (;;) {
        const r = await window.api.h3cDevs({ baseUrl, paths: n.path, page }).catch((e) => ({ ok: false, error: e && e.message }));
        if (r && !r.ok) break; // 该目录失败:跳过,不阻塞其他目录
        const j = r && r.data;
        if (!j || !j.content) break;
        if (Array.isArray(j.content)) rawContent = rawContent.concat(j.content);
        if (j.last === false && j.totalPages && page + 1 < j.totalPages) { page++; await new Promise((res) => setTimeout(res, 120)); }
        else break;
      }
      state.bastionAssets = bastionMergeDirBatch(state.bastionAssets, rawContent, n.name, n.path);
      await new Promise((res) => setTimeout(res, 120));
    }
  }
  // 目录补充完成:仍未分配到任何子目录的设备 = 根级设备(直接在业务根下) → 归到业务根
  if (state.bastionTree && state.bastionTree.length) {
    const rootsSeen = [];
    (function collectRoots(ns) { (ns || []).forEach((n) => { if (n.path && n.path[0] && rootsSeen.indexOf(n.path[0]) === -1) rootsSeen.push(n.path[0]); collectRoots(n.children); }); })(state.bastionTree);
    const rn = rootsSeen[0] || '';
    if (rn) state.bastionAssets.forEach((x) => { if (!x.dir && !((x.dirs || []).length) && !((x.dirPath || []).length)) { x.dir = rn; x.dirPath = [rn]; } });
  }
  bastionNativeLog('dir-fetch-done');
  state.bastionGrouping = false;
  bastionGroupRunning = false;
  renderSessionList(els.inputSessionSearch.value);
}
// 轻量探活(隐藏态检测会话过期):拉最近设备 page0,只喂登录状态机,不合并数据
async function bastionNativeProbe(baseUrl) {
  const r = await window.api.h3cRecent({ baseUrl, page: 0 }).catch((e) => ({ ok: false, error: e && e.message }));
  bastionHandleLoginSignal(r || { ok: false });
  return r;
}

// 注入(焦点桥)与轮询的共享状态:注入失败时指数退避(8s→60s),避免页面导航/不稳定时每几秒重试
let bastionInjectFails = 0;   // 注入连续失败次数(帧层面失败,JS try/catch 拦不住)
let bastionInjectBackoff = 8000; // 当前注入间隔(失败翻倍,上限 60s;成功复位 8s)
let bastionInjectDebounce = null; // did-stop-loading 的注入 debounce(页面稳定后再注入)
let bastionInjectDisabled = false; // 注入连续失败过多:暂停自动注入(页面明显不可用)
let bastionLastPollDlog = 0;      // 面板 BASTION 心跳:每 30s 报一次捕获状态(调试面板可见)
let bastionDiagHint = '';         // 左侧空状态提示携带的实时诊断(URL/捕获数/登录态)
let bastionInjectErr = '';        // 最近一次注入的帧层面错误(executeJavaScript 拒绝原因),提示里显示
let bastionPageStableTs = 0;      // 最近一次 did-stop-loading 时间;重定向风暴期间反复刷新 → 一直不稳
// 是否 H3C 控制台站点(路径含 /shterm 或裸根):只对 H3C 拉资产,JMS(/ui /luna)等非 H3C 站点跳过
function bastionIsH3cSite() {
  let cu = '';
  try { const wv = els.bastionWebview; if (wv && wv.getURL) cu = wv.getURL() || ''; } catch { /* ignore */ }
  if (!cu && els.bastionCurrent) cu = els.bastionCurrent.textContent.split(' — ').pop() || '';
  if (!cu) return false;
  const pathPart = (() => { try { return new URL(cu).pathname; } catch { return ''; } })();
  return cu.indexOf('/shterm') !== -1 || pathPart === '' || pathPart === '/';
}
// 页面是否已稳定(停止加载 ≥ms 且未再开始导航):稳定前不执行注入/轮询,避免导航瞬间帧层面报错
function bastionPageStable(ms) {
  return bastionPageStableTs > 0 && Date.now() - bastionPageStableTs >= ms;
}
// webview 是否在加载中:加载/导航期间 executeJavaScript 必然失败,还会让 Electron
// 打 GUEST_VIEW_MANAGER_CALL 'Script failed to execute' 错误 → 加载中一律跳过
function bastionWebviewLoading() {
  try { const wv = els.bastionWebview; return !!(wv && wv.isLoading && wv.isLoading()); } catch { return false; }
}
// 规范化 JSON 比较:键按字典序排序后再序列化。
// 用途:判断堡垒机 tree/favTree 是否真变化 —— guest 每次轮询返回的是新解析的对象,
// 即使内容相同,对象属性书写顺序不同(如 {name,children} vs {children,name})也会让
// JSON.stringify 结果不同 → 误判"变了" → 每 4s 全量重建会话列表(折叠丢失/滚动重置/选中闪烁)。
function stableJson(v) {
  if (v === null || v === undefined) return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableJson).join(',') + ']';
  if (typeof v === 'object') {
    const keys = Object.keys(v).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableJson(v[k])).join(',') + '}';
  }
  return JSON.stringify(v);
}

// 合并"旧的捕获态"到"新的捕获态"(按 devId 取 dir/dirs 并集 + 保留手动收藏)。
// 运行时已改用 bastionMergeDevs(原生拉取直接并入 state);此函数保留给
// verify-bastion-group.js 做单测(重捕获并集/保留收藏),语义与旧注入模型一致,勿删。
function mergeBastionCapture(prev, fresh) {
  const prevMap = new Map((prev || []).map((a) => [a.devId || a.name + a.ip, a]));
  return (fresh || []).map((a) => {
    const old = prevMap.get(a.devId || a.name + a.ip);
    if (!old) return a;
    const m = { ...a };
    if (!m.dir && old.dir) m.dir = old.dir;
    const union = new Set(m.dirs && m.dirs.length ? m.dirs : []);
    if (old.dirs && old.dirs.length) old.dirs.forEach((d) => union.add(d));
    else if (old.dir) union.add(old.dir);
    m.dirs = Array.from(union);
    if (!m.dirPath || !m.dirPath.length) m.dirPath = old.dirPath ? old.dirPath.slice() : [];
    // 收藏为**手动**:保留旧(本地缓存/手动分配)的 favGroup/favorite,不被 webview 捕获覆盖
    m.favGroup = (old.favGroup && old.favGroup.indexOf('undefined') !== 0) ? old.favGroup : '';
    m.favorite = !!old.favorite;
    return m;
  });
}

function pollBastionAssets(force) {
  const wv = els.bastionWebview;
  if (!wv || !wv.executeJavaScript) return;
  // 操作驱动:资产**已在左侧展示**时闲置跳过本轮(避免空转);资产为空时(首次/清除历史/
  // 重新登录/拉取未成功)总是尝试捕获 —— 否则左侧资产缺失却闲置,轮询被跳过就永远不回来。
  // force=true:流程内重触发(拉目录/拉全量后继续同步),不受操作驱动限制。
  if (!force && !bastionFocusCheckPending() && state.bastionAssets.length > 0) return;
  if (!bastionIsH3cSite()) return; // 只对 H3C 控制台(路径含 /shterm)拉资产;JMS 等非 H3C 站点跳过
  if (bastionWebviewLoading()) return; // 加载中:跳过本轮
  if (!bastionPageStable(1200)) return; // 刚停止加载/还在导航风暴中:再等等
  if (bastionPollBusy) return; // 防重入(上一轮未跑完)
  // 持久化键与 URL 状态:**拉取前**同步 origin(否则首次"空→set"的 origin 变化会在拉取后的
  // 合并阶段把 fetchAll 刚写入的 state.bastionTree 重置成 [] —— 只有换堡垒机才清,同机首拉不清)
  let curUrl2 = '';
  try { if (wv.getURL && wv.getURL()) curUrl2 = wv.getURL(); } catch { /* ignore */ }
  if (!curUrl2 && els.bastionCurrent) curUrl2 = els.bastionCurrent.textContent.split(' — ').pop() || '';
  const curOrigin = bastionOrigin(curUrl2);
  if (curOrigin && curOrigin !== state.bastionUrl) {
    state.bastionUrl = curOrigin;
    // 换了堡垒机 → 清掉上一台的折叠状态与目录树(避免跨堡垒机串扰/旧资产残留)
    state.bastionDirCollapsed.clear();
    state.bastionDirsInit = false;
    state.bastionTree = [];
    state.bastionFavTree = null;
  }
  // URL 变化(SPA 登录跳转 / 切换页面 / 重新加载)→ 重置自动拉取失败计数
  if (curUrl2 && curUrl2 !== state.bastionLastUrl) {
    state.bastionLastUrl = curUrl2;
    if (state.bastionAutoFetchFails) state.bastionAutoFetchFails = 0;
  }
  const baseUrl = bastionNativeBaseUrl();
  if (!baseUrl) return;
  const hadAssets = state.bastionAssets.length > 0;
  bastionPollBusy = true;
  const hidden = els.bastionSlot.classList.contains('hidden');
  const userDriven = force || bastionFocusCheckPending();
  // 拉取策略:
  //  - 可见且(操作驱动 或 资产为空) → 全量拉取(事件驱动立即同步 / 首次补资产)
  //  - 隐藏且资产为空 → 全量拉取(登录后补资产,面板没开也要拉)
  //  - 其余(可见闲置 / 隐藏有资产) → 轻量探活检测会话过期(隐藏态 60s 节流)
  const needFull = !hidden ? (userDriven || !hadAssets) : !hadAssets;
  const doFetch = needFull
    ? bastionNativeFetchAll(baseUrl)
    : (hidden
        ? (() => { const now = Date.now(); if (now - bastionLastHiddenProbe < 60000) return Promise.resolve({ ok: true }); bastionLastHiddenProbe = now; return bastionNativeProbe(baseUrl); })()
        : bastionNativeProbe(baseUrl));
  doFetch.then((res) => {
    bastionHandleLoginSignal(res || { ok: false });
    if (res && res.needLogin) return; // 登录信号已处理(弹面板),本轮不再合并
    // 拉到资产 = 已登录、数据在流动 → 重置自动失败计数(登录确认,额度恢复)
    if (state.bastionAssets.length && state.bastionAutoFetchFails) state.bastionAutoFetchFails = 0;
    // 收藏集合:以**手动收藏**为准(state.bastionAssets 里 favorite/favGroup 标记)
    const manualFavSet = new Set(state.bastionAssets.filter((a) => a.favorite || a.favGroup).map((a) => a.devId));
    const favKey = [...manualFavSet].sort().join(',');
    const favChanged = favKey !== [...state.bastionFavSet].sort().join(',');
    if (favChanged) state.bastionFavSet = manualFavSet;
    // 资产变化 → 首次展开分组 + 持久化 + 渲染(键序无关比较,避免每轮重建 870 资产 DOM)
    const j2 = stableJson(state.bastionAssets);
    const assetsChanged = j2 !== bastionLastRenderedJson;
    if (assetsChanged) {
      bastionLastRenderedJson = j2;
      if (!hadAssets && state.bastionAssets.length) {
        state.collapsedTopBastion = false; // 顶级「🛡 堡垒机」展开:区块头(含资产数)可见
        state.bastionCollapsed = true;     // 区块内部收起,不自动铺开资产列表
        collapseBastionGroupsState();      // 登录后分组默认全部折叠(原先只折叠收藏组)
      }
      if (state.bastionAssets.length) persistBastionAssets(); // 异步持久化,不阻塞渲染
      console.log('[堡垒机] 已刷新会话列表,资产数:', state.bastionAssets.length);
    }
    // 左侧空状态提示携带实时诊断:用户不开调试面板,直接看提示文字就能定位断在哪一环
    const hintNow = `URL=${String(curUrl2 || '').replace(/^https?:\/\//, '').slice(0, 45)} 拉取${state.bastionAssets.length}台${bastionLoginState === 'loggedOut' ? ' ·未登录' : ''}`;
    const hintChanged = hintNow !== bastionDiagHint;
    if (hintChanged) bastionDiagHint = hintNow;
    if (assetsChanged || favChanged || hintChanged) renderSessionList(els.inputSessionSearch.value);
    // 面板诊断心跳:每 30s 报一次(不随数据变化,保证调试面板能看到)
    const nowD2 = Date.now();
    if (!bastionLastPollDlog || nowD2 - bastionLastPollDlog > 30000) {
      bastionLastPollDlog = nowD2;
      dlog('BASTION', `poll: URL=${String(curUrl2 || '').slice(0, 70)} state=${state.bastionAssets.length} login=${bastionLoginState} fails=${state.bastionAutoFetchFails}`);
    }
    // 平衡策略:左侧资产为空时有限次自动拉全量(真实失败 ≥3 次停止,防锁定账号)
    if (!state.bastionAssets.length && state.bastionAutoFetchFails < 3) {
      const now = Date.now();
      if (!state.bastionLastAutoFetch || now - state.bastionLastAutoFetch > 20000) { // 20s 节流
        state.bastionLastAutoFetch = now;
        triggerBastionFullFetch();
      }
    }
  }).catch((e) => console.log('[堡垒机] pollBastionAssets 异常:', e && e.message))
    .finally(() => { bastionPollBusy = false; });
}

// 用户手动拉资产:重置自动失败计数(给后续自动重试新额度)+ 全量拉取
function manualBastionPull() {
  state.bastionAutoFetchFails = 0;
  triggerBastionFullFetch();
}

// 主动拉全量:页面就绪/点击刷新时调用,不依赖前端是否请求过资产 API
function triggerBastionFullFetch() {
  // 只对 H3C(/shterm)做资产拉取:JMS 等非 H3C 站点没有 getAccessViewDevs,拉了也是失败刷状态栏
  if (!bastionIsH3cSite()) return;
  if (bastionWebviewLoading()) return; // 加载中不触发
  const baseUrl = bastionNativeBaseUrl();
  if (!baseUrl) return;
  // 只在"首次拉取"或"用户手动触发"时提示"拉取中";后台重试不再刷状态栏
  if (!bastionFetchOkNotified && !bastionFetchFailNotified) {
    setStatus('拉取中', 'var(--accent)');
  }
  bastionNativeFetchAll(baseUrl).then((res) => {
    bastionHandleLoginSignal(res || { ok: false });
    // "成功"必须真的有设备:未登录/接口异常/零设备都算失败(上限 3 次停止自动重试,防锁账号)
    if (state.bastionAssets.length > 0) {
      state.bastionAllFetched = true; // 资产已实际拉取(poll 据此不再反复重试)
      state.bastionAutoFetchFails = 0;
      // 只提示一次"拉取完成"(数据就绪);重复触发不刷状态栏,避免闲置时状态栏反复闪
      if (!bastionFetchOkNotified) {
        bastionFetchOkNotified = true;
        setStatus('拉取完成', 'var(--green)');
      }
    } else if (!state.bastionAllFetched) {
      // 真实拉取失败(未登录/接口异常)或零设备才计数 —— 上限 3 次停止自动重试(防锁账号);
      // URL 变化/页面重载/成功/手动拉会重置,登录后额度恢复,左侧资产能自动回来。
      state.bastionAutoFetchFails++;
      // 未成功:只在"从未成功过"时提示一次;后续重复失败静默(数据没变就不打扰用户)
      if (!bastionFetchFailNotified) {
        bastionFetchFailNotified = true;
        setStatus('拉取未完成', 'var(--orange)');
      }
    }
    if (state.bastionAssets.length) persistBastionAssets();
    const j3 = stableJson(state.bastionAssets);
    if (j3 !== bastionLastRenderedJson) { bastionLastRenderedJson = j3; renderSessionList(els.inputSessionSearch.value); }
    setTimeout(() => pollBastionAssets(true), 1200);
  }).catch((e) => {
    console.log('[堡垒机] triggerBastionFullFetch 异常:', e && e.message);
    if (!bastionFetchFailNotified) {
      bastionFetchFailNotified = true;
      setStatus('堡垒机资产拉取失败: ' + ((e && e.message) || '未知错误'), 'var(--red)');
    }
  });
}

// 把堡垒机地址规范化为持久化键:统一用 origin(协议+主机+端口),去掉路径/查询/斜杠差异。
// 旧版直接用当前 URL(可能带 /shterm/ 深链接)当键,删除配置时又用配置 URL → 键不一致,
// 删除后旧数据"复活"、同一设备在多个键下重复。origin 归一后所有读写走同一把钥匙。
// 注意:about:blank / 无效 URL 的 origin 是字符串 "null",绝不能拿来当键(会污染持久化数据)。
function bastionOrigin(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  let u;
  try { u = new URL(s); } catch { return s.replace(/\/+$/, ''); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''; // about: 等非 http 协议 → 不作为键
  return u.origin;
}

// 把当前资产持久化到 SQLite(按当前堡垒机 origin 分组;防抖,避免频繁写盘)
let bastionPersistTimer = null;
function persistBastionAssets() {
  clearTimeout(bastionPersistTimer);
  // 首次变化立即落盘一次(不等 800ms),防抖只压后续高频变化 —— 否则捕获资产后
  // 很快退出应用,防抖 timer 没触发,资产根本没进 SQLite,重启后恢复不到
  flushBastionAssets();
  bastionPersistTimer = setTimeout(flushBastionAssets, 800);
}
function flushBastionAssets() {
  if (!state.bastionAssets.length) return;
  // 按**每台资产自己的堡垒机 origin** 分键写回:state.bastionAssets 是为"合并展示"而把多台
  // 堡垒机的资产放在一起的,持久化必须落回各自的键 —— 旧版整包写到 state.bastionUrl 一把键上,
  // B 站点的资产会被写进 A 键下,重启后跨键按 devId 去重会丢设备/挪位置(见 issues 第 7 条)。
  // 资产自带 bastionUrl 优先;没有的(如按目录补拉时新建的设备)归**当前站点** ——
  // 它们本就是当前站点拉回来的,绝不能落到别的站点键下。
  const byUrl = new Map();
  for (const a of state.bastionAssets) {
    const u = a.bastionUrl || state.bastionUrl || '';
    if (!u) continue; // 连当前站点都取不到(未登录/无 origin)才不落盘
    if (!byUrl.has(u)) byUrl.set(u, []);
    byUrl.get(u).push(a);
  }
  for (const [url, list] of byUrl) {
    window.api.bastionSaveAssets(url, list).then((r) => {
      if (r && !r.ok) console.log('[堡垒机] 资产持久化失败:', url, r.error);
    }).catch(() => {});
  }
}
// 应用退出前立即冲刷未落盘的资产(不等防抖 timer;防抖期间退出 = 数据丢失)
window.addEventListener('beforeunload', () => {
  if (bastionPersistTimer) { clearTimeout(bastionPersistTimer); bastionPersistTimer = null; }
  flushBastionAssets();
});

// 堡垒机连接链路诊断(主渲染进程;原生请求日志在 bastionNativeDiag,连接在 __bastionConnLog)
window.__bastionConnLog = [];
function bastionLog(evt) {
  window.__bastionConnLog.push(Object.assign({ ts: Date.now() }, evt));
  if (window.__bastionConnLog.length > 50) window.__bastionConnLog.shift();
}

// 导出堡垒机资产诊断包:把原生请求日志 + 资产列表 + 登录态打包成 JSON,拷贝给开发者排查
function exportBastionDiag() {
  const data = {
    app: 'Polaris',
    time: new Date().toISOString(),
    ua: navigator.userAgent,
    webviewUrl: els.bastionCurrent ? els.bastionCurrent.textContent : '',
    assetCount: (state.bastionAssets || []).length,
    assets: state.bastionAssets,
    tree: state.bastionTree || [],
    favTree: state.bastionFavTree || null,
    favCount: state.bastionFavSet ? state.bastionFavSet.size : 0,
    diag: bastionNativeDiag,          // 原生请求日志(替代 guest __bastionDiag)
    netLog: [],                       // 原生化后无 webview 抓包
    navLog: window.__bastionNavLog || [], // 页面跳转路由
    routes: [],                       // AngularJS $route 已不需要(资产不依赖 webview 路由)
    connLog: window.__bastionConnLog || [],
    loginState: bastionLoginState,
    loginMode: bastionLoginMode,
  };
  window.api.exportBastionDiag(data).then((r) => {
    alert(r && r.ok
      ? '✅ 堡垒机诊断包已导出:\n' + r.path + '\n\n请把该文件拷贝/发给我。'
      : '❌ 导出失败: ' + ((r && r.error) || '未知错误'));
  }).catch((e) => alert('❌ 导出异常: ' + e.message));
}

// 会话列表里的"🌐 H3C 堡垒机"资产区(双击连 SSH;右键:连接/账号/SFTP/断开)
// 单个堡垒机资产行(双击连 SSH;右键:连接/账号/SFTP/断开)
// ---- 手动收藏分组(用户自建组 + 把主机加入分组;不依赖 H3C webview 收藏夹) ----
// 资产上的 favGroup 存"组路径"(如 "组1/组2");分组定义在 bastion_fav_groups 表。
async function refreshFavGroups() {
  try {
    const r = await window.api.bastionListFavGroups();
    if (r && r.ok && Array.isArray(r.groups)) state.bastionFavGroups = r.groups;
  } catch { /* 读取失败不阻断 */ }
}
// 资产所属收藏键 = 堡垒机连接 origin(H3C 用 bastionUrl,JMS 用服务器 origin);收藏按连接隔离
function assetFavKey(a) {
  if (a && a._favServer) return jmsOrigin(a._favServer);
  return (a && a.bastionUrl) || state.bastionUrl || '';
}
// 收藏键的显示名:优先用已保存连接的名称,否则用 origin
function favKeyLabel(key) {
  if (!key) return '';
  const conn = (bastionServers() || []).find((s) => jmsOrigin(s) === key);
  if (conn && conn.name) return conn.name;
  return String(key).replace(/^https?:\/\//, '').replace(/\/+$/, '');
}
async function createFavGroup(name, parentId, bastionKey) {
  if (!name || !name.trim()) return;
  const r = await window.api.bastionCreateFavGroup(name.trim(), parentId || null, bastionKey || '');
  if (r && r.ok) { await refreshFavGroups(); renderSessionList(els.inputSessionSearch.value); return r.id; }
}
async function renameFavGroup(id, name) {
  if (!name || !name.trim()) return;
  const r = await window.api.bastionRenameFavGroup(id, name.trim());
  if (r && r.ok) { await refreshFavGroups(); renderSessionList(els.inputSessionSearch.value); }
}
async function deleteFavGroup(id) {
  const g = state.bastionFavGroups.find((x) => x.id === id);
  const key = (g && g.bastion_key) || '';
  const path = favGroupPath(id);
  const r = await window.api.bastionDeleteFavGroup(id);
  if (!r || !r.ok) return;
  await refreshFavGroups();
  if (path) {
    // 清掉内存里指向被删组(或其子组)的资产 favGroup,且只清同一连接(key)的(SQLite 已按 key 清)
    for (const a of state.bastionAssets) {
      if ((a.bastionUrl || state.bastionUrl || '') === key && (a.favGroup === path || (a.favGroup || '').startsWith(path + '/'))) { a.favGroup = ''; a.favorite = false; }
    }
    for (const s of [...state.jmsServers, ...(bastionServers() || [])]) {
      if (jmsOrigin(s) !== key) continue;
      for (const a of (s.assets || [])) {
        if (a.favGroup === path || (a.favGroup || '').startsWith(path + '/')) { a.favGroup = ''; a.favorite = false; }
      }
    }
  }
  persistBastionAssets();
  renderSessionList(els.inputSessionSearch.value);
}
// 由分组 id 算全路径(如 "组1/组2");递归走父链
function favGroupPath(gid) {
  const g = state.bastionFavGroups.find((x) => x.id === gid);
  if (!g) return '';
  const parentPath = g.parent_id != null ? favGroupPath(g.parent_id) : '';
  return parentPath ? parentPath + '/' + g.name : g.name;
}
// 分组树:由 bastion_fav_groups(id/bastion_key/name/parent_id)建树;按连接(bastionKey)过滤
function favGroupTree(bastionKey) {
  const groups = state.bastionFavGroups.filter((g) => (g.bastion_key || '') === (bastionKey || ''));
  const roots = [];
  const byParent = new Map();
  for (const g of groups) {
    const node = { id: g.id, name: g.name, parentId: g.parent_id, children: [], assets: [] };
    if (g.parent_id == null) roots.push(node); else { if (!byParent.has(g.parent_id)) byParent.set(g.parent_id, []); byParent.get(g.parent_id).push(node); }
  }
  const attach = (nodes) => { for (const n of nodes) { n.children = byParent.get(n.id) || []; attach(n.children); } };
  attach(roots);
  return roots;
}
// 把资产放进分组树:按 favGroup 路径逐段匹配;路径里没有对应手动组的分段 → 临时建节点(旧/孤立组仍可见)
function placeAssetInFavTree(root, a) {
  const segs = (a.favGroup || '').split('/').filter(Boolean);
  let node = null;
  for (const seg of segs) {
    let child = node ? node.children.find((c) => c.name === seg) : root.find((c) => c.name === seg);
    if (!child) { child = { id: null, name: seg, parentId: node ? node.id : null, children: [], assets: [] }; if (node) node.children.push(child); else root.push(child); }
    node = child;
  }
  if (node) node.assets.push(a);
  // 没有归组的主机:直接挂在收藏根下平铺,别再给它造一个"和主机同名"的分组(白多一层)
  else { if (!root._loose) root._loose = []; root._loose.push(a); }
}
// 收集分组下全部资产(含后代;按 devId 去重)
function collectFavAssets(node, out = [], seen = new Set()) {
  for (const a of node.assets) { const k = a.devId || a.name + a.ip; if (!seen.has(k)) { seen.add(k); out.push(a); } }
  for (const c of node.children) collectFavAssets(c, out, seen);
  return out;
}
function favTotal(node) { return node.assets.length + node.children.reduce((s, c) => s + favTotal(c), 0); }
// 收藏的资产(手动):H3C 的 state.bastionAssets + JMS 各服务器资产里,带 favGroup/favorite 的;
// 给每个资产附加 bastionUrl(连接 origin),用于按连接分组。直接改真实对象,右键操作能持久化。
function favAssets() {
  const out = [];
  for (const a of state.bastionAssets) {
    if (a.favorite || a.favGroup) { a.bastionUrl = a.bastionUrl || state.bastionUrl || ''; out.push(a); }
  }
  for (const s of [...state.jmsServers, ...(bastionServers() || [])]) {
    for (const a of (s.assets || [])) {
      if (a.favorite || a.favGroup) { a._favServer = s; out.push(a); }
    }
  }
  return out;
}
// 把主机加入/移出收藏分组(改资产 favGroup + favorite,按来源持久化)
function setAssetFavGroup(a, path) {
  if (!path) return;
  a.favGroup = path; a.favorite = true;
  if (a._favServer) cacheJmsAssets(a._favServer, a._favServer.assets);
  else persistBastionAssets();
  renderSessionList(els.inputSessionSearch.value);
}
function unsetAssetFavGroup(a) {
  a.favGroup = ''; a.favorite = false;
  if (a._favServer) cacheJmsAssets(a._favServer, a._favServer.assets);
  else persistBastionAssets();
  renderSessionList(els.inputSessionSearch.value);
}

// 批量把一组主机加入某个收藏分组(选已有组 / 新建并加入);组列表只显示这批主机所属连接的分组
async function batchFavoriteAssets(assets) {
  if (!assets || !assets.length) return;
  const key = assetFavKey(assets[0]); // 批量主机同属一个连接(来自同一搜索)
  const addTo = (path) => { for (const a of assets) setAssetFavGroup(a, path); };
  const walk = (nodes, depth) => {
    const out = [];
    for (const n of nodes) {
      out.push({ label: `${'　'.repeat(depth)}📁 ${n.name}`, action: () => addTo(favGroupPath(n.id)) });
      out.push(...walk(n.children, depth + 1));
    }
    return out;
  };
  const items = [];
  const treeItems = walk(favGroupTree(key), 0);
  if (treeItems.length) items.push(...treeItems);
  else items.push({ label: '(还没有收藏分组,先新建一个)', action: () => {} });
  items.push({ separator: true });
  items.push({ label: '➕ 新建收藏分组并加入…', action: () => showPrompt({
    title: '新建收藏分组', label: '分组名称', value: '', password: false,
    onOk: (name) => { createFavGroup(name, null, key).then((id) => { if (id != null) addTo(favGroupPath(id)); }); },
  }) });
  showCtxMenu(140, 90, items);
}

function makeBastionAssetItem(a) {
  const item = document.createElement('div');
  const sshOk = bastionAssetSupportsSsh(a);
  const protoLabels = bastionProtoLabels(a);
  item.className = 'asset-item jms-asset-item' + (a.favorite ? ' bastion-fav' : '') + (sshOk ? '' : ' asset-nonssh');
  const acctHint = (a.accounts && a.accounts.length) ? a.accounts.join('/') : (a.recentAccount || '');
  // 非 SSH 资产的入口文案跟着「本机有没有 H3C 客户端」走(装了 = 交给它打开)
  const nonSshEntry = bastionNonSshEntry(a, state.h3cClient.installed);
  item.title = `双击${sshOk ? '连 SSH' : nonSshEntry.title} → ${a.ip}${acctHint ? '(' + acctHint + ')' : ''}${a.dir ? '\n目录: ' + a.dir : ''}${a.favorite ? '\n⭐ 收藏设备' : ''}${sshOk ? '' : '\n协议: ' + protoLabels.join('/') + (state.h3cClient.installed ? '(交给 H3C 客户端打开)' : '(Polaris 只能打开 SSH/SFTP 终端)')}`;
  const icon = document.createElement('span');
  icon.className = 'icon';
  icon.textContent = a.favorite ? '⭐' : '🖥';
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = a.name;
  const addr = document.createElement('span');
  addr.className = 'addr jms-a-addr';
  addr.textContent = a.ip || '';
  item.appendChild(icon);
  item.appendChild(name);
  item.appendChild(addr);
  // 非 SSH 资产标出真实协议(RDP/Web):不标的话双击后只能看到一句“不支持”,
  // 列表里也分不出哪些能连、哪些不能
  if (!sshOk) {
    const badge = document.createElement('span');
    badge.className = 'asset-proto';
    badge.textContent = protoLabels.join('/') || '?';
    item.appendChild(badge);
  }
  item.addEventListener('dblclick', () => bastionConnect(a));
  item.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const items = sshOk
      ? [{ label: `🔗 连接 SSH`, action: () => bastionConnect(a) }]
      : [{ label: nonSshEntry.menu, action: () => bastionConnect(a) }];
    const accts = (a.accounts || []).filter(Boolean);
    if (sshOk && accts.length > 1) {
      items.push({ label: '账号', separatorLabel: true });
      for (const un of accts) items.push({ label: `🔑 ${un}`, action: () => bastionConnect(a, un) });
    }
    if (a.webUrl) {
      items.push({ separator: true });
      items.push({ label: '🌐 用系统浏览器打开', action: () => openExternalUrl(a.webUrl) });
    }
    if (sshOk) {
      items.push({ separator: true });
      items.push({ label: '🔌 断开连接', action: () => bastionDisconnect(a) });
      items.push({ separator: true });
      items.push({ label: '📁 打开 SFTP', action: () => bastionConnect(a, null, 'ssh', true) });
    }
    items.push({ separator: true });
    // 手动收藏:加入分组 / 移出收藏
    if (a.favorite || a.favGroup) {
      items.push({ label: '⭐ 移出收藏', action: () => unsetAssetFavGroup(a) });
      items.push({ label: '⭐ 加入收藏分组', separatorLabel: true });
    } else {
      items.push({ label: '⭐ 加入收藏分组', separatorLabel: true });
    }
    // 展平本资产所属连接的手动收藏分组(含子组,带缩进)供选择;空则提示先建组
    const flat = [];
    const aKey = assetFavKey(a);
    const walk = (nodes, depth) => {
      for (const n of nodes) {
        flat.push({ label: `${'　'.repeat(depth)}📁 ${n.name}`, action: () => setAssetFavGroup(a, favGroupPath(n.id)) });
        walk(n.children, depth + 1);
      }
    };
    walk(favGroupTree(aKey), 0);
    if (!flat.length) flat.push({ label: '(还没有收藏分组,点组头右键可新建)', action: () => {} });
    items.push(...flat);
    items.push({ separator: true });
    items.push({ label: '➕ 新建收藏分组…', action: () => showPrompt({
      title: '新建收藏分组', label: '分组名称', value: '', password: false,
      onOk: (name) => createFavGroup(name, null, aKey),
    }) });
    items.push({ separator: true });
    items.push({ label: '🔄 刷新资产', action: () => triggerBastionFullFetch() });
    showCtxMenu(e.clientX, e.clientY, items);
  });
  // 拖放到收藏分组:资产行可拖(普通会话行同款),收藏组头可投放
  item.draggable = true;
  item.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData('text/plain', 'bastion-fav:' + (a.devId || a.name + a.ip) + '|' + (a.name || ''));
    e.dataTransfer.effectAllowed = 'move';
    item.classList.add('dragging');
  });
  item.addEventListener('dragend', () => item.classList.remove('dragging'));
  return item;
}

// 左侧堡垒机分组下显示"已保存的堡垒机连接"(配置弹窗创建的),点击即在右侧浏览器打开
function renderBastionSavedSessions(container, f) {
  const saved = bastionServers();
  if (!saved.length) return;
  // 首次有已保存连接时自动展开「已保存堡垒机连接」子区:连接项可见,右键才能编辑/管理
  // (用户手动折叠后置位,之后尊重用户选择不再强制展开)
  if (!state.bastionSavedAutoExpanded) {
    state.bastionSavedAutoExpanded = true;
    state.collapsedBastionSaved = false;
  }
  const kw = (f || '').toLowerCase();
  // 连接本身(名称/URL)命中,或其已加载资产(名称/IP/地址/账号)命中,才显示
  const list = saved.filter((s) => {
    if (!kw) return true;
    if (((s.name || '').toLowerCase().includes(kw)) || ((s.url || '').toLowerCase().includes(kw))) return true;
    return (s.assets || []).some((a) => bastionAssetMatch(a, kw));
  });
  if (!list.length) return;
  // 已保存堡垒机连接:默认折叠(登录后不自动展开);搜索时忽略折叠直接展示命中项
  const savedCollapsed = !!state.collapsedBastionSaved && !kw;
  container.appendChild(makeSectionHead(`🛡 已保存堡垒机连接(${list.length})`, savedCollapsed,
    () => { state.collapsedBastionSaved = !state.collapsedBastionSaved; renderSessionList(els.inputSessionSearch.value); }, []));
  if (savedCollapsed) return;
  for (const s of list) {
    const item = document.createElement('div');
    item.className = 'asset-item jms-asset-item bastion-saved-item';
    item.title = `${s.name || s.url}\n${s.url}${s.account ? ' · ' + s.account : ''}\n点击加载/收起资产;右键可编辑/拉取资产/断开/删除`;
    const icon = document.createElement('span');
    icon.className = 'icon';
    icon.textContent = '🛡';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = s.name || s.url;
    const addr = document.createElement('span');
    addr.className = 'addr jms-a-addr';
    addr.textContent = s.url.replace(/^https?:\/\//, '').replace(/\/+$/, '');
    // 徽标:资产数 + 活动连接数(🔗 n,有连接时提示可右键断开);dataset 供连接状态变化时局部刷新
    const liveN = bastionSavedConnCount(s);
    // H3C 站点无 REST 资产(s.assets 恒空),计数来自右侧浏览器捕获的 state.bastionAssets
    const h3cN = isH3CSavedConn(s) ? state.bastionAssets.length : 0;
    const badge = document.createElement('span');
    badge.className = 'bastion-saved-badge' + (liveN ? ' has-live' : '');
    badge.dataset.conn = s.id;
    badge.textContent = (s.assets && s.assets.length ? `(${s.assets.length})` : (s.assetsLoading ? '加载中…' : (h3cN ? `(${h3cN})` : ''))) + (liveN ? ` 🔗${liveN}` : '');
    item.appendChild(icon);
    item.appendChild(name);
    item.appendChild(addr);
    item.appendChild(badge);
    // 单击:展开/收起资产列表(懒加载 JumpServer 资产)
    item.addEventListener('click', () => {
      if (s.assetsExpanded) {
        s.assetsExpanded = false;
        renderSessionList(els.inputSessionSearch.value);
        return;
      }
      s.assetsExpanded = true;
      renderSessionList(els.inputSessionSearch.value);
      bastionLoadSavedAssets(s); // 异步拉资产,完成后重渲染
    });
    // 双击:打开右侧浏览器加载该堡垒机
    item.addEventListener('dblclick', () => { openBastionPanel(); bastionSelectServer('B:' + s.id); });
    // 右键:编辑 / 拉取资产 / 删除。资产来源按站点类型分流:
    //   JMS 站点 → REST 拉取(bastionLoadSavedAssets);H3C 站点 → webview 捕获(手动全量拉)。
    item.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const menu = [
        { label: '✏️ 编辑连接', action: () => bastionCfgEdit(s.id) },
      ];
      if (isH3CSavedConn(s)) {
        menu.push({ label: '🔄 拉取资产', action: () => {
          openBastionPanel();
          // webview 已在目标站点:不再 loadBastion 重载 —— 重载会打断已登录会话/SPA,
          // 重载后若回到登录页或钩子没跟上,左侧资产就拉不回来。直接对当前页面拉全量。
          let cu = '';
          try { if (els.bastionWebview && els.bastionWebview.getURL && els.bastionWebview.getURL()) cu = els.bastionWebview.getURL(); } catch { /* ignore */ }
          const onSite = !!(s.url && bastionOrigin(s.url) && bastionOrigin(s.url) === bastionOrigin(cu));
          if (onSite) {
            setTimeout(manualBastionPull, 300); // 页面稳定,立即拉
          } else {
            bastionSelectServer('B:' + s.id); // 空白/别的站:加载目标站点后再拉
            setTimeout(manualBastionPull, 1500);
          }
        } });
      } else {
        menu.push({ label: '🔄 拉取资产', action: () => { s.assetsExpanded = true; s.assets = null; s.assetsLoadFailed = false; s.assetsLoadError = ''; bastionLoadSavedAssets(s); } });
      }
      menu.push({ label: '🔌 断开连接', action: () => disconnectBastionSavedConn(s) });
      menu.push({ label: '🗑 删除连接', danger: true, action: () => bastionRemoveTab(s.id) });
      showCtxMenu(e.clientX, e.clientY, menu);
    });
    container.appendChild(item);
    // 展开状态:连接下方渲染资产主机列表(按主机分组归类)
    if (s.assetsExpanded) {
      const assetsWrap = document.createElement('div');
      assetsWrap.className = 'bastion-saved-assets';
      if (s.assets && s.assets.length) {
        // 按主机分组(nodes 全部节点)归类:一个资产可属多个节点 → 在每个所属组都出现;
        // 无 nodes → 未分组。badge 显示的是去重资产总数。搜索时按名称/IP/账号过滤资产。
        const groups = new Map();
        for (const a of (kw ? s.assets.filter((x) => bastionAssetMatch(x, kw)) : s.assets)) {
          const nodeNames = (a.nodes && a.nodes.length)
            ? a.nodes.map((n) => n.name).filter(Boolean)
            : [a.dir || '__ungrouped__'];
          if (!nodeNames.length) nodeNames.push('__ungrouped__');
          for (const g of nodeNames) {
            if (!groups.has(g)) groups.set(g, []);
            groups.get(g).push(a);
          }
        }
        for (const [g, arr] of groups) {
          const gkey = 'saved:' + s.id + ':' + (g || '__ungrouped__');
          if (kw) state.bastionSavedGroupsExpanded.add(gkey); // 搜索命中 → 自动展开并记住(不然搜到了却看不见)
          const gExpanded = state.bastionSavedGroupsExpanded.has(gkey);
          {
            const onCtx = (e) => {
              e.preventDefault();
              showCtxMenu(e.clientX, e.clientY, [{ label: '🔗 批量连接', action: () => batchSavedAssetConnect(s, arr) }]);
            };
            const ghead = makeBastionGroupHead(g === '__ungrouped__' ? `🗂 未分组(${arr.length})` : `📁 ${g}(${arr.length})`, gkey, { onContextMenu: onCtx, forceExpand: gExpanded });
            assetsWrap.appendChild(ghead);
          }
          if (!gExpanded) continue; // 默认折叠:只显示分组头(点三角才逐个展开,资产多时不刷屏)
          for (const a of arr) {
            const row = document.createElement('div');
            row.className = 'asset-item jms-asset-item';
            row.title = `双击连 SSH → ${a.address || a.ip}`;
            const ic = document.createElement('span');
            ic.className = 'icon';
            ic.textContent = '🖥';
            const nm = document.createElement('span');
            nm.className = 'name';
            nm.textContent = a.name;
            const ad = document.createElement('span');
            ad.className = 'addr jms-a-addr';
            ad.textContent = a.address || a.ip || '';
            row.appendChild(ic);
            row.appendChild(nm);
            row.appendChild(ad);
            // 双击:通过该堡垒机连 SSH(复用 JMS 复合用户名走 KoKo 网关);
            // 未登录时自动用保存的账号密码登录(不必手动刷新)
            row.addEventListener('dblclick', async () => {
              const jmsServer = {
                id: 'saved-' + s.id, name: s.name, baseUrl: s.url,
                sshHost: s.sshHost || (() => { try { return new URL(s.url).hostname; } catch { return ''; } })(),
                sshPort: s.sshPort || 2222,
                account: s.account || '', password: s.password || '', token: s.token || null, user: s.user || null,
              };
              if (!jmsServer.token) {
                setStatus(`正在登录「${s.name}」…`, 'var(--accent)');
                try {
                  const pw = await decryptSecret(s.password || '');
                  if (!s.account || !pw) {
                    setStatus(`「${s.name}」未配置账号密码,无法登录`, 'var(--red)');
                    return;
                  }
                  const lg = await window.api.jmsLogin({ baseUrl: s.url, username: s.account, password: pw });
                  if (!lg.ok || !lg.token) {
                    setStatus(`登录「${s.name}」失败: ${lg.error || '未知错误'}`, 'var(--red)');
                    return;
                  }
                  jmsApplyLogin(s, lg); // 存回连接,后续直接可用
                  jmsApplyLogin(jmsServer, lg);
                } catch (e) {
                  setStatus(`登录「${s.name}」失败: ${e.message}`, 'var(--red)');
                  return;
                }
              }
              await bastionConnectAsset(s, a); // 不经过 jmsFind(该连接不在 state.jmsServers)
            });
            assetsWrap.appendChild(row);
          }
        }
      } else if (s.assetsLoading) {
        assetsWrap.textContent = '加载资产中…';
      } else if (s.assetsLoadFailed) {
        assetsWrap.textContent = s.assetsLoadError
          ? `资产加载失败: ${s.assetsLoadError}`
          : '资产加载失败(确认站点为 JumpServer 且账号可登录)';
      } else if (isH3CSavedConn(s)) {
        // H3C 站点资产来自右侧浏览器 webview 捕获(state.bastionAssets),按业务目录分组
        // 直接渲染在这个连接下面(与 JMS 连接一致),而不是只放单独的「🌐 H3C 堡垒机」区块。
        // 资产只对"当前浏览的站点"有效(state.bastionAssets 是单站点内存缓存):
        // 非当前站点不能拿它冒充 —— 否则展开别的 H3C 连接会误报"未捕获到资产/登录失效"
        const isCurrentSite = !state.bastionUrl || bastionOrigin(s.url) === state.bastionUrl;
        const mine = isCurrentSite ? state.bastionAssets : [];
        const h3cList = kw ? mine.filter((a) => bastionAssetMatch(a, kw)) : mine;
        if (h3cList.length) {
          const dirMap = new Map();
          for (const a of h3cList) {
            const groups = (a.dirs && a.dirs.length) ? a.dirs : [a.dir || '__ungrouped__'];
            for (const g of groups) {
              if (!dirMap.has(g)) dirMap.set(g, []);
              dirMap.get(g).push(a);
            }
          }
          const dirArr = [...dirMap.entries()].sort((x, y) => {
            if (!x[0] || x[0] === '__ungrouped__') return 1;
            if (!y[0] || y[0] === '__ungrouped__') return -1;
            return String(x[0]).localeCompare(String(y[0]), 'zh');
          });
          for (const [g, arr] of dirArr) {
            const gkey = 'saved:' + s.id + ':h3c:' + (g || '__ungrouped__');
            if (kw) state.bastionSavedGroupsExpanded.add(gkey);
            const gExpanded = state.bastionSavedGroupsExpanded.has(gkey);
            const label = (!g || g === '__ungrouped__') ? `🗂 未分组(${arr.length})` : `📁 ${g}(${arr.length})`;
            assetsWrap.appendChild(makeBastionGroupHead(label, gkey, { forceExpand: gExpanded }));
            if (!gExpanded) continue;
            for (const a of arr) assetsWrap.appendChild(makeBastionAssetItem(a));
          }
        } else if (!isCurrentSite) {
          assetsWrap.textContent = '资产按站点加载:该连接不是当前浏览的站点。右键本行「🔄 拉取资产」会切到该站点并拉取'
            + (state.bastionUrl ? `(当前:${String(state.bastionUrl).replace(/^https?:\/\//, '')})` : '');
        } else {
          assetsWrap.textContent = '未捕获到资产:请在右侧浏览器完成登录与双因素认证,通过后资产自动捕获;或点「🔄 拉取资产」立即同步'
            + (bastionDiagHint ? ` [${bastionDiagHint}]` : '');
        }
      } else {
        assetsWrap.textContent = '点击连接行加载资产…';
      }
      container.appendChild(assetsWrap);
    }
  }
}

// 通过已保存堡垒机连接连某资产 SSH(复用 JMS 复合用户名走 KoKo 网关)。
// 不经过 jmsFind:该连接存于 bastionServers,不在 state.jmsServers。
async function bastionConnectAsset(bastionServer, asset, accountName, opts) {
  const s = bastionServer;
  if (!s) return;
  // token 过期/未登录 → 用保存的账号密码自动重登（保存连接的地址在 s.url）
  if (!(await ensureJmsLogin(s, s.url))) { alert(jmsNeedLoginMsg(s)); return; }
  const protocol = (asset.protocols && asset.protocols[0] && asset.protocols[0].name) || 'ssh';
  const account = accountName || (asset.accounts && asset.accounts[0] && asset.accounts[0].username) || 'root';
  const jmsUser = (s.user && s.user.username) || s.account || 'admin';
  const username = `${jmsUser}@${protocol}@${account}@${asset.address}`;
  const sshHost = s.sshHost || (() => { try { return new URL(s.url).hostname; } catch { return ''; } })();
  // 密码是 safeStorage 密文(enc:v1:),连接前必须解密——否则 KoKo 收到密文 → 认证失败
  const password = await decryptSecret(s.password || '');
  // 保存了密码但本机解不开(跨平台密文)→ 直接拦截,让用户先重输,别把空密码发去认证
  if (!password && s.password && s.password.startsWith('enc:v1:')) {
    alert(`「${s.name}」保存的密码无法在本机解密(可能由其他平台加密),请先右键连接→「✏️ 编辑连接」重新输入密码`);
    return;
  }
  const session = {
    id: `jms-${++state.jmsSeq}`,
    name: asset.name,
    host: sshHost,
    port: s.sshPort || 2222,
    username,
    password,
    encoding: 'utf8',
    tag_color: '',
    jmsKey: `saved-${s.id}|${asset.address}|${account}`,
    displayHost: asset.address || asset.ip || '',
    displayPort: (asset.protocols && asset.protocols[0] && asset.protocols[0].port) || 22,
  };
  connectToServer(session, opts);
  if (!(opts && opts.background)) setStatus(`连接 ${asset.name}(${account})…`, 'var(--accent)');
}

// H3C Shterm 站点:URL 含 /shterm 或配置类型为 h3c。这类站点没有 JumpServer REST API,
// 资产由右侧浏览器登录后从网页捕获(见「🌐 H3C 堡垒机」区块),不走 jmsLogin/jmsAssets。
function isH3CSavedConn(s) {
  return !!(s && (s.type === 'h3c' || (s.url && /\/shterm/.test(s.url))));
}

// 懒加载已保存堡垒机的资产:用保存的账号登录 JumpServer 拉资产列表
// 失败时把真实原因存进 s.assetsLoadError,界面显示具体错误(原来只显示笼统的
// "确认站点为 JumpServer…",登录失败的具体原因被吞了没法排查)。
async function bastionLoadSavedAssets(s) {
  if (s.assetsLoading) return;
  // H3C 站点没有 JMS REST 接口:这里调 jmsLogin 会用 H3C 地址拼出
  // {url}/login/api/v1/authentication/auth/ → H3C 返回 HTTP 401。直接提示走右侧浏览器捕获。
  if (isH3CSavedConn(s)) {
    s.assetsLoading = false;
    s.assetsLoadFailed = false;
    s.assetsLoadError = '';
    renderSessionList(els.inputSessionSearch.value);
    setStatus('H3C 资产由右侧浏览器登录后捕获', 'var(--accent)');
    return;
  }
  s.assetsLoading = true;
  s.assetsLoadError = '';
  renderSessionList(els.inputSessionSearch.value);
  const fail = (msg) => {
    s.assetsLoadFailed = true;
    s.assetsLoadError = msg;
    s.assetsLoading = false;
    renderSessionList(els.inputSessionSearch.value);
  };
  try {
    // 已有 token 直接用;否则用保存的账号密码登录
    if (!s.token) {
      const pw = await decryptSecret(s.password || '');
      if (!s.account) { fail('未配置账号,无法登录'); return; }
      if (!pw) {
        fail((s.password && s.password.startsWith('enc:v1:'))
          ? '保存的密码无法在本机解密(密文可能由其他平台加密),请右键该连接→「✏️ 编辑连接」重新输入密码'
          : '未配置密码,无法登录');
        return;
      }
      const lg = await window.api.jmsLogin({ baseUrl: s.url, username: s.account, password: pw });
      // MFA 双因素账号:弹验证码输入框,输对后完成登录再拉资产(复用 jms:mfa 链路)
      if (lg && lg.mfaRequired) {
        s.assetsLoading = false;
        s.assetsLoadError = '';
        renderSessionList(els.inputSessionSearch.value);
        promptJmsMfa(s, {
          cookie: lg.cookie, challengeUrl: lg.challengeUrl,
          choices: lg.choices, username: s.account, password: pw,
        });
        return;
      }
      if (!lg || !lg.ok || !lg.token) { fail((lg && lg.error) || '登录失败'); return; }
      jmsApplyLogin(s, lg);
    }
    // 增量:已缓存账号的主机跳过详情(登录自动刷新);结果缓存到 SQLite(整批覆盖删消失主机)
    const r = await window.api.jmsAssets({ baseUrl: s.url, token: s.token, cachedById: jmsCachedById(s) });
    if (r && r.ok && r.assets) {
      s.assets = r.assets || [];
      cacheJmsAssets(s, s.assets);
      s.assetsLoadFailed = false;
    } else {
      // token 过期是常见原因:清掉,下次自动重新登录
      if (r && /401|403|未登录|invalid token|expired/i.test(r.error || '')) s.token = null;
      fail((r && r.error) || '资产列表为空');
    }
  } catch (e) { fail((e && e.message) || String(e)); }
  s.assetsLoading = false;
  renderSessionList(els.inputSessionSearch.value);
}

// 已保存堡垒机登录遇到 MFA 双因素:弹验证码输入框,输对后完成登录(登录态写回 s.token,
// 再重走 bastionLoadSavedAssets 拉资产);验证码错了重弹让用户重输,取消则恢复原状。
function promptJmsMfa(s, { cookie, challengeUrl, choices, username, password }) {
  const mfaType = (choices && choices[0]) || 'otp';
  const attempt = () => {
    showPrompt({
      title: `「${s.name}」双因素验证`,
      label: '该账号开启了双因素认证,请输入验证码(OTP/动态码)', value: '', password: false,
      onOk: (code) => {
        code = (code || '').trim();
        if (!code) { setStatus('未输入验证码', 'var(--red)'); attempt(); return; }
        setStatus(`验证「${s.name}」…`, 'var(--accent)');
        window.api.jmsMfa({
          baseUrl: s.url, cookie, challengeUrl, type: mfaType, code, username, password,
        }).then((r) => {
          if (r && r.ok && r.token) {
            jmsApplyLogin(s, r);
            s.assetsLoadFailed = false; s.assetsLoadError = '';
            setStatus(`「${s.name}」登录成功`, 'var(--green)');
            bastionLoadSavedAssets(s); // 已有 token,重走直接拉资产
          } else {
            setStatus(`验证失败: ${(r && r.error) || '未知错误'}`, 'var(--red)');
            attempt(); // 验证码错了,再弹一次重输
          }
        }).catch((e) => {
          setStatus(`验证异常: ${(e && e.message) || e}`, 'var(--red)');
          attempt();
        });
      },
    });
  };
  attempt();
}

// 「收起全部分组」的纯状态部分:把收藏/业务根/根目录/全部业务目录/收藏子组都加入折叠。
// 不渲染(登录成功等场景直接复用,由调用方决定何时 renderSessionList)。
function collapseBastionGroupsState() {
  const s = state.bastionDirCollapsed;
  s.add('__fav__');
  s.add('__ungrouped__');
  for (const a of state.bastionAssets) {
    (a.dirs || []).forEach((d) => { if (d) s.add(d); });
    if (a.dirPath && a.dirPath[0]) s.add('__root__' + a.dirPath[0]);
    if (a.dirPath && a.dirPath.length === 1) s.add('__rootdev__' + a.dirPath[0]);
    if (a.favorite && a.favGroup && a.favGroup.indexOf('undefined') !== 0) {
      const parts = String(a.favGroup).split('/');
      let p = '';
      for (const seg of parts) { p = p ? p + '/' + seg : seg; s.add('__fav__' + p); }
    }
  }
  // 标记"分组已初始化":避免首渲染逻辑再跑一次(结果相同,省一次遍历)
  state.bastionDirsInit = true;
}

// JMS 服务器的节点分组默认折叠(登录成功后调用):key 与 renderJmsInSessionList 一致
function collapseJmsGroupsState(s) {
  if (!s || !s.id) return;
  const col = state.bastionDirCollapsed;
  col.add('jms:' + s.id + ':__ungrouped__');
  for (const a of (s.assets || [])) {
    for (const n of (a.nodes || [])) if (n && n.name) col.add('jms:' + s.id + ':' + n.name);
  }
}

// 「收起全部分组」:把收藏/业务根/根目录/全部业务目录/收藏子组都加入折叠
// (保留 H3C 区块展开,只看各分组头,避免一屏刷出几百台)
function collapseAllBastionGroups() {
  collapseBastionGroupsState();
  state.bastionSavedGroupsExpanded.clear(); // 已保存连接下的资产分组也一起收起(默认就是折叠)
  renderSessionList(els.inputSessionSearch.value);
}

// 会话列表里的"🌐 H3C 堡垒机"资产区:
// 空搜索 → 按目录分组展示(⭐收藏置顶 + 业务目录组,可折叠);有搜索词 → 平铺匹配项(性能考虑)
function renderBastionInSessionList(container, f) {
  const all = state.bastionAssets;
  const kw = (f || '').toLowerCase();
  // 搜索:按 名称/IP/账号 过滤;空搜索 = 全显示;空格分隔多关键词
  const list = all.filter((a) => bastionAssetMatch(a, kw));
  if (!list.length) return;
  const favCount = all.filter((a) => a.favorite).length;
  // 设备总数不含收藏:收藏主机单独在 ⭐收藏 区块展示(下面分组+主机),不重复计入总数
  const nonFavCount = all.length - favCount;
  // 当前 H3C 站点对应的已保存堡垒机连接(按 origin 匹配):存在则区块头右键可「编辑连接」
  const curConn = (state.bastionUrl && bastionServers().find((s) => s && s.url && bastionOrigin(s.url) === bastionOrigin(state.bastionUrl))) || null;
  container.appendChild(makeSectionHead(`🌐 H3C 堡垒机(${kw ? list.length : nonFavCount}${kw ? '/' + all.length : ''}${state.bastionGrouping ? ' ·分组中…' : ''})`, state.bastionCollapsed,
    () => { state.bastionCollapsed = !state.bastionCollapsed; renderSessionList(els.inputSessionSearch.value); },
    [
      ...(curConn ? [{ label: '✏️ 编辑连接', action: () => bastionCfgEdit(curConn.id) }] : []),
      { label: '🔗 批量连接全部', action: () => batchBastionConnect(list) },
      ...(kw ? [{ label: `⭐ 收藏搜索到的 ${list.length} 台…`, action: () => batchFavoriteAssets(list) }] : []),
      { label: '🧹 收起全部分组', action: () => collapseAllBastionGroups() },
      { label: '🔄 拉取全部资产', action: manualBastionPull },
      { label: '📤 导出诊断包', action: () => exportBastionDiag() },
      { label: '🔌 断开全部堡垒机连接', action: () => disconnectBastionAll() },
    ]));
  if (state.bastionCollapsed) return;
  if (kw) {
    // 搜索:平铺匹配项;顶部给"批量收藏"快捷按钮(把搜索到的 N 台加入收藏分组)
    if (list.length) {
      const bar = document.createElement('div');
      bar.className = 'bastion-search-bar';
      bar.style.cssText = 'display:flex;gap:8px;align-items:center;padding:4px 10px;font-size:12px;color:var(--text-dim);';
      const btn = document.createElement('button');
      btn.className = 'btn-mini';
      btn.textContent = `⭐ 批量收藏这 ${list.length} 台…`;
      btn.title = '把搜索到的全部主机加入一个收藏分组(可新建)';
      btn.addEventListener('click', () => batchFavoriteAssets(list));
      bar.appendChild(btn);
      container.appendChild(bar);
    }
    for (const a of list) container.appendChild(makeBastionAssetItem(a));
    return;
  }
  // ---- 空搜索:分组展示 ----
  // 设备可属多个业务目录(与网页一致):按 dirs(全部所属目录)分组,同一设备出现在每个所属组。
  const dirs = [];
  const map = new Map();
  for (const a of all) {
    if (a.favorite) continue; // M4:收藏设备只出现在 ⭐收藏 置顶组,目录组/未分组不再重复渲染
    const groups = (a.dirs && a.dirs.length) ? a.dirs : [a.dir || ''];
    for (const dn of groups) {
      if (!map.has(dn)) map.set(dn, []);
      map.get(dn).push(a);
    }
  }
  for (const [d, arr] of map) dirs.push({ dir: d, assets: arr });
  // 排序:有目录的按目录名 → 未分组最后
  dirs.sort((x, y) => {
    if (!x.dir) return 1;
    if (!y.dir) return -1;
    return x.dir.localeCompare(y.dir, 'zh');
  });
  // 业务目录分组:有资产的目录(flat map)全部渲染,不漏(树 path 长度/空标记因堡垒机版本而异,
  // 不能拿树过滤有资产的目录)。层级:按资产的 dirPath[0](业务根,如"中华人寿大连IDC")分组,
  // 根作父级、其下目录缩进;无 dirPath 的目录平铺。树缺失也能工作(靠 dirPath 而非 tree)。
  const groupKeys = dirs.filter((g) => g.dir && g.dir !== '__fav__');
  const ungrouped = dirs.find((g) => !g.dir);
  const dirRoot = new Map(); // 目录名 → 业务根(取该目录任一资产的 dirPath[0])
  const roots = new Map();   // 业务根 → [目录名]
  const rootLevel = new Map(); // 业务根 → [根级设备](dir === 业务根名,直接在根下,非子目录)
  const rootless = [];       // 无业务根的目录名(平铺)
  for (const g of groupKeys) {
    const sample = (g.assets || []).find((a) => a.dirPath && a.dirPath[0]);
    if (sample) {
      const r = sample.dirPath[0];
      if (g.dir === r) {
        // 根目录组(get-all 查询返回全部设备,dir 都含根):只保留"仅根目录"的设备(无任何子目录),
        // 其余设备已在其子目录分组里 —— 根下不再重复展示,消除"中华人寿大连IDC 出现两次"
        if (!rootLevel.has(r)) rootLevel.set(r, []);
        for (const a of g.assets) {
          const hasSub = (a.dirs || []).some((d) => d && d !== r);
          if (!hasSub) rootLevel.get(r).push(a);
        }
        continue;
      }
      dirRoot.set(g.dir, r);
      if (!roots.has(r)) roots.set(r, []);
      roots.get(r).push(g.dir);
    } else rootless.push(g.dir);
  }
  // 只含根级设备、没有子目录的业务根也要渲染(否则这些设备被漏掉)
  for (const r of rootLevel.keys()) if (!roots.has(r)) roots.set(r, []);
  // 根计数必须按设备去重:设备可属多个子目录,直接求和会把重叠设备重复计数(871 → 2066)。
  // 同时包含根级设备(dir=业务根名,非子目录),总数 = 该业务根下全部主机。
  const rootTotal = (r) => {
    const seen = new Set();
    let n = 0;
    for (const dn of (roots.get(r) || [])) {
      for (const a of (map.get(dn) || [])) {
        const k = a.devId || a.name + a.ip;
        if (!seen.has(k)) { seen.add(k); n++; }
      }
    }
    for (const a of (rootLevel.get(r) || [])) {
      const k = a.devId || a.name + a.ip;
      if (!seen.has(k)) { seen.add(k); n++; }
    }
    return n;
  };
  const collectRootAssets = (r) => {
    const seen = new Set();
    const out = [];
    for (const dn of (roots.get(r) || [])) {
      for (const a of (map.get(dn) || [])) {
        const k = a.devId || a.name + a.ip;
        if (!seen.has(k)) { seen.add(k); out.push(a); }
      }
    }
    for (const a of (rootLevel.get(r) || [])) {
      const k = a.devId || a.name + a.ip;
      if (!seen.has(k)) { seen.add(k); out.push(a); }
    }
    return out;
  };
  // 首次渲染分组视图:所有目录/收藏分组默认折叠(左侧分组收起,展开才看资产)
  if (!state.bastionDirsInit && !kw) {
    state.bastionDirsInit = true;
    for (const r of roots.keys()) state.bastionDirCollapsed.add('__root__' + r);
    for (const g of groupKeys) state.bastionDirCollapsed.add(g.dir);
    state.bastionDirCollapsed.add('__ungrouped__');
  }
  // 收藏组(置顶,独立分组,可折叠;手动收藏分组树 + 用户把主机放入分组,不依赖 H3C webview 收藏夹)
  // 始终显示(即便空),让"新建收藏分组"入口一直可见;空时给提示
  const favs = favAssets();
  {
    const collapsed = state.bastionDirCollapsed.has('__fav__');
    container.appendChild(makeSectionHead(`⭐ 收藏(${favs.length})`, collapsed,
      () => { collapsed ? state.bastionDirCollapsed.delete('__fav__') : state.bastionDirCollapsed.add('__fav__'); renderSessionList(els.inputSessionSearch.value); },
      [
        { label: '🔗 批量连接', action: () => batchBastionConnect(favs) },
        { separator: true },
        { label: '➕ 新建收藏分组…', action: () => showPrompt({ title: '新建收藏分组', label: '分组名称', value: '', password: false, onOk: (name) => createFavGroup(name, null, state.bastionUrl || '') }) },
      ]));
    if (!collapsed) {
      // 收藏按连接(origin)隔离:每个连接一个子区,区内再按手动分组展示
      const byKey = new Map();
      for (const a of favs) {
        const k = assetFavKey(a);
        if (!byKey.has(k)) byKey.set(k, []);
        byKey.get(k).push(a);
      }
      const keys = new Set([...byKey.keys(), ...state.bastionFavGroups.map((g) => g.bastion_key).filter(Boolean)]);
      const renderFavNode = (nodes, path, depth, key) => {
        for (const child of nodes) {
          const gk = '__fav__' + (path ? path + '/' : '') + child.name;
          const gCollapsed = state.bastionDirCollapsed.has(gk);
          const childPath = (path ? path + '/' : '') + child.name;
          const head = makeSectionHead(`📁 ${child.name}(${favTotal(child)})`, gCollapsed,
            () => { gCollapsed ? state.bastionDirCollapsed.delete(gk) : state.bastionDirCollapsed.add(gk); renderSessionList(els.inputSessionSearch.value); },
            [
              { label: '🔗 批量连接', action: () => batchBastionConnect(collectFavAssets(child)) },
              { separator: true },
              { label: '➕ 新建子分组…', action: () => showPrompt({ title: `在「${child.name}」下建子分组`, label: '子分组名称', value: '', password: false, onOk: (name) => createFavGroup(name, child.id, key) }) },
              { label: '✏️ 重命名…', action: () => showPrompt({ title: `重命名「${child.name}」`, label: '新名称', value: child.name, password: false, onOk: (name) => renameFavGroup(child.id, name) }) },
              { label: '🗑 删除分组', danger: true, action: () => { if (confirm(`删除收藏分组「${childPath}」及其中主机收藏吗?(不影响堡垒机里的主机)`) ) deleteFavGroup(child.id); } },
            ]);
          if (depth > 0) head.style.paddingLeft = (8 + depth * 14) + 'px';
          // 收藏组头可投放:把拖来的主机加入本组(只收同一连接的主机)
          head.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; head.classList.add('drag-over'); });
          head.addEventListener('dragleave', () => head.classList.remove('drag-over'));
          head.addEventListener('drop', (e) => {
            e.preventDefault(); head.classList.remove('drag-over');
            const dt = (e.dataTransfer && e.dataTransfer.getData('text/plain')) || '';
            if (!dt.startsWith('bastion-fav:')) return;
            const devId = dt.slice('bastion-fav:'.length).split('|')[0];
            const target = (byKey.get(key) || []).find((a) => (a.devId || a.name + a.ip) === devId);
            if (target) setAssetFavGroup(target, childPath);
          });
          container.appendChild(head);
          if (gCollapsed) continue;
          // 资产行也按组深度缩进,体现"收藏目录 → 主机"的层级(父组头已缩进,主机在组下再缩进一档)
          for (const a of child.assets) {
            const row = makeBastionAssetItem(a);
            row.style.paddingLeft = (10 + depth * 14 + 24) + 'px';
            container.appendChild(row);
          }
          renderFavNode(child.children, childPath, depth + 1, key);
        }
      };
      if (!keys.size) {
        // 空收藏:给清晰入口(右键主机"加入收藏分组"或直接新建)
        const empty = document.createElement('div');
        empty.className = 'bastion-fav-empty';
        empty.textContent = '还没有收藏分组。右键主机「加入收藏分组」,或';
        empty.style.cssText = 'padding:6px 10px;color:var(--text-dim);font-size:12px;cursor:pointer;';
        const link = document.createElement('span');
        link.textContent = '新建收藏分组';
        link.style.cssText = 'color:var(--accent);text-decoration:underline;';
        link.addEventListener('click', () => showPrompt({ title: '新建收藏分组', label: '分组名称', value: '', password: false, onOk: (name) => createFavGroup(name, null, state.bastionUrl || '') }));
        empty.appendChild(link);
        container.appendChild(empty);
      } else if (keys.size === 1) {
        // 只有一台堡垒机的收藏:直接列分组/主机,不再套一层「📁 站点(数)」
        const key = [...keys][0];
        const keyAssets = byKey.get(key) || [];
        const favRoot = favGroupTree(key);
        for (const a of keyAssets) placeAssetInFavTree(favRoot, a);
        renderFavNode(favRoot, '', 0, key);
        for (const a of (favRoot._loose || [])) container.appendChild(makeBastionAssetItem(a));
      } else {
        for (const key of keys) {
          const keyAssets = byKey.get(key) || [];
          const kk = '__favconn__' + key;
          const kCollapsed = state.bastionDirCollapsed.has(kk);
          const label = favKeyLabel(key) || '(未关联连接)';
          container.appendChild(makeSectionHead(`📁 ${label}(${keyAssets.length})`, kCollapsed,
            () => { kCollapsed ? state.bastionDirCollapsed.delete(kk) : state.bastionDirCollapsed.add(kk); renderSessionList(els.inputSessionSearch.value); },
            [
              { label: '🔗 批量连接', action: () => batchBastionConnect(keyAssets) },
              { separator: true },
              { label: '➕ 新建收藏分组…', action: () => showPrompt({ title: `在「${label}」下新建收藏分组`, label: '分组名称', value: '', password: false, onOk: (name) => createFavGroup(name, null, key) }) },
            ]));
          if (kCollapsed) continue;
          const favRoot = favGroupTree(key);
          for (const a of keyAssets) placeAssetInFavTree(favRoot, a);
          renderFavNode(favRoot, '', 0, key);
        }
      }
    }
  }
  // 按业务根分组渲染:根父级 → 其下目录缩进一级;无根的目录平铺(上下级缩进,不漏目录)
  for (const [r, dirNames] of roots) {
    const rk = '__root__' + r;
    const rCollapsed = state.bastionDirCollapsed.has(rk);
    container.appendChild(makeSectionHead(`📁 ${r}(${rootTotal(r)})`, rCollapsed,
      () => { rCollapsed ? state.bastionDirCollapsed.delete(rk) : state.bastionDirCollapsed.add(rk); renderSessionList(els.inputSessionSearch.value); },
      [{ label: '🔗 批量连接', action: () => batchBastionConnect(collectRootAssets(r)) }]));
    if (rCollapsed) continue;
    for (const dn of dirNames) {
      const assets = map.get(dn) || [];
      const collapsed = state.bastionDirCollapsed.has(dn);
      const head = makeSectionHead(`📁 ${dn}(${assets.length})`, collapsed,
        () => { collapsed ? state.bastionDirCollapsed.delete(dn) : state.bastionDirCollapsed.add(dn); renderSessionList(els.inputSessionSearch.value); },
        [{ label: '🔗 批量连接', action: () => batchBastionConnect(assets) }]);
      head.style.paddingLeft = (8 + 14) + 'px'; // 子目录缩进一级
      container.appendChild(head);
      if (collapsed) continue;
      for (const a of assets) container.appendChild(makeBastionAssetItem(a));
    }
    // 根级设备:直接在业务根下的主机(非任何子目录),浏览器里它们在根视图可见
    if (rootLevel.has(r)) {
      const rl = rootLevel.get(r);
      if (!rl.length) continue;
      const rlKey = '__rootdev__' + r;
      const rlCollapsed = state.bastionDirCollapsed.has(rlKey);
      // "根目录设备"不带业务根名 —— 根名已在父级显示,避免"中华人寿大连IDC 出现两次"
      const rlHead = makeSectionHead(`🗂 根目录设备(${rl.length})`, rlCollapsed,
        () => { rlCollapsed ? state.bastionDirCollapsed.delete(rlKey) : state.bastionDirCollapsed.add(rlKey); renderSessionList(els.inputSessionSearch.value); },
        [{ label: '🔗 批量连接', action: () => batchBastionConnect(rl) }]);
      rlHead.style.paddingLeft = (8 + 14) + 'px'; // 与子目录同级缩进
      container.appendChild(rlHead);
      if (!rlCollapsed) for (const a of rl) container.appendChild(makeBastionAssetItem(a));
    }
  }
  // 无业务根的目录:平铺
  for (const dn of rootless) {
    const assets = map.get(dn) || [];
    const collapsed = state.bastionDirCollapsed.has(dn);
    container.appendChild(makeSectionHead(`📁 ${dn}(${assets.length})`, collapsed,
      () => { collapsed ? state.bastionDirCollapsed.delete(dn) : state.bastionDirCollapsed.add(dn); renderSessionList(els.inputSessionSearch.value); },
      [{ label: '🔗 批量连接', action: () => batchBastionConnect(assets) }]));
    if (collapsed) continue;
    for (const a of assets) container.appendChild(makeBastionAssetItem(a));
  }
  // 未分组(目录请求未完成或该设备不在任何目录)
  if (ungrouped && ungrouped.assets.length) {
    const collapsed = state.bastionDirCollapsed.has('__ungrouped__');
    container.appendChild(makeSectionHead(`🗂 未分组(${ungrouped.assets.length}${state.bastionGrouping ? ',分组中…' : ''})`, collapsed,
      () => { collapsed ? state.bastionDirCollapsed.delete('__ungrouped__') : state.bastionDirCollapsed.add('__ungrouped__'); renderSessionList(els.inputSessionSearch.value); },
      [{ label: '🔗 批量连接', action: () => batchBastionConnect(ungrouped.assets) }]));
    if (!collapsed) for (const a of ungrouped.assets) container.appendChild(makeBastionAssetItem(a));
  }
}

// 通过堡垒机发起连接:主进程 h3c:accessUrl IPC(用 persist:bastion 会话 cookie 直连
// POST /shterm/api/deviceAccess/accessUrl;真实 H3C:请求 { misc, sessRemark, account, proto, dev }
// → 响应 { url: accessclient://... }),拿到后走和网页点击完全相同的解码+SSH 路径。
async function bastionConnect(asset, accountName, proto, openSftp, opts) {
  const dev = asset.devId || asset.id || '';
  if (!dev) { alert('该资产缺少设备 ID,无法发起连接'); return; }
  // 非 SSH 资产(RDP / 存储 Web 客户端)在终端里根本打不开:装了就交给 H3C 客户端,
  // 没装就给可读提示 —— 都**不拿 proto='ssh' 去请求 accessUrl**(那会在堡垒机侧留一条
  // 失败访问记录,前端也只能报「连接信息不完整」)。
  if (!bastionAssetSupportsSsh(asset)) { bastionConnectNonSsh(asset, accountName); return; }
  const baseUrl = bastionNativeBaseUrl();
  if (!baseUrl) { alert('请先在堡垒机浏览器打开 H3C 控制台并登录(🛡 → 🌐 堡垒机)'); openBastionPanel(); return; }
  const account = accountName || asset.recentAccount || (asset.accounts && asset.accounts[0]) || '*root';
  bastionLog({ ev: 'accessUrl-req', asset: asset.name, dev, account, baseUrl });
  setStatus(`请求堡垒机连接 ${asset.name}(${account})…`, 'var(--accent)');
  const r = await window.api.h3cAccessUrl({ baseUrl, dev, account, proto: proto || asset.proto || 'ssh' }).catch((e) => ({ ok: false, error: e && e.message }));
  bastionLog({ ev: 'accessUrl-res', asset: asset.name, ok: !!(r && r.ok), needLogin: !!(r && r.needLogin), status: r && r.status, error: r && r.error });
  if (!r || !r.ok) {
    if (r && r.needLogin) {
      bastionHandleLoginSignal(r);
      alert('堡垒机未返回连接凭证(可能已退出登录),请先在控制台重新登录');
    } else {
      alert('请求堡垒机连接失败: ' + ((r && r.error) || '未知错误'));
    }
    return;
  }
  const url = (r.data && r.data.url) || '';
  if (!url || url.indexOf('accessclient://') !== 0) {
    bastionLog({ ev: 'accessUrl-bad', asset: asset.name, url: String(url).slice(0, 60) });
    alert('堡垒机未返回有效连接凭证');
    return;
  }
  bastionLog({ ev: 'accessUrl-ok', asset: asset.name, dev, account, token: url.slice(0, 60) + '…' });
  handleAccessClientUrl(url, openSftp, dev, opts);
}

// 非 SSH 资产(RDP / 存储 Web):把堡垒机签发的 accessclient:// 会话原样交给本机
// H3C 客户端(AccessClient.exe 注册的 URL scheme 会拉起 mstsc / 浏览器)。
// 见 docs/decision-rdp-support.md:v1.0.19 取「不自己实现 RDP 协议栈,只做会话透传」。
const bastionNonSshInflight = new Set(); // 防止左侧 RDP/Web 资产连点发两次 accessUrl
async function bastionConnectNonSsh(asset, accountName) {
  const dev = asset.devId || asset.id || '';
  const protocols = bastionAssetProtos(asset).join(',');
  if (!state.h3cClient.installed) {
    bastionLog({ ev: 'accessUrl-skip', asset: asset.name, dev, protocols, reason: 'no-h3c-client' });
    alert(bastionUnsupportedAssetMsg(asset, { clientMissing: true }));
    return;
  }
  const baseUrl = bastionNativeBaseUrl();
  if (!baseUrl) {
    bastionLog({ ev: 'accessUrl-skip', asset: asset.name, dev, protocols, reason: 'no-bastion-base' });
    alert('请先在堡垒机浏览器打开 H3C 控制台并登录(🛡 → 🌐 堡垒机)');
    openBastionPanel();
    return;
  }
  const account = accountName || asset.recentAccount || (asset.accounts && asset.accounts[0]) || '*root';
  const proto = asset.proto || (asset.protocols && asset.protocols[0]) || 'ssh';
  const lockKey = `${dev}|${account}|${proto}`;
  if (bastionNonSshInflight.has(lockKey)) {
    bastionLog({ ev: 'accessUrl-dedupe', asset: asset.name, dev, account, proto, handoff: 'accessclient' });
    return;
  }
  bastionNonSshInflight.add(lockKey);
  try {
    bastionLog({ ev: 'accessUrl-req', asset: asset.name, dev, account, proto, baseUrl, handoff: 'accessclient' });
    setStatus(`请求堡垒机连接 ${asset.name}(${account})…`, 'var(--accent)');
    const r = await window.api.h3cAccessUrl({ baseUrl, dev, account, proto }).catch((e) => ({ ok: false, error: e && e.message }));
    bastionLog({ ev: 'accessUrl-res', asset: asset.name, ok: !!(r && r.ok), needLogin: !!(r && r.needLogin), status: r && r.status, error: r && r.error });
    if (!r || !r.ok) {
      if (r && r.needLogin) {
        bastionHandleLoginSignal(r);
        alert('堡垒机未返回连接信息(可能已退出登录),请先在控制台重新登录');
      } else {
        alert('请求堡垒机连接失败: ' + ((r && r.error) || '未知错误'));
      }
      return;
    }
    const url = String((r.data && r.data.url) || '');
    if (url.indexOf('accessclient://') !== 0) {
      bastionLog({ ev: 'accessUrl-bad', asset: asset.name, protocols });
      alert('堡垒机未返回有效的客户端地址');
      return;
    }
    bastionLog({ ev: 'accessUrl-ok', asset: asset.name, dev, account, proto, tokenLen: url.length, handoff: 'accessclient' });
    bastionOpenAccessClient(url, asset);
  } finally {
    bastionNonSshInflight.delete(lockKey);
  }
}

// 把 accessclient:// 交出去(openExternalUrl 是渲染层唯一外链出口,测试可替换它断言传了什么)
async function bastionOpenAccessClient(acUrl, asset) {
  const name = (asset && asset.name) || '';
  bastionLog({ ev: 'accessclient-open', asset: name, tokenLen: String(acUrl || '').length });
  const res = await openExternalUrl(acUrl);
  // openExternalUrl 正常返回 boolean;回归脚本会把它替换成返回 {ok} 的桩,两种都认
  const okOpen = !!(res && (typeof res === 'object' ? res.ok : res));
  if (okOpen) {
    setStatus(`已交给 H3C 客户端打开${name ? '「' + name + '」' : ''}(RDP/Web 会话不在终端里)`, 'var(--green)');
    return true;
  }
  const reason = (res && typeof res === 'object' && res.error) || state.lastOpenExternalError || '未知错误';
  bastionLog({ ev: 'accessclient-open-fail', asset: name, reason });
  // 失败不能静默:状态栏也改回失败,避免上一句成功文案留在那里误导
  setStatus('交给 H3C 客户端失败: ' + reason, 'var(--red)');
  alert('打开 H3C 客户端失败: ' + reason +
    '\n没装 H3C 堡垒机客户端(AccessClient.exe)?可以在 H3C 控制台页面安装,或改用右键「🌐 用系统浏览器打开」。');
  return false;
}

// 断开该 H3C 资产已打开的连接(标签保留,显示"已断开")
function bastionDisconnect(asset) {
  const key = 'h3c-' + (asset.devId || asset.id || '');
  let n = 0;
  for (const t of state.tabs.values()) {
    if (t.session && t.session.bastionKey === key && (t.status === 'connected' || t.status === 'connecting')) {
      disconnectTab(t.sessionId); n++;
    }
  }
  setStatus(n ? `已断开「${asset.name}」的连接` : `「${asset.name}」无进行中的连接`, n ? 'var(--green)' : 'var(--orange)');
}

// 断开所有堡垒机连接:accessclient 连的(bastion-*)和 JumpServer API 连的(jms-*)都断。
// 原来只断 bastion-*,JMS 方式连的会话断不掉(点"断开全部"没反应)。
// 注意:state.tabs 的键是 sess-N(connectToServer 重新生成),识别堡垒机会话要看
// t.session.id(bastionConnectAsset/jmsConnectAsset 设的 jms-*/bastion-* 前缀)或 jmsKey 标记。
function disconnectBastionAll() {
  for (const [sid, t] of [...state.tabs.entries()]) {
    const s = t && t.session;
    if (s && (isBastionSessionId(s.id) || s.jmsKey)) closeTab(sid);
  }
}

// 断开某个"已保存堡垒机连接"发起的所有 SSH/SFTP 会话。
// bastionConnectAsset 给会话打的 jmsKey 是 `saved-${s.id}|资产地址|账号`,按此前缀匹配。
function disconnectBastionSavedConn(s) {
  if (!s || !s.id) return;
  const prefix = 'saved-' + s.id + '|';
  let n = 0;
  for (const [sid, t] of [...state.tabs.entries()]) {
    const sess = t && t.session;
    if (sess && sess.jmsKey && String(sess.jmsKey).startsWith(prefix)) { closeTab(sid); n++; }
  }
  if (n) setStatus(`已断开「${s.name || s.url}」的 ${n} 个连接`, 'var(--green)');
  else setStatus('该堡垒机连接没有活动的 SSH/SFTP 会话', 'var(--text-dim)');
}

// 统计某个已保存堡垒机连接的活动会话数(徽标显示 🔗n,提示可右键断开)
function bastionSavedConnCount(s) {
  if (!s || !s.id) return 0;
  const prefix = 'saved-' + s.id + '|';
  let n = 0;
  for (const t of state.tabs.values()) {
    const sess = t && t.session;
    if (sess && sess.jmsKey && String(sess.jmsKey).startsWith(prefix) && (t.status === 'connected' || t.status === 'connecting')) n++;
  }
  return n;
}

// 连接状态变化时局部刷新已保存连接的 🔗 徽标(不整列表重建,871 资产 DOM 太重)
function updateBastionSavedBadges() {
  const servers = bastionServers();
  const badges = document.querySelectorAll('#session-tree .bastion-saved-badge');
  for (const b of badges) {
    const id = b.dataset.conn;
    const s = servers.find((x) => x.id === id);
    if (!s) continue;
    const liveN = bastionSavedConnCount(s);
    const h3cN = isH3CSavedConn(s) ? state.bastionAssets.length : 0;
    const assetsTxt = (s.assets && s.assets.length ? `(${s.assets.length})` : (s.assetsLoading ? '加载中…' : (h3cN ? `(${h3cN})` : '')));
    b.textContent = assetsTxt + (liveN ? ` 🔗${liveN}` : '');
    b.classList.toggle('has-live', !!liveN);
  }
}

// 堡垒机浏览器的空态/加载/错误状态。不要把 textContent 写到容器上(会毁掉按钮和结构)
function setBastionEmptyState(kind, title, sub) {
  if (!els.bastionEmpty) return;
  els.bastionEmpty.classList.remove('hidden');
  if (els.bastionEmptyTitle) els.bastionEmptyTitle.textContent = title || '';
  if (els.bastionEmptySub) els.bastionEmptySub.textContent = sub || '';
  if (els.bastionEmptyRetry) els.bastionEmptyRetry.classList.toggle('hidden', kind !== 'error');
  if (els.bastionEmptyCfg) els.bastionEmptyCfg.classList.toggle('hidden', kind === 'error');
}
function hideBastionEmpty() { if (els.bastionEmpty) els.bastionEmpty.classList.add('hidden'); }

function loadBastion(url) {
  if (!url) { alert('请填堡垒机 Web 地址'); return; }
  if (!/^https?:\/\//i.test(url)) url = 'http://' + url;
  state.settings.bastionUrl = url;
  saveSettings();
  // 换站点/重新加载 → 复位拉取状态:让 poll 对**这个新页面**重新自动捕获。
  // 否则上次成功(或"树通但零设备"的假成功)留下的 bastionAllFetched=true 会门控掉
  // 新站的拉取 —— 跨站点切过去左侧资产永远不自动回来。
  // state.bastionAssets 保留展示(避免切站瞬间列表清空),新捕获后由 merge 渐进更新。
  state.bastionAllFetched = false;
  state.bastionAutoFetchFails = 0;
  bastionFetchOkNotified = false;
  bastionFetchFailNotified = false;
  hideBastionEmpty();
  els.bastionLoading.classList.remove('hidden');
  // 不再把请求地址写进「当前页」行:那与上面的地址栏完全重复,白白占掉一行高度。
  // 只有 webview 真的跳转到**别的**地址(如登录后重定向)时才显示,才真正有信息量。
  els.bastionCurrent.textContent = '';
  els.bastionWebview.src = url;
  applyBastionZoom(); // 新页面同样套用已保存的缩放
}

// 画面缩放:webview 内容整体放大/缩小(0.5~2.5),状态持久化
function applyBastionZoom() {
  const wv = els.bastionWebview;
  try { if (wv.setZoomFactor) wv.setZoomFactor(state.bastionZoom); } catch { /* ignore */ }
  if (els.bastionZoomLabel) els.bastionZoomLabel.textContent = `${Math.round(state.bastionZoom * 100)}%`;
  // 同步到 settings:任何一处 saveSettings() 都会把当前缩放落盘(下次开面板直接恢复)
  if (state.settings) state.settings.bastionZoom = state.bastionZoom;
}
// 页面自动适配面板宽度(fit-to-width):整页加载后按 面板宽/页面内容宽 等比缩放(只缩不放,0.4~1),
// 保证堡垒机完整页面不被右侧遮挡。手动 A−/A+ 调整过则本会话内不再自动适配。
let bastionManualZoom = false;
function bastionFitToWidth() {
  const wv = els.bastionWebview;
  if (!wv || !wv.executeJavaScript) return;
  const panelW = (els.bastionPanel ? els.bastionPanel.offsetWidth : 0) - 24;
  if (panelW <= 0) return;
  let p = null; // webview 未 attach / 未 dom-ready 时 executeJavaScript 会**同步抛出**(清除历史把 src 置 about:blank 正好命中),.catch() 接不住同步异常
  try { p = wv.executeJavaScript('document.documentElement.scrollWidth || document.body.scrollWidth || 0'); } catch { return; }
  p.then((sw) => {
    if (!sw || sw <= 0) return;
    const z = Math.min(1, Math.max(0.4, panelW / sw));
    state.bastionZoom = Math.round(z * 100) / 100;
    applyBastionZoom();
  }).catch(() => {});
}
function setBastionZoom(delta) {
  bastionManualZoom = true; // 手动调整过 → 不再自动适配
  state.bastionZoom = Math.min(2.5, Math.max(0.5, Math.round((state.bastionZoom + delta) * 10) / 10));
  applyBastionZoom();
  saveSettings();
}

// 处理 accessclient:// —— 解码 token(H3C 单点登录凭证) → 用 Polaris 终端连 SSH
// openSftp:连上后顺带拉起 WinSCP(v1.0.25 起没有内置面板);devId:标记来源资产(供会话列表按资产断开)
const BASTION_AC_DEDUPE_MS = 4000;
const bastionAcRecent = new Map();
function bastionAcIsDuplicate(acUrl) {
  const key = String(acUrl || '').trim();
  if (!key) return false;
  const now = Date.now();
  for (const [k, ts] of bastionAcRecent) {
    if (now - ts >= BASTION_AC_DEDUPE_MS) bastionAcRecent.delete(k);
  }
  const prev = bastionAcRecent.get(key);
  if (prev != null && now - prev < BASTION_AC_DEDUPE_MS) return true;
  bastionAcRecent.set(key, now);
  return false;
}
function bastionAcForget(acUrl) {
  const key = String(acUrl || '').trim();
  if (key) bastionAcRecent.delete(key);
}
async function handleAccessClientUrl(acUrl, openSftp, devId, opts) {
  const source = (opts && opts.source) || 'direct';
  if (!(opts && opts.skipDedupe) && bastionAcIsDuplicate(acUrl)) {
    bastionLog({ ev: 'token-dedupe', source, tokenLen: String(acUrl || '').length });
    return;
  }
  bastionLog({ ev: 'token-decode', source, token: acUrl.slice(0, 60) + '…' });
  const r = await window.api.bastionDecode(acUrl);
  if (!r.ok) { bastionAcForget(acUrl); bastionLog({ ev: 'token-decode-fail', source, error: r.error }); alert('解码堡垒机连接失败: ' + r.error); return; }
  const info = r.info;
  // 先分辨 token 类型:SSH(可接管) / 图形客户端(RDP、VNC…)。图形 token 没有 pw/pn
  // (真实 HAR: {app:'mstsc', fa:'网关:3389', as:'…OTP:…'}),直接当 SSH 连只会报
  // 「连接信息不完整」,用户不知道是资产类型不支持。
  const kind = accessClientSessionKind(info);
  if (kind.kind !== 'ssh') {
    bastionLog({ ev: 'token-not-ssh', source, kind: kind.kind, app: kind.app, fa: info && info.fa, sn: info && info.sn, st: info && info.st });
    if (kind.kind === 'graphic') {
      // 装了 H3C 客户端就直接把这枚 token 交出去(RDP/Web 会话一次性覆盖);没装才只剩说明
      if (state.h3cClient.installed) {
        const okHand = await bastionOpenAccessClient(acUrl, { name: (info && (info.sn || info.st)) || '' });
        if (okHand) return;
        bastionAcForget(acUrl);
      }
      alert(`这个会话是 H3C「${kind.app || '图形客户端'}」接入(RDP/VNC 等图形会话),` +
        'Polaris 只能打开 SSH/SFTP 终端,无法接管。\n请在 H3C 堡垒机网页里打开它。');
    } else {
      bastionAcForget(acUrl);
      alert('堡垒机连接信息不完整(这个资产很可能不是 SSH 会话,请在堡垒机网页里打开)');
    }
    return;
  }
  // hn = 堡垒机 SSH 网关(TERM-SSHD,实测监听 hn:pn;probe 证实目标机 sh 被防火墙丢弃不可直连)。
  // 无论 direct/代理模式,SSH 都经网关:连 hn:pn,用户名=目标账号 sa,密码=一次性密码 OTP,网关按 OTP 路由到目标。
  const gw = info.hn && String(info.hn).trim();
  const host = gw ? gw : ((info.mode === 'direct' && info.sh) ? info.sh : (info.hn || info.sh || ''));
  const port = Number(info.pn) || 22;
  const account = info.sa || '';
  const password = info.pw || '';
  bastionLog({ ev: 'token-decode-ok', mode: info.mode, viaGateway: !!gw, host, port, account, sn: info.sn, st: info.st, cp: info.cp, hasPw: !!password });
  if (!host || !password) { bastionLog({ ev: 'ssh-abort', reason: 'host/pw 缺失', host, hasPw: !!password }); alert('堡垒机连接信息不完整'); return; }
  // 编码按 token 里的 cp 字段(如 UTF-8 / GBK)映射
  const cp = String(info.cp || 'UTF-8').toLowerCase();
  const encoding = (cp.includes('gbk') || cp.includes('gb2312')) ? 'gbk' : (cp.includes('utf-8') ? 'utf8' : 'utf8');
  const session = {
    id: `bastion-${++state.jmsSeq}`,
    name: info.sn || info.st || `${account}@${host}`,
    host,
    port,
    username: account,
    password, // 一次性密码(OTP:xxx),堡垒机 SSH 代理据此路由到目标主机
    encoding,
    tag_color: '',
    bastionKey: devId ? `h3c-${devId}` : null, // 会话列表按资产断开用
    // H3C 网关的 password 是**一次性**口令(pw/OTP),终端已经用掉了。再交给 WinSCP 必须
    // 现申请一枚新的 accessUrl(见 mintBastionSftpCreds);这里记下申请所需的三件套。
    // 只有从资产列表(H3C API)发起的连接才有 devId,网页里点出来的没有 → 到时如实提示。
    h3c: devId ? { baseUrl: bastionNativeBaseUrl() || '', dev: String(devId), account } : null,
    // 真实目标主机(token 的 sh):host 是堡垒机网关,所有资产都一样,
    // SFTP/标签展示用它区分是哪台主机(否则两台堡垒主机分不清 SFTP 是谁的)
    displayHost: (info.sh && String(info.sh).trim()) || host,
  };
  bastionLog({ ev: 'ssh-connect-start', sessionId: session.id, host, port, account, name: session.name });
  // 并行探测实际连接目标(TCP+banner),不阻塞连接,结果进诊断包
  if (window.api.bastionProbe) {
    window.api.bastionProbe({ host, port, timeoutMs: 6000 })
      .then((r) => bastionLog({ ev: 'net-probe', host, port, ...r }))
      .catch((e) => bastionLog({ ev: 'net-probe-throw', error: e.message }));
  }
  connectToServer(session, opts);
  // 后台模式(批量)不逐台刷状态栏,由批量入口统一提示
  if (!(opts && opts.background)) setStatus(`堡垒机直连: ${session.name}`, 'var(--green)');
  // 连接成功 → 最小化到会话列表,终端在前台(SSH 连接独立,不受页面收起影响)
  minimizeBastion();
  if (openSftp) setTimeout(() => openSftpEntry(), 800);
}

// 拦截堡垒机触发的 accessclient://(外部工具/单点登录)
function initBastionWebview() {
  const wv = els.bastionWebview;
  if (!wv) return;
  // Electron webview 内部 WebContents 每次导航可能重新 attach,did-stop-loading 等
  // 事件监听会在底层累积(触发 MaxListenersExceededWarning,良性但刷屏)。放宽阈值消除警告。
  try { if (wv.setMaxListeners) wv.setMaxListeners(50); } catch { /* ignore */ }
  wv.addEventListener('will-navigate', (e) => {
    if (e.url && /^accessclient:\/\//i.test(e.url)) { e.preventDefault(); handleAccessClientUrl(e.url, false, null, { source: 'wv:will-navigate' }); }
  });
  wv.addEventListener('new-window', (e) => {
    // accessclient:// → 接管连接;其他新窗口链接 → 留在同一 webview 打开(避免弹窗)
    e.preventDefault();
    if (e.url && /^accessclient:\/\//i.test(e.url)) handleAccessClientUrl(e.url, false, null, { source: 'wv:new-window' });
    // file:// 一律拒绝:webview 是网页上下文,允许 file:// 导航等于让任意网页读本地文件
    else if (e.url && !e.url.startsWith('about:') && !e.url.startsWith('file:')) { try { wv.src = e.url; } catch { /* ignore */ } }
  });
  // 加载状态:开始显示"加载中"转圈,成功隐藏,失败显示错误
  wv.addEventListener('did-start-loading', () => {
    bastionPageStableTs = 0; // 开始导航 → 页面不再视为稳定
    els.bastionLoading.classList.remove('hidden');
    hideBastionEmpty(); // 只显示转圈,不再在空态里重复写"加载中…"
  });
  wv.addEventListener('did-stop-loading', () => {
    bastionPageStableTs = Date.now(); // 停止加载 → 记稳定起点(2s 内不注入/轮询)
    els.bastionLoading.classList.add('hidden');
    hideBastionEmpty();
    try {
      const real = (wv.getURL && wv.getURL()) || '';
      const typed = String(els.bastionUrl.value || '').trim();
      const same = real && typed && real.replace(/\/+$/, '') === typed.replace(/\/+$/, '');
      els.bastionCurrent.textContent = (real && !same) ? real : ''; // 与地址栏相同就不重复显示
    } catch { /* ignore */ }
    // 页面加载完:注入焦点桥(资产已原生拉取,不再注入资产捕获钩子)+ 自动适配面板宽度。
    // 登录页会连续跳转(每次 did-stop-loading 都触发注入),而导航切换瞬间 executeJavaScript
    // 帧层面必失败 → debounce:最后一次停止加载 800ms 且未再导航才注入,消除启动期错误爆发。
    bastionInjectDisabled = false; // 页面重新加载 → 恢复自动注入尝试
    bastionInjectFails = 0;
    bastionInjectBackoff = 8000;
    state.bastionAutoFetchFails = 0; // 页面重新加载 → 重置自动拉取失败计数(上一页的失败不算)
    // 页面重载 → 重新允许"拉取完成/失败"提示(新页面状态未知)
    bastionFetchOkNotified = false;
    bastionFetchFailNotified = false;
    clearTimeout(bastionInjectDebounce);
    bastionInjectDebounce = setTimeout(() => {
      if (bastionWebviewLoading()) return; // debounce 期间又开始导航 → 放弃本次
      injectBastionFocusBridge(false); // 页面已停 800ms:不再要求 2s 稳定(debounce 本身就是稳定等待)
    }, 800);
    if (!bastionManualZoom) setTimeout(bastionFitToWidth, 250);
    setTimeout(() => { if (!bastionWebviewLoading()) pollBastionAssets(true); }, 1200);
    // 页面就绪后主动拉一次全量(不依赖前端是否请求过资产 API;未登录时接口会失败,静默跳过)
    setTimeout(() => { if (!bastionWebviewLoading()) triggerBastionFullFetch(); }, 3500);
    // 自动填充账号密码由 startBastionAutoFill 的轮询重试负责(SPA 登录页表单渲染晚,
    // 一次性填充会落在无密码框的中间页);这里不再消费 bastionPendingFill。
  });
  // 地址栏显示当前地址 + 页面标题(诊断空白页:能看到加载到哪个地址/标题)
  // 记录页面跳转路由(全量/SPA hash 跳转都记):导出抓包时用于定位资产视图的 #/… 路由
  window.__bastionNavLog = window.__bastionNavLog || [];
  const bastionNavRec = (u) => {
    try {
      window.__bastionNavLog.push({ ts: Date.now(), url: String(u || '').slice(0, 300) });
      if (window.__bastionNavLog.length > 200) window.__bastionNavLog.splice(0, window.__bastionNavLog.length - 200);
    } catch { /* ignore */ }
  };
  wv.addEventListener('did-navigate', (e) => {
    bastionNavRec(e.url);
    try { if (e.url && e.url !== 'about:blank') els.bastionCurrent.textContent = e.url; } catch { /* ignore */ }
  });
  // SPA hash 路由跳转(#/… 变化)也记录 —— 资产视图 vs RIS 视图的路由差异靠它定位
  wv.addEventListener('did-navigate-in-page', (e) => {
    bastionNavRec(e.url);
  });
  wv.addEventListener('page-title-updated', (e) => {
    try {
      const title = (e.title || '').trim();
      if (title) els.bastionCurrent.textContent = `${title} — ${els.bastionCurrent.textContent.split(' — ').pop()}`;
    } catch { /* ignore */ }
  });
  wv.addEventListener('did-fail-load', (e) => {
    if (e && e.isMainFrame === false) return; // 子资源失败不提示
    els.bastionLoading.classList.add('hidden');
    const code = e.errorCode || '未知';
    const desc = (e.errorDescription || '').replace(/^ERR_/, '');
    setBastionEmptyState('error', '加载失败',
      `(${code}${desc ? ' ' + desc : ''}) 请检查堡垒机地址或网络,可点「重试」或工具栏 ↻`);
  });
}

async function openTunnelModal() {
  // 填充会话下拉(全部打开连接,未连的置灰提示);Telnet 无 SSH 通道,直接跳过
  const sel = els.tunnelSession;
  sel.innerHTML = '';
  for (const t of state.tabs.values()) {
    if (t.session && (t.session.protocol || 'ssh') === 'telnet') continue;
    const opt = document.createElement('option');
    opt.value = t.sessionId;
    const connected = t.status === 'connected';
    opt.textContent = `${t.session.name} (${t.session.host})${connected ? '' : ' · 未连接'}`;
    opt.disabled = !connected;
    sel.appendChild(opt);
  }
  if (!els.tunnelForm.classList.contains('hidden')) { els.tunnelForm.classList.add('hidden'); updateTunnelTypeFields(); }
  await refreshTunnels();
  els.tunnelModal.classList.remove('hidden');
}

async function refreshTunnels() {
  const res = await window.api.tunnelList();
  const list = res && res.ok ? res.tunnels : [];
  const box = els.tunnelList;
  box.innerHTML = '';
  if (!list.length) {
    const empty = document.createElement('div');
    empty.className = 'tunnel-empty dim';
    empty.textContent = '还没有隧道。点「＋ 新建隧道」创建。';
    box.appendChild(empty);
    return;
  }
  for (const t of list) {
    const row = document.createElement('div');
    row.className = 'tunnel-item';
    const main = document.createElement('div');
    main.className = 'tunnel-main';
    const title = document.createElement('div');
    title.className = 'tunnel-title';
    title.textContent = `${t.name} · ${t.type.toUpperCase()} · ${t.status === 'active' ? '运行中' : '已停'}`;
    const meta = document.createElement('div');
    meta.className = 'tunnel-meta dim';
    if (t.type === 'remote') meta.textContent = `本地 ${t.localHost}:${t.localPort} ← 远程 ${t.remotePort}`;
    else meta.textContent = `${t.localHost}:${t.localPort} → ${t.remoteHost || ''}:${t.remotePort}`;
    main.appendChild(title);
    main.appendChild(meta);
    const del = document.createElement('button');
    del.className = 'btn-mini danger';
    del.textContent = '停用';
    del.title = '停用并删除这条隧道';
    del.addEventListener('click', async () => {
      await window.api.tunnelDelete(t.id);
      refreshTunnels();
    });
    row.appendChild(main);
    row.appendChild(del);
    box.appendChild(row);
  }
}

function toggleTunnelForm() {
  els.tunnelForm.classList.toggle('hidden');
  updateTunnelTypeFields();
}

// 类型切换:动态代理不需要"远程主机/端口"
function updateTunnelTypeFields() {
  const isDynamic = els.tunnelType.value === 'dynamic';
  els.tunnelRemoteRow.classList.toggle('hidden', isDynamic);
}

async function createTunnel() {
  const res = await window.api.tunnelCreate({
    sessionId: els.tunnelSession.value,
    type: els.tunnelType.value,
    localPort: Number(els.tunnelLocalport.value),
    name: els.tunnelName.value.trim(),
    remoteHost: els.tunnelRemotehost.value.trim(),
    remotePort: Number(els.tunnelRemoteport.value),
  });
  if (res && res.ok) {
    els.tunnelForm.classList.add('hidden');
    await refreshTunnels();
    setStatus(`隧道已创建: ${res.tunnel.name}`, 'var(--green)');
  } else {
    alert(res && res.error ? res.error : '创建失败');
  }
}

// 渲染结果:每台主机一张卡片(状态 + 输出)
function renderBatchResults(results) {
  const box = els.batchResults;
  box.innerHTML = '';
  const okCount = results.filter((r) => r.ok).length;
  const head = document.createElement('div');
  head.className = 'batch-res-head';
  head.textContent = `共 ${results.length} 台 · 成功 ${okCount} · 失败 ${results.length - okCount}`;
  box.appendChild(head);
  for (const r of results) {
    const card = document.createElement('div');
    card.className = `batch-res-item ${r.ok ? 'ok' : 'err'}`;
    const title = document.createElement('div');
    title.className = 'batch-res-title';
    title.textContent = `${r.name || r.host} · ${r.ok ? '成功' : '失败'} · 退出码 ${r.code ?? '-'} · ${r.durationMs}ms`;
    const pre = document.createElement('pre');
    pre.className = 'batch-res-output';
    pre.textContent = r.error ? `执行失败: ${r.error}` : r.output;
    card.appendChild(title);
    card.appendChild(pre);
    box.appendChild(card);
  }
  box.scrollTop = box.scrollHeight;
}

// 横向工具栏开关按钮的激活态:面板打开 → 按钮高亮
function syncPanelButtons() {
  els.btnAi.classList.toggle('active', !els.aiPanel.classList.contains('hidden'));
  els.btnCmd.classList.toggle('active', !els.cmdPanel.classList.contains('hidden'));
  els.btnBatch.classList.toggle('active', !els.batchPanel.classList.contains('hidden'));
}

// 刷新命令记录开关按钮的显示(● 记录中 / ○ 已暂停)
function updateCmdRecordBtn() {
  const on = state.settings.cmdRecord !== false;
  els.cmdRecordToggle.textContent = on ? '● 记录中' : '○ 已暂停';
  els.cmdRecordToggle.classList.toggle('active', on);
  els.cmdRecordToggle.title = on ? '点击暂停命令记录' : '点击开启命令记录';
}

// 切换命令记录开关(设置面板复选框 / 面板头部按钮共用)
function toggleCmdRecord() {
  state.settings.cmdRecord = state.settings.cmdRecord === false;
  saveSettings();
  updateCmdRecordBtn();
  setStatus(state.settings.cmdRecord ? '命令记录已开启' : '命令记录已暂停', state.settings.cmdRecord ? 'var(--green)' : 'var(--orange)');
}

// =====================================================================
// 会话录制与回放
// 原理:录制 = 主进程在数据流里把"输出字节 + 输入命令"按时间戳写进 JSONL 文件,
//       回放 = 渲染层按时间轴把录好的内容再写一遍到独立的 xterm 里。
// =====================================================================

// 毫秒 → mm:ss(回放时间显示用)
function fmtDur(ms) {
  const s = Math.max(0, Math.floor((ms || 0) / 1000));
  const m = Math.floor(s / 60), r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

// 字节数 → 人类可读(录制列表显示大小)
function fmtSize(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / 1024 / 1024).toFixed(1)} MB`;
}

// 当前激活的标签(没有连接时返回 null)
function currentTab() { return state.tabs.get(state.activeSessionId) || null; }

// 刷新工具栏录制按钮 + 下拉菜单:跟随"当前激活标签"的录制状态(红点 + 文案)
function updateRecordBtn() {
  const t = currentTab();
  const on = !!(t && state.recording.has(t.sessionId));
  els.btnRec.classList.toggle('recording', on);
  els.btnRec.classList.toggle('active', on);
  els.btnRec.textContent = on ? '录制中' : '录制';
  els.btnRec.title = on ? '正在录制当前会话,点开后选「停止录制」' : '录制 / 回放(点开后选「开始录制」或「回放列表」)';
  // 下拉菜单第一项:跟随录制状态(未录=开始,录中=停止)
  const toggleItem = els.recMenu.querySelector('[data-rec-act="toggle"]');
  if (toggleItem) toggleItem.textContent = on ? '■ 停止录制' : '● 开始录制';
}

// 录制/回放下拉菜单:点按钮弹出(定位在按钮下方),选完或点外面收起
function toggleRecMenu() {
  if (!els.recMenu.classList.contains('hidden')) { els.recMenu.classList.add('hidden'); return; }
  const rect = els.btnRec.getBoundingClientRect();
  els.recMenu.style.left = `${rect.left}px`;
  els.recMenu.style.top = `${rect.bottom + 4}px`;
  els.recMenu.classList.remove('hidden');
}
function closeRecMenu() { els.recMenu.classList.add('hidden'); }

// 下拉菜单点击:toggle=开始/停止录制,list=打开回放列表
function onRecMenuClick(e) {
  const act = e.target.closest('.ctx-item');
  if (!act) return;
  closeRecMenu();
  const name = act.dataset.recAct;
  if (name === 'toggle') toggleRecord();
  else if (name === 'list') openRecordingsModal();
}

// =====================================================================
// 智能命令推荐(参考 Chaterm):当前主机历史高频 + 常用运维命令库,一键发送
// =====================================================================
function toggleRecommendMenu() {
  if (!els.recommendMenu.classList.contains('hidden')) { els.recommendMenu.classList.add('hidden'); return; }
  const rect = els.btnRecommend.getBoundingClientRect();
  els.recommendMenu.style.left = `${Math.max(8, rect.left)}px`;
  els.recommendMenu.style.top = `${rect.bottom + 4}px`;
  els.recommendMenu.classList.remove('hidden');
  refreshRecommendMenu();
}
function closeRecommendMenu() { els.recommendMenu.classList.add('hidden'); }

// 拉取推荐并渲染:当前激活标签的主机 → cmd:recommend(历史高频 + 常用库)
async function refreshRecommendMenu() {
  const t = currentTab();
  const host = t && t.session ? cmdHostKey(t.session) : null;
  els.recommendHost.textContent = host ? `@ ${host}` : '未连接会话';
  const box = els.recommendList;
  box.textContent = '';
  // AI 推荐入口(恒在最上):结合当前终端上下文让模型推荐下一条命令
  const aiRow = document.createElement('div');
  aiRow.className = 'recommend-item ai-row';
  aiRow.textContent = '🤖 AI 推荐(基于当前终端上下文)';
  aiRow.title = '让 AI 结合该主机历史命令与终端最近输出,推荐一条下一条要执行的命令(需在 AI ⚙ 配置 API Key)';
  aiRow.addEventListener('click', aiRecommendCommand);
  box.appendChild(aiRow);
  let list = [];
  try {
    const res = await window.api.recommendCmds(host);
    if (res && res.ok) list = res.list || [];
  } catch { /* 保留空列表 */ }
  if (!list.length) {
    const empty = document.createElement('div');
    empty.className = 'recommend-empty';
    empty.textContent = '暂无历史推荐';
    const hint = document.createElement('span');
    hint.className = 'dim';
    hint.textContent = host ? '在该主机执行过命令后,高频命令会出现在这里' : '连接一个会话后,会基于该主机历史 + 常用运维命令推荐';
    empty.appendChild(hint);
    box.appendChild(empty);
    return;
  }
  for (const item of list) {
    const row = document.createElement('div');
    row.className = 'recommend-item ' + item.source;
    row.title = (item.source === 'history' ? `本主机执行过 ${item.count} 次` : item.desc) + ' · 点击发送到当前终端';
    const cmdEl = document.createElement('span');
    cmdEl.className = 'recommend-cmd';
    cmdEl.textContent = item.command;
    const meta = document.createElement('span');
    meta.className = 'recommend-meta';
    const badge = document.createElement('span');
    badge.className = 'recommend-badge ' + item.source;
    badge.textContent = item.source === 'history' ? '历史' : '常用';
    meta.appendChild(badge);
    if (item.source === 'history') {
      const count = document.createElement('span');
      count.className = 'recommend-count';
      count.textContent = `×${item.count}`;
      meta.appendChild(count);
    } else if (item.desc) {
      const desc = document.createElement('span');
      desc.className = 'recommend-count';
      desc.textContent = item.desc;
      meta.appendChild(desc);
    }
    row.append(cmdEl, meta);
    row.addEventListener('click', () => { closeRecommendMenu(); runInActiveTerminal(item.command); });
    box.appendChild(row);
  }
}

// ---- AI 命令推荐(参考 Chaterm 的"智能命令推荐"):模型结合上下文推荐下一条命令 ----
let aiRecommendBusy = false;
async function aiRecommendCommand() {
  const av = activeAiVendor();
  if (!av || !av.key) { alert('请先在 AI ⚙ 里配置当前厂商的 API Key'); return; }
  if (aiRecommendBusy) return;
  aiRecommendBusy = true;
  const t = currentTab();
  const hostLabel = t && t.session
    ? (t.session.displayHost ? `${t.session.name}(${t.session.displayHost})` : `${t.session.name}(${t.session.host})`)
    : '(未连接)';
  const aiRow = els.recommendList.querySelector('.ai-row'); // class 实际是 recommend-item ai-row
  if (aiRow) { aiRow.classList.add('loading'); aiRow.textContent = '🤖 AI 思考中…'; }
  try {
    // 历史:该主机的推荐清单(高频 + 常用)
    let history = '';
    try {
      const res = await window.api.recommendCmds(t && t.session ? cmdHostKey(t.session) : null);
      if (res && res.ok) history = (res.list || []).slice(0, 12).map((x) => x.command).join('\n');
    } catch { /* ignore */ }
    // 上下文:终端最近 ~40 行输出
    let context = '';
    try {
      if (t && t.term) {
        const b = t.term.buffer.active;
        const lines = [];
        for (let i = Math.max(0, b.length - 40); i < b.length; i++) {
          const l = b.getLine(i);
          if (l) lines.push(l.translateToString(false));
        }
        context = lines.join('\n').slice(-1500);
      }
    } catch { /* ignore */ }
    const res = await window.api.aiSuggestCmd({
      apiKey: await decryptSecret(av.key),
      url: av.url, model: av.model, format: av.format,
      host: hostLabel, history, context,
    });
    if (aiRow) aiRow.remove();
    if (!res || !res.ok) { alert('AI 推荐失败: ' + ((res && res.error) || '未知错误')); return; }
    if (!res.command) { alert('AI 未给出命令'); return; }
    renderAiRecommendItem(res);
  } catch (e) {
    if (aiRow) aiRow.remove();
    alert('AI 推荐异常: ' + (e && e.message));
  } finally {
    aiRecommendBusy = false;
  }
}

// 渲染 AI 推荐结果:插在 AI 入口行之后,点击发送到当前终端
function renderAiRecommendItem(res) {
  const box = els.recommendList;
  for (const old of box.querySelectorAll('.recommend-item.ai-result')) old.remove(); // 只保留最新一条
  const row = document.createElement('div');
  row.className = 'recommend-item history ai-result';
  row.title = 'AI 推荐 · 点击发送到当前终端';
  const cmdEl = document.createElement('span');
  cmdEl.className = 'recommend-cmd';
  cmdEl.textContent = res.command;
  const meta = document.createElement('span');
  meta.className = 'recommend-meta';
  const badge = document.createElement('span');
  badge.className = 'recommend-badge history';
  badge.textContent = 'AI';
  meta.appendChild(badge);
  if (res.reason) {
    const d = document.createElement('span');
    d.className = 'recommend-count';
    d.textContent = res.reason;
    meta.appendChild(d);
  }
  row.append(cmdEl, meta);
  row.addEventListener('click', () => { closeRecommendMenu(); runInActiveTerminal(res.command); });
  const aiRow = box.querySelector('.ai-row');
  if (aiRow) aiRow.after(row);
  else box.prepend(row);
}

// 录制开关:当前标签没录 → 开始;在录 → 停止
async function toggleRecord() {
  const t = currentTab();
  if (!t) { setStatus('请先连接一个会话再录制', 'var(--orange)'); return; }
  const sid = t.sessionId;
  if (state.recording.has(sid)) {
    // ---- 停止录制 ----
    const res = await window.api.recStop(sid);
    state.recording.delete(sid);
    updateRecordBtn();
    if (res && res.ok) setStatus('录制已保存', 'var(--green)');
    else setStatus(res && res.error ? `停止失败: ${res.error}` : '停止失败', 'var(--red)');
  } else {
    // ---- 开始录制:把会话信息(名称/主机/编码/窗口尺寸)传给主进程,回放时才能还原 ----
    const meta = {
      sessionName: t.session ? t.session.name : t.title,
      host: t.session ? t.session.host : '',
      port: t.session ? (t.session.port || 22) : 22,
      username: t.session ? (t.session.username || '') : '',
      encoding: t.session ? (t.session.encoding || 'utf8') : 'utf8',
      cols: t.term.cols || 120,
      rows: t.term.rows || 32,
    };
    const res = await window.api.recStart(sid, meta);
    if (res && res.ok) { state.recording.set(sid, true); setStatus('开始录制', 'var(--red)'); }
    else setStatus(res && res.error ? `录制失败: ${res.error}` : '录制失败', 'var(--red)');
    updateRecordBtn();
  }
}

// 打开录制列表弹窗
async function openRecordingsModal() {
  const res = await window.api.recList();
  renderRecordings(res && res.ok ? res.recordings : []);
  els.recordingsModal.classList.remove('hidden');
}
function closeRecordingsModal() { els.recordingsModal.classList.add('hidden'); }

// 渲染录制列表(全部用 textContent,不拼 HTML,防止会话名里的特殊字符注入)
function renderRecordings(list) {
  const box = els.recordingsList;
  box.innerHTML = '';
  els.recordingsEmpty.classList.toggle('hidden', (list || []).length > 0);
  for (const r of list || []) {
    const item = document.createElement('div');
    item.className = 'rec-item';
    const main = document.createElement('div');
    main.className = 'rec-main';
    const title = document.createElement('div');
    title.className = 'rec-title';
    title.textContent = r.session_name || '未知会话';
    const meta = document.createElement('div');
    meta.className = 'rec-meta';
    meta.textContent = `${r.username || ''}@${r.host}:${r.port} · ${r.started_at || ''} · ${fmtDur(r.duration_ms)} · ${fmtSize(r.size)}`;
    main.appendChild(title);
    main.appendChild(meta);
    const actions = document.createElement('div');
    actions.className = 'rec-actions';
    const btnPlay = document.createElement('button');
    btnPlay.className = 'btn-mini';
    btnPlay.textContent = '▶ 回放';
    btnPlay.title = '回放这段录制';
    btnPlay.addEventListener('click', () => openReplay(r.id));
    const btnDel = document.createElement('button');
    btnDel.className = 'btn-mini danger';
    btnDel.textContent = '删除';
    btnDel.title = '删除这段录制';
    btnDel.addEventListener('click', () => deleteRecording(r.id));
    actions.appendChild(btnPlay);
    actions.appendChild(btnDel);
    item.appendChild(main);
    item.appendChild(actions);
    box.appendChild(item);
  }
}

async function deleteRecording(id) {
  if (!confirm('确定删除这条录制?JSONL 文件也会一并删除。')) return;
  const res = await window.api.recDelete(id);
  if (res && res.ok) {
    const listRes = await window.api.recList();
    renderRecordings(listRes && listRes.ok ? listRes.recordings : []);
  } else {
    alert(res && res.error ? res.error : '删除失败');
  }
}

// ---------- 回放播放器 ----------
// replay 对象只在回放弹窗打开期间存在:
//   events:  [{ t, kind, text }] 已按时间排好
//   cursor:  下一个待播放事件的下标
//   clock:   虚拟时钟(毫秒,相对录制开始)——按"真实时间 × 倍速"推进
//   speed / playing / timer / term / inputItems / totalMs / dragging / wasPlaying
let replay = null;

// 从输入事件还原命令行列表:
//   回车(\r\n)提交一行;退格(\x7f/\b)删掉末尾;Ctrl+C/U 清空当前行;
//   两次按键间隔超过 1 秒,视为上一条命令结束、新命令开始
function reconstructInputs(events) {
  const items = [];
  let buf = '';
  let lastT = -Infinity;
  const commit = (t) => { const s = buf.trim(); if (s) items.push({ t, text: s }); buf = ''; };
  for (const evt of events) {
    if (evt.kind !== 'i') continue;
    const d = String(evt.text || '');
    if (evt.t - lastT > 1000 && buf) commit(evt.t); // 停顿超 1s:上一条算结束
    for (const ch of d) {
      if (ch === '\r' || ch === '\n') commit(evt.t);
      else if (ch === '\x7f' || ch === '\b') buf = buf.slice(0, -1);
      else if (ch === '\x03' || ch === '\x15') buf = '';
      else if (ch >= ' ' && ch !== '\x1b') buf += ch;
    }
    lastT = evt.t;
  }
  if (buf.trim()) items.push({ t: lastT === -Infinity ? 0 : lastT, text: buf.trim() });
  return items;
}

// 渲染输入侧栏;playingIndex 为当前高亮行(-1 = 不高亮)
function renderReplayInputs(items, playingIndex) {
  const box = els.replayInputList;
  box.innerHTML = '';
  items.forEach((it, i) => {
    const row = document.createElement('div');
    row.className = 'replay-input-item' + (i === playingIndex ? ' playing' : '');
    row.title = '点击跳转到这个时刻';
    const time = document.createElement('span');
    time.className = 'ri-time';
    time.textContent = fmtDur(it.t);
    const text = document.createElement('span');
    text.className = 'ri-text';
    text.textContent = it.text;
    row.appendChild(time);
    row.appendChild(text);
    row.addEventListener('click', () => { seekReplay(it.t); });
    box.appendChild(row);
  });
}

// 打开回放弹窗:读录制文件 → 建独立 xterm → 铺好播放器状态
async function openReplay(recordId) {
  // 打开新回放前先收掉上一个:dispose 旧 term + 清掉播放定时器,否则旧 interval 永久空转、
  // 旧 xterm 的 ResizeObserver/canvas 引用泄漏
  if (replay) {
    if (replay.timer) { clearInterval(replay.timer); replay.timer = null; }
    try { replay.term && replay.term.dispose(); } catch { /* ignore */ }
    replay = null;
  }
  const res = await window.api.recReplay(recordId);
  if (!res || !res.ok) { alert(res && res.error ? res.error : '回放加载失败'); return; }
  const { meta, events } = res;
  const inputItems = reconstructInputs(events);

  // 回放终端:尺寸按录制时的来,画面跟直播一致;不进 state.tabs,只在弹窗里
  const termEl = els.replayTerm;
  termEl.innerHTML = ''; // 清掉上一次回放留下的终端
  const curTheme = currentTheme();
  const term = new XTermClass({
    fontFamily: state.settings.fontFamily || DEFAULT_FONT_FAMILY,
    fontSize: state.settings.fontSize || DEFAULT_FONT_SIZE,
    cursorBlink: false,
    scrollback: 5000,
    cols: meta.cols || 120,
    rows: meta.rows || 32,
    theme: { ...curTheme.term },
  });
  term.open(termEl);

  const totalMs = events.length ? events[events.length - 1].t : 0;
  replay = {
    meta, events, inputItems, cursor: 0, clock: 0,
    playing: false, speed: 1, timer: null, term, totalMs,
    lastActiveIdx: -1, dragging: false, wasPlaying: false,
  };
  els.replayTitle.textContent = `${meta.session_name || ''} · ${meta.host || ''}`;
  // 没有输入事件时把侧栏收起来(纯输出回放)
  els.replayInputSide.classList.toggle('hidden', inputItems.length === 0);
  renderReplayInputs(inputItems, -1);
  els.replayPlay.textContent = '▶ 播放';
  els.replaySpeed.textContent = '1x';
  els.replayProgress.min = 0;
  els.replayProgress.max = Math.max(1, totalMs || 1);
  els.replayProgress.value = 0;
  els.replayTime.textContent = `00:00 / ${fmtDur(totalMs)}`;
  els.replayModal.classList.remove('hidden');
  // 等 xterm 渲染完成后再聚焦,否则焦点抢不过去
  setTimeout(() => { try { term.focus(); } catch { /* ignore */ } }, 30);
}

// 播放循环:按"真实时间 × 倍速"推进虚拟时钟,把到点的输出/输入都执行掉
function replayLoop() {
  const p = replay;
  if (!p || !p.playing) return;
  const now = Date.now();
  p.clock += (now - p.lastReal) * p.speed;
  p.lastReal = now;
  let guard = 0;
  while (p.cursor < p.events.length && p.events[p.cursor].t <= p.clock) {
    const evt = p.events[p.cursor];
    if (evt.kind === 'o') { try { p.term.write(evt.text); } catch { /* ignore */ } }
    p.cursor++;
    if (++guard > 10000) break; // 安全阀:防止极端情况卡死
  }
  if (!p.dragging) updateReplayProgress();
  updateReplayActiveInput();
  if (p.cursor >= p.events.length) {
    // 播完了:停住,按钮变"重放"(再点会从头再来)
    p.playing = false;
    if (p.timer) { clearInterval(p.timer); p.timer = null; }
    els.replayPlay.textContent = '▶ 重放';
    updateReplayProgress();
  }
}

function playReplay() {
  const p = replay;
  if (!p || p.playing) return;
  if (p.cursor >= p.events.length) seekReplay(0); // 播完了 → 从头再来
  p.playing = true;
  p.lastReal = Date.now();
  p.timer = setInterval(replayLoop, 50); // 每 50ms 推进一步,流畅且开销小
  els.replayPlay.textContent = '⏸ 暂停';
}

function pauseReplay() {
  const p = replay;
  if (!p) return;
  p.playing = false;
  if (p.timer) { clearInterval(p.timer); p.timer = null; }
  els.replayPlay.textContent = '▶ 播放';
}

function replayPlayPause() {
  const p = replay;
  if (!p) return;
  if (p.playing) pauseReplay(); else playReplay();
}

// 循环切换倍速:1x → 2x → 4x → 0.5x
function replaySpeed() {
  const p = replay;
  if (!p) return;
  const speeds = [1, 2, 4, 0.5];
  p.speed = speeds[(speeds.indexOf(p.speed) + 1) % speeds.length];
  els.replaySpeed.textContent = (p.speed === 0.5 ? '0.5x' : p.speed + 'x');
}

// 跳到某个时间点:清屏 → 把 <= 目标时刻的所有输出瞬间写完(输入侧栏同步高亮)
function seekReplay(targetT) {
  const p = replay;
  if (!p) return;
  p.clock = targetT;
  p.cursor = 0;
  try { p.term.reset(); } catch { /* ignore */ }
  for (const evt of p.events) {
    if (evt.t > targetT) break;
    if (evt.kind === 'o') { try { p.term.write(evt.text); } catch { /* ignore */ } }
    p.cursor++;
  }
  updateReplayProgress();
  updateReplayActiveInput();
}

function updateReplayProgress() {
  const p = replay;
  if (!p) return;
  const t = Math.min(p.clock, p.totalMs);
  els.replayProgress.value = t;
  els.replayTime.textContent = `${fmtDur(t)} / ${fmtDur(p.totalMs)}`;
}

// 输入侧栏高亮:跟着时钟定位到"正在进行"的那条命令
function updateReplayActiveInput() {
  const p = replay;
  if (!p || !p.inputItems.length) return;
  let idx = -1;
  for (let i = 0; i < p.inputItems.length; i++) {
    if (p.inputItems[i].t <= p.clock) idx = i; else break;
  }
  if (idx !== p.lastActiveIdx) {
    p.lastActiveIdx = idx;
    renderReplayInputs(p.inputItems, idx);
  }
}

// 显示全部:不播了,一次性把内容全部渲染出来(相当于跳到末尾)
function replayShowAll() {
  const p = replay;
  if (!p) return;
  pauseReplay();
  seekReplay(p.totalMs);
  els.replayPlay.textContent = '▶ 重放';
}

function closeReplay() {
  pauseReplay();
  if (replay && replay.term) { try { replay.term.dispose(); } catch { /* ignore */ } }
  replay = null;
  els.replayModal.classList.add('hidden');
  els.replayTerm.innerHTML = '';
}

// 收起输入侧栏(纯看终端画面)
function closeReplaySide() { els.replayInputSide.classList.add('hidden'); }

// opts.background=true:后台开标签 —— 不切激活标签、不抢键盘焦点(批量连接入口用)。
// 批量(会话列表多选 / JMS 批量 / H3C 批量 / 已保存连接批量)每台都会调用本函数,
// 旧行为是每台都 activateTab+term.focus(),于是"正在看的终端被逐台切走、焦点被抢"
// (FOCUS 日志刷屏,见 docs/issues-2026-09-11.md 第 10 条)。
async function connectToServer(session, opts) {
  const background = !!(opts && opts.background);
  // 一个连接可能存了多套账号:连接前解析用哪套(多账号且非后台任务才弹选择框)。
  // tab.session 是"合并了当前账号"的连接副本,tab.defaultCreds 始终是会话的默认账号,
  // 这样保存 root 密码/改标签颜色时不会被当前账号覆盖默认账号。
  const defaultCreds = (opts && opts.defaultCreds)
    || { username: session.username || '', password: session.password || '' };
  const account = await resolveConnectAccount(session, opts, defaultCreds, background);
  if (!account) { setStatus('已取消连接', 'var(--text-dim)'); return; }
  session = applyAccountToSession(session, account);
  // 临时会话(堡垒机资产 / 快捷连接)不会写入 SQLite sessions 表 → su/root 密码按资产身份
  // 存在本机加密的 su-passwords.json;连接时回填到 session.su_password 与其他账号 suPassword。
  if (isTempSessionId(session.id)) {
    session.__suKey = suPwLocalKey(session);
    if (!session.su_password && session.__suKey && window.api.suPwGet) {
      try {
        const r = await window.api.suPwGet(session.__suKey);
        if (r && r.ok && r.password) session.su_password = r.password;
      } catch { /* 读取失败按未保存处理 */ }
    }
    const users = [...new Set(normalizeAccounts(session.accounts).map((a) => String(a.username || '').trim()).filter((u) => u && u !== 'root'))];
    if (session.__suKey && users.length) {
      session.__suExtra = {};
      for (const u of users) {
        try {
          const r = await window.api.suPwGet(suAccountKey(session.__suKey, u));
          if (r && r.ok && r.password) session.__suExtra[u] = r.password;
        } catch { /* 读取失败按未保存处理 */ }
      }
    }
  }
  const sessionId = `sess-${++sessionSeq}`;
  const title = session.name; // 标签只显示名称,去掉 username@host,更紧凑

  // ---- 标签头 ----
  const tabEl = document.createElement('div');
  tabEl.className = 'tab';
  if (session.tag_color) tabEl.classList.add(`tab-color-${session.tag_color}`); // 标签颜色标记
  // 标签只显示名称(悬停时显示 ✕ 关闭按钮);状态点和 OS 徽标已去掉
  const titleSpan = document.createElement('span');
  titleSpan.className = 'tab-title';
  titleSpan.textContent = title;
  const closeBtn = document.createElement('button');
  closeBtn.className = 'tab-close';
  closeBtn.textContent = '✕';
  tabEl.appendChild(titleSpan);
  tabEl.appendChild(closeBtn);
  // 悬停看当前账号(多账号主机最容易搞混"这个标签是谁")
  const baseTabTitle = `${session.username || '(免登录)'}@${session.host}:${session.port || 22}`
    + (account.isDefault ? '' : ` · ${account.label || account.username}`);
  tabEl.dataset.baseTitle = baseTabTitle;
  const initProd = isSessionProd(session);
  if (initProd) tabEl.classList.add('tab-prod');
  tabEl.title = initProd ? `${baseTabTitle} [生产环境]` : baseTabTitle;
  tabEl.addEventListener('click', (e) => {
    if (e.target !== closeBtn) activateTab(sessionId);
  });
  closeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    closeTab(sessionId);
  });
  // 右键标签:关闭/复制/重命名/定位 菜单
  tabEl.addEventListener('contextmenu', (e) => {
    e.stopPropagation(); // 不触发会话列表的右键
    showTabMenu(e, sessionId);
  });
  // 注意:标签不直接塞进标签栏,由 renderTabs() 按分屏布局统一渲染

  // ---- 终端面板 ----
  // 注意:paneEl 不直接塞进容器,而是由 renderLayout 挂到分屏布局的某个面板槽里
  const paneEl = document.createElement('div');
  paneEl.className = 'term-pane';
  // 分屏时点击终端面板 = 选中该会话:否则快捷命令/AI 执行/搜索/录制等走
  // state.activeSessionId 的操作,都发到上一次激活的标签(通常是最后一个/最右)。
  paneEl.addEventListener('mousedown', () => {
    if (state.activeSessionId !== sessionId) activateTab(sessionId);
  });
  // 终端面板右键菜单:选择/复制/粘贴(与 Xshell 一致)。xterm 鼠标拖选默认开启,
  // 但右键若无菜单,选中后没有明确的复制入口 —— 这里补上。
  paneEl.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const sel = term.getSelection();
    const selUrl = (sel || '').trim();
    showCtxMenu(e.clientX, e.clientY, [
      { label: '📋 复制', action: () => { const s = term.getSelection(); if (s) window.api.copyText(s); } },
      // 选中就是一条链接(或整行只有一条链接)时,给一个明确的打开入口:
      // 折行/被截断的长 URL 用 Cmd+点击不一定点得准,这里有兜底。
      ...(isOpenableUrl(selUrl) ? [{ label: '🔗 在系统浏览器打开', action: () => openExternalUrl(selUrl) }] : []),
      { label: '📥 粘贴', action: () => {
        const t = window.api.readClipboard();
        if (t) term.paste(t);
        refocusTerminal(sessionId); // 菜单是 <div>,点击会把 textarea 焦点顶掉(落到 body),
        // 用户接着敲的字(含空格)会全被吞掉直到再点终端 —— 粘贴完立刻把焦点还回终端。
      } },
      { label: '🔐 切换 root（su - root）', action: () => switchToRoot(sessionId) },
      { label: '全选', action: () => { try { term.selectAll(); } catch { /* xterm 某些版本无 selectAll */ } } },
    ]);
  });

  // ---- xterm 终端 ----
  // 直接用当前主题配色创建(否则新终端永远用写死的深色)
  const curTheme = currentTheme();
  const term = new XTermClass({
    fontFamily: state.settings.fontFamily || DEFAULT_FONT_FAMILY,
    fontSize: state.settings.fontSize || DEFAULT_FONT_SIZE,
    cursorBlink: true,
    cursorStyle: 'block',
    scrollback: 3000,
    theme: { ...curTheme.term },
  });
  const fit = new FitAddonClass();
  term.loadAddon(fit);
  const searchAddon = new SearchAddonClass();
  term.loadAddon(searchAddon);
  // WebGL 渲染(GPU 加速):大数据量滚屏(tail 大日志/编译输出)从 canvas 软渲染换 GPU,更流畅。
  // GPU 不可用或 context 丢失时 addon 抛错/触发 onContextLoss → 回退默认渲染,不影响使用。
  if (WebglAddonClass) {
    try {
      const wa = new WebglAddonClass();
      term.loadAddon(wa);
      if (wa.onContextLoss) wa.onContextLoss(() => { try { wa.dispose(); } catch { /* ignore */ } });
    } catch { /* GPU 不可用 → 用默认渲染 */ }
  }
  term.open(paneEl);
  fit.fit();

  // 终端里的 URL:Cmd/Ctrl+点击 → 系统浏览器。注意 `tab` 对象在本函数后面才创建(会踩 TDZ),
  // 所以这里先拿句柄,等 tab 建好再挂上去。
  let linkProvider = null;
  try { linkProvider = registerTermLinks(term); } catch { /* 链接识别失败不影响终端 */ }

  // 键盘输入 → SSH(term.onData 会在每个按键/粘贴时触发)
  term.onData((data) => {
    // 空格看门狗：xterm 产生了输入数据（含空格）→ 本次空格已送达，取消自动恢复
    if (tab.__spacePending && String(data).includes(' ')) tab.__spaceHandledSeq = tab.__spacePending;
    // 在下面可能重置 atPasswordPrompt 之前快照:本次输入若是密码(服务器刚提示 password:),
    // 必须整段按敏感输入处理 —— 手敲密码是逐键发送的,主进程 isSecretInput 用单字符
    // 匹配完整密码永远不会命中,旧版会把密码逐字符落进会话日志/录制。
    const inputAtPasswordPrompt = !!tab.atPasswordPrompt;
    // 始终跟踪输入行:①记录命令历史 ②生产环境危险命令确认
    let lineOnEnter = null;
    // 命令补全:Tab 且补全面板可见 → 补全选中的候选并拦截 Tab(不发给远程 shell)。
    // 密码提示处绝不补全(否则会把正在输入的密码改写成命令);补全未生效时让 Tab 照常发给远端。
    if (String(data).includes('\t') && tab.cmdComp && tab.cmdComp.visible) {
      if (!tab.atPasswordPrompt && applyCmdComplete(tab, term)) {
        dlog('SEND', `${sessionId} 补全:${JSON.stringify(tab.inputBuf.slice(0, 60))}`);
        return;
      }
      hideCmdComplete(tab);
    }
    // 命令补全:↑↓ 在补全面板可见时切换候选选择(不发远程,避免和 shell 历史冲突)
    if (tab.cmdComp && tab.cmdComp.visible) {
      const d = String(data);
      const isUp = d === '\x1b[A' || d === '\x1bOA';
      const isDown = d === '\x1b[B' || d === '\x1bOB';
      if (isUp || isDown) {
        const n = tab.cmdComp.candidates.length || 1;
        tab.cmdComp.selected = (tab.cmdComp.selected + (isUp ? -1 : 1) + n) % n;
        renderCmdComplete(tab, term);
        return;
      }
    }
    // 转义序列(方向键/Home/End 等)或 Tab(补全)→ 行内容可能被服务器改写
    // (历史回显 / 自动补全),本地输入镜像不再可信,标记 dirty,回车时从缓冲区还原真实命令
    if (String(data).includes('\x1b') || String(data).includes('\t')) {
      tab.inputDirty = true;
      tab.inputBuf = '';
      hideCmdComplete(tab); // 转义/远程 Tab 补全会改写行 → 隐藏本地补全
    }
    for (const ch of data) {
      if (ch === '\r' || ch === '\n') {
        lineOnEnter = tab.inputBuf.trim();
        tab.inputBuf = '';
        // 回车提交后密码提示已消费:解除补全抑制(服务器若再次要密码,新输出会重新置位)
        tab.atPasswordPrompt = false;
        hideCmdComplete(tab);
      } else if (ch === '\x7f' || ch === '\b') {
        tab.inputBuf = tab.inputBuf.slice(0, -1); // 退格
        maybeShowCmdComplete(tab, term); // 退格后重新匹配候选
      } else if (ch === '\x03' || ch === '\x15') {
        tab.inputBuf = ''; // Ctrl+C / Ctrl+U 清空当前行
        hideCmdComplete(tab);
      } else if (ch >= ' ' && ch !== '\x1b') {
        // 开始输入第一个字符时,快照当前缓冲区行作为提示符(此刻行里只有提示符)。
        // 这样即使是第一条命令、还没"学习过提示符",Tab 补全/历史回显也能正确还原命令。
        if (tab.inputBuf === '' && !tab.inputDirty) {
          try {
            const l = term.buffer.active.getLine(term.buffer.active.cursorY);
            const t = l ? l.translateToString(true).trimEnd() : '';
            if (t) tab.promptText = t;
          } catch { /* ignore */ }
        }
        tab.inputBuf += ch;
        maybeShowCmdComplete(tab, term); // 输入命令前缀后弹候选
      }
    }
    // 本地输入镜像复位:回车后**无论是否记录命令**都要清掉"本行被服务器改写"(dirty)标记。
    // 旧版把复位写在下面的 cmdRecord 开关里 → 关掉命令记录后,按一次 ↑/↓ 就永久 dirty,
    // 命令补全(maybeShowCmdComplete 见 dirty 直接早退)与提示符学习再也不工作。
    //
    // dirty 时本地镜像 inputBuf 是空的/不可信的(↑ 历史回显、远程 Tab 补全都会改写行)。
    // 旧版危险命令检查只看 inputBuf → 按 ↑ 调出历史里的 `rm -rf /` 再回车**不弹确认直接执行**
    // (生产保护被绕过)。现在 dirty 时从终端缓冲区还原真实命令行,供危险检查/命令记录/cd 跟踪共用。
    let effectiveCmd = lineOnEnter;
    if (lineOnEnter != null) {
      const wasDirty = tab.inputDirty;
      tab.inputDirty = false;
      let recalled = '';
      if (wasDirty) {
        recalled = recoverRecalledCommand(tab, term); // 去掉提示符的完整命令
        // 还原失败(还没学到提示符)时退回当前行原文(含提示符,危险正则照样能命中)
        effectiveCmd = recalled || lastBufferLineText(term) || lineOnEnter;
      }
      // 跟踪 cd 命令 → 更新 shell 当前目录(作为 WinSCP 打开时的起始目录 / RemoteDirectory;
      // 与"命令记录"开关无关,这个定位总是需要)
      tab.lastCmd = String(effectiveCmd || ''); // 记住刚刚提交的整行(判定 Password: 归属用)
      if (effectiveCmd) trackShellCwd(tab, effectiveCmd);
      // 命令记录:开关开启时才记。
      if (state.settings.cmdRecord !== false) {
        if (wasDirty) {
          // 行被服务器改写(↑↓ 历史回显):从终端缓冲区还原真实命令(去掉提示符)
          if (recalled) recordCommand(cmdHostKey(session), recalled);
        } else if (lineOnEnter) {
          recordCommand(cmdHostKey(session), lineOnEnter);
          // 学习提示符:提示符 = 缓冲区当前行去掉"刚输入的命令"
          try {
            const buf = term.buffer.active;
            const line = buf.getLine(buf.cursorY);
            const txt = line ? line.translateToString(true).trim() : '';
            if (txt.endsWith(lineOnEnter)) {
              tab.promptText = txt.slice(0, txt.length - lineOnEnter.length).trimEnd();
            }
          } catch { /* ignore */ }
        }
      }
    }
    // 生产环境保护:危险命令先弹确认(分级:critical 严重 / high 危险,原因细化)。
    // 判定统一在 confirmDangerousOnTabs(与一键入口共用同一套规则)。
    if (lineOnEnter != null && effectiveCmd) {
      const targets = state.broadcast
        ? [...state.tabs.values()].filter((t) => t.status === 'connected')
        : [tab];
      if (!confirmDangerousOnTabs(targets, effectiveCmd, state.broadcast ? '广播模式:会发到所有已连接会话' : '终端手敲')) {
        // 拒绝:命令不执行,并且**清掉远端行上的这行文本**(Ctrl+U)——
        // 否则它留在行里,之后用"快捷命令/代码块执行"等一键入口会把两段拼成一条发给 shell
        // (实测:拒绝后行残留 → 后续命令变成 `…danger-1rm -rf …`)。本地镜像同步清空。
        sendInput(sessionId, '\x15\x0b'); // 光标前后都清(行中间时 Ctrl+U 会留尾巴)
        tab.inputBuf = '';
        hideCmdComplete(tab);
        return;
      }
    }
    if (!inputAtPasswordPrompt) dlog('SEND', `${sessionId} ${JSON.stringify(String(data).slice(0, 80))}${data.length > 80 ? '…' : ''}`);
    // 密码提示处的输入 → noLog(主进程跳过会话日志与录制)
    sendInput(sessionId, data, inputAtPasswordPrompt ? { noLog: true } : undefined); // 普通输入照发(广播模式也走这里)
  });
  // 窗口尺寸变化 → 同步给服务器(否则 vim 全屏会错位)
  term.onResize(({ cols, rows }) => window.api.sshResize(sessionId, cols, rows));

  // ---- 复制 / 粘贴(第 5 课) ----
  // xterm 自带鼠标拖选;这里用 attachCustomKeyEventHandler 精确控制快捷键:
  //   复制: Cmd/Ctrl + C(有选中内容时)或 Cmd/Ctrl + Shift + C
  //   粘贴: Cmd/Ctrl + Shift + V(原生 Cmd/Ctrl+V 由 xterm 自己处理)
  // 关键点:终端里 Ctrl+C 是"中断信号",所以只有"有选中文字"才拦截做复制,
  //         没选中就放行给服务器当 ^C。
  const isMac = navigator.platform.toUpperCase().includes('MAC');
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true;
    const mod = isMac ? e.metaKey : e.ctrlKey; // Mac 用 Cmd,其他用 Ctrl

    // 搜索:Cmd/Ctrl + F 打开终端内搜索
    if (mod && (e.key === 'f' || e.key === 'F')) {
      openTermSearch();
      return false;
    }

    // 复制(有选中内容 或 Shift+C 时拦截)
    if (mod && (e.key === 'c' || e.key === 'C') && (e.shiftKey || term.getSelection())) {
      const sel = term.getSelection();
      if (sel) window.api.copyText(sel);
      return false; // 吃下这个按键,不发给服务器
    }
    // 粘贴
    if (mod && e.shiftKey && (e.key === 'v' || e.key === 'V')) {
      const text = window.api.readClipboard();
      if (text) term.paste(text);
      return false;
    }
    return true;
  });

  const tab = {
    sessionId, session, title, el: tabEl, paneEl, term, fit,
    defaultCreds,            // 会话默认账号(改标签颜色/存 root 密码时回写用,别用当前账号)
    activeAccountId: account.id, // 当前连接用的账号(重连/复制沿用)
    titleSpan,               // 标签上的标题元素(重命名标签时改它)
    customTitle: null,       // 用户改的标签名(null=用会话名)
    status: 'connecting',
    noLogin: false,          // 远端账号 nologin(检测到后停止自动重连并给提示)
    shellCwd: null,          // 该标签交互 shell 的当前目录(跟踪 cd 命令;null=未知,SFTP 用默认)
    reconnectAttempts: 0,   // 已自动重连次数
    reconnectTimer: null,   // 重连定时器
    userClosed: false,      // 是否用户主动关闭(主动关闭不重连)
    decoder: new TextDecoder(), // 流式 UTF-8 解码(用于关键字高亮)
    inputBuf: '',           // 当前输入行缓冲(生产环境危险命令检测用)
    inputDirty: false,      // 行是否被服务器改写(方向键历史等)→ 本地镜像不可信
    lastCmd: '',            // 上一次回车提交的命令(含 ↑ 历史还原):判断"这个 Password: 是谁要的"(su/sudo)
    autoPwSends: 0,         // 本次连接里已经自动填充了几次登录密码(见 AUTO-PASSWORD-GUARD)
    autoPwFails: 0,         // 本标签累计被服务端拒了几次密码
    autoPwBlocked: false,   // 熔断:密码连续被拒 → 不再自动填充(避免触发账号锁定)
    suPendingTimer: null,   // "即将出现 su 密码提示"的兜超时(提示不来就复位,否则会永久抑制登录密码填充)
    suArmedByMenu: false,   // root 密码是否是右键「🔐 切换 root」武装的(区别于手敲 su)
    suFails: 0,             // root 密码被服务端拒了几次(到 SU_MAX_FAILS 就只允许手动输入)
    suAutoBlocked: false,   // root 密码自动发送已熔断
    suLastUser: 'root',     // 最近一次 su 的目标用户(失败计数按用户归属,不能都算到 root 头上)
    suAutoUser: 'root',     // 最近一次武装 suAutoPw 的目标用户
    suFailsByUser: {},      // 每个用户的 su 密码失败计数(防 A 账号被拒却把 B 账号一起熔断)
    suAutoBlockedByUser: {},// 每个用户的 su 自动发送熔断标记
    suPwCache: {},          // 本次运行手输/记住的 su 密码(不落盘;落盘走 su_password/accounts.suPassword)
    promptText: '',         // 学习到的 shell 提示符(用于从缓冲区还原被历史回显的命令)
    searchAddon,            // 终端内搜索插件
    cmdComp: { visible: false, candidates: [], selected: 0 }, // 命令补全状态
    cmdCompCmds: [],        // 该主机历史高频命令(首词),补全候选之一
    cmdCompQuick: [],       // 快捷命令,补全候选之一
  };
  tab.linkProvider = linkProvider; // 终端链接识别句柄(回归用例可直取;dispose 随 tab 一起)
  state.tabs.set(sessionId, tab);
  // 命令补全候选:异步加载(该主机历史高频 + 快捷命令),一次缓存,不阻塞连接
  try { window.api.recommendCmds(cmdHostKey(session)).then((r) => { if (Array.isArray(r)) tab.cmdCompCmds = r.map((x) => ({ cmd: String(x.command || '').trim().split(/\s+/)[0], desc: x.desc || '' })).filter((x) => x.cmd); }).catch(() => {}); } catch { /* ignore */ }
  try { window.api.quickList().then((r) => { if (r && r.ok) tab.cmdCompQuick = r.cmds || []; }).catch(() => {}); } catch { /* ignore */ }
  tab.__imeReset = setupImeGuard(term); // 输入法组合状态看护(见 setupImeGuard)
  // vim 等全屏 TUI 退出(备用屏切回普通 buffer)后,xterm 内部 _isComposing 可能残留卡死 →
  // 键盘被当组合吞掉(现象:保存退出后终端无法操作,点窗口外触发 blur 才恢复)。
  // 监听 buffer 切换,主动复位组合 + 重新聚焦终端,从根上避免卡死。
  try {
    if (term.buffer && term.buffer.onBufferChange) {
      term.buffer.onBufferChange(() => {
        try { tab.__imeReset && tab.__imeReset(); } catch { /* ignore */ }
        // 补焦点有前提(否则远端一切备用屏就把用户的焦点抢走):
        //  ① 只有"用户正在看的这个标签"才补 —— 后台标签(批量连接开出来的)切备用屏不该抢焦点;
        //  ② 焦点正停在别的输入框里(路径框/搜索框/堡垒机地址框)时不补 —— 否则正在打字就被拽走。
        // 初衷不变:vim 等全屏程序退出后终端仍能输入(此时焦点通常在 body 或终端自己身上)。
        if (state.activeSessionId !== sessionId) return;
        const ae = document.activeElement;
        const typingElsewhere = !!ae && ae !== term.textarea &&
          (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable === true);
        if (typingElsewhere) return;
        try { term.focus(); } catch { /* ignore */ }
      });
    }
  } catch { /* ignore */ }
  recordRecent(sessionId); // 记入"最近连接"

  // renderLayout 会重建终端容器 DOM(把激活面板摘下来再挂回),挂回不会恢复键盘焦点 →
  // 焦点掉到 body。旧版因为紧接着 activateTab(内含 term.focus)而被掩盖;后台模式必须自己还回去。
  const focusWasInActiveTerm = (() => {
    const a = state.tabs.get(state.activeSessionId);
    return !!(a && a.term && document.activeElement === a.term.textarea);
  })();
  renderLayout();
  // 后台模式:跳过 activateTab(它=切激活标签 + term.focus())。
  // 注意:此时 paneEl 不在 DOM 里,下面的 fit 重试量不到尺寸 → 该标签先按默认 80x24 建 PTY,
  // 用户点开该标签时 activateTab → fit + scheduleRefit → sshResize 自愈(与切标签同一路径)。
  // 无激活标签(首个连接)时仍走前台:否则界面会停在"没有终端"的空态。
  if (background && state.activeSessionId && state.tabs.has(state.activeSessionId)) {
    if (focusWasInActiveTerm) { try { state.tabs.get(state.activeSessionId).term.focus(); } catch { /* ignore */ } }
  } else {
    activateTab(sessionId);
  }
  scheduleRefit(tab, 200); // 连接后延迟重适配:等布局/字体稳定,确保终端填满(防止只占上半部分)

  // ---- 等 xterm 量出字符尺寸,再按真实终端尺寸发起连接 ----
  // term.open 时 paneEl 还没挂进 DOM,渲染器量不到字符宽高,fit 会 bailed 保持默认 80x24;
  // 此时把 80x24 发给主进程,服务器 PTY 就按 80x24 创建 → 高窗口里 vim 只占上半屏。
  // 挂上 DOM 后要等 xterm 渲染器跑完一帧、量出 actualCellWidth 才肯 resize,于是逐帧重试 fit,
  // 直到拿到真实 cols/rows(探针实证:80x24 → 94x44)。
  await new Promise((resolve) => {
    let tries = 0;
    const settle = () => { try { tab.fit.fit(); } catch { /* ignore */ } resolve(); };
    const to = setTimeout(settle, 200); // 兜底:窗口后台化 rAF 不触发时也不卡住连接
    const attempt = () => {
      try { tab.fit.fit(); } catch { /* ignore */ }
      if (tab.term.cols > 80 || tab.term.rows > 24 || ++tries >= 6) { clearTimeout(to); return settle(); }
      requestAnimationFrame(attempt);
    };
    requestAnimationFrame(attempt);
  });

  // ---- 发起 SSH 直连 ----
  connectInto(tab, session);
}

// 延迟重新适配终端尺寸(连接/切换标签/字体加载后调用,避免终端只占容器上半部分)
function scheduleRefit(tab, delay) {
  setTimeout(() => {
    try {
      tab.fit.fit();
      window.api.sshResize(tab.sessionId, tab.term.cols, tab.term.rows);
      tab.term.refresh(0, tab.term.rows - 1); // 强制全量重绘:清掉布局切换后 canvas 残留的重影
    } catch { /* ignore */ }
  }, delay || 150);
}

// 把会话连进指定标签(首次连接 和 断线重连 共用)
function connectInto(tab, session, isReconnect) {
  // 守卫:发起连接前标签可能已被用户关闭(fit 等待期间点了 ✕)。
  // 此时 tab 已 dispose 且不在 state.tabs 里,继续连会产生无人监听的"幽灵连接",
  // 主进程连接池里永久挂一个 sessionId,数据没人收、日志持续写。
  // 正确做法:让主进程把还没建立的连接关掉,直接放弃本次连接。
  if (!state.tabs.has(tab.sessionId)) {
    window.api.sshClose(tab.sessionId);
    return;
  }
  setTabStatus(tab.sessionId, 'connecting');
  if (isReconnect) {
    try { tab.term.reset(); } catch { /* ignore */ } // 重连前清屏:避免新旧输出叠在一起(字符重影/重复)
    tab.term.write('\r\n\x1b[36m[正在尝试重连...]\x1b[0m\r\n');
  }
  // 连接初始化掩码:**在发起连接前就置位**(不是等 connected 才置)。
  // 服务器 banner/MOTD 随 shell 数据一起到,可能抢在 connected 状态之前到达 → 没掩码就显示出来(闪一下)。
  // 提前置位后,banner 从头到尾被缓冲不显示;然后清屏重印干净提示符再释放。
  // 所有 SSH 会话都掩(含 H3C 堡垒机经 accessclient 连的设备:utf8 走编码探针释放,
  // 手动指定编码如 GBK 的由 connected 后的固定延时释放);telnet 不掩(保持原有显示)。
  tab.initMask = (session.protocol || 'ssh') !== 'telnet';
  tab.initBuf = '';
  // 新一次连接 = 新的自动填充预算(autoPwBlocked 仍保留:密码错两次是账号层面的问题,
  // 重连也救不了,必须等用户改密码/手动输入)。
  tab.autoPwSends = 0;
  tab.autoPwSent = false;
  tab.autoPwBuf = '';
  tab.suPendingTimer = null;
  tab.suLastUser = 'root';
  tab.suAutoUser = 'root';
  tab.lastCmd = '';
  if (tab.encSettleTimer) { clearTimeout(tab.encSettleTimer); tab.encSettleTimer = null; } // 重连:清掉上一轮的延迟释放
  tab.encoding = session.encoding || 'utf8'; // 终端编码(GBK 时主进程会转码)
  tab.decoder = new TextDecoder(); // 重置流式解码器:断线瞬间残留的多字节序列状态不能带到重连后首块(否则首字符偶发乱码)
  const fail = (res) => {
    dlog('CONN', `${tab.sessionId} 连接失败: ${res.error}`);
    // 连接失败:释放初始化掩码,让错误信息显示出来;若是重连失败,继续安排下一次
    tab.initMask = false;
    tab.initBuf = '';
    setTabStatus(tab.sessionId, 'closed');
    tab.term.write(`\r\n\x1b[31m[连接失败] ${res.error}\x1b[0m\r\n`);
    setStatus('连接失败', 'var(--red)');
    // 堡垒机直连会话失败:记入诊断包(同步失败走这里,不经过 onSshStatus)
    if (session && session.bastionKey) bastionLog({ ev: 'ssh-error', sessionId: tab.sessionId, bastionKey: session.bastionKey, host: session.host, port: session.port, account: session.username, error: res.error });
    if (isReconnect) scheduleReconnect(tab);
  };
  const isTelnet = (session.protocol || 'ssh') === 'telnet';
  dlog('CONN', `${session.name} 发起连接 ${session.username || ''}@${session.host}:${session.port || (isTelnet ? 23 : 22)} (${isTelnet ? 'telnet' : 'ssh'}${session.jump && session.jump.host ? ' · 经跳板 ' + session.jump.host : ''})`);
  // 连接期间输出被掩码(不显示服务器 banner) → 终端是空白。显示一行「正在连接…」提示,
  // 否则用户看着黑屏几秒以为卡死了;探针完成清屏时会被清掉。
  if (!isReconnect && tab.initMask) {
    try { tab.term.write('\x1b[2m正在连接…\x1b[0m'); } catch { /* ignore */ }
  }
  const p = isTelnet
    ? window.api.telnetConnect(tab.sessionId, {
        host: session.host,
        port: session.port || 23,
        username: session.username || '', // telnet 自动登录(可选):检测 login:/password: 提示自动发送
        password: session.password || '',
        cols: tab.term.cols,
        rows: tab.term.rows,
        timeoutMs: 15000,
        sessionName: session.name || '',
        sessionLog: state.settings.sessionLog !== false,
        encoding: tab.encoding,
      })
    : window.api.sshConnect(tab.sessionId, {
        host: session.host,
        port: session.port || 22,
        username: session.username,
        password: session.password,
        privateKey: session.private_key || '', // 密钥认证:私钥文件路径
        passphrase: session.passphrase || '',
        cols: tab.term.cols,
        rows: tab.term.rows,
        verifyHostKey: state.settings.verifyHostKey !== false, // 指纹校验开关
        autoTrustHostKey: state.settings.autoTrustHostKey === true, // 自动信任新主机(不弹窗,仍记录指纹)
        sessionName: session.name || '', // 会话日志文件名用它
        sessionLog: state.settings.sessionLog !== false, // 会话日志开关
        jump: session.jump && session.jump.host ? session.jump : null, // 跳板机(SSH 代理),直连则为 null
      });
  p.then((res) => { if (res && !res.ok) fail(res); })
   // 主进程 handler 抛异常(如 DB 锁、参数异常)时 invoke 会 reject:
   // 不 catch 的话标签永远停在 connecting、终端无任何提示、也不触发重连。
   .catch((e) => fail({ error: (e && e.message) || '连接异常' }));
}

// ---- 断线自动重连(参考 Netcatty 的长驻工作流) ----
// 意外断开后按 2/4/8/16/30 秒退避重连,最多 MAX_RECONNECT 次
const MAX_RECONNECT = 5;
function scheduleReconnect(t) {
  if (state.settings.autoReconnect === false) return; // 设置里关闭了自动重连
  if (t.noLogin) return; // 账号 nologin:重试无意义,已给出提示
  if (t.userClosed || !state.tabs.has(t.sessionId)) return;
  clearTimeout(t.reconnectClearTimer); // 连接没能稳定(瞬连瞬断),挂起的"清零重连计数"作废
  if (t.reconnectTimer) return; // 已有定时器,不重复安排
  if (t.reconnectAttempts >= MAX_RECONNECT) {
    t.term.write(`\r\n\x1b[31m[自动重连 ${MAX_RECONNECT} 次仍失败,已停止;可关闭标签后重新连接]\x1b[0m\r\n`);
    setTabStatus(t.sessionId, 'closed');
    return;
  }
  const delay = Math.min(30, 2 * Math.pow(2, t.reconnectAttempts)); // 2,4,8,16,30
  t.reconnectAttempts++;
  t.term.write(`\r\n\x1b[33m[连接断开, ${delay} 秒后自动重连(第 ${t.reconnectAttempts} 次)]\x1b[0m\r\n`);
  setStatus(`自动重连中(${t.reconnectAttempts}/${MAX_RECONNECT})...`, 'var(--orange)');
  t.reconnectTimer = setTimeout(() => {
    t.reconnectTimer = null;
    if (t.userClosed || !state.tabs.has(t.sessionId)) return;
    connectInto(t, t.session, true);
  }, delay * 1000);
}

function activateTab(sessionId) {
  state.activeSessionId = sessionId;
  updateRecordBtn(); // 录制按钮跟随新标签的录制状态
  updateConnectBtn(); // 连接/断开按钮跟随新激活标签的状态

  // 标签高亮 + 聚焦
  for (const [id, t] of state.tabs) {
    t.el.classList.toggle('active', id === sessionId);
    if (id === sessionId) {
      try { t.fit.fit(); } catch { /* ignore */ }
      scheduleRefit(t, 150); // 切换后延迟重适配,确保填满
      t.term.focus();
    }
  }

  if (state.splitMode) {
    highlightActiveSlot(); // 分屏:所有面板都在,只更新高亮
  } else {
    renderLayout();        // 单面板:切换显示哪个连接
  }
  syncAllProdUi();
  // renderLayout 重建容器 DOM → 上面那次 term.focus() 的焦点会掉到 body(旧版靠 BODY 兜底转发在救:
  // 按键仍会进终端,但 activeElement 不在终端上,依赖真实焦点的行为如输入法/光标都不对)。
  // 这里把焦点补回激活终端;用户此刻在别的输入框(搜索/地址栏等)打字时不抢。
  try {
    const ae = document.activeElement;
    const typingElsewhere = !!ae && ae !== document.body &&
      (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable === true) &&
      !(ae.classList && ae.classList.contains('xterm-helper-textarea'));
    const at = state.tabs.get(sessionId);
    if (!typingElsewhere && at && at.term) at.term.focus();
  } catch { /* ignore */ }

}

// 断开当前终端连接,但保留标签(显示"已断开",可右键重新连接);不像关闭标签那样移除
function disconnectTab(sessionId) {
  const t = state.tabs.get(sessionId);
  if (!t || !t.session) return;
  if (t.status !== 'connected' && t.status !== 'connecting') return; // 已断开则忽略
  t.manualDisconnect = true; // 防止断开后自动重连
  if (t.reconnectTimer) { clearTimeout(t.reconnectTimer); t.reconnectTimer = null; }
  state.recording.delete(sessionId); // 若在录制,主进程 ssh:close 会自动收尾保存
  updateRecordBtn();
  window.api.sshClose(sessionId); // 主进程结束连接 → 会广播 closed 状态,标签保留
}

// 重新连接已断开的标签:关掉旧标签,用同一会话开新标签
function reconnectTab(sessionId) {
  const t = state.tabs.get(sessionId);
  if (!t || !t.session) return;
  const s = t.session;
  closeTab(sessionId);
  // 沿用本标签当前的账号(不重新弹选择框;想换账号走「👤 以其他账号重连…」)
  connectToServer(s, { accountId: t.activeAccountId, defaultCreds: t.defaultCreds, skipAccountPicker: true });
}

function closeTab(sessionId) {
  const t = state.tabs.get(sessionId);
  if (!t) return;
  t.userClosed = true; // 用户主动关闭 → 不触发自动重连
  if (t.reconnectTimer) { clearTimeout(t.reconnectTimer); t.reconnectTimer = null; }
  state.recording.delete(sessionId); // 若在录制,主进程 ssh:close 会自动收尾保存
  updateRecordBtn();
  window.api.sshClose(sessionId);
  kbdCancelSession(sessionId); // 关标签时取消该会话挂起的 keyboard-interactive 认证挑战
  // 批量/AI 面板里残留该标签的勾选与分屏尺寸,一并清掉,避免计数虚高/集合增长
  state.batchHosts.delete(sessionId);
  state.aiSelectedHosts.delete(sessionId);
  delete state.splitSizes[sessionId];
  t.el.remove();
  try { t.term.dispose(); } catch { /* ignore */ }
  t.paneEl.remove();
  state.tabs.delete(sessionId);
  updateConnectBtn(); // 关闭标签 → 刷新"连接/中断"二合一按钮
  updateBastionSavedBadges(); // 关闭可能带走堡垒机连接的 🔗n 徽标

  if (state.tabs.size === 0) {
    state.activeSessionId = null;
    state.splitMode = null;
    state.splitZoom = null;
    setStatus('就绪');
  } else if (state.activeSessionId === sessionId) {
    const keys = [...state.tabs.keys()];
    activateTab(keys[keys.length - 1]);
  }
  renderLayout();
}

function setTabStatus(sessionId, status) {
  const t = state.tabs.get(sessionId);
  if (!t) return;
  t.status = status;
  updateConnectBtn(); // 连接状态变化 → 刷新工具栏"连接/中断"二合一按钮
  updateBastionSavedBadges(); // 已保存堡垒机连接的 🔗n 徽标跟随连接/断开
  const dot = t.el.querySelector('.tab-status-dot');
  if (!dot) return; // 标签已精简为只显示名称,没有状态点了
  dot.className = `tab-status-dot ${status}`;
}

// =====================================================================
// 分屏(参考 Xshell)
//   splitMode=null → 单视图(只显示当前活动连接,点标签切换)
//   splitMode='v'  → 所有打开连接均分为等宽列
//   splitMode='h'  → 所有打开连接均分为等高行
// =====================================================================

// 渲染终端容器:
//   splitMode=null → 单视图(只显示当前活动连接,点标签切换)
//   splitMode='v'  → 所有连接均分为等宽列
//   splitMode='h'  → 所有连接均分为等高行
// 无打开的连接时隐藏整个终端区域,会话列表占满;有连接时恢复(#79)
function updateTerminalVisibility() {
  const noTerm = state.tabs.size === 0;
  document.querySelector('.main-body').classList.toggle('no-term', noTerm);
  els.welcomeHintSession.classList.toggle('hidden', !noTerm);
  applyPanelCollapsed(); // 无终端状态变化 → 重算左面板显隐(防"折叠+无终端"时右侧面板独占跑到最左)
}

function renderLayout() {
  updateTerminalVisibility();
  const container = els.terminalContainer;
  if (state.tabs.size === 0) {
    container.innerHTML = '';
    updateSplitButtons();
    return;
  }
  container.innerHTML = '';

  const list = [...state.tabs.values()]; // 所有打开连接
  // 放大中的面板被关掉时,自动还原网格(否则会渲染出空面板)
  if (state.splitZoom && !list.some((t) => t.sessionId === state.splitZoom)) state.splitZoom = null;
  if (state.splitMode === 'v' || state.splitMode === 'h') {
    const wrap = document.createElement('div');
    wrap.className = `split-${state.splitMode}`;
    // 放大态:只显示被放大的那一个面板(其余连接还开着,只是不占屏幕)
    const visible = state.splitZoom ? list.filter((t) => t.sessionId === state.splitZoom) : list;
    for (const t of visible) wrap.appendChild(makeSlot(t));
    // 正常网格:面板之间插可拖动分隔条(放大时单面板,不插)
    if (!state.splitZoom) addSplitDividers(wrap, state.splitMode);
    container.appendChild(wrap);
  } else {
    // 默认单视图:只显示当前活动连接
    const active = state.tabs.get(state.activeSessionId) || list[0];
    if (active) container.appendChild(active.paneEl);
  }

  renderTabs();
  refitAll();
  updateSplitButtons();
}

// 在分屏面板之间插入"可拖动分隔条",让用户把某个面板拖大拖小(不再全是均分)
function addSplitDividers(wrap, axis) {
  // axis:'v' = 左右列,分隔条竖直,拖它改"左边面板"的宽度
  //      'h' = 上下行,分隔条水平,拖它改"上面面板"的高度
  const slots = [...wrap.querySelectorAll('.pane-slot')];
  wrap.style.gap = '0'; // 有分隔条时不再用 gap 当分割线,由分隔条承担
  for (let i = 0; i < slots.length - 1; i++) {
    const div = document.createElement('div');
    div.className = `split-divider split-divider-${axis}`;
    div.title = '拖动调整面板大小(双击恢复均分)';
    slots[i].after(div); // 分隔条插在左右/上下两个面板之间
    makeSplitDivider(div, axis, slots[i], wrap);
    div.addEventListener('dblclick', () => {
      // 双击:恢复该面板为均分(清掉记住的大小)
      delete state.splitSizes[slots[i].dataset.sessionId];
      slots[i].style.flex = '';
      refitAll();
    });
  }
}

// 分隔条拖动:改"分隔条之前那个面板"的尺寸,其余面板均分剩余空间
function makeSplitDivider(divider, axis, slot, wrap) {
  divider.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const startPos = axis === 'x' || axis === 'v' ? e.clientX : e.clientY;
    const startSize = axis === 'x' || axis === 'v' ? slot.offsetWidth : slot.offsetHeight;
    const onMove = (ev) => {
      const pos = axis === 'x' || axis === 'v' ? ev.clientX : ev.clientY;
      const delta = pos - startPos; // 分隔条在面板"后面":往右/往下拉 = 面板变大
      const min = 80;
      const max = (axis === 'x' || axis === 'v' ? wrap.offsetWidth : wrap.offsetHeight) - 80;
      const size = Math.min(max, Math.max(min, startSize + delta));
      slot.style.flex = `0 0 ${size}px`; // 固定这个面板大小,其余均分
      // 记住大小:重新渲染(开面板/关标签)后不丢
      state.splitSizes[slot.dataset.sessionId] = state.splitSizes[slot.dataset.sessionId] || {};
      state.splitSizes[slot.dataset.sessionId][axis] = size;
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      refitAll(); // 拖完重新适配终端
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
}

// 工具栏自适应:先压缩按钮间距、压到底(4px)还放不下才换行。
// 间距默认 14px;窗口变窄时按"内容单行自然宽度"精确计算恰好放一行的 gap
// (上限 14px / 下限 4px),避免 clamp(1vw) 那种比例式 gap 在还能压缩时就提前换行。
function packToolbar() {
  const tb = document.querySelector('.toolbar');
  if (!tb) return;
  const items = tb.children.length;
  const MAXG = 3, MING = 2; // 间距上限 3px/下限 2px:工具栏按钮尽量靠近
  const prevWrap = tb.style.flexWrap, prevGap = tb.style.gap;
  const prevFlex = [];
  try {
    // 逐项置 flex 0 0 auto 量固有宽度(spacer 为 0,sep 为 1px,按钮为内容宽)
    tb.style.flexWrap = 'nowrap'; tb.style.gap = '0px';
    for (const ch of tb.children) { prevFlex.push(ch.style.flex); ch.style.flex = '0 0 auto'; }
    let natural = 0;
    for (const ch of tb.children) natural += ch.offsetWidth;
    // 内容盒宽度 = clientWidth 减水平 padding(否则算出的 gap 偏大、实际仍换行)
    const cs = getComputedStyle(tb);
    const avail = tb.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const fitGap = (avail - natural) / items; // 恰好放下整行时的间距
    tb.style.setProperty('--toolbar-gap', Math.max(MING, Math.min(MAXG, fitGap)) + 'px');
  } finally {
    for (let i = 0; i < tb.children.length; i++) tb.children[i].style.flex = prevFlex[i];
    tb.style.flexWrap = prevWrap; tb.style.gap = prevGap;
  }
}

// 重新适配所有终端的尺寸(面板开关/分隔条拖动后调用,避免输出超出边界)
function refitAll() {
  for (const t of state.tabs.values()) {
    try {
      t.fit.fit();
      window.api.sshResize(t.sessionId, t.term.cols, t.term.rows);
      t.term.refresh(0, t.term.rows - 1); // 强制全量重绘:清掉分屏/切换标签后 canvas 残留的重影
    } catch { /* ignore */ }
  }
}

// 构造一个分屏面板:顶部内嵌该连接的标签条(含放大按钮),下方是终端
function makeSlot(t) {
  const slot = document.createElement('div');
  slot.className = 'pane-slot';
  slot.dataset.sessionId = t.sessionId;
  const active = t.sessionId === state.activeSessionId;
  const zoomed = state.splitZoom === t.sessionId;
  slot.classList.toggle('active', active);

  // 用户拖过分隔条的话,恢复记住的面板大小(否则均分)。
  // 放大态下只有单个面板,必须撑满,所以不套用记住的大小。
  const saved = !state.splitZoom && state.splitSizes[t.sessionId] && state.splitSizes[t.sessionId][state.splitMode];
  if (saved) slot.style.flex = `0 0 ${saved}px`;

  // 面板自己的标签条(标签放在分屏后的终端里)
  const tabs = document.createElement('div');
  tabs.className = 'pane-tabs';
  tabs.appendChild(t.el);
  t.el.classList.toggle('active', active);

  // 放大/还原按钮(tmux 的 zoom-pane):放大当前面板占满终端区,再点还原
  const zoomBtn = document.createElement('button');
  zoomBtn.className = 'btn-mini pane-zoom-btn';
  zoomBtn.textContent = zoomed ? '⤡ 还原' : '⤢ 放大';
  zoomBtn.title = zoomed ? '还原到分屏网格' : '放大此面板(快捷键 Cmd+Enter)';
  zoomBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.splitZoom) {
      state.splitZoom = null; // 已放大 → 还原
    } else {
      activateTab(t.sessionId);
      state.splitZoom = t.sessionId; // 未放大 → 放大当前面板
    }
    renderLayout();
    setStatus(state.splitZoom ? `已放大:${t.title} (Cmd+Enter 还原)` : '已还原分屏', 'var(--green)');
  });
  tabs.appendChild(zoomBtn);

  slot.appendChild(tabs);
  slot.appendChild(t.paneEl);
  return slot;
}

// 分屏模式下切换标签时,高亮活动面板 + 面板内嵌标签
function highlightActiveSlot() {
  for (const slot of els.terminalContainer.querySelectorAll('.pane-slot')) {
    const active = slot.dataset.sessionId === state.activeSessionId;
    slot.classList.toggle('active', active);
    const tab = slot.querySelector('.pane-tabs .tab');
    if (tab) tab.classList.toggle('active', active);
  }
}

// 分屏按钮 = 布局开关:
//   点"垂直分屏" → 所有连接均分为等宽列
//   点"横向分屏" → 所有连接均分为等高行
//   再点当前模式 → 回到自动网格
function splitActivePane(dir) {
  if (state.tabs.size === 0) { alert('请先打开至少一个连接再分屏'); return; }
  state.splitMode = state.splitMode === dir ? null : dir;
  renderLayout();
  setStatus(
    state.splitMode === null
      ? '自动网格布局'
      : `${dir === 'v' ? '垂直' : '横向'}均分:${state.tabs.size} 个连接`,
    'var(--green)'
  );
}

// ---------- 分屏增强:面板切换快捷键 + 放大/还原 ----------
// 聚焦到第 n 个面板/标签(Cmd+数字)
function focusPaneByIndex(n) {
  const list = [...state.tabs.values()];
  if (n >= 1 && n <= list.length) activateTab(list[n - 1].sessionId);
}

// 前后切换面板焦点(Cmd+Alt+方向键);分屏时切面板,单视图时等同切标签
function focusPaneRelative(dir) {
  const list = [...state.tabs.values()];
  if (!list.length) return;
  const cur = list.findIndex((t) => t.sessionId === state.activeSessionId);
  const next = dir < 0 ? (cur - 1 + list.length) % list.length : (cur + 1) % list.length;
  activateTab(list[next].sessionId);
}

// 放大当前面板占满终端区 / 还原(tmux 的 zoom-pane)
function toggleSplitZoom() {
  if (!state.splitMode) return;
  const t = state.tabs.get(state.activeSessionId);
  if (!t) return;
  state.splitZoom = state.splitZoom ? null : t.sessionId;
  renderLayout();
  setStatus(state.splitZoom ? `已放大:${t.title} (Cmd+Enter 还原)` : '已还原分屏', 'var(--green)');
}

// 分屏快捷键:Cmd+Enter=放大/还原,Cmd+Alt+方向键=前后切面板,Cmd+数字=直达第 N 个
// 终端聚焦时 xterm 用隐藏 textarea 接收输入,它的 class 是 xterm-helper-textarea,
// 所以只有"真正的输入框"里才跳过快捷键,终端里照样生效。
document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey)) return;
  const t = e.target;
  if (t && t.tagName === 'TEXTAREA' && !t.classList.contains('xterm-helper-textarea')) return;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT')) return;

  if (e.key === 'Enter' && !e.altKey && !e.shiftKey) {
    if (state.splitMode) { e.preventDefault(); toggleSplitZoom(); } // Cmd+Enter:放大/还原
    return;
  }
  if (e.altKey && ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(e.key)) {
    e.preventDefault();
    focusPaneRelative((e.key === 'ArrowLeft' || e.key === 'ArrowUp') ? -1 : 1);
    return;
  }
  if (!e.altKey && /^[1-9]$/.test(e.key)) {
    e.preventDefault();
    focusPaneByIndex(Number(e.key)); // Cmd+数字:直达第 N 个
  }
});

// 同步"视图"按钮和下拉菜单:只点亮"实际分屏方向"对应的项
function updateSplitButtons() {
  const onV = state.splitMode === 'v';
  const onH = state.splitMode === 'h';
  els.btnView.classList.toggle('active', !!state.splitMode);
  els.btnView.textContent = onV ? '垂直分屏' : onH ? '横向分屏' : '视图';
  els.btnView.title = onV ? '垂直分屏中(再点可取消)' : onH ? '横向分屏中(再点可取消)' : '视图:垂直/横向分屏';
  const vItem = els.viewMenu.querySelector('[data-split="v"]');
  const hItem = els.viewMenu.querySelector('[data-split="h"]');
  if (vItem) vItem.classList.toggle('active', onV);
  if (hItem) hItem.classList.toggle('active', onH);
}

// 视图下拉菜单:点按钮弹出(定位在按钮下方),选完或点外面收起
function toggleViewMenu() {
  if (!els.viewMenu.classList.contains('hidden')) { els.viewMenu.classList.add('hidden'); return; }
  const rect = els.btnView.getBoundingClientRect();
  els.viewMenu.style.left = `${rect.left}px`;
  els.viewMenu.style.top = `${rect.bottom + 4}px`;
  els.viewMenu.classList.remove('hidden');
}
function closeViewMenu() { els.viewMenu.classList.add('hidden'); }

// 下拉菜单点击:v=垂直分屏,h=横向分屏(再点同项=取消分屏)
function onViewMenuClick(e) {
  const item = e.target.closest('.ctx-item');
  if (!item) return;
  closeViewMenu();
  const dir = item.dataset.split;
  if (dir === 'v' || dir === 'h') splitActivePane(dir);
}

// ---------- 标签栏 ----------
// 单视图:全局标签栏平铺显示所有连接标签,点标签切换显示哪个
// 分屏:全局标签栏隐藏,每个面板顶部内嵌自己的标签(在终端里)
function renderTabs() {
  els.tabBar.innerHTML = '';
  if (state.splitMode) {
    els.tabBar.classList.add('hidden');
    updateTabScroll();
    return;
  }
  els.tabBar.classList.remove('hidden');
  for (const t of state.tabs.values()) {
    els.tabBar.appendChild(t.el);
    t.el.classList.toggle('active', t.sessionId === state.activeSessionId);
    syncTabProdUi(t);
  }
  syncAllProdUi();
  updateTabScroll();     // 标签增删/切换后刷新滚动按钮
  scrollActiveTabIntoView(); // 把当前标签滚进可视区
}

// 刷新 ◀▶ 滚动按钮:标签溢出时才显示;到头/到尾时禁用对应按钮
function updateTabScroll() {
  const bar = els.tabBar;
  const left = els.tabScrollLeft;
  const right = els.tabScrollRight;
  // 分屏模式标签栏隐藏,按钮也一起藏(否则会在空栏旁边出现)
  if (state.splitMode || bar.classList.contains('hidden')) {
    left.classList.add('hidden');
    right.classList.add('hidden');
    return;
  }
  const hasOverflow = bar.scrollWidth > bar.clientWidth + 2; // +2 容错
  left.classList.toggle('hidden', !hasOverflow);
  right.classList.toggle('hidden', !hasOverflow);
  if (hasOverflow) {
    // 没到最左时左边可用;没到最右时右边可用
    left.disabled = bar.scrollLeft <= 2;
    right.disabled = bar.scrollLeft + bar.clientWidth >= bar.scrollWidth - 2;
  }
}

// 点 ◀ ▶:把标签栏左右滚动一格(约一个标签宽度)
function scrollTabs(dir) {
  const bar = els.tabBar;
  const step = Math.max(120, Math.round(bar.clientWidth * 0.4)); // 一次滚 40% 或至少 120px
  bar.scrollBy({ left: dir * step, behavior: 'smooth' });
  // 滚动结束后再刷新一次按钮状态(平滑滚动完再判定)
  setTimeout(updateTabScroll, 150);
}

// 把当前激活标签滚动到可见区域(切换标签时用)
function scrollActiveTabIntoView() {
  if (state.splitMode) return;
  const bar = els.tabBar;
  const t = state.tabs.get(state.activeSessionId);
  if (!t) return;
  const el = t.el;
  const left = el.offsetLeft - 6;
  const right = left + el.offsetWidth + 6;
  if (left < bar.scrollLeft) bar.scrollLeft = left;
  else if (right > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = right - bar.clientWidth;
  updateTabScroll();
}

// =====================================================================
// SFTP 路径工具(只剩"跟踪终端 cd 目录,给 WinSCP 起始目录用")
// =====================================================================

// 把路径规范化:合并 . / .. ,去掉结尾 / (根目录保留 /)
function normPath(p) {
  if (!p) return '/';
  const isAbs = p.startsWith('/');
  const segs = [];
  for (const s of String(p).split('/')) {
    if (!s || s === '.') continue;
    if (s === '..') { if (segs.length) segs.pop(); }
    else segs.push(s);
  }
  const out = (isAbs ? '/' : '') + segs.join('/');
  return out || (isAbs ? '/' : '.');
}

// 跟踪交互 shell 的 cd 命令,更新 tab.shellCwd(终端当前目录)。
// 用本机 WinSCP 拉起会话时把绝对路径作为 RemoteDirectory 传过去(避免 WinSCP 自己去探 '.'),
// 所以这里持续记录每个标签的"当前目录";不知道就交给主进程现探家目录。
function trackShellCwd(tab, cmdLine) {
  try {
    if (!tab) return;
    const c = String(cmdLine || '').trim();
    // 只认纯 cd(前面无管道/变量赋值/分号等复杂形式,那些无法可靠解析)
    if (!/^cd(\s|$)/.test(c) || /[|;&<>]/.test(c)) return;
    let arg = c.slice(2).trim();
    // 去掉成对引号:cd "/path with space"、cd "C:\Program Files"(Windows 目标常见)
    if (arg.length >= 2 && ((arg[0] === '"' && arg.endsWith('"')) || (arg[0] === "'" && arg.endsWith("'")))) {
      arg = arg.slice(1, -1);
    }
    // Windows 目标(远程 Windows OpenSSH)的 cd 用反斜杠 → SFTP 路径统一正斜杠
    if (/^[A-Za-z]:[\\/]/.test(arg) || arg.startsWith('\\\\')) arg = arg.replace(/\\/g, '/');
    if (!arg || arg === '~' || arg === '~/' ) {
      tab.shellCwd = null; // 回 home:具体路径未知,SFTP 用默认(登录目录)
      return;
    }
    if (arg.startsWith('/')) {
      tab.shellCwd = normPath(arg);
      return;
    }
    // 相对路径:基于当前已知目录拼接(未知时无法解析,保持 null)
    if (tab.shellCwd) tab.shellCwd = normPath(tab.shellCwd + '/' + arg);
  } catch { /* ignore */ }
}

// 字节数 → 人类可读(1024 → 1.0 KB)
// 字节数 → 人类可读(1024 → 1.0 KB)
function formatSize(n) {
  if (!n) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// =====================================================================
// 终端里的链接:Cmd/Ctrl + 点击 → 系统默认浏览器打开
// 需求来源:用户问「能否支持打开浏览器链接」。此前终端里 URL 只是死文本,
// 只能手动拖选再复制到浏览器,查资产/看日志里的文档链接很别扭。
// 设计约束:
//   ① 只有 http/https 才认(避免 javascript:/file: 被当成链接;主进程 IPC 也有白名单双保险);
//   ② 默认必须带修饰键(mac ⌘ / win·linux Ctrl)才打开 —— 裸点击要留给"拖选文本";
//   ③ 行宽窄时 URL 会折行,provideLinks 只给单行,这里自己按 isWrapped 把折行拼回来。
// =====================================================================
// 尽量宽松地抓 URL,尾部标点单独裁掉(中文句号/逗号、英文句号、右括号、引号等)
const TERM_URL_RE = /https?:\/\/[^\s<>"'`，。；、（）【】「」]+/gi;
function trimUrlTail(u) {
  let out = u;
  // 尾部成对括号只裁掉"多出来的那半":.../a_(b) 保留,http://x/y) 裁掉
  for (;;) {
    const last = out.slice(-1);
    if (!last) break;
    if (/[.,;:!?'"”’、，。；：！？]/.test(last)) { out = out.slice(0, -1); continue; }
    if (last === ')') {
      const open = (out.match(/\(/g) || []).length;
      const close = (out.match(/\)/g) || []).length;
      if (close > open) { out = out.slice(0, -1); continue; }
    }
    if (last === ']') {
      const open = (out.match(/\[/g) || []).length;
      const close = (out.match(/\]/g) || []).length;
      if (close > open) { out = out.slice(0, -1); continue; }
    }
    break;
  }
  return out;
}
// 纯函数:从一行文本里抽出所有 URL(带起始列,便于建 range;回归用例直接测它)
function extractTermUrls(text) {
  const out = [];
  if (!text) return out;
  TERM_URL_RE.lastIndex = 0;
  let m;
  while ((m = TERM_URL_RE.exec(text))) {
    const url = trimUrlTail(m[0]);
    if (!/^https?:\/\/[^/?#\s]+$/i.test(url.replace(/\/$/, '')) && !/^https?:\/\/[^/?#\s]+[/?#]/i.test(url)) continue; // 至少要有主机名
    out.push({ url, index: m.index, length: url.length });
  }
  return out;
}
// URL 是否允许打开(与主进程 app:openExternal 的白名单保持一致)
function isOpenableUrl(u) {
  const raw = String(u || '').trim();
  // H3C 客户端协议(v1.0.19):不能交给 new URL() 判定(自定义 scheme 的 token 会被重新编码),
  // 合法性由主进程 lib/h3c-client.js 用同一套正则复核。
  if (raw.toLowerCase().indexOf('accessclient://') === 0) return true;
  try {
    const p = new URL(raw).protocol;
    return p === 'http:' || p === 'https:';
  } catch { return false; }
}
// 打开外链:统一走主进程 IPC(http/https / accessclient 白名单在那边再校验一次)
async function openExternalUrl(url) {
  const isH3cClient = String(url || '').trim().toLowerCase().indexOf('accessclient://') === 0;
  if (!isOpenableUrl(url)) { setStatus('只支持打开 http/https 链接', 'var(--orange)'); return false; }
  try {
    const res = await window.api.openExternal(url);
    if (!res || !res.ok) {
      state.lastOpenExternalError = (res && res.error) || '未知错误';
      setStatus((isH3cClient ? '交给 H3C 客户端失败: ' : '打开浏览器失败: ') + state.lastOpenExternalError, 'var(--red)');
      return false;
    }
    state.lastOpenExternalError = '';
    setStatus(isH3cClient ? '已交给 H3C 客户端打开' : '已在系统浏览器打开:' + url, 'var(--green)');
    return true;
  } catch (e) {
    state.lastOpenExternalError = (e && e.message) || String(e);
    setStatus('打开浏览器失败: ' + state.lastOpenExternalError, 'var(--red)');
    return false;
  }
}
// 给终端注册链接识别器(xterm 5.x:registerLinkProvider)
// 返回 provider 句柄(dispose 用),同时挂在 tab 上方便回归用例直接取
function registerTermLinks(term) {
  if (!term || typeof term.registerLinkProvider !== 'function') return null;
  const buffer = () => term.buffer && term.buffer.active;
  // 把"折行块"拼成一行:text + 每个字符对应的 (bufferLineNumber, col) 映射
  function readWrappedLine(lineNo) {
    const b = buffer();
    if (!b) return null;
    let start = lineNo;
    // bufferLineNumber 是 1-based;向上找到非继续行
    for (let guard = 0; guard < 200; guard++) {
      const ln = b.getLine(start - 1);
      if (!ln || !ln.isWrapped) break;
      start -= 1;
    }
    let text = '';
    const cells = [];
    const cols = term.cols || 80;
    let cur = start;
    for (let guard = 0; guard < 200; guard++) {
      const ln = b.getLine(cur - 1);
      if (!ln) break;
      // 按"单元格"取字符:中文/emoji 占两列(getWidth()===2),用字符串下标当列号会让
      // range 在含 CJK 的行上整体偏移,链接点不准。cells 里每个可见字符记真实列号。
      let lineText = '';
      for (let x = 1; x <= cols; x++) {
        const cell = ln.getCell(x - 1);
        if (!cell) break;
        const w = cell.getWidth();
        if (w === 0) continue; // 双宽字符的右半格:跳过,不重复计字符
        const ch = cell.getChars() || ' ';
        lineText += ch;
        cells.push({ line: cur, col: x });
      }
      text += lineText.replace(/\s+$/, (m) => (ln.isWrapped ? m : '')); // 非折行行尾空白不参与匹配
      const next = b.getLine(cur);
      if (!next || !next.isWrapped) break;
      cur += 1;
    }
    return { text, cells };
  }
  const provider = {
    provideLinks(bufferLineNumber, callback) {
      let info;
      try { info = readWrappedLine(bufferLineNumber); } catch { info = null; }
      if (!info || !info.text) { callback(undefined); return; }
      const found = extractTermUrls(info.text);
      if (!found.length) { callback(undefined); return; }
      const links = found.map((f) => {
        const first = info.cells[f.index];
        const last = info.cells[f.index + f.length - 1];
        if (!first || !last) return null;
        return {
          range: { start: { x: first.col, y: first.line }, end: { x: last.col, y: last.line } },
          text: f.url,
          decorations: { underline: true, pointerCursor: true },
          activate: (event) => {
            // 必须带修饰键:mac ⌘ / 其他 Ctrl(裸点击留给拖选)
            const mod = event && (event.metaKey || event.ctrlKey);
            if (!mod) { setStatus('按住 ' + (navigator.platform.indexOf('Mac') >= 0 ? '⌘' : 'Ctrl') + ' 再点击可打开:' + f.url, 'var(--text-dim)'); return; }
            openExternalUrl(f.url);
          },
          hover: () => setStatus('🔗 ' + f.url + '(按住 ' + (navigator.platform.indexOf('Mac') >= 0 ? '⌘' : 'Ctrl') + ' 点击打开)', 'var(--text-dim)'),
          leave: () => setStatus('', 'var(--text-dim)'),
        };
      }).filter(Boolean);
      callback(links.length ? links : undefined);
    },
  };
  // 返回 { provideLinks, dispose }:既方便回归用例直接按行号取链接,也保留 dispose 随 tab 释放
  try {
    const disposable = term.registerLinkProvider(provider);
    return {
      provideLinks: provider.provideLinks,
      dispose: () => { try { disposable.dispose(); } catch { /* ignore */ } },
    };
  } catch { return null; }
}

function refocusTerminal(sessionId) {
  if (lockOverlayVisible()) { focusLockInput(); return; } // 锁定中:焦点只归密码框
  const ae = document.activeElement;
  if (ae && ae.tagName === 'BUTTON') { try { ae.blur(); } catch { /* ignore */ } }
  const t = state.tabs.get(sessionId);
  if (t) { try { t.term.focus(); } catch { /* ignore */ } }
}

// =====================================================================
// 用本机 WinSCP 打开会话(SFTP)
// —— 见 docs/decision-winscp-integration.md:WinSCP 是 Windows-only 原生程序(GPLv3)
//    无库 API,所以不"集成引擎",只把"主机/账号/密码"拼成一条 SFTP 会话 URL 外链拉起。
// 前提:本机装了 WinSCP(state.winScp.installed);没装时入口点了给提示(v1.0.25 起没有内置面板)。
// 安全:密码只交给主进程拼 argv / 会话 URL,不落盘、不写日志(日志里一律 ***)。
// =====================================================================
// SFTP 只有一个入口:本机 WinSCP(v1.0.25 起内置面板整套删除)。
// 没装 WinSCP / 非 Windows 时入口点了给提示,不存在"面板回落"这套分支。
// WinSCP 会话协议:'sftp'(默认) | 'scp'(绕过 SFTP 子系统,给老设备留路)
function winScpProtocol() {
  return state.settings.winscpProtocol === 'scp' ? 'scp' : 'sftp';
}

async function detectWinScp() {
  const r = await window.api.winScpDetect().catch(() => null);
  state.winScp = { installed: !!(r && r.ok && r.installed), path: (r && r.path) || '' };
  syncSftpEntryButton();
  return state.winScp;
}

// 探测本机是否装了 H3C 堡垒机客户端(AccessClient.exe)。装了才把 RDP/存储 Web 资产交给它
// (accessclient:// 透传);没装则列表里只给说明 + 浏览器直达,不请求 accessUrl。
async function detectH3cClient() {
  let r = null;
  try { r = await window.api.h3cClientDetect(); } catch { r = null; }
  state.h3cClient = {
    installed: !!(r && r.ok && r.installed),
    handler: (r && r.handler) || '',
    supported: !!(r && r.supported),
  };
  // 资产行的提示/右键文案依赖它,探测完重画一次列表(探测失败也只是回落到"查看说明")
  try { renderSessionList(); } catch { /* 列表还没就绪 */ }
  return state.h3cClient;
}

// 取某个标签页会话的连接参数(给 WinSCP 用)。注意堡垒机会话:
//   host/port 是堡垒机网关(KoKo 2222)、username 是复合用户名(jms@ssh@账号@资产IP),
//   这正是 Polaris 自己连接时用的口径,原样交给 WinSCP 就行。
//   session.displayHost 只是"展示用"的真实资产地址,不能用来连。
//   起始目录(remotePath)只是**候选**:主进程拉起前会自己开 SFTP 通道 readdir 验证,
//   堡垒机 chroot 的情况下 shell 视角的 cd 路径常常列不出来,那里会自动换成可用目录
//   (见 main.js resolveSftpTarget)。
function winScpPayloadFor(sessionId) {
  const t = state.tabs.get(sessionId);
  const s = t && t.session;
  if (!s) return { error: '找不到该会话的连接信息(先连上这台主机再试)' };
  if ((s.protocol || 'ssh') === 'telnet') return { error: 'Telnet 会话没有 SFTP,不能交给 WinSCP' };
  // 起始目录:只用终端跟踪到的绝对路径(cd 跟踪);没有就留空,交给主进程现探家目录
  const remotePath = t.shellCwd || '';
  return {
    sessionId,                       // 起始目录未知时主进程用它现探一次家目录(exec pwd)
    protocol: 'ssh',
    winscpProtocol: winScpProtocol(), // 交给 WinSCP 的协议(sftp/scp);与上面的会话协议无关
    host: s.host || '',
    port: s.port || 22,
    username: s.username || '',
    password: s.password || '',
    privateKey: s.private_key || '',   // Polaris 存的是私钥路径,WinSCP 可直接用
    passphrase: s.passphrase || '',
    name: s.name || '',
    remotePath: /^\//.test(remotePath) ? remotePath : '',
    // 跳板机:主进程会把它变成 WinSCP 自己的 SSH 隧道(/rawsettings Tunnel=1 …);
    // 不传的话 WinSCP 直连内网目标 —— 本机到不了,只会超时。
    jump: s.jump && s.jump.host
      ? {
          host: s.jump.host,
          port: s.jump.port || 22,
          username: s.jump.username || '',
          password: s.jump.password || '',
          private_key: s.jump.private_key || s.jump.privateKey || '',
          passphrase: s.jump.passphrase || '',
        }
      : null,
    h3c: s.h3c || null,               // H3C 堡垒机会话:拉起前要现申请一枚新口令(见下)
  };
}

// H3C 堡垒机的口令是**一次性**的:终端连上时那枚 pw 已经被网关消费,WinSCP 再用同一枚
// 必然认证失败(现场"堡垒机主机打不开 SFTP"的另一条根因)。这里用同一套 H3C API 现申请
// 一枚新的 accessUrl → 解码拿 hn/pn/sa/pw,专供 WinSCP 用(终端那条连接不受影响)。
// 失败就返回原因,由调用方决定"回退老凭证 + 提示"还是"直接说清楚"。
async function mintBastionSftpCreds(h3c) {
  if (!h3c || !h3c.dev) return { ok: false, error: '这个会话不是从资产列表发起的(没有设备 ID),无法现申请凭证' };
  const baseUrl = h3c.baseUrl || bastionNativeBaseUrl() || '';
  if (!baseUrl) return { ok: false, error: '堡垒机地址不知道(先在 🛡 → 🌐 堡垒机 里打开控制台)' };
  let r = null;
  try { r = await window.api.h3cAccessUrl({ baseUrl, dev: h3c.dev, account: h3c.account, proto: 'ssh' }); } catch (e) { r = { ok: false, error: e && e.message }; }
  bastionLog({ ev: 'winscp-accessUrl-res', dev: h3c.dev, ok: !!(r && r.ok), needLogin: !!(r && r.needLogin), error: r && r.error });
  if (!r || !r.ok) {
    if (r && r.needLogin) { bastionHandleLoginSignal(r); return { ok: false, error: '堡垒机登录已失效,请先在控制台重新登录' }; }
    return { ok: false, error: (r && r.error) || '堡垒机没给凭证' };
  }
  const url = (r.data && r.data.url) || '';
  if (url.indexOf('accessclient://') !== 0) return { ok: false, error: '堡垒机没返回有效凭证' };
  let d = null;
  try { d = await window.api.bastionDecode(url); } catch (e) { d = { ok: false, error: e && e.message }; }
  if (!d || !d.ok) return { ok: false, error: (d && d.error) || '凭证解码失败' };
  const info = d.info || {};
  const kind = accessClientSessionKind(info);
  if (kind.kind !== 'ssh') return { ok: false, error: `这次签发的是「${kind.app || kind.kind}」会话,不是 SSH` };
  const host = String(info.hn || info.sh || '').trim();
  if (!host || !info.pw) return { ok: false, error: '凭证里缺网关地址或口令' };
  return { ok: true, host, port: Number(info.pn) || 22, username: info.sa || '', password: info.pw };
}

async function openSessionInWinScp(sessionId) {
  const sid = sessionId || state.activeSessionId;
  const payload = winScpPayloadFor(sid);
  if (payload.error) { setStatus(payload.error, 'var(--orange)'); return false; }
  // H3C 堡垒机:老口令是终端消费掉的一次性口令,必须现申请新的(见 mintBastionSftpCreds)
  let credWarn = '';
  const h3c = payload.h3c;
  if (h3c) {
    setStatus('正在向堡垒机申请新的文件传输凭证…', 'var(--text-dim)');
    const fresh = await mintBastionSftpCreds(h3c);
    if (fresh && fresh.ok) {
      payload.host = fresh.host;
      payload.port = fresh.port;
      payload.username = fresh.username || payload.username;
      payload.password = fresh.password;
      dlog('WINSCP', '已向堡垒机现申请凭证(一次性口令不复用)');
    } else {
      credWarn = (fresh && fresh.error) || '没申请到新凭证';
      dlog('WINSCP·错误', '申请堡垒机文件传输凭证失败: ' + credWarn);
    }
  }
  if (!state.winScp.installed) {
    dlog('WINSCP', '本机未检测到 WinSCP,放弃拉起');
    setStatus('本机没装 WinSCP(装好后重开本窗口即可;自定义安装路径可设环境变量 POLARIS_WINSCP_PATH)', 'var(--orange)');
    return false;
  }
  const j = payload.jump;
  // 面板里留一行“交给谁、落在哪”:WinSCP 是否真带上 SFTPRealPath=off 看主进程的 [WINSCP] 行
  dlog('WINSCP', `交给 WinSCP: ${payload.username}@${payload.host}:${payload.port} 起始目录=${payload.remotePath || '(未定,主进程先探路验证)'}${j ? ` 经跳板 ${j.host}:${j.port}` : ''}`);
  // 主进程要先开 SFTP 通道验证起始目录(慢网关/串行设备最多等几秒),
  // 这期间给个进行中的状态,别让人以为点了没反应
  setStatus('正在用 WinSCP 打开…(先验证 SFTP 起始目录)', 'var(--text-dim)');
  const r = await window.api.winScpOpen(payload).catch((e) => ({ ok: false, error: e && e.message }));
  if (!r || !r.ok) {
    dlog('WINSCP·错误', (r && r.error) || '打开失败');
    setStatus('WinSCP: ' + ((r && r.error) || '打开失败'), 'var(--orange)');
    return false;
  }
  if (r.command) dlog('WINSCP', `已拉起: ${r.command}`);
  const t = state.tabs.get(sid);
  const title = (t && t.title) || payload.host;
  // 两类"成功但有话说"的提示合并成一句橙字:①堡垒机新凭证没申请到 ②主进程探路没定下起始目录
  const warns = [credWarn, r.warning].filter(Boolean);
  if (warns.length) {
    dlog('WINSCP', warns.join(' / '));
    setStatus(`已用 WinSCP 打开「${title}」,但${warns.join(';')}`, 'var(--orange)');
    return true;
  }
  setStatus(`已用 WinSCP 打开「${title}」`, 'var(--green)');
  return true;
}

// 工具栏按钮 / ⌘⇧S / 菜单「SFTP」的唯一实现:把当前会话交给 WinSCP
async function openSftpEntry(sessionId) {
  const t = (sessionId ? state.tabs.get(sessionId) : null)
    || (state.activeSessionId ? state.tabs.get(state.activeSessionId) : null);
  if (!t) { setStatus('先连接一台主机,再用 WinSCP 打开 SFTP', 'var(--orange)'); return; }
  if ((t.session && (t.session.protocol || 'ssh')) === 'telnet') {
    setStatus('SFTP 仅支持 SSH 会话(Telnet 没有 SFTP)', 'var(--orange)');
    return;
  }
  if (!state.winScp.installed) {
    dlog('WINSCP', '本机未检测到 WinSCP,SFTP 入口不可用');
    setStatus('本机没装 WinSCP,无法打开 SFTP(装好后重开本窗口;自定义安装路径可设 POLARIS_WINSCP_PATH)', 'var(--orange)');
    return;
  }
  await openSessionInWinScp(t.sessionId);
}

// 工具栏 SFTP 按钮:没装 WinSCP 时标灰(点了给提示,不做"假入口")
function syncSftpEntryButton() {
  const btn = els.btnSftpToggle;
  if (!btn) return;
  const ok = !!state.winScp.installed;
  btn.classList.toggle('dim', !ok);
  btn.title = ok
    ? '用本机 WinSCP 打开当前会话的 SFTP(主机/账号/密码自动带过去) ⌘⇧S'
    : '本机未检测到 WinSCP —— SFTP 由 WinSCP 打开,装好后重开窗口即可';
}

// =====================================================================
// 窗口尺寸变化 → 所有终端重新适配
// =====================================================================
let resizeTimer = null;
window.addEventListener('resize', () => {
  packToolbar(); // 工具栏间距压缩/换行,不防抖(只一次布局读取,拖拽窗口时实时响应)
  // 窗口变窄后,堡垒机面板若超过新上限 → 收回到上限内(否则最小化/关闭按钮被挤出屏幕)
  try {
    const mw = bastionMaxWidth();
    if (els.bastionPanel.offsetWidth > mw) els.bastionPanel.style.width = `${mw}px`;
  } catch { /* 面板未初始化 */ }
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    for (const t of state.tabs.values()) {
      try {
        t.fit.fit();
        window.api.sshResize(t.sessionId, t.term.cols, t.term.rows);
      } catch { /* ignore */ }
    }
    updateTabScroll(); // 窗口变窄/变宽后刷新滚动按钮
  }, 120);
});

// ---- 标签栏滚动:◀▶ 按钮 + 滚轮横滚 ----
els.tabScrollLeft.addEventListener('click', () => scrollTabs(-1));
els.tabScrollRight.addEventListener('click', () => scrollTabs(1));
// 在标签栏上滚鼠标滚轮 → 水平滚动(不需要鼠标悬停在滚动条上)
els.tabBar.addEventListener('wheel', (e) => {
  if (e.deltaY !== 0) {
    e.preventDefault(); // 阻止垂直滚动(标签栏本来也不该垂直滚)
    els.tabBar.scrollLeft += e.deltaY;
    updateTabScroll();
  }
}, { passive: false });

// =====================================================================
// 可拖动分隔条(第 5 课)
// =====================================================================
// 通用"拖动改变尺寸"逻辑:
//   divider   分隔条元素
//   axis      'x' 横向拖动 / 'y' 纵向拖动
//   getSize   读取当前尺寸    setSize 设置新尺寸
//   min, max  允许的最小/最大尺寸
// 原理:mousedown 记下起点和当前尺寸 → mousemove 算差值 → setSize 更新 → mouseup 收工。
function makeResizer(divider, axis, getSize, setSize, min, max, reverse, onDone, onDown) {
  divider.addEventListener('mousedown', (e) => {
    e.preventDefault();
    if (onDown) onDown();
    const startPos = axis === 'x' ? e.clientX : e.clientY;
    const startSize = getSize();
    // max 支持传函数:拖拽开始时求值(窗口宽度可能变化,固定 1200 会拖出屏幕外)
    const maxSize = typeof max === 'function' ? max() : max;
    const onMove = (ev) => {
      const pos = axis === 'x' ? ev.clientX : ev.clientY;
      // 默认:往拖拽方向 = 面板变大(面板在分隔条左侧);
      // reverse=true:面板在分隔条右侧,往拖拽反方向 = 变大(往左拖右面板变宽)
      let delta = axis === 'x' ? pos - startPos : startPos - pos;
      if (reverse) delta = -delta;
      setSize(Math.min(maxSize, Math.max(min, startSize + delta)));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      refitAll(); // 拖完重新适配终端,避免输出超出边界
      if (onDone) onDone();
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
}

// 折叠/展开左侧会话列表(状态持久化)
function toggleSessionPanel() {
  state.settings.panelCollapsed = !state.settings.panelCollapsed;
  applyPanelCollapsed();
  saveSettings();
  refitAll(); // 终端宽度变了,重新适配
}
function applyPanelCollapsed() {
  const noTerm = state.tabs.size === 0;
  // 无终端时会话列表必须保留占位(占满窗口),不能折叠隐藏:否则 AI/命令/堡垒机等右侧面板
  // 会成为 .main-body flex 行唯一可见项被顶到最左侧(x=0)。有终端时才允许折叠隐藏左面板。
  const hidden = noTerm ? false : !!state.settings.panelCollapsed;
  els.sessionPanel.classList.toggle('hidden', hidden);
  els.dividerV.classList.toggle('hidden', hidden);
}

// 左右分隔条:调会话列表宽度(范围 160~500px),宽度持久化
makeResizer(els.dividerV, 'x',
  () => els.sessionPanel.offsetWidth,
  (w) => { els.sessionPanel.style.width = `${w}px`; },
  160, 500, false,
  () => { state.settings.sessionPanelWidth = els.sessionPanel.offsetWidth; saveSettings(); });

// 堡垒机 webview 的 guest view 会盖住相邻分隔条,并吞掉进入其矩形内的鼠标事件(宿主 CSS 无法干预):
// 拖拽期间临时 visibility:hidden(不重载画面),松开恢复 —— 否则横分隔条收不到 mousedown、拖动进入 webview 区域时 mousemove 断流。
const wvHideWhileDrag = () => { els.bastionWebview.style.visibility = 'hidden'; };
const wvShowAfterDrag = () => { els.bastionWebview.style.visibility = ''; };

// 堡垒机面板分隔条:拖动左右调面板宽度(范围 300~1200px),宽度持久化
// reverse=true:面板在分隔条右侧 → 往左拖 = 面板变宽(符合直觉)
applyBastionDefaultWidth();
applySessionPanelWidth(); // 会话列表宽度持久化恢复
makeResizer(els.dividerBastion, 'x',
  () => els.bastionPanel.offsetWidth,
  (w) => { els.bastionPanel.style.width = `${w}px`; },
  300, bastionMaxWidth, true,
  () => {
    wvShowAfterDrag();
    state.settings.bastionWidth = els.bastionPanel.offsetWidth;
    saveSettings();
    // 面板宽度变了 → 未手动缩放时重新适配页面宽度
    if (!bastionManualZoom) setTimeout(bastionFitToWidth, 80);
  },
  wvHideWhileDrag);

// 堡垒机面板高度:固定撑满整个区域(不再提供横分隔条上下拖动)

// =====================================================================
// 广播模式(第 5 课,参考 Xshell 的"发送到所有会话")
// =====================================================================
// 开启后:在任意一个终端里输入,会把按键同步转发给所有已连接的终端,
// 每台服务器各自实时响应。适合"给所有机器同时下发同一命令"。
function toggleBroadcast() {
  state.broadcast = !state.broadcast;
  els.btnBroadcast.classList.toggle('active', state.broadcast); // 高亮表示已开启
  if (state.broadcast) {
    const n = [...state.tabs.values()].filter((t) => t.status === 'connected').length;
    setStatus(`⚡ 广播模式:输入将同步到 ${n} 个已连接会话`, 'var(--orange)');
  } else {
    setStatus('就绪');
  }
}

// =====================================================================
// 自定义输入弹窗(替代 window.prompt,新版 Chromium 已不支持 prompt)
// =====================================================================
let promptCallback = null; // 点"确定"后要执行的回调
let promptCancelCb = null; // 点"取消"后要执行的回调(可选:切换 root 等需要取消时中止远端命令)

function showPrompt({ title, label, value, onOk, onCancel, password, rememberLabel }) {
  els.promptTitle.textContent = title || '输入';
  els.promptLabel.textContent = label || '内容';
  els.promptInput.value = value || '';
  els.promptInput.type = password ? 'password' : 'text'; // 快捷连接问密码时隐藏明文
  els.promptRemember.checked = false;
  els.promptRememberLabel.textContent = rememberLabel || '记住到本会话';
  els.promptRememberRow.classList.toggle('hidden', !rememberLabel);
  promptCallback = onOk;
  promptCancelCb = onCancel || null;
  els.promptModal.classList.remove('hidden');
  focusModalInput(els.promptModal, els.promptInput);
  try { els.promptInput.select(); } catch { /* ignore */ }
}

function closePrompt() {
  promptCallback = null;
  promptCancelCb = null;
  els.promptRememberRow.classList.add('hidden'); // 默认不显示"记住"勾选,除非调用方传了 rememberLabel
  els.promptModal.classList.add('hidden');
}

els.promptOk.addEventListener('click', () => {
  const v = els.promptInput.value.trim();
  const remember = els.promptRemember.checked;
  const cb = promptCallback;
  closePrompt();
  if (cb) cb(v, remember); // 把输入值和"是否记住"交给调用方
});
els.promptCancel.addEventListener('click', () => {
  const cb = promptCancelCb;
  closePrompt();
  if (cb) cb();
});
els.promptInput.addEventListener('keydown', (e) => { if (isEnterSubmit(e)) els.promptOk.click(); });

// 📋 粘贴按钮:直接把剪贴板内容填进输入框(密码提示时也能安全粘贴,不落日志/不截留)
els.promptPaste.addEventListener('click', () => {
  try {
    const t = window.api.readClipboard();
    if (t) {
      els.promptInput.value = t;
      els.promptInput.focus();
      try { els.promptInput.select(); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
});

// su 切换账号(含 root):命令面板 / 右键菜单 / 手敲 su 共用同一套密码应答。
// 硬约束(su 语义):
//  - root 只发 su_password(或名为 root 的账号自己的密码),绝不发当前登录密码;
//  - 其他账号只发该账号保存的密码(账号自己的 suPassword > 登录密码 > 本次输入);
//  - 任何密码被拒到 SU_MAX_FAILS 都按 **用户** 熔断,只允许手动输入(防 pam_faillock 锁号);
//  - 送达期间 suPending 抑制 autoFillPassword,否则登录密码会被错发给 su 的 Password: 提示。
function connectedTabForSu(sessionId, action) {
  let tab = sessionId ? state.tabs.get(sessionId) : (state.activeSessionId ? state.tabs.get(state.activeSessionId) : null);
  if (!tab) tab = [...state.tabs.values()].find((td) => td.status === 'connected');
  if (!tab) { setStatus(`没有已连接的会话,无法${action}`, 'var(--red)'); return null; }
  if (tab.status !== 'connected') { setStatus(`当前会话未连接,无法${action}`, 'var(--red)'); return null; }
  if ((tab.session.protocol || 'ssh') === 'telnet') { setStatus('Telnet 会话不支持 su 切换', 'var(--red)'); return null; }
  return tab;
}
function suTargetsForTab(tab) {
  const opts = suTargetOptions(tab.session || {}, tab.defaultCreds, tab.activeAccountId);
  const extra = tab.session && tab.session.__suExtra;
  if (extra) {
    for (const o of opts) {
      if (!o.isRoot && !o.suPassword && extra[o.username]) o.suPassword = extra[o.username];
    }
  }
  return opts;
}
function startSuPendingTimeout(tab) {
  if (tab.suPendingTimer) clearTimeout(tab.suPendingTimer);
  tab.suPendingTimer = setTimeout(() => {
    tab.suPendingTimer = null;
    if (!tab.suPending) return;
    tab.suPending = false;
    tab.suArmedByMenu = false;
    dlog('SUAUTO', `${tab.sessionId} 5s 内没等到 su 的密码提示 → 已解除抑制`);
  }, 5000);
}
function promptSuPassword(tab, target, cmd, note) {
  const targetId = tab.sessionId;
  const username = target.username;
  const isRoot = !!target.isRoot;
  setStatus(`已发送 ${cmd},请输入 ${username} 的密码`, 'var(--accent)');
  showPrompt({
    title: isRoot ? '切换 root（su - root）' : `切换账号（su - ${username}）`,
    label: `${username} 密码${note ? `（${note}）` : ''}（可直接 Ctrl/Cmd+V 粘贴,或点「📋 粘贴」;确认后自动保存）`,
    password: true,
    onOk: (pw) => {
      tab.suPending = false;
      tab.suArmedByMenu = false;
      if (tab.suPendingTimer) { clearTimeout(tab.suPendingTimer); tab.suPendingTimer = null; }
      if (pw) window.api.sshWrite(targetId, pw + '\r', { noLog: true }); // 密码不进会话日志/录制
      if (pw) rememberSuPassword(tab, target, pw); // 输入的密码自动持久保存(不再需要勾选记住)
    },
    onCancel: () => {
      tab.suPending = false;
      tab.suArmedByMenu = false;
      if (tab.suPendingTimer) { clearTimeout(tab.suPendingTimer); tab.suPendingTimer = null; }
      window.api.sshWrite(targetId, '\x03'); // 取消 → Ctrl+C 中止 su,不留密码提示卡在终端
      setStatus(`已取消切换 ${username}`, 'var(--text-dim)');
    },
  });
}
function switchToUser(sessionId, target) {
  const tab = connectedTabForSu(sessionId, '切换账号');
  if (!tab || !target) return;
  const username = String(target.username || '').trim();
  const cmd = suCommandFor(username);
  if (!cmd) { setStatus(`账号名不能用于 su: ${JSON.stringify(username)}`, 'var(--red)'); return; }
  const fails = (tab.suFailsByUser && tab.suFailsByUser[username]) || (username === 'root' ? (tab.suFails || 0) : 0);
  const blocked = !!((tab.suAutoBlockedByUser && tab.suAutoBlockedByUser[username]) ||
    (username === 'root' && tab.suAutoBlocked));
  const verdict = suAutoVerdict({ blocked, fails });
  const savedPw = suTargetPassword(target) || (tab.suPwCache && tab.suPwCache[username]) || '';
  tab.suPending = true; // 抑制 autoFillPassword:su 要的是目标账号密码,不是当前登录密码
  tab.suArmedByMenu = true; // 标记"密码是菜单/命令面板武装的";手敲 su 走另一条路径
  tab.suLastUser = username;
  tab.suTarget = target;
  tab.lastCmd = cmd;
  tab.autoPwSent = false; // 重新武装登录密码检测
  tab.suAutoPw = null;
  tab.suAutoUser = username;
  tab.suAutoPassSent = false;
  tab.suAutoBuf = '';
  sendOneShotCommand(tab, cmd);
  startSuPendingTimeout(tab);
  if (savedPw && !verdict.send) {
    setStatus(`${username} 的密码之前被拒绝过,不再自动发送;请手动输入`, 'var(--orange)');
    promptSuPassword(tab, target, cmd, '上次保存的密码被服务端拒绝,请重新输入');
    return;
  }
  if (savedPw) {
    tab.suAutoPw = savedPw;
    setStatus(`已发送 ${cmd}(将自动使用 ${username} 已保存的密码)`, 'var(--accent)');
    return;
  }
  promptSuPassword(tab, target, cmd, '');
}
function switchToRoot(sessionId) {
  const tab = connectedTabForSu(sessionId, '切换 root');
  if (!tab) return;
  switchToUser(tab.sessionId, suTargetsForTab(tab)[0]);
}
function switchAccountViaSu(sessionId) {
  const tab = connectedTabForSu(sessionId, '切换账号');
  if (!tab) return;
  const options = suTargetsForTab(tab);
  // 默认账号 + root 不算「其他账号」:没有第三个可切目标时别弹一个只有自己的选择框
  if (!options.some((o) => !o.isRoot && !o.isCurrent)) {
    setStatus('这个连接还没有保存其他账号;先在会话设置里添加账号,再用 su 切换', 'var(--orange)');
    return;
  }
  pickSuTarget(tab, options).then((target) => { if (target) switchToUser(tab.sessionId, target); });
}
// 把已保存到 DB 的字段同步回会话列表缓存(state.sessions):编辑会话弹窗与新连接都从 state.sessions
// 取值;不同步会导致:
//   ① 关闭标签后从列表再次连接仍拿到旧(空)的 root/su 密码 → 每次切 root 都重新弹框;
//   ② 打开「编辑会话」看到旧的空值,点保存就把刚保存的 root/su 密码覆盖丢失。
function syncSessionCache(id, patch) {
  try {
    const hit = (state.sessions || []).find((x) => x && x.id != null && (x.id === id || String(x.id) === String(id)));
    if (hit && patch) Object.assign(hit, patch);
  } catch { /* ignore */ }
}
// 用户确认 su 密码后自动调用:root 写会话级 su_password;其他账号写自己的 suPassword(加密 accounts 列),
// 临时会话则落到本机加密的 su-passwords.json。同时清掉该用户的失败计数(允许下一轮自动切换)。
function rememberSuPassword(tab, target, pw) {
  const username = target.username;
  if (!tab.suPwCache) tab.suPwCache = {};
  tab.suPwCache[username] = pw;
  if (tab.suFailsByUser) delete tab.suFailsByUser[username];
  if (tab.suAutoBlockedByUser) delete tab.suAutoBlockedByUser[username];
  if (target.isRoot) {
    tab.suFails = 0;
    tab.suAutoBlocked = false;
    saveSuPassword(tab.session, pw, tab);
    return;
  }
  if (target.sourceAccountId && target.sourceAccountId !== '__default__') {
    saveAccountSuPassword(tab, target, pw);
  } else {
    setStatus(`已记住 ${username} 的 su 密码(仅本次运行)`, 'var(--green)');
  }
}
// 把某个账号的 su 密码保存到 sessions.accounts(主进程加密 accounts 列)。
async function saveAccountSuPassword(tab, target, pw) {
  const session = tab.session || {};
  if (!isTempSessionId(session.id)) {
    const list = normalizeAccounts(session.accounts).map((a) => a.id === target.sourceAccountId ? { ...a, suPassword: pw } : a);
    const res = await window.api.updateSession(session.id, { accounts: list });
    if (res && res.ok) {
      session.accounts = list;
      if (tab) tab.session.accounts = list;
      syncSessionCache(session.id, { accounts: list.map((a) => ({ ...a })) });
      setStatus(`已保存 ${target.username} 的 su 密码,下次切换将自动使用`, 'var(--green)');
      return;
    }
    if (!res || res.error !== '会话不存在') {
      alert(`保存 ${target.username} 的 su 密码失败: ${(res && res.error) || '未知错误'}`);
      return;
    }
  }
  // 临时会话(或会话已在库里被删):按资产身份 + 目标用户名存到本机加密文件
  const baseKey = session.__suKey || suPwLocalKey(session);
  const key = baseKey ? suAccountKey(baseKey, target.username) : '';
  if (!key) { alert(`保存 ${target.username} 的 su 密码失败: 无法识别该会话`); return; }
  const r = await window.api.suPwSet(key, pw);
  if (!r || !r.ok) { alert(`保存 ${target.username} 的 su 密码失败: ${(r && r.error) || '未知错误'}`); return; }
  session.__suKey = baseKey;
  session.__suExtra = session.__suExtra || {};
  session.__suExtra[target.username] = pw;
  // 临时会话也同步 accounts 里的 suPassword(下次 suTargetsForTab 直接命中,不再只靠 __suExtra)
  session.accounts = normalizeAccounts(session.accounts).map((a) => (a.username === target.username ? { ...a, suPassword: pw } : a));
  if (tab) tab.session.accounts = session.accounts;
  setStatus(`已保存 ${target.username} 的 su 密码(本机加密),下次切换将自动使用`, 'var(--green)');
}
// 临时会话判断:堡垒机资产打开的会话 id 是 bastion-N / jms-N,快捷连接没有 id ——
// 都不在 SQLite sessions 表里,不能走 sessions:update(会报「会话不存在」)。
function isTempSessionId(id) {
  const s = String(id == null ? '' : id);
  return !s || /^(bastion|jms)-\d+$/.test(s);
}
// 临时会话的 su 密码本地存储 key:按资产身份而不是本次连接的临时 id,
// 这样关掉标签/重启应用后再次连同一台资产仍能取回。
function suPwLocalKey(session) {
  if (!session) return '';
  if (session.jmsKey) return `jms|${session.jmsKey}`; // saved-<connId>|<资产地址>|<账号>
  if (session.h3c && session.h3c.dev) {
    return `h3c|${session.h3c.baseUrl || ''}|${session.h3c.dev}|${session.username || session.h3c.account || ''}`;
  }
  if (session.bastionKey) return `h3c|${session.bastionKey}|${session.username || ''}`;
  const host = session.displayHost || session.host || '';
  const port = session.displayPort || session.port || 22;
  return `ssh|${session.username || ''}@${host}:${port}`;
}
function suAccountKey(baseKey, username) {
  return `${baseKey}|user:${String(username || '')}`;
}
// 把 root 密码持久保存(切换 root 确认密码后自动调用):
// - 普通会话:只写 root 密码走 updateSession(主进程加密 su_password 入库);
// - 临时会话(不存在于 sessions 表):走 suPwSet 加密存本地 su-passwords.json;
// session 可能带着"当前选中的账号"(tab.session 是连接用的副本),整行回写会把默认账号覆盖掉。
async function saveSuPassword(session, pw, tab) {
  if (!session) return;
  if (!isTempSessionId(session.id)) {
    // 只写 root 密码:session 可能带着"当前选中的账号"(tab.session 是连接用的副本),
    // 整行回写会把默认账号的 username/password 覆盖成那个账号 → 数据层「给了才改」正好避免这个坑。
    const res = await window.api.updateSession(session.id, { suPassword: pw });
    if (res.ok) {
      session.su_password = pw; // 同步内存,下次切换直接用
      if (tab) tab.session.su_password = pw;
      syncSessionCache(session.id, { su_password: pw }); // 同步列表缓存:重新连接/编辑弹窗都取最新值
      setStatus('已保存 root 密码,下次切换将自动使用', 'var(--green)');
      return;
    }
    // 兼容:会话列表里看似有 id 但库里已被删的记录 → 落到本地 key 存储,不再弹「会话不存在」
    if (res.error !== '会话不存在') { alert(`保存 root 密码失败: ${res.error}`); return; }
  }
  const key = session.__suKey || suPwLocalKey(session);
  if (!key) { alert('保存 root 密码失败: 无法识别该会话'); return; }
  const r = await window.api.suPwSet(key, pw);
  if (!r || !r.ok) { alert(`保存 root 密码失败: ${(r && r.error) || '未知错误'}`); return; }
  session.__suKey = key;
  session.su_password = pw; // 同步内存,下次切换直接用
  if (tab) tab.session.su_password = pw;
  syncSessionCache(session.id, { su_password: pw });
  setStatus('已保存 root 密码(本机加密),下次切换将自动使用', 'var(--green)');
}

// =====================================================================
// 右键菜单:菜单项各自绑定 action;点别处 / 失焦 关闭
// =====================================================================
// 注意:右键(contextmenu)后部分平台/输入方式会紧跟一个 click 事件,若直接 closeCtxMenu,
// 菜单刚弹出就被立刻收起(表现:菜单一闪而过,反复右键重开,日志里 MENU open/close 刷屏)。
// 打开后 250ms 内的 click 视为"右键残留",忽略;真正点菜单项/点别处照常执行各自逻辑。
window.addEventListener('click', () => {
  if (Date.now() - ctxMenuOpenedAt < 250) return;
  closeCtxMenu('click');
});
window.addEventListener('blur', () => {
  // 诊断:菜单"一闪而过"全是 blur 关闭。记录失焦时刻的焦点状态,区分
  //   A) 窗口真失焦(document.hasFocus()=false,用户切走/点了别处)
  //   B) guest/webview 抢焦点(hasFocus()=true 但 window blur 仍触发——Chromium 行为)
  //   C) 焦点在 iframe/OOPIF 内(activeElement 是 webview 或 body)
  const wv = els.bastionWebview;
  const wvState = wv && wv.executeJavaScript
    ? `wv:${wv.src ? '有src' : '无src'}${wv.classList.contains('hidden') ? '/隐藏' : '/显示'}`
    : 'wv:不存在';
  const ae = document.activeElement;
  const aeDesc = ae ? (ae.tagName + (ae.id ? '#' + ae.id : '') + (ae.className && typeof ae.className === 'string' ? '.' + String(ae.className).slice(0, 40) : '')) : 'null';
  const menuOpen = els.ctxMenu && !els.ctxMenu.classList.contains('hidden');
  dlog('FOCUS', `window blur: hasFocus=${document.hasFocus()} active=${aeDesc} ${wvState} menuOpen=${menuOpen}`);
  closeCtxMenu('blur');
});

// =====================================================================
// 终端内搜索(Cmd/Ctrl+F)
// =====================================================================
let searchTarget = null; // 当前搜索的终端标签

function openTermSearch() {
  const t = state.tabs.get(state.activeSessionId);
  if (!t || !t.searchAddon) return;
  searchTarget = t;
  els.termSearch.classList.remove('hidden');
  els.termSearchInput.value = '';
  els.termSearchCount.textContent = '';
  try {
    // 实时显示 "第几个/总数";onDidChangeResults 返回 disposable,重复注册前先释放旧的
    // (旧版每次打开都注册新回调,同一标签反复搜索会累积回调重复写计数)
    if (t._searchDisposable) { try { t._searchDisposable.dispose(); } catch { /* ignore */ } }
    t._searchDisposable = t.searchAddon.onDidChangeResults(({ resultCount, resultIndex }) => {
      els.termSearchCount.textContent = resultCount ? `${resultIndex + 1}/${resultCount}` : '0/0';
    });
  } catch { /* 兼容旧版 */ }
  els.termSearchInput.focus();
}

// 把空格分隔的多个关键词转成"匹配任意一个"的正则: "error failed" → /(error|failed)/i
function buildBatchRegex(text) {
  const terms = text.trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return null;
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(terms.map(esc).join('|'), 'i');
}

function doTermSearch(dir) {
  const t = searchTarget || state.tabs.get(state.activeSessionId);
  if (!t || !t.searchAddon) return;
  const text = els.termSearchInput.value;
  if (!text) { els.termSearchCount.textContent = ''; return; }
  const opts = { decorations: { matchBackground: '#264f78', activeMatchBackground: '#2d7dd2' } };
  const terms = text.trim().split(/\s+/).filter(Boolean);
  const query = terms.length > 1 ? buildBatchRegex(text) : text; // 多词 → 批量正则
  if (query === null) return;
  const options = terms.length > 1 ? { ...opts, regex: true } : opts;
  try {
    if (dir === 'prev') t.searchAddon.findPrevious(query, options);
    else t.searchAddon.findNext(query, options);
  } catch { /* 渲染时序问题偶发,忽略 */ }
}

function closeTermSearch() {
  els.termSearch.classList.add('hidden');
  if (searchTarget) {
    try { searchTarget.searchAddon.clearDecorations(); } catch { /* ignore */ }
  }
  searchTarget = null;
  const t = state.tabs.get(state.activeSessionId);
  if (t) t.term.focus();
}

// =====================================================================
// 应用菜单(文件/视图/帮助)触发的事件
// =====================================================================
window.api.onMenu((ch) => {
  if (ch === 'menu:new-session') openSessionModal(null);
  else if (ch === 'menu:new-group') newGroup();
  else if (ch === 'menu:import') openImportModal();
  else if (ch === 'menu:export') exportSessions();
  else if (ch === 'menu:toggle-panel') toggleSessionPanel();
  else if (ch === 'menu:settings') openSettingsModal();
  else if (ch === 'menu:about') openAbout();
  else if (ch === 'menu:check-update') { openAbout(); checkUpdate(); }
  else if (ch === 'menu:split-v') splitActivePane('v');
  else if (ch === 'menu:split-h') splitActivePane('h');
  else if (ch === 'menu:sftp') openSftpEntry();
  else if (ch === 'menu:tunnel') openTunnelModal();
  else if (ch === 'menu:batch') toggleBatchPanel();
  else if (ch === 'menu:quick') openQuickModal();
  else if (ch === 'menu:cmd') toggleCmdPanel();
  else if (ch === 'menu:record-toggle') toggleRecord();
  else if (ch === 'menu:record-list') openRecordingsModal();
  else if (ch === 'menu:log-open') window.api.logOpenDir();
  else if (ch === 'menu:debug-toggle') toggleDebugPanel();
  else if (ch === 'menu:debug-download') els.debugDownload.click();
  else if (ch === 'menu:debug-clear') { termDebug.lines.length = 0; renderDebugBody(); setStatus('调试日志已清空'); }
  else if (ch === 'menu:ai') toggleAiPanel();
  else if (ch === 'menu:connect') menuConnect();
  else if (ch === 'menu:disconnect') menuDisconnect();
  else if (ch === 'menu:lock') requestLock();
  else if (ch === 'menu:jms') openJmsModal();
});

// =====================================================================
// 事件绑定
// =====================================================================
els.btnNewSession.addEventListener('click', () => openSessionModal(null));
// ---- 快捷连接(临时直连,不保存会话) ----
function toggleQuickConnect() {
  const hidden = els.quickConnect.classList.toggle('hidden');
  if (!hidden) { els.qcInput.focus(); els.qcInput.select(); }
}
function quickConnect() {
  const raw = els.qcInput.value.trim();
  if (!raw) return;
  // 解析 user@host[:port];缺用户名默认 root(纯主机/域名也能直连)
  const m = raw.match(/^(?:([^@\s]+)@)?([^@:\s]+)(?::(\d+))?$/);
  if (!m || !m[2]) { setStatus('快捷连接格式: user@host[:port]', 'var(--red)'); return; }
  const user = m[1] || 'root';
  const host = m[2];
  const port = m[3] ? parseInt(m[3], 10) : 22;
  // 已保存会话里同 host+user 且带密码/密钥 → 直接复用凭证
  const hit = state.sessions.find((s) => s.host === host && s.username === user && (s.password || s.private_key));
  if (hit) doQuickConnect({ user, host, port, password: hit.password || '', privateKey: hit.private_key || '', passphrase: hit.passphrase || '' });
  else showPrompt({ title: '快捷连接', label: `${user}@${host}:${port} 的登录密码`, password: true, onOk: (pw) => doQuickConnect({ user, host, port, password: pw }) });
}
function doQuickConnect(s) {
  // 注意字段名:connectToServer/sshConnect 读的是下划线式 session.private_key(与数据库行一致),
  // 旧版这里传 privateKey(驼峰)→ 复用已保存私钥的快捷连接静默丢掉密钥,认证必然失败。
  connectToServer({ name: `${s.user}@${s.host}`, host: s.host, port: s.port, username: s.user, password: s.password || '', private_key: s.privateKey || '', passphrase: s.passphrase || '', encoding: 'utf8' });
  els.quickConnect.classList.add('hidden');
}
els.btnQuickConnect.addEventListener('click', toggleQuickConnect);
els.qcGo.addEventListener('click', quickConnect);
els.qcClose.addEventListener('click', () => els.quickConnect.classList.add('hidden'));
els.qcInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) quickConnect(); });

els.btnNewGroup.addEventListener('click', newGroup); // 新建分组
els.btnTogglePanel.addEventListener('click', toggleSessionPanel); // 折叠/展开会话列表
els.vsGrid.addEventListener('click', () => setSessionView('grid')); // 网格视图
els.vsList.addEventListener('click', () => setSessionView('list')); // 列表视图
els.vsTree.addEventListener('click', () => setSessionView('tree')); // 树形视图

// 批量操作
els.batchConnect.addEventListener('click', batchConnect);
els.batchClose.addEventListener('click', batchClose);
els.batchDelete.addEventListener('click', batchDelete);
els.batchClear.addEventListener('click', batchClear);

// 终端内搜索
els.termSearchInput.addEventListener('keydown', (e) => {
  if (isEnterSubmit(e)) { e.preventDefault(); doTermSearch(e.shiftKey ? 'prev' : 'next'); }
  else if (e.key === 'Escape') closeTermSearch();
});
els.termSearchInput.addEventListener('input', () => doTermSearch('next'));
els.termSearchNext.addEventListener('click', () => doTermSearch('next'));
els.termSearchPrev.addEventListener('click', () => doTermSearch('prev'));
els.termSearchClose.addEventListener('click', closeTermSearch);
els.modalSave.addEventListener('click', saveSession);
els.modalCancel.addEventListener('click', closeSessionModal);
// 协议切换:显示/隐藏 SSH 专属字段,端口/账号标签随协议变
els.fProtocol.addEventListener('change', () => {
  const v = els.fProtocol.value;
  // 新建会话切协议时把默认端口顺带改对(编辑已有会话不碰真实端口)
  const cur = parseInt(els.fPort.value, 10);
  if (v === 'telnet' && cur === 22) els.fPort.value = 23;
  else if (v === 'ssh' && cur === 23) els.fPort.value = 22;
  applySessionProtocol(v);
});
// 「浏览…」选私钥文件:弹原生文件对话框,把路径填进输入框
els.fPrivateKeyPick.addEventListener('click', async () => {
  const res = await window.api.pickKeyFile();
  if (res && res.ok) els.fPrivateKey.value = res.path;
});
// 测试连接:不登录;协议感知——SSH 必须收到 SSH banner、Telnet 等到数据才算真的可达(端口 accept 但无服务不误报成功)
els.fTestConn.addEventListener('click', async () => {
  const host = els.fHost.value.trim();
  const port = parseInt(els.fPort.value, 10) || (els.fProtocol.value === 'telnet' ? 23 : 22);
  const res = els.fTestConnResult;
  if (!host) { res.textContent = '先填写主机'; res.className = 'tcr tcr-bad'; return; }
  res.textContent = '⏳ 测试中…'; res.className = 'tcr tcr-run';
  try {
    // 填了跳板机就经跳板测(否则内网主机永远显示"端口未开放")
    const jHost = els.fJumpHost.value.trim();
    const jump = jHost ? {
      host: jHost,
      port: parseInt(els.fJumpPort.value, 10) || 22,
      username: els.fJumpUsername.value.trim(),
      password: els.fJumpPassword.value,
    } : null;
    const r = await window.api.testConnect({
      host, port, protocol: els.fProtocol.value, timeoutMs: 2500,
      jump, username: els.fUsername.value.trim(),
      verifyHostKey: state.settings.verifyHostKey !== false,
      autoTrustHostKey: state.settings.autoTrustHostKey === true,
    });
    if (r && r.ok) { res.textContent = `✅ ${host}:${port} ${r.message}`; res.className = 'tcr tcr-ok'; }
    else { res.textContent = `❌ ${host}:${port} ${(r && r.message) || '连接失败'}`; res.className = 'tcr tcr-bad'; }
  } catch (e) {
    res.textContent = '⚠ 测试失败: ' + ((e && e.message) || e); res.className = 'tcr tcr-bad';
  }
});
// 堡垒机浏览器入口:点击打开右侧浏览器(带标签页)
els.btnBastionBrowser.addEventListener('click', (e) => { e.stopPropagation(); openBastionPanel(); });
// 端口探测
els.btnPortProbe.addEventListener('click', (e) => { e.stopPropagation(); openProbeModal(); });
els.probeClose.addEventListener('click', closeProbeModal);
els.probeRun.addEventListener('click', runPortProbe);
els.probeHost.addEventListener('keydown', (e) => { if (isEnterSubmit(e)) { e.preventDefault(); runPortProbe(); } });
els.probePorts.addEventListener('keydown', (e) => { if (isEnterSubmit(e)) { e.preventDefault(); runPortProbe(); } });
// 导入/导出已移到"文件"菜单(menu:import / menu:export);导入只支持 Excel(.xlsx)
// 修改密码
els.setPwd.addEventListener('click', openPwdModal);
els.pwdSave.addEventListener('click', changePassword);
els.pwdCancel.addEventListener('click', closePwdModal);
els.ansiReset.addEventListener('click', resetAnsi);
// 密码确认弹窗(删除有主机的分组等危险操作)
els.confirmPwdOk.addEventListener('click', confirmPwdOk);
els.confirmPwdCancel.addEventListener('click', confirmPwdCancel);
els.importSave.addEventListener('click', doImport);
els.importCancel.addEventListener('click', closeImportModal);
els.importExcel.addEventListener('click', () => els.importFile.click()); // 按钮 → 触发隐藏的文件选择框
els.importFile.addEventListener('change', importFromExcel); // 选中文件后解析导入
// 会话文件密码弹窗(导出设密码 / 导入输密码)
els.filePwdOk.addEventListener('click', confirmFilePwd);
els.filePwdCancel.addEventListener('click', closeFilePwd);
for (const el of [els.filePwdInput, els.filePwdInput2]) {
  el.addEventListener('keydown', (e) => { if (isEnterSubmit(e)) { e.preventDefault(); confirmFilePwd(); } });
}
// 新手引导向导
els.obNext.addEventListener('click', obNext);
els.obBack.addEventListener('click', obBack);
els.obSkip.addEventListener('click', () => closeOnboarding(true));
els.obFinish.addEventListener('click', () => closeOnboarding(true));
els.obCloseX.addEventListener('click', () => closeOnboarding(true));
els.obImportSsh.addEventListener('click', () => { closeOnboarding(true); importSshConfigSelected(); });
els.obImportBatch.addEventListener('click', () => { closeOnboarding(true); openImportModal(); });
els.obNewSession.addEventListener('click', () => { closeOnboarding(true); openSessionModal(null); });
els.obQuick.addEventListener('click', () => { closeOnboarding(true); toggleQuickConnect(); });
// 弹窗焦点锁:任何弹窗打开期间,焦点被终端/原生菜单/堡垒机 webview 抢回时,
// 自动拉回最上层弹窗里的第一个可输入元素(否则按键会漏进终端,密码框永远为空)。
document.addEventListener('focusin', () => {
  // 锁定优先于弹窗焦点锁:自动锁定时若正开着设置/导入弹窗,弹窗锁会把焦点从密码框抢回去
  // → 用户看到的正是「自动锁定后无法输入密码」。锁定时一切焦点都归密码框。
  if (lockOverlayVisible()) { focusLockInput(); return; }
  const modal = topVisibleModal();
  if (!modal) return;
  const ae = document.activeElement;
  if (ae && modal.contains(ae) && ae !== modal) return; // 焦点已在弹窗内
  const inp = modal.querySelector('input:not([type="hidden"]):not([disabled]),textarea:not([disabled]),select:not([disabled])');
  if (inp) { try { inp.focus(); } catch { /* ignore */ } }
}, true);

// 焦点离开弹窗(掉到 BODY/终端/webview)时,下一个 tick 拉回弹窗输入框;
// 弹窗内控件之间切换不受影响(activeElement 仍在 modal 内则直接返回)。
document.addEventListener('focusout', () => {
  setTimeout(() => {
    if (lockOverlayVisible()) { focusLockInput(); return; }
    const modal = topVisibleModal();
    if (!modal) return;
    const ae = document.activeElement;
    if (ae && modal.contains(ae) && ae !== modal) return;
    const inp = modal.querySelector('input:not([type="hidden"]):not([disabled]),textarea:not([disabled]),select:not([disabled])');
    if (inp) { try { inp.focus(); } catch { /* ignore */ } }
  }, 0);
}, true);
els.importTemplate.addEventListener('click', saveTemplate); // 下载导入模板
els.btnBroadcast.addEventListener('click', toggleBroadcast); // 广播模式开关
els.btnConnect.addEventListener('click', toggleConnectDisconnect); // 连接/中断二合一
els.btnLock.addEventListener('click', requestLock); // 锁定
els.bastionMini.addEventListener('click', restoreBastion);
els.bastionCfg.addEventListener('click', openBastionCfg);
// 🧹 清除历史:清堡垒机浏览器会话记录 + 左侧缓存的资产(浏览历史/登录态/表单/缓存/已捕获资产)。
// 手动创建的堡垒机连接配置(名称/地址/账号/密码)不动——那是用户自己建的,不属于"历史"。
els.bastionClear.addEventListener('click', async () => {
  if (!confirm('清除堡垒机浏览器历史与缓存资产吗?\n将清除:浏览历史、登录态(cookie)、表单、缓存,以及左侧缓存的堡垒机资产(需重新从浏览器捕获)。\n已保存的堡垒机连接配置保留。')) return;
  try {
    await window.api.bastionClearAll(); // 清 persist:bastion partition(webview 会话)
    try { await window.api.bastionClearAllAssets(); } catch { /* ignore */ } // 清 SQLite 缓存的堡垒机资产
    // 清空内存里的缓存资产/目录树/收藏(连接配置不动)
    state.bastionAssets = [];
    state.bastionTree = [];
    state.bastionUrls = [];
    state.bastionFavSet.clear();
    // 重置拉取标志:否则 poll 以为"已拉过全量"不再重新捕获,左侧资产一直空
    state.bastionAllFetched = false;
    state.bastionAutoFetchFails = 0; // 清除后给自动重试新额度
    bastionFetchOkNotified = false;
    bastionFetchFailNotified = false;
    // webview 回到空白页
    try { els.bastionWebview.src = 'about:blank'; } catch { /* ignore */ }
    els.bastionCurrent.textContent = '';
    els.bastionUrl.value = '';
    els.bastionLoading.classList.add('hidden');
    setBastionEmptyState('idle', '堡垒机浏览器', '在上方选择/输入堡垒机 Web 地址,点「打开」开始');
    // 清持久化默认地址:否则重启后 restoreBastion 又自动打开并加载旧地址
    state.settings.bastionUrl = '';
    saveSettings();
    // 展开 🛡 堡垒机组 + 已保存连接子区块:清除后让用户立刻看到连接还在(默认折叠会误以为被删)
    state.collapsedTopBastion = false;
    state.collapsedBastionSaved = false;
    renderSessionList(els.inputSessionSearch.value);
    setStatus('堡垒机历史与缓存资产已清除,连接配置保留', 'var(--green)');
  } catch (e) {
    setStatus('清除失败: ' + (e && e.message), 'var(--red)');
  }
});
els.bastionEmptyCfg.addEventListener('click', openBastionCfg);
// 空态「重试」:重新加载地址栏/上次保存的地址
els.bastionEmptyRetry.addEventListener('click', () => {
  const url = (els.bastionUrl.value || '').trim() || state.settings.bastionUrl || '';
  if (url) loadBastion(url);
});
// 双击缩放百分比 → 恢复 100% 并重新开启自动适配
els.bastionZoomLabel.addEventListener('dblclick', () => {
  bastionManualZoom = false;
  state.bastionZoom = 1;
  applyBastionZoom();
  saveSettings();
  bastionFitToWidth();
});
// 「⋯」更多操作:系统浏览器打开 / 复制地址 / 重置缩放 / 清除历史
function bastionCurrentUrl() {
  try {
    if (els.bastionWebview && els.bastionWebview.getURL && els.bastionWebview.getURL()) return els.bastionWebview.getURL();
  } catch { /* ignore */ }
  return (els.bastionUrl.value || '').trim();
}
els.bastionMore.addEventListener('click', () => {
  const r = els.bastionMore.getBoundingClientRect();
  const url = bastionCurrentUrl();
  showCtxMenu(Math.round(r.left), Math.round(r.bottom + 4), [
    { label: '🌐 在系统浏览器打开', action: async () => {
      if (!url || /^about:/i.test(url)) { setStatus('当前没有可打开的网页地址', 'var(--orange)'); return; }
      const res = await window.api.openExternal(url);
      if (!res || !res.ok) setStatus('打开系统浏览器失败: ' + ((res && res.error) || '未知错误'), 'var(--red)');
    } },
    { label: '📋 复制当前地址', action: () => {
      if (!url) return;
      window.api.copyText(url);
      setStatus('已复制堡垒机地址', 'var(--green)');
    } },
    { separator: true },
    { label: '⚙ 堡垒机配置…', action: () => els.bastionCfg.click() },
    { label: '← 后退', action: () => els.bastionBack.click() },
    { label: '→ 前进', action: () => els.bastionForward.click() },
    { label: '↻ 刷新页面', action: () => els.bastionReload.click() },
    { separator: true },
    { label: `A+ 放大(当前 ${Math.round((state.bastionZoom || 1) * 100)}%)`, action: () => els.bastionZoomIn.click() },
    { label: 'A− 缩小', action: () => els.bastionZoomOut.click() },
    { label: '↻ 重置缩放(100%)', action: () => {
      bastionManualZoom = false;
      state.bastionZoom = 1;
      applyBastionZoom();
      saveSettings();
      bastionFitToWidth();
    } },
    { label: '🧹 清除堡垒机历史', action: () => els.bastionClear.click() },
  ]);
});
els.bastionCfgClose.addEventListener('click', closeBastionCfg);
els.bastionCfgX.addEventListener('click', closeBastionCfg);
els.bastionCfgAdd.addEventListener('click', bastionCfgAdd);
els.bastionServerSelect.addEventListener('change', () => { if (els.bastionServerSelect.value) bastionSelectServer(els.bastionServerSelect.value); });
els.bastionGo.addEventListener('click', bastionLoadSelected); // 打开:优先用下拉选中的堡垒机(带账号密码自动填充),否则加载地址栏输入的地址
els.bastionMin.addEventListener('click', minimizeBastion);
els.bastionUrl.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) loadBastion(els.bastionUrl.value.trim()); });
els.bastionBack.addEventListener('click', () => { try { els.bastionWebview.goBack(); } catch { /* ignore */ } });
els.bastionForward.addEventListener('click', () => { try { els.bastionWebview.goForward(); } catch { /* ignore */ } });
els.bastionReload.addEventListener('click', () => { try { els.bastionWebview.reload(); } catch { /* ignore */ } });
els.bastionClose.addEventListener('click', closeBastionPanel); // ✕ 彻底关闭(与 — 最小化区分)
// 画面缩放(支持 0.5~2.5,按住可连续缩放)
els.bastionZoomIn.addEventListener('click', () => setBastionZoom(0.1));
els.bastionZoomOut.addEventListener('click', () => setBastionZoom(-0.1));
// 网页内部的缩放手势(Ctrl+滚轮 / 触控板捏合 / Ctrl+加减号):webview 拿焦点时渲染层收不到,
// 主进程把 webview 的 zoom-changed / before-input-event 转成 bastion:zoom 发过来(与 A−/A+ 同一套状态)
if (window.api.onBastionZoom) {
  window.api.onBastionZoom((dir) => {
    if (els.bastionSlot.classList.contains('hidden')) return; // 面板没开不动
    if (dir === 'reset') {
      bastionManualZoom = false;
      state.bastionZoom = 1;
      applyBastionZoom();
      saveSettings();
      bastionFitToWidth();
      return;
    }
    setBastionZoom(dir > 0 ? 0.1 : -0.1);
  });
}
// 主进程 webview 统一拦截到的 accessclient://(setWindowOpenHandler / will-navigate / will-redirect / will-frame-navigate)
if (window.api.onBastionAccessClient) {
  window.api.onBastionAccessClient((url, source) => {
    if (url) handleAccessClientUrl(url, false, null, { source: source || 'main' });
  });
}
// 恢复上次的画面缩放:手动调过的才恢复(没调过仍由 fit-to-width 自动适配)
if (typeof state.settings.bastionZoom === 'number' && state.settings.bastionZoom > 0) {
  state.bastionZoom = Math.min(2.5, Math.max(0.5, state.settings.bastionZoom));
  if (state.bastionZoom !== 1) bastionManualZoom = true;
}
applyBastionZoom(); // 应用持久化的缩放级别
initBastionWebview();
// 低频兜底:15s 才轮询一次 H3C 资产(用户操作页面时由 bastionFocusCheck 事件驱动快速同步;
// 闲置时资产不会变,4s 空转纯属浪费 → 降频,见 bastionFocusCheckPending)
setInterval(pollBastionAssets, 15000);

// ---- H3C Web 会话保活:闲置时低频轻量请求,防止服务端闲置超时登出 ----
// H3C 控制台有服务端闲置超时,闲置几分钟会掉线要重登。每 3 分钟在 guest 里发一个
// 轻量 fetch(带会话 cookie 命中服务端,重置闲置计时;不刷新页面),远低于常见超时
// (10-30min)又不频繁。闲置时 15s 资产轮询会因 bastionFocusCheckPending 跳过,
// 所以这是闲置时唯一打到 H3C 的请求(≈1 次/3 分钟)。
const BASTION_KEEPALIVE_MS = 3 * 60 * 1000;
let bastionKeepaliveTimer = null;
function bastionSessionKeepalive() {
  const wv = els.bastionWebview;
  let curUrl = '';
  try { if (wv && wv.getURL && wv.getURL()) curUrl = wv.getURL(); } catch { /* ignore */ }
  if (!curUrl && els.bastionCurrent) curUrl = els.bastionCurrent.textContent.split(' — ').pop() || '';
  const pathPart = (() => { try { return new URL(curUrl).pathname; } catch { return ''; } })();
  const isH3c = curUrl && (curUrl.indexOf('/shterm') !== -1 || pathPart === '' || pathPart === '/');
  // 保活不依赖面板可见:webview 最小化/连资产后面板收起,网页会话仍在 —— 若面板一藏
  // 保活就停,H3C 闲置超时会掉线,有 2FA 的重登很麻烦。3 分钟一次轻量 fetch 开销可忽略。
  // 仅 H3C 控制台 + 页面稳定(非加载中)时保活;否则直接排下一轮。
  if (isH3c && wv && !bastionWebviewLoading() && bastionPageStable(1200)) {
    try {
      // 轻量 GET 当前页:redirect:manual 不跟跳转、no-store 不走缓存;guest 侧吞掉错误
      wv.executeJavaScript(`fetch(location.href, { cache: 'no-store', redirect: 'manual' }).catch(function(){}); 'ok'`);
    } catch { /* ignore */ }
  }
  bastionKeepaliveTimer = setTimeout(bastionSessionKeepalive, BASTION_KEEPALIVE_MS);
}
bastionKeepaliveTimer = setTimeout(bastionSessionKeepalive, BASTION_KEEPALIVE_MS);

// 键盘焦点桥(宿主侧):click 进 webview guest 不会把宿主焦点移到 webview 元素上,
// 之后按键会被宿主当前焦点(地址框等)吞掉,guest 输入框"打不进去"。用 guest 注入的
// __bastionFocusTs(mousedown/pointerdown 时间戳)判断"用户最近操作在 guest",把焦点补回 webview。
window.__hostEditableTs = 0;
window.__hostAnyClickTs = 0; // 宿主侧任意 mousedown 时间戳:用户点主界面任何地方都记,
// 让焦点检查不抢回(否则只记 INPUT/可编辑会漏掉"点会话列表/工具栏/空白区"这些非输入区,
// guest ts 比它新 → 打开网页 SFTP 后焦点被 webview 反复抢走,点主界面无效 → "无法退回")。
document.addEventListener('mousedown', (e) => {
  window.__hostAnyClickTs = Date.now();
  // 宿主可编辑元素被点击 → 记时间,让焦点检查不抢回(用户在输地址/AI/搜索等)
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) window.__hostEditableTs = Date.now();
}, true);
// 用户最近是否操作过 guest(H3C 页面):读宿主侧镜像 __guestInteractTs
// (由 bastionFocusCheck 在检测到 guest 交互时更新),5 秒内有操作 → true。
// 避免每 4s 轮询:闲置时(用户没动 H3C 页面)资产不会变,轮询纯属浪费。
let __guestInteractTs = 0; // 宿主侧镜像:用户最近操作 guest 的时间(由 focus check 更新)
window.__guestInteractTs = 0;
let bastionPollScheduled = false; // 事件驱动轮询防抖:500ms 内只同步一次
let bastionFetchOkNotified = false; // "拉取完成"已提示过(重复成功不再刷状态栏)
let bastionFetchFailNotified = false; // "拉取失败/未完成"已提示过(重复失败不打扰用户)
function bastionFocusCheckPending() {
  return Date.now() - (window.__guestInteractTs || 0) < 5000;
}
function bastionFocusCheck() {
  if (document.hidden || !document.hasFocus()) return; // 窗口在后台/最小化:跳过跨进程 executeJavaScript 轮询
  const wv = els.bastionWebview;
  if (!wv || !wv.executeJavaScript) return;
  // 弹窗打开时不要抢焦点:否则密码/输入框会被 webview 每 500ms 抢一次(Windows 原生菜单场景更明显)
  if (topVisibleModal()) return;
  if (els.bastionSlot.classList.contains('hidden')) return; // 面板收起:不打扰
  if (!els.lockOverlay.classList.contains('hidden')) return; // 锁定中:webview 已 display:none
  // 右键菜单打开时不抢焦点:否则 guest 的 __bastionFocusTs 一更新,这里 wv.focus() 会
  // 触发 window blur → 菜单刚弹出就被关闭("一闪而过",日志 close:blur 刷屏)。
  if (els.ctxMenu && !els.ctxMenu.classList.contains('hidden')) return;
  if (document.activeElement === wv) return; // 键盘焦点已在 webview:无需轮询
  // 终端输入框正持有焦点 → 不轮询不抢焦点:用户正在终端打字/刚连上,任何抢焦点都会造成
  // 窗口假失焦、按键被吞(日志表现:连接后无按键、被迫重连)。用户点进 H3C 页面再接管。
  const hostAe = document.activeElement;
  if (hostAe && hostAe.classList && hostAe.classList.contains('xterm-helper-textarea')) return;
  try {
    wv.executeJavaScript('window.__bastionFocusTs || 0').then((ts) => {
      // 镜像 guest 交互时间到宿主:供 pollBastionAssets 判断"用户正在操作 H3C 页面"
      // → 立即同步资产(事件驱动);闲置时 poll 走 15s 低频兜底,不再每 4s 空转。
      if (ts) {
        window.__guestInteractTs = ts;
        // 用户刚操作过 H3C 页面 → 立即同步一次资产(事件驱动,不等 15s 兜底)
        // 防抖:500ms 内的连续操作只触发一次同步,避免操作期间重复 executeJavaScript
        if (!bastionPollScheduled) {
          bastionPollScheduled = true;
          setTimeout(() => { bastionPollScheduled = false; pollBastionAssets(); }, 400);
        }
      }
      // 只在"用户最近 3 秒内点过 guest"时才补焦点。旧逻辑只要 guest 里点过一次
      // (ts > __hostEditableTs,该条件几乎恒成立)就永远每 500ms 抢一次焦点:
      // webview 反复获得焦点 → window 触发"假 blur"(hasFocus 仍 true)刷屏,
      // 且焦点一直被抢,用户想点 ✕ 关闭面板 / 操作主界面都会被干扰。
      const recent = ts && (Date.now() - ts) < 3000;
      // 用户最近在宿主(主界面)点过(任意位置)→ 不抢焦点:焦点跟用户走,
      // 否则打开网页 SFTP 后 webview 一直抢焦点,点主界面无效,退不回来。
      const hostClickedLater = (window.__hostAnyClickTs || 0) >= (ts || 0);
      // 终端输入框正持有焦点 → 不抢(与开头早退一致,防 async .then 期间焦点刚落到终端):
      // 否则用户刚连上/正在打字,这里 wv.focus() 顶走焦点 → 窗口假失焦,按键全被吞。
      const termFocused = document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('xterm-helper-textarea');
      if (recent && !hostClickedLater && !termFocused && ts > (window.__hostEditableTs || 0) && document.activeElement !== wv) wv.focus();
    }).catch(() => {});
  } catch { /* 导航中 executeJavaScript 可能短暂不可用,忽略 */ }
}
setInterval(bastionFocusCheck, 500); // 点进 guest 后 ~0.5s 内把键盘焦点补回 webview(150ms 太频,IPC 往返过多)
updateBastionMini();
els.jmsServerSelect.addEventListener('change', () => jmsSelectServer(els.jmsServerSelect.value));
els.jmsServerAdd.addEventListener('click', jmsAddServer);
els.jmsServerDel.addEventListener('click', jmsDeleteServer);
// 登录按钮:OTP 输入框可见时 = 提交双因素验证码;否则普通登录
// (注意:触发 MFA 时 display 被置空串恢复显示,空串是 falsy,不能再用 ! 判断隐藏态)
els.jmsLoginBtn.addEventListener('click', () => {
  if (els.jmsOtpWrap.style.display !== 'none') jmsDoMfa();
  else jmsDoLogin();
});
els.jmsSaveBtn.addEventListener('click', jmsDoSave);
els.jmsLogoutBtn.addEventListener('click', jmsLogout);
els.jmsRefreshBtn.addEventListener('click', jmsRefreshActive);
els.jmsClose.addEventListener('click', closeJmsModal);
els.jmsPass.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) jmsDoLogin(); });
els.jmsOtp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) jmsDoMfa(); });
// 高级设置区展开/收起
els.jmsAdvToggle.addEventListener('click', () => {
  const hidden = els.jmsAdvBody.style.display === 'none';
  els.jmsAdvBody.style.display = hidden ? '' : 'none';
  els.jmsAdvToggle.textContent = hidden ? '高级(SSH 网关留空自动检测) ▴' : '高级(SSH 网关留空自动检测) ▾';
});
els.loBtn.addEventListener('click', submitLock); // 锁定覆盖层:解锁按钮
els.loPw.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) submitLock(); });
// 锁定期间:密码框被点走/被代码 blur → 立刻抓回(避免"输入不了密码")
els.loPw.addEventListener('blur', () => {
  if (!lockOverlayVisible()) return;
  setTimeout(() => { if (lockOverlayVisible()) focusLockInput(); }, 0);
});
// 点覆盖层空白处不改变焦点(点输入框/按钮仍按原样)
els.lockOverlay.addEventListener('mousedown', (e) => {
  if (e.target !== els.loPw && e.target !== els.loBtn) {
    e.preventDefault();
    focusLockInput();
  }
}, true);
// 窗口重新获得焦点(切回来/从别的 App 回来)→ 焦点必须在密码框
window.addEventListener('focus', () => { if (lockOverlayVisible()) focusLockInput(); });
// 视图下拉菜单:垂直/横向分屏
els.btnView.addEventListener('click', toggleViewMenu);
els.viewMenu.addEventListener('click', onViewMenuClick);
// 点菜单外任意处收起(和录制菜单同一个套路)
document.addEventListener('click', (e) => {
  if (!els.viewMenu.contains(e.target) && !els.btnView.contains(e.target)) els.viewMenu.classList.add('hidden');
});

// 设置
els.btnSettings.addEventListener('click', () => {
  // 打开按钮兼关闭:已打开再点一下收起
  if (els.settingsModal.classList.contains('hidden')) openSettingsModal();
  else closeSettingsModal();
});
// ---- 输出过滤:工具栏按钮 → 弹窗创建多个条件、复选框多选启用 ----
let outputFilterSeq = 0; // 条件 id 自增
function outputFilters() { return state.settings.outputFilters || (state.settings.outputFilters = []); }
// 生效的过滤词 = 勾选的条件(逗号连接),供 filterWrite 使用
function computeOutputFilter() {
  outputFilterKw = outputFilters().filter((f) => f.on).map((f) => f.kw).filter(Boolean).join(', ');
}
function renderFilterStatus() {
  const on = outputFilters().filter((f) => f.on);
  if (on.length) {
    els.filterStatus.textContent = `当前生效 ${on.length} 个: ${on.map((f) => f.kw).join('、')}`;
    els.filterStatus.classList.add('active');
    els.btnFilter.classList.add('active');
  } else {
    els.filterStatus.textContent = '未启用过滤条件(全部输出常亮)';
    els.filterStatus.classList.remove('active');
    els.btnFilter.classList.remove('active');
  }
}
function renderFilterList() {
  const list = outputFilters();
  els.filterList.innerHTML = '';
  if (!list.length) {
    const empty = document.createElement('div');
    empty.className = 'filter-empty';
    empty.textContent = '还没有过滤条件,输入关键词点「＋ 添加」';
    els.filterList.appendChild(empty);
    return;
  }
  for (const f of list) {
    const row = document.createElement('div');
    row.className = 'filter-item';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !!f.on;
    cb.title = '勾选则启用该条件';
    cb.addEventListener('change', () => { f.on = cb.checked; computeOutputFilter(); renderFilterStatus(); });
    const txt = document.createElement('span');
    txt.className = 'filter-kw-text';
    txt.textContent = f.kw;
    const del = document.createElement('button');
    del.className = 'filter-del';
    del.textContent = '✕';
    del.title = '删除该条件';
    del.addEventListener('click', () => {
      state.settings.outputFilters = outputFilters().filter((x) => x.id !== f.id);
      computeOutputFilter();
      renderFilterStatus();
      renderFilterList();
      saveSettings();
    });
    row.appendChild(cb);
    row.appendChild(txt);
    row.appendChild(del);
    els.filterList.appendChild(row);
  }
}
function openFilterModal() {
  renderFilterList();
  renderFilterStatus();
  els.filterModal.classList.remove('hidden');
  els.filterNewKw.focus();
}
function closeFilterModal() { els.filterModal.classList.add('hidden'); }
function addOutputFilter() {
  const kw = els.filterNewKw.value.trim();
  if (!kw) { els.filterNewKw.focus(); return; }
  outputFilters().push({ id: ++outputFilterSeq, kw, on: true });
  els.filterNewKw.value = '';
  computeOutputFilter();
  renderFilterList();
  renderFilterStatus();
  saveSettings();
  els.filterNewKw.focus();
}
els.btnFilter.addEventListener('click', openFilterModal);
els.filterAdd.addEventListener('click', addOutputFilter);
els.filterNewKw.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); addOutputFilter(); } });
els.filterApply.addEventListener('click', () => { closeFilterModal(); });
els.filterClear.addEventListener('click', () => {
  state.settings.outputFilters = [];
  computeOutputFilter();
  renderFilterList();
  renderFilterStatus();
  saveSettings();
});
els.filterCloseX.addEventListener('click', closeFilterModal);
// 终端调试日志面板
initDebugPanelDrag(); // 面板头部可拖动 + 位置记忆
if (els.btnDebug) els.btnDebug.addEventListener('click', toggleDebugPanel);
els.debugClose.addEventListener('click', () => {
  els.debugPanel.classList.add('hidden');
  if (els.btnDebug) els.btnDebug.classList.remove('active');
});
els.debugClear.addEventListener('click', () => { termDebug.lines.length = 0; renderDebugBody(); });
els.debugCopy.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(termDebug.lines.join('\n')); setStatus('调试日志已复制到剪贴板'); }
  catch { setStatus('复制失败', 'var(--red)'); }
});
// 「⬇ 下载日志」:打包完整日志(主进程 console + 渲染层 console + dlog + 异常 + 系统信息)
// 到剪贴板/文件 —— 排障时一键导出全部记录发给开发者
els.debugDownload.addEventListener('click', async () => {
  try {
    const r = await window.api.appLogDump();
    if (!r || !r.ok || !r.content) { setStatus('日志导出失败', 'var(--red)'); return; }
    // 同时进剪贴板,方便直接粘贴给开发者
    try { await navigator.clipboard.writeText(r.content); } catch { /* ignore */ }
    // 下载为文件(带日期)
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const fname = `polaris-logs-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.log`;
    const blob = new Blob([r.content], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fname;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    setStatus(`完整日志已下载(${fname})并复制到剪贴板`, 'var(--green)');
  } catch (e) { setStatus('下载日志失败: ' + (e && e.message), 'var(--red)'); }
});
els.debugSave.addEventListener('click', async () => {
  const r = await window.api.debugSave(termDebug.lines.join('\n'));
  if (r && r.ok) setStatus(`调试日志已保存: ${r.path}`);
  else setStatus('保存调试日志失败', 'var(--red)');
});
els.setClose.addEventListener('click', closeSettingsModal);
els.setTheme.addEventListener('change', () => {
  state.settings.theme = els.setTheme.value;
  saveSettings();
  applyTheme();
});
els.setBootIntro.addEventListener('change', () => {
  state.settings.bootIntro = els.setBootIntro.value;
  saveSettings();
});
els.setHighlight.addEventListener('change', () => {
  state.settings.highlight = els.setHighlight.checked;
  saveSettings();
});
// 设置弹窗右上角 ✕ 关闭
els.setCloseX.addEventListener('click', closeSettingsModal);
els.setFontSize.addEventListener('change', () => {
  state.settings.fontSize = parseInt(els.setFontSize.value, 10) || DEFAULT_FONT_SIZE;
  saveSettings();
  applyFontSettings();
});
els.setUiFontSize.addEventListener('change', () => {
  state.settings.uiFontSize = parseInt(els.setUiFontSize.value, 10) || 13;
  saveSettings();
  applyTheme(); // 应用新界面字号(--ui-font)
});
els.setUiFontFamily.addEventListener('change', () => {
  if (els.setUiFontFamily.value === '__custom__') {
    // 选「自定义…」→ 立刻露出输入框(不能走 sync:那时 settings 还是预设值,会被回滚成预设)
    els.setUiFontFamilyCustomWrap.style.display = '';
    if (!els.setUiFontFamilyCustom.value) els.setUiFontFamilyCustom.value = state.settings.uiFontFamily || '';
    els.setUiFontFamilyCustom.focus();
    return;
  }
  state.settings.uiFontFamily = els.setUiFontFamily.value;
  saveSettings();
  applyTheme(); // 立即生效(--ui-font-family)
  syncUiFontFamilyControls();
});
els.setUiFontFamilyCustom.addEventListener('change', () => {
  state.settings.uiFontFamily = els.setUiFontFamilyCustom.value.trim();
  saveSettings();
  applyTheme();
});
els.setFontFamily.addEventListener('change', () => {
  if (els.setFontFamily.value === '__custom__') {
    // 选「自定义…」→ 立刻露出输入框并回填当前值(同界面字体,避免被 sync 回滚)
    els.setFontFamilyCustomWrap.style.display = '';
    if (!els.setFontFamilyCustom.value) els.setFontFamilyCustom.value = state.settings.fontFamily || '';
    els.setFontFamilyCustom.focus();
    return;
  }
  state.settings.fontFamily = els.setFontFamily.value;
  saveSettings();
  applyFontSettings();
  syncFontFamilyControls(); // 选预设 → 隐藏自定义输入框
});
els.setFontFamilyCustom.addEventListener('change', () => {
  const v = els.setFontFamilyCustom.value.trim();
  state.settings.fontFamily = v || DEFAULT_FONT_FAMILY;
  saveSettings();
  applyFontSettings();
});
els.setAutoReconnect.addEventListener('change', () => {
  state.settings.autoReconnect = els.setAutoReconnect.checked;
  saveSettings();
});
els.setVerify.addEventListener('change', () => {
  state.settings.verifyHostKey = els.setVerify.checked;
  saveSettings();
});
els.setAutoTrust.addEventListener('change', () => {
  state.settings.autoTrustHostKey = els.setAutoTrust.checked;
  saveSettings();
});
els.setCmdRecord.addEventListener('change', () => {
  state.settings.cmdRecord = els.setCmdRecord.checked;
  saveSettings();
  updateCmdRecordBtn();
});
els.setSessionLog.addEventListener('change', () => {
  state.settings.sessionLog = els.setSessionLog.checked;
  saveSettings();
});
els.setAutoFillPw.addEventListener('change', () => {
  state.settings.autoFillPassword = els.setAutoFillPw.checked;
  saveSettings();
});
// WinSCP 协议(SFTP / SCP):只影响下次拉起 WinSCP(不用重连)
if (els.setWinScpProtocol) {
  els.setWinScpProtocol.addEventListener('change', () => {
    state.settings.winscpProtocol = els.setWinScpProtocol.value === 'scp' ? 'scp' : 'sftp';
    saveSettings();
    setStatus(winScpProtocol() === 'scp'
      ? '以后用 WinSCP 打开会走 SCP(绕过 SFTP 子系统,给老设备/受限设备用)'
      : '以后用 WinSCP 打开走 SFTP(标准协议)', 'var(--text-dim)');
  });
}
els.setLockIdle.addEventListener('change', () => {
  state.settings.lockIdleMin = Math.max(0, parseInt(els.setLockIdle.value, 10) || 0);
  saveSettings();
  resetIdleLock(); // 改完立即按新间隔重新计时
});
// 字段 blur 自动保存 → 写进"当前厂商"的配置(每家独立)
els.aiKey.addEventListener('change', async () => {
  const v = activeAiVendor();
  if (v) { v.key = await encryptSecret(els.aiKey.value.trim()); saveSettings(); }
});
els.aiUrl.addEventListener('change', () => {
  const v = activeAiVendor();
  if (v) { v.url = els.aiUrl.value.trim(); saveSettings(); }
});
els.aiModel.addEventListener('change', () => {
  const v = activeAiVendor();
  if (v) { v.model = els.aiModel.value; saveSettings(); }
});
els.aiModelAdd.addEventListener('click', addAiModel); // ＋ 添加模型
els.aiModelDel.addEventListener('click', delAiModel); // 🗑 删除当前模型
els.aiFormat.addEventListener('change', () => {
  const v = activeAiVendor();
  if (v) { v.format = els.aiFormat.value; saveSettings(); }
});
// 头部厂商下拉框:切换激活厂商
els.aiVendorSelect.addEventListener('change', () => selectAiVendor(els.aiVendorSelect.value));
// 「快速模板」:选中即把地址/协议/模型填进当前厂商并落盘(Key 仍需用户自己填)
els.aiVendorPreset.addEventListener('change', () => {
  const key = els.aiVendorPreset.value;
  if (!key) return;
  applyAiPreset(key);
  try { els.aiVendorPreset.value = ''; } catch { /* ignore */ } // 复位成"自定义",下次还能选同一家
});

// 「保存配置」:编辑的是"当前激活厂商"。
// 改厂商名 = 给当前厂商改名(配置跟着走,不产生孤儿);新增用「＋ 新增厂商」。
els.aiConfigSave.addEventListener('click', async () => {
  const vendors = state.settings.aiVendors || (state.settings.aiVendors = {});
  const oldName = state.settings.aiActiveVendor;
  const name = els.aiVendor.value.trim();
  if (!name) { alert('厂商名称不能为空'); return; }
  const v = vendors[oldName] || {};
  if (name !== oldName) {
    if (vendors[name] && !confirm(`「${name}」已存在,要覆盖它的配置吗?`)) return;
    delete vendors[oldName]; // 改名:旧名字的配置挪到新名字
  }
  v.url = els.aiUrl.value.trim();
  v.key = await encryptSecret(els.aiKey.value.trim()); // safeStorage 加密落盘
  v.format = els.aiFormat.value;
  if (!Array.isArray(v.models)) v.models = [];
  const mdl = els.aiModel.value;
  if (mdl && !v.models.includes(mdl)) v.models.push(mdl);
  v.model = mdl || v.models[0] || '';
  vendors[name] = v;
  state.settings.aiActiveVendor = name;
  saveSettings();
  fillVendorSelect();
  fillAiConfig();
  const btn = els.aiConfigSave;
  btn.textContent = '已保存 ✓';
  btn.classList.add('active');
  setTimeout(() => { btn.textContent = '保存配置'; btn.classList.remove('active'); }, 1200);
});

// 「＋ 新增厂商」:先起个名字,立刻建一家空配置并切过去编辑
els.aiVendorNew.addEventListener('click', () => {
  showPrompt({
    title: '新增模型厂商',
    label: '厂商名称(如 OpenAI / 通义千问 / 智谱)', value: '',
    onOk: (name) => {
      name = (name || '').trim();
      if (!name) return;
      const vendors = state.settings.aiVendors || (state.settings.aiVendors = {});
      if (vendors[name]) { alert('该厂商已存在,直接编辑即可'); selectAiVendor(name); return; }
      // 默认就给 DeepSeek 的可跑通配置(地址+模型),用户只需粘 Key 就能发消息;
      // 想换别的服务商,用 ⚙ 顶部的「快速模板」一键换。
      vendors[name] = {
        url: 'https://api.deepseek.com/v1', key: '', format: 'openai',
        model: 'deepseek-v4-flash', models: ['deepseek-v4-flash', 'deepseek-v4-pro'],
      };
      state.settings.aiActiveVendor = name;
      saveSettings();
      fillVendorSelect();
      fillAiConfig();
    },
  });
});

// 「🗑 删除厂商」:删掉当前厂商,切到剩下第一家
els.aiVendorDel.addEventListener('click', () => {
  const name = state.settings.aiActiveVendor;
  if (!name) return;
  if (!confirm(`删除厂商「${name}」的全部配置?`)) return;
  delete state.settings.aiVendors[name];
  const keys = Object.keys(state.settings.aiVendors || {});
  state.settings.aiActiveVendor = keys[0] || '';
  saveSettings();
  fillVendorSelect();
  fillAiConfig();
});

// AI 助手
els.btnAi.addEventListener('click', toggleAiPanel);
// 主机多选下拉:点按钮展开/收起,点外部收起
els.aiHostToggle.addEventListener('click', (e) => { e.stopPropagation(); els.aiHostPanel.classList.toggle('hidden'); });
document.addEventListener('click', (e) => {
  if (els.aiHostDrop && !els.aiHostDrop.contains(e.target)) els.aiHostPanel.classList.add('hidden');
});
els.aiClose.addEventListener('click', () => { hideWebviewDuringAiToggle(); els.aiPanel.classList.add('hidden'); syncPanelButtons(); });
// 命令记录面板:开关 / 清空 / 导出 / 关闭
els.btnCmd.addEventListener('click', toggleCmdPanel);
els.cmdClose.addEventListener('click', () => { els.cmdPanel.classList.add('hidden'); syncPanelButtons(); });
els.cmdClear.addEventListener('click', clearCmdHistory);
els.cmdArchive.addEventListener('click', archiveAndView);
els.cmdRecordToggle.addEventListener('click', toggleCmdRecord);
// 会话录制与回放(合并到一个按钮 + 下拉菜单)
els.btnRec.addEventListener('click', toggleRecMenu);
els.recMenu.addEventListener('click', onRecMenuClick);
// 点菜单外任意处收起(和 AI 主机下拉同一个套路)
document.addEventListener('click', (e) => {
  if (!els.recMenu.contains(e.target) && !els.btnRec.contains(e.target)) els.recMenu.classList.add('hidden');
});
// 智能命令推荐下拉:点按钮展开/收起,点外面收起
els.btnRecommend.addEventListener('click', toggleRecommendMenu);
document.addEventListener('click', (e) => {
  if (!els.recommendMenu.contains(e.target) && !els.btnRecommend.contains(e.target)) els.recommendMenu.classList.add('hidden');
});
els.recordingsClose.addEventListener('click', closeRecordingsModal);
els.recordingsOpenDir.addEventListener('click', () => window.api.recOpenDir());
els.replayPlay.addEventListener('click', replayPlayPause);
els.replaySpeed.addEventListener('click', replaySpeed);
els.replayAllsync.addEventListener('click', replayShowAll);
els.replayClose.addEventListener('click', closeReplay);
els.replaySideToggle.addEventListener('click', closeReplaySide);
// 进度条拖拽:按住时暂停、松手恢复(避免播放循环和拖动打架)
els.replayProgress.addEventListener('pointerdown', () => {
  const p = replay;
  if (!p) return;
  p.dragging = true;
  p.wasPlaying = p.playing;
  pauseReplay();
});
els.replayProgress.addEventListener('input', (e) => {
  if (replay) seekReplay(Number(e.target.value));
});
els.replayProgress.addEventListener('pointerup', () => {
  const p = replay;
  if (!p) return;
  p.dragging = false;
  if (p.wasPlaying) playReplay();
});
els.aiSend.addEventListener('click', aiSend);
// AI 输入是多行 textarea:
//   回车发送(含输入法判断)、Shift+回车换行、↑↓ 调出历史提问
els.aiInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && isEnterSubmit(e)) { e.preventDefault(); aiSend(); return; }
  // 输入法组合中不拦截方向键(否则拼音选字会乱)
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (!aiSentHistory.length) return;
    if (aiHistoryIndex === -1) aiHistoryIndex = aiSentHistory.length;
    aiHistoryIndex = Math.max(0, aiHistoryIndex - 1);
    els.aiInput.value = aiSentHistory[aiHistoryIndex];
    els.aiInput.setSelectionRange(els.aiInput.value.length, els.aiInput.value.length);
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (aiHistoryIndex === -1) return;
    aiHistoryIndex++;
    if (aiHistoryIndex >= aiSentHistory.length) {
      aiHistoryIndex = -1;
      els.aiInput.value = ''; // 到末尾 → 清空
    } else {
      els.aiInput.value = aiSentHistory[aiHistoryIndex];
      els.aiInput.setSelectionRange(els.aiInput.value.length, els.aiInput.value.length);
    }
  }
});
// ⚙ 展开/收起模型配置
els.aiConfigToggle.addEventListener('click', () => {
  const show = els.aiConfig.classList.contains('hidden');
  els.aiConfig.classList.toggle('hidden', !show);
  if (show) {
    fillAiConfig();
    refreshSkillsList(); // 展开配置时顺带刷新技能列表
    refreshKbList();    // 知识库文档列表
    syncKbToggle();     // AI 对话检索开关
  }
});

// =====================================================================
// Agent Skill 技能库(参考 Chaterm):AI 面板配置区里的技能管理
// 列表(启停/编辑/删除)+ 新建/编辑表单 + 打开技能目录
// =====================================================================
let skillsEditingName = null; // 正在编辑的技能名(null = 新建)

async function refreshSkillsList() {
  let res;
  try { res = await window.api.skillsList(); } catch { res = null; }
  const box = els.skillsList;
  if (!res || !res.ok) { box.textContent = ''; box.appendChild(mkEmpty('加载失败')); return; }
  const list = res.skills || [];
  box.textContent = '';
  if (!list.length) {
    box.appendChild(mkEmpty('还没有技能。点「＋ 新建」创建,或让 AI 用 summarize_to_skill 把对话沉淀成技能。'));
    return;
  }
  for (const s of list) {
    const item = document.createElement('div');
    item.className = 'skill-item' + (s.enabled ? '' : ' disabled');
    // 启停开关
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.className = 'skill-item-toggle';
    toggle.checked = !!s.enabled;
    toggle.title = s.enabled ? '已启用(AI 的 AVAILABLE SKILLS 清单可见)' : '已停用';
    toggle.addEventListener('change', async () => {
      const r = await window.api.skillsSetEnabled(s.name, toggle.checked);
      if (r && r.ok) refreshSkillsList();
      else alert((r && r.error) || '操作失败');
    });
    // 名称 + 描述
    const info = document.createElement('div');
    info.className = 'skill-item-info';
    const nameEl = document.createElement('div');
    nameEl.className = 'skill-item-name';
    nameEl.textContent = s.name;
    const descEl = document.createElement('div');
    descEl.className = 'skill-item-desc';
    descEl.textContent = s.description;
    info.append(nameEl, descEl);
    // 编辑 / 删除
    const actions = document.createElement('div');
    actions.className = 'skill-item-actions';
    const editBtn = document.createElement('button');
    editBtn.className = 'btn-mini'; editBtn.textContent = '✏️'; editBtn.title = '编辑技能';
    editBtn.addEventListener('click', () => openSkillsEditor(s));
    const delBtn = document.createElement('button');
    delBtn.className = 'btn-mini danger'; delBtn.textContent = '🗑'; delBtn.title = '删除技能';
    delBtn.addEventListener('click', async () => {
      if (!confirm(`删除技能「${s.name}」?`)) return;
      const r = await window.api.skillsDelete(s.name);
      if (r && r.ok) refreshSkillsList();
      else alert((r && r.error) || '删除失败');
    });
    actions.append(editBtn, delBtn);
    item.append(toggle, info, actions);
    box.appendChild(item);
  }
}

function mkEmpty(text) {
  const div = document.createElement('div');
  div.className = 'skills-empty';
  div.textContent = text;
  return div;
}

function openSkillsEditor(skill) {
  skillsEditingName = skill ? skill.name : null;
  els.skillsEditName.value = skill ? skill.name : '';
  els.skillsEditName.disabled = !!skill; // 编辑态技能名不可改(避免产生孤儿目录)
  els.skillsEditDesc.value = skill ? skill.description : '';
  els.skillsEditContent.value = skill ? skill.content : '';
  els.skillsEditEnabled.checked = skill ? !!skill.enabled : true;
  els.skillsEditor.classList.remove('hidden');
  els.skillsEditName.focus();
}

els.skillsNew.addEventListener('click', () => openSkillsEditor(null));
els.skillsOpenFolder.addEventListener('click', () => window.api.skillsOpenFolder());
els.skillsEditCancel.addEventListener('click', () => els.skillsEditor.classList.add('hidden'));
els.skillsEditSave.addEventListener('click', async () => {
  const name = els.skillsEditName.value.trim();
  const description = els.skillsEditDesc.value.trim();
  const content = els.skillsEditContent.value.trim();
  if (!name) { alert('请填写技能名(小写字母/数字/连字符)'); return; }
  if (!description) { alert('请填写技能描述'); return; }
  if (!content) { alert('技能正文不能为空'); return; }
  const r = await window.api.skillsSave({ name, description, enabled: els.skillsEditEnabled.checked, content });
  if (r && r.ok) {
    els.skillsEditor.classList.add('hidden');
    refreshSkillsList();
    setStatus(`技能「${name}」已保存`, 'var(--green)');
  } else {
    alert((r && r.error) || '保存失败');
  }
});
els.skillsEditContent.addEventListener('keydown', (e) => {
  // Ctrl+Enter / Cmd+Enter 快捷保存
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); els.skillsEditSave.click(); }
});

// =====================================================================
// 用户知识库(参考 Chaterm):导入运维文档,AI 对话时检索相关片段参考
// =====================================================================
async function refreshKbList() {
  let res;
  try { res = await window.api.kbList(); } catch { res = null; }
  const box = els.kbList;
  box.textContent = '';
  if (!res || !res.ok) { box.appendChild(mkEmpty('加载失败')); return; }
  const docs = res.docs || [];
  if (!docs.length) {
    box.appendChild(mkEmpty('还没有文档。点「＋ 导入」加入运维手册,AI 对话时会参考。'));
    return;
  }
  for (const d of docs) {
    const item = document.createElement('div');
    item.className = 'skill-item';
    const info = document.createElement('div');
    info.className = 'skill-item-info';
    const nameEl = document.createElement('div');
    nameEl.className = 'skill-item-name';
    nameEl.textContent = d.name;
    const descEl = document.createElement('div');
    descEl.className = 'skill-item-desc';
    descEl.textContent = `${formatSize(d.size)} · ${new Date(d.mtimeMs).toLocaleString()}`;
    info.append(nameEl, descEl);
    const actions = document.createElement('div');
    actions.className = 'skill-item-actions';
    const delBtn = document.createElement('button');
    delBtn.className = 'btn-mini danger';
    delBtn.textContent = '🗑';
    delBtn.title = '从知识库删除该文档';
    delBtn.addEventListener('click', async () => {
      if (!confirm(`从知识库删除「${d.name}」?`)) return;
      const r = await window.api.kbRemove(d.name);
      if (r && r.ok) { refreshKbList(); setStatus(`已删除文档 ${d.name}`, 'var(--green)'); }
      else alert((r && r.error) || '删除失败');
    });
    actions.appendChild(delBtn);
    item.append(info, actions);
    box.appendChild(item);
  }
}

// 搜索预览(防抖 300ms):输入即检索,展示命中片段
let kbSearchTimer = null;
function onKbSearchInput() {
  clearTimeout(kbSearchTimer);
  kbSearchTimer = setTimeout(async () => {
    const q = els.kbSearch.value.trim();
    const box = els.kbResults;
    if (!q) { box.textContent = ''; return; }
    let results = [];
    try {
      const r = await window.api.kbSearch(q, 5);
      if (r && r.ok) results = r.results || [];
    } catch { /* ignore */ }
    if (!results.length) { box.textContent = '无匹配文档'; return; }
    box.textContent = '';
    for (const h of results) {
      const row = document.createElement('div');
      row.className = 'kb-hit';
      const name = document.createElement('div');
      name.className = 'kb-hit-name';
      name.textContent = `📄 ${h.name} (相关度 ${h.score})`;
      const snip = document.createElement('div');
      snip.className = 'kb-hit-snippet';
      snip.textContent = h.snippet || '(无片段)';
      row.append(name, snip);
      box.appendChild(row);
    }
  }, 300);
}

els.kbImport.addEventListener('click', async () => {
  const r = await window.api.kbPickImport();
  if (r && r.canceled) return;
  if (r && r.ok) { refreshKbList(); setStatus(`已导入文档: ${r.doc.name}`, 'var(--green)'); }
  else alert((r && r.error) || '导入失败');
});
els.kbOpenFolder.addEventListener('click', () => window.api.kbOpenFolder());
els.kbSearch.addEventListener('input', onKbSearchInput);
// AI 对话是否检索知识库(设置持久化,aiSend 时随请求带上)
els.kbAiToggle.addEventListener('change', () => {
  state.settings.kbEnabled = els.kbAiToggle.checked;
  saveSettings();
});
function syncKbToggle() {
  els.kbAiToggle.checked = state.settings.kbEnabled !== false;
}
// 工具栏「SFTP」= 用本机 WinSCP 打开当前会话(唯一入口)
els.btnSftpToggle.addEventListener('click', () => openSftpEntry());
// 启动时探测一次本机有没有装 WinSCP(决定所有入口显不显示)
detectWinScp();
// 启动时探测一次 H3C 客户端(决定非 SSH 资产双击是"交给客户端打开"还是"查看说明")
detectH3cClient();
// 批量执行面板
els.btnBatch.addEventListener('click', toggleBatchPanel);
els.batchPanelClose.addEventListener('click', () => { els.batchPanel.classList.add('hidden'); syncPanelButtons(); refitAll(); });
els.batchRun.addEventListener('click', runBatchExec);
els.batchPanelClear.addEventListener('click', () => { els.batchResults.innerHTML = ''; });
els.batchCmd.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && isEnterSubmit(e)) { e.preventDefault(); runBatchExec(); }
});
// 快速命令
els.btnQuick.addEventListener('click', openQuickModal);
els.quickClose.addEventListener('click', closeQuickModal);
els.quickAddBtn.addEventListener('click', addQuickCommand);
els.quickCancelBtn.addEventListener('click', cancelEditQuick);
els.quickName.addEventListener('keydown', (e) => { if (isEnterSubmit(e)) { e.preventDefault(); addQuickCommand(); } });
els.quickCommand.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && isEnterSubmit(e)) { e.preventDefault(); addQuickCommand(); }
});
// SSH 隧道
els.btnTunnel.addEventListener('click', openTunnelModal);
els.tunnelClose.addEventListener('click', () => els.tunnelModal.classList.add('hidden'));
els.tunnelNew.addEventListener('click', toggleTunnelForm);
els.tunnelFormCancel.addEventListener('click', () => els.tunnelForm.classList.add('hidden'));
els.tunnelType.addEventListener('change', updateTunnelTypeFields);
els.tunnelCreate.addEventListener('click', createTunnel);
// 搜索输入防抖:停顿 80ms 才重渲染列表,避免每敲一个字母就全量重建(性能优化)
let sessionSearchTimer = null;
els.inputSessionSearch.addEventListener('input', () => {
  state.activeGroupId = null; // 搜索时全选回到"按搜索结果",清掉分组选中
  clearTimeout(sessionSearchTimer);
  sessionSearchTimer = setTimeout(() => renderSessionList(els.inputSessionSearch.value), 80);
});
els.btnSelectAllFiltered.addEventListener('click', toggleSelectAllFiltered);
// 搜索范围:下拉选择 全部/主机/堡垒机(只显示对应顶级分组)
els.scopeSelect.addEventListener('change', () => { state.searchScope = els.scopeSelect.value || 'all'; renderSessionList(els.inputSessionSearch.value); });
// 点会话列表"空白处"(容器本身,不是分组头/会话行)→ 取消分组选中,之后全选=所有分组的主机
els.sessionTree.addEventListener('click', (e) => {
  if (e.target === els.sessionTree && state.activeGroupId != null) {
    state.activeGroupId = null;
    renderSessionList(els.inputSessionSearch.value);
  }
});
// 密码/私钥口令 显示/隐藏切换(点眼睛按钮)
function togglePwdEye(inputId, btnId) {
  const inp = document.getElementById(inputId);
  const btn = document.getElementById(btnId);
  if (inp.type === 'password') { inp.type = 'text'; btn.textContent = '🙈'; btn.title = '隐藏'; }
  else { inp.type = 'password'; btn.textContent = '👁'; btn.title = '显示'; }
}
els.fAccountAdd.addEventListener('click', () => addAccountRow(true));
els.fPasswordToggle.addEventListener('click', () => togglePwdEye('f-password', 'f-password-toggle'));
els.fPassphraseToggle.addEventListener('click', () => togglePwdEye('f-passphrase', 'f-passphrase-toggle'));
els.fJumpPasswordToggle.addEventListener('click', () => togglePwdEye('f-jump-password', 'f-jump-password-toggle'));
els.fSuPasswordToggle.addEventListener('click', () => togglePwdEye('f-su-password', 'f-su-password-toggle'));
// 弹窗回车即保存
for (const f of [els.fName, els.fHost, els.fPassword]) {
  f.addEventListener('keydown', (e) => { if (isEnterSubmit(e)) saveSession(); });
}

// =====================================================================
// 主进程事件:终端数据 / 连接状态
// =====================================================================
// ---- OS 系统识别(参考 Netcatty):连接成功后探测,结果给 AI 助手用 ----
async function detectOsForTab(t) {
  // 堡垒机会话(H3C accessclient / JMS 经 KoKo 网关)跳过 OS 探测:
  // 探测会另开一条 SSH 连接到网关 —— 批量连接 N 台 = 2N 条连接,成倍增加堡垒机负载;
  // 且 H3C 用一次性 OTP 探测必然失败(OTP 已被主连接用掉)、JMS 经 KoKo 探测意义不大。
  // t.os 仅作记录、无任何功能依赖(标签/编码/SFTP 都不用),跳过无损。
  if (t.session && (t.session.bastionKey || t.session.jmsKey || /^(jms|bastion)-/.test(t.session.id || ''))) return;
  const res = await window.api.detectOs({
    host: t.session.host,
    port: t.session.port || 22,
    username: t.session.username,
    password: t.session.password,
    jump: t.session.jump && t.session.jump.host ? t.session.jump : null, // 经跳板才能连内网主机
    // 一次性探测沿用主连接的指纹校验设置:主连接 verify=false 时这里不能再弹「首次连接」原生框
    // (后台探测弹框会阻塞主进程,终端/心跳/DevTools 一起冻住,现场表现为"连接卡死")。
    verifyHostKey: state.settings.verifyHostKey !== false,
    autoTrustHostKey: state.settings.autoTrustHostKey === true,
  });
  if (!res || !res.ok) return;
  // 只把系统类型记在标签对象里(给 AI 助手用),不再往标签上画徽标
  t.os = res.name;
}

// 主进程日志 → 调试面板(MAIN/MAIN·错误 前缀;主进程启动、SSH 连接、异常等)
window.api.onMainLog((level, msg) => dlog(level === 'error' ? 'MAIN·错误' : 'MAIN', msg));

// 主机指纹:用户在信任框选「信任并记住所有主机」→ 打开设置里的 autoTrustHostKey 并落盘
window.api.onTrustAll(() => {
  state.settings.autoTrustHostKey = true;
  saveSettings();
  try { els.setAutoTrust.checked = true; } catch { /* ignore */ }
  setStatus('已开启「自动信任新主机指纹」:之后连新主机不再弹「信任并连接」', 'var(--accent)');
});
// 指纹写不进数据目录(目录只读/被清理)→ 明确告知,否则只表现为“每次连接都弹信任框”
window.api.onTrustPersistFail((id, where) => {
  setStatus(`${id || '主机'} 的指纹没能保存到 ${where || '数据目录'} → 下次连接仍会询问(检查目录是否可写)`, 'var(--red)');
});

// ---- 字符集自动探测:连接后发 OSC-0(标题)探针取服务器 $LANG,自动切编码 ----
// 只在会话是默认 utf8(用户没手动指定编码)时探测;SSH 会话才探(Telnet 网络设备多无 $LANG)。
// 探针输出经 OSC 标题携带,终端里不可见,回显只有一行 printf 命令(探测完成后清掉)。
// 掩码释放 + 清屏重印干净提示符:探针完成 / 非探针会话延时兜底共用。
function finishInitClean(t) {
  if (!t || !t.term || t.term.isDisposed) return;
  t.initBuf = '';
  t.initMask = false;
  try { t.term.write('\x1b[2J\x1b[H'); } catch { /* ignore */ }
  // 取干净提示符前**先清行**(Ctrl+U):连接后 ~1.5s 内用户可能已敲了半条命令,它正留在远端行里,
  // 直接发回车会把它提前执行(实测踩到)。Ctrl+U 是 bash/zsh readline 的清行键;
  // 这段只对 SSH 会话跑(initMask 仅 ssh 置位),telnet 不受影响。
  if (t.inputBuf) { t.inputBuf = ''; hideCmdComplete(t); } // 本地镜像同步清空,与远端行保持一致
  window.api.sshWrite(t.sessionId, '\x15\r');
}
function startEncodingProbe(t) {
  if (!t || !t.session || t.encProbe) return;
  if ((t.session.protocol || 'ssh') === 'telnet') return;
  if (t.session.encoding && t.session.encoding !== 'utf8') return; // 用户手动指定了编码,尊重
  t.encProbe = { buf: '', done: false };
  // 探针期间屏蔽输出显示:服务器 banner/MOTD/探针回显先不画,探针完成后清屏重印干净提示符,
  // 否则连接后 banner 闪一下才被清掉。缓冲的数据在探针完成后丢弃(banner 不需要保留)。
  t.initMask = true;
  t.initBuf = '';
  window.api.sshWrite(t.sessionId, `printf ']0;POLARISENC:%s' "\${LC_ALL:-\$LANG}"\r`);
  // 3s 兜底:探针没回音就放弃(服务器无 printf/shell 异常),释放掩码把缓冲的 banner 显示出来,不丢信息
  setTimeout(() => {
    if (t.encProbe && !t.encProbe.done) {
      t.encProbe.done = true;
      t.encProbe = null;
      if (t.initMask) {
        t.initMask = false;
        const buf = t.initBuf || '';
        t.initBuf = '';
        setTimeout(() => { try { if (t.term && !t.term.isDisposed) t.term.write(buf); } catch { /* ignore */ } }, 0);
      }
    }
  }, 3000);
}

// 服务器 locale(LANG/LC_ALL)→ 会话编码
function langToEncoding(lang) {
  const l = (lang || '').toLowerCase();
  if (!l) return 'utf8';
  if (l.includes('gb18030')) return 'gb18030';
  if (l.includes('gbk') || l.includes('gb2312') || l.includes('936')) return 'gbk';
  if (l.includes('big5') || l.includes('950')) return 'big5';
  if (l.includes('latin1') || l.includes('iso-8859-1')) return 'latin1';
  return 'utf8'; // utf8/C/POSIX/未知 → 默认 utf8(安全)
}

// ===== AUTO-PASSWORD-GUARD:BEGIN =====
// 「这个 Password: 该不该自动发密码」的纯判定逻辑。
// verify-autopw-guard.js 直接切这段做 eval 断言(改动时**必须保留 marker 与函数签名**)。
//
// 现场日志(2026-11-21)暴露的两个坑:
//  ① 服务器在**登录之后**再要密码(设备/网关二级认证、su、sudo…),AUTOFILL 一律把"会话登录密码"
//     发出去 —— 手打 `su - root` 时 root 的提示收到的是 manager 的密码,服务端只回
//     `su: Authentication failure`;同一台机一次会话里被连发 5 次(15:13:04~15:13:48),
//     每次都失败。RHEL/CentOS 上反复密码错会触发 pam_faillock 把账号锁 15 分钟(现场最怕这个)。
//  ② 失败后没有任何熔断:重连一次就再发一次,密码错 = 一直扣服务端失败次数。
//
// 约定:
//  - su 类提示(su / sudo su / /usr/bin/su)只认 su_password,绝不发登录密码;
//  - 单次连接内自动发送次数有上限(AUTO_PW_MAX_SENDS),超了停手并说明原因;
//  - 看到认证失败字样(authentication failure / sorry, try again …)累计两次即熔断本标签;
//  - su 密码被拒单独计数(su: Authentication failure):现场用户 30 秒内点了 6 次「切换 root」,
//    root 密码错就是 6 连发 —— 同样会触发 pam_faillock 把 root 锁掉。
const AUTO_PW_MAX_SENDS = 2; // 一次连接里最多自动发几次(1 次正常 + 1 次重试)
const AUTO_PW_MAX_FAILS = 2; // 本标签累计认证失败几次就彻底停手
const SU_MAX_FAILS = 2; // 某个用户的 su 密码被拒几次就不再自动发送(按用户计数;手动输入不受影响)
// `sudo su -`、`sudo -u root /bin/su -` 都算 su 语境(取 sudo 后最多 3 个词/选项作前缀);
// `sudo -i` / `sudo apt update` 不算 —— 那些提示要的是**当前用户的密码**(登录密码),不是 root 密码。
const SU_PROMPT_RE = /^\s*(?:sudo\s+(?:-\S+\s+|\S+\s+){0,3})?(?:\S*\/)?su(?:\s|$)/;
const AUTH_FAIL_RE = /(?:authentication failure|sorry, try again|incorrect password|permission denied|authentication token (?:manipulation|failure)|鉴定故障|认证失败|拒绝权限|密码不正确|密码错误)/i;
// su 自己的失败文案(shadow-utils / 中文 locale)。分得开才知道该扣哪个计数器:把 su 的失败算到登录密码头上,
// 会把本来正常的自动填充场景(设备/网关二次认证)一起熔断掉。
const SU_FAIL_RE = /(?:^|[\s>#\]\$])su:\s*(?:authentication failure|incorrect password|permission denied|鉴定故障|认证失败|拒绝权限|密码不正确|密码错误)/i;
function promptOwnerIsSu(cmd) {
  const s = String(cmd == null ? '' : cmd);
  if (!s) return false;
  return SU_PROMPT_RE.test(s);
}
// 终端输出尾部是不是「密码提示」。英文之外必须认中文 locale:
// 用户现场(Windows 版 + 中文 Linux 目标机)su - root 输出的是「密码：」(不是 Password:),
// 旧正则只认 [Pp]assword/[Pp]asswd → 已保存 root 密码永远不自动发送,5s 后 SUAUTO 解除抑制,
// 用户只能手动往终端粘贴密码(也不会触发「确认后自动保存」),表现为 root 密码"还是没保存"。
function isPasswordPromptTail(text) {
  const s = String(text == null ? '' : text);
  // 英文: Password: / Passwd: / Passphrase: / Password for user:
  if (/(?:^|[^\w])(?:[Pp]assword|[Pp]asswd|[Pp]assphrase)\s*(?:for\s+\S+)?\s*[:：]\s*$/.test(s)) return true;
  // 中文/sudo 本地化提示:「密码：」「口令：」「[sudo] manager 的密码：」「请输入密码:」
  if (/(?:密码|口令)\s*[:：]\s*$/.test(s)) return true;
  return false;
}
function authFailedText(text) {
  return AUTH_FAIL_RE.test(String(text == null ? '' : text));
}
function authFailScope(text) {
  const s = String(text == null ? '' : text);
  if (!authFailedText(s)) return 'none';
  return SU_FAIL_RE.test(s) ? 'su' : 'other';
}
function autoFillVerdict(st) {
  const s = st || {};
  const max = Number.isFinite(s.maxSends) ? s.maxSends : AUTO_PW_MAX_SENDS;
  if (s.blocked) return { send: false, reason: 'blocked' };
  if ((s.sends || 0) >= max) return { send: false, reason: 'capped' };
  if (promptOwnerIsSu(s.lastCmd)) return { send: false, reason: 'su' };
  return { send: true, reason: 'ok' };
}
// root 密码该不该自动发(菜单「切换 root」与手打 su 共用):被拒到阈值就停手,只允许手动输入
function suAutoVerdict(st) {
  const s = st || {};
  if (s.blocked) return { send: false, reason: 'blocked' };
  if ((s.fails || 0) >= SU_MAX_FAILS) return { send: false, reason: 'blocked' };
  return { send: true, reason: 'ok' };
}
// 跳过自动填充时给用户一句人话(不同原因说法不同,别让用户以为又是个哑 bug)
function autoFillSkipHint(reason) {
  if (reason === 'su') return '这是 su 的 Password: 提示,要的是目标账号的密码(不会自动发送当前登录密码);命令面板「切换账号/root」可一键切换';
  if (reason === 'blocked') return '密码刚被服务端拒绝,已停止自动填充(避免反复失败把账号锁掉);确认密码后请手动输入';
  if (reason === 'capped') return `自动填充已发 ${AUTO_PW_MAX_SENDS} 次仍失败 → 已停止,请确认会话密码后手输`;
  return '';
}
// su 密码被拒后的说明(按用户熔断)
function suSkipHint(reason) {
  if (reason === 'blocked') return 'su 密码连续被拒 → 已停止自动发送(防止账号被 pam_faillock 锁);请手动输入正确密码';
  return '';
}
// ===== AUTO-PASSWORD-GUARD:END =====

window.api.onSshData((sessionId, data) => {
  const t = state.tabs.get(sessionId);
  if (!t) return;
  // 每块原始字节只包装一次 Uint8Array(避免 encProbeDec/autoPwDec/decoder 重复分配)
  const rawBytes = (typeof data === 'string') ? null : new Uint8Array(data);
  // ---- 字符集自动探测:扫探针 OSC,拿到 locale 后切编码并清掉回显的探测命令 ----
  if (t.encProbe && !t.encProbe.done) {
    try {
      if (!t.encProbeDec) t.encProbeDec = new TextDecoder();
      const piece = rawBytes === null ? data : t.encProbeDec.decode(rawBytes, { stream: true });
      t.encProbe.buf = (t.encProbe.buf + piece).slice(-200);
      // 回显里是 POLARISENC:%s(以 % 开头,不匹配),探针输出才是真实 locale
      const m = t.encProbe.buf.match(/POLARISENC:([a-zA-Z_][a-zA-Z0-9_@.\-]*)/);
      if (m) {
        t.encProbe.done = true;
        const enc = langToEncoding(m[1]);
        t.encProbe = null;
        if (enc !== 'utf8') window.api.sshSetEncoding(t.sessionId, enc);
        // 探针 OSC 已拿到 → 但服务器 banner/MOTD 可能还在经网关/PTY 慢速传输(实测滞后 ~500ms,
        // 过早释放掩码会让尾随的 banner 段落漏到终端)。再等 300ms 把尾随输出吸收进缓冲,
        // 然后统一丢弃 + 清屏重印干净提示符。(300ms 足够:探针完成时 banner 已基本到齐)
        t.encSettleTimer = setTimeout(() => finishInitClean(t), 300);
      }
    } catch { /* ignore */ }
  }
  // 接收数据只在面板打开时记(否则滚屏日志会瞬间刷爆环形缓冲,挤掉按键/焦点这些关键记录)
  if (els.debugPanel && !els.debugPanel.classList.contains('hidden')) {
    if (typeof data === 'string') dlog('RECV', `${sessionId} +${data.length}B ${JSON.stringify(data.slice(0, 60))}${data.length > 60 ? '…' : ''}`);
    else dlog('RECV', `${sessionId} +${data.length}B [${Array.from(data.slice(0, 12)).map((b) => b.toString(16).padStart(2, '0')).join(' ')}${data.length > 12 ? ' …' : ''}]`);
  }
  // ---- 密码提示检测:自动填充 / su 自动填充共用**同一份**解码与剥 ANSI 结果 ----
  // 两个分支以前各自用 t.autoPwDec 做 stream 解码:先解码的消费掉流状态,后解码的拿到空串,
  // 症状是"SUAUTO 明明该发却不发"(实测日志里 su 密码有时发不出去)。现在只解码/剥离一次。
  let promptChunk = null;
  let promptPlain = null;
  const decodePromptChunk = () => {
    if (promptChunk !== null) return promptChunk;
    promptChunk = '';
    if (rawBytes === null) { promptChunk = data; return promptChunk; }
    try {
      if (!t.autoPwDec) t.autoPwDec = new TextDecoder();
      promptChunk = t.autoPwDec.decode(rawBytes, { stream: true });
    } catch { promptChunk = ''; }
    return promptChunk;
  };
  const getPromptPlain = (raw) => {
    if (promptPlain !== null) return promptPlain;
    promptPlain = raw ? raw.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').replace(/\r/g, '') : '';
    return promptPlain;
  };
  // ---- 自动填充密码:终端出现 Password:/password: 提示时,发送该会话保存的密码 ----
  // 只对 SSH 会话启用(Telnet 的 login:/password: 自动登录已在主进程处理,避免重复发密码);
  // 密码只发送、绝不写入调试日志/命令记录。
  // 发之前先过 AUTO-PASSWORD-GUARD:su 的提示、失败过的连接、发够次数的一律不发(见上方纯函数)。
  // 生产会话硬约束:禁止自动填充登录密码(避免意外向生产机发送凭据,除非显式开启 prodAllowAutoFill)
  const prodBlockAutoFill = isSessionProd(t.session) && state.settings.prodAllowAutoFill !== true;
  if ((t.session.protocol || 'ssh') !== 'telnet' && t.session && t.session.password &&
      state.settings.autoFillPassword !== false && !t.suPending && !prodBlockAutoFill) {
    const stripped = getPromptPlain(decodePromptChunk());
    if (stripped) {
      // 剥 ANSI 转义(颜色/光标)+ 回车,避免打断"以 password: 结尾"的匹配
      t.autoPwBuf = ((t.autoPwBuf || '') + stripped).slice(-120);
      const promptEnd = isPasswordPromptTail(t.autoPwBuf);
      if (promptEnd && !t.autoPwSent) {
        t.autoPwSent = true; // 同一提示分块到达时只发一次
        const verdict = autoFillVerdict({ blocked: t.autoPwBlocked, sends: t.autoPwSends, lastCmd: t.lastCmd });
        if (verdict.send) {
          t.autoPwSends = (t.autoPwSends || 0) + 1;
          dlog('AUTOFILL', `${sessionId} 检测到密码提示,自动发送(本次连接第 ${t.autoPwSends}/${AUTO_PW_MAX_SENDS} 次,长度 ${t.session.password.length},不记明文)`);
          // noLog:自动填充的是密码 → 不进会话日志/录制(主进程还有"含密码即跳过"的兜底)
          window.api.sshWrite(sessionId, t.session.password + '\r', { noLog: true });
        } else {
          dlog('AUTOFILL', `${sessionId} 跳过自动填充(${verdict.reason}) lastCmd=${JSON.stringify(String(t.lastCmd || '').slice(0, 40))}`);
          const hint = autoFillSkipHint(verdict.reason);
          if (hint) setStatus(hint, 'var(--orange)');
        }
      } else if (!promptEnd) {
        t.autoPwSent = false; // 提示后收到其它输出(密码被接受/命令结果)→ 武装好等下一次提示
      }
    }
  }
  // ---- 切换 root(su):已保存 root 密码时,检测到 Password: 自动发送 root 密码 ----
  // 与上面 autoFillPassword 独立:savedPw 触发“不弹框”的自动切换,密码是 su_password(不是登录密码)。
  // 手打 `su - root`(没走右键菜单)也走这条路:会话里存了 su_password 就用它,绝不发登录密码。
  if (!t.suAutoPw && !t.suPending && !t.suAutoPassSent && t.session &&
      promptOwnerIsSu(t.lastCmd)) {
    // 手打 su:按目标用户名找“该用户的”密码(root → su_password/root 账号;其他账号 → 自己的 suPassword),
    // 找不到就只记目标用户、等用户自己输入,绝不回退到当前登录密码。
    const typedUser = parseSuTargetName(t.lastCmd) || 'root';
    const typedTarget = suTargetsForTab(t).find((a) => a.username === typedUser) || null;
    const typedPw = (typedTarget && suTargetPassword(typedTarget)) ||
      (t.suPwCache && t.suPwCache[typedUser]) || '';
    t.suLastUser = typedUser;
    t.suTarget = typedTarget;
    if (typedPw) {
      t.suAutoPw = typedPw;
      t.suAutoUser = typedUser;
      t.suAutoBuf = '';
    }
  }
  if (t.suAutoPw && !t.suAutoPassSent) {
    const stripped = getPromptPlain(decodePromptChunk());
    if (stripped) {
      t.suAutoBuf = ((t.suAutoBuf || '') + stripped).slice(-120);
      if (isPasswordPromptTail(t.suAutoBuf)) {
        // 先取快照再改状态:下面要知道"这次是被菜单置位的还是刚手敲 su"。
        const byMenu = !!t.suArmedByMenu;
        const suCtx = byMenu || promptOwnerIsSu(t.lastCmd);
        t.suAutoPassSent = true;
        t.suPending = false; // 密码已发送,解除抑制(恢复后续正常的 autoFillPassword)
        if (t.suPendingTimer) { clearTimeout(t.suPendingTimer); t.suPendingTimer = null; }
        const pw = t.suAutoPw;
        t.suAutoPw = null; // 本次已消费,避免重复发送
        t.suArmedByMenu = false;
        const suUser = t.suLastUser || t.suAutoUser || 'root';
        const fails = (t.suFailsByUser && t.suFailsByUser[suUser]) || (suUser === 'root' ? (t.suFails || 0) : 0);
        const blocked = !!((t.suAutoBlockedByUser && t.suAutoBlockedByUser[suUser]) || (suUser === 'root' && t.suAutoBlocked));
        const suVerdict = suAutoVerdict({ blocked, fails });
        // 只在确实是 su 语境(菜单点选 / 刚敲过 su)时发送 —
        // 否则 suAutoPw 会被后面一个 sudo/passwd 提示误用(把 su 密码发给别的程序更难排查)。
        if (pw && suCtx && suVerdict.send) {
          dlog('SUAUTO', `${sessionId} 检测到 su 的密码提示,自动发送 ${suUser} 已保存的 su 密码(长度 ${pw.length},不记明文)`);
          window.api.sshWrite(sessionId, pw + '\r', { noLog: true });
        } else if (pw && suCtx) {
          dlog('SUAUTO', `${sessionId} 跳过自动切换(${suVerdict.reason}):${suUser} 的 su 密码已被拒过`);
          const hint = suSkipHint(suVerdict.reason);
          if (hint) setStatus(hint, 'var(--red)');
        } else {
          dlog('SUAUTO', `${sessionId} 非 su 语境,丢弃已武装的 su 密码(防止误发给 sudo/passwd)`);
        }
      }
    }
  }
  let out = rawBytes === null ? data : t.decoder.decode(rawBytes, { stream: true });
  // ---- 密码提示检测(所有 SSH 会话,不依赖是否保存了密码)----
  // 在 password:/passphrase: 提示后用户键入的是密码,不是命令:此时必须停掉命令补全。
  // 否则密码前缀命中内置命令(如 "ro…"→rm/route)时弹候选,按 Tab 会被 applyCmdComplete
  // 当成"退格 + 补全"改写密码(或点候选改写),导致认证失败,排障时极难想到。
  try {
    // 复用本块已剥离 CSI+CR 的结果(如已算过),只需再剥 OSC;否则一次性剥完
    const plain = (promptPlain !== null && rawBytes === null)
      ? promptPlain.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
      : String(out)
          .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')   // OSC(含标题/超链接)
          .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')           // CSI(颜色/光标)
          .replace(/\r/g, '');
    t.outTail = ((t.outTail || '') + plain).slice(-200);
    t.atPasswordPrompt = isPasswordPromptTail(t.outTail);
    // 服务端明确拒绝过密码(authentication failure / sorry, try again …)→ 计数,到顶就熔断。
    // 现场日志里同一台机连发 5 次错密码,再刷下去就是 pam_faillock 锁号(锁 15 分钟,还得等)。
    // su 的失败按目标账号扣分(suFailsByUser;root 双写旧 suFails),不影响登录密码的自动填充。
    const failScope = authFailScope(plain);
    if (failScope === 'su') {
      const suUser = t.suLastUser || t.suAutoUser || 'root';
      t.suFailsByUser = t.suFailsByUser || {};
      // 兼容旧字段:root 的计数还可能在 t.suFails 里(老标签状态/旧断言),取两者较大值继续累加;
      // 非 root 只看自己的计数,绝不因为 root 被拒就把别人一起熔断。
      const prior = (t.suFailsByUser[suUser] || 0) || (suUser === 'root' ? (t.suFails || 0) : 0);
      const fails = prior + 1;
      t.suFailsByUser[suUser] = fails;
      if (suUser === 'root') t.suFails = fails; // root 双写旧字段,兼容旧口径
      dlog('SUAUTO', `${sessionId} ${suUser} 的 su 密码被拒(${fails}/${SU_MAX_FAILS})`);
      if (fails >= SU_MAX_FAILS || (suUser === 'root' && t.suFails >= SU_MAX_FAILS)) {
        t.suAutoBlockedByUser = t.suAutoBlockedByUser || {};
        t.suAutoBlockedByUser[suUser] = true;
        if (suUser === 'root') t.suAutoBlocked = true;
        t.suAutoPw = null;
        t.suPending = false;
        setStatus(`${suUser} 的 su 密码连续被拒 → 已停止自动切换(避免账号被锁);请手动输入正确密码`, 'var(--red)');
      }
    } else if (failScope === 'other' && !t.autoPwBlocked) {
      t.autoPwFails = (t.autoPwFails || 0) + 1;
      dlog('AUTOFILL', `${sessionId} 检测到认证失败(${t.autoPwFails}/${AUTO_PW_MAX_FAILS})`);
      if (t.autoPwFails >= AUTO_PW_MAX_FAILS) {
        t.autoPwBlocked = true;
        setStatus('密码连续被服务端拒绝 → 已停止自动填充(避免触发账号锁定);请确认密码后手动输入', 'var(--red)');
      }
    }
    // 远端账号 nologin:Linux 会回 "This account is currently not available." 并立刻关闭连接。
    // 认证本身成功 → 不是网络/堡垒机问题;标记后停止自动重连,给出可操作提示。
    if (!t.noLogin && /This account is currently not available|account is currently not available/i.test(t.outTail)) {
      t.noLogin = true;
      dlog('NOLOGIN', `${sessionId} 远端账号没有登录 shell (nologin)`);
      setStatus('远端账号没有登录 shell(nologin),请换有 shell 的账号', 'var(--red)');
    }
  } catch { /* ignore */ }
  // 高亮(关键词着色);主进程已把 GBK/GB2312 转成 UTF-8 字符串
  if (state.settings.highlight) out = highlightString(out);
  // 连接初始化阶段(编码探针未完成):不显示,把输出缓冲起来 —— 否则服务器 banner/MOTD 会闪一下
  // 探针完成后清屏重印干净提示符,缓冲的 banner 直接丢弃
  if (t.initMask) { t.initBuf = (t.initBuf || '') + out; return; }
  t.term.write(filterWrite(out));
});

// ---- 终端输出过滤(工具栏 🔍 框) ----
let outputFilterKw = ''; // 全局过滤关键词(空=不过滤)
// 支持多个预设条件:逗号/空格分隔,行包含其中任意一个即常亮。
// 用"变暗"而非"隐藏":隐藏会滤掉提示符/程序控制序列,交互式终端会错乱;变暗同样突出重点且不破坏终端。
function filterWrite(text) {
  if (!outputFilterKw) return text;
  const kws = outputFilterKw.split(/[,，\s]+/).map((s) => s.toLowerCase()).filter(Boolean);
  if (!kws.length) return text;
  const parts = String(text).split('\n');
  const last = parts.pop(); // 最后一段可能未完成(提示符/半行),原样通过,不延迟显示
  const filtered = parts.map((line) => {
    if (!line) return line;
    const plain = line.replace(/\x1b\[[0-9;]*m/g, '').toLowerCase(); // 去 ANSI 后判断
    return kws.some((k) => plain.includes(k)) ? line : '\x1b[2m' + line + '\x1b[0m';
  }).join('\n');
  return filtered + (filtered && last ? '\n' : '') + last;
}

window.api.onSshStatus((sessionId, status) => {
  const t = state.tabs.get(sessionId);
  if (!t) return;
  dlog('STATUS', `${sessionId} ${status.status}${status.error ? ' ' + status.error : ''}`);
  const dot = t.el.querySelector('.tab-status-dot');
  if (status.status === 'connected') {
    setTabStatus(sessionId, 'connected');
    t.manualDisconnect = false; // 已重新连接上,清掉手动断开标记
    // 连接成功 → 延迟 15s 清零重连计数:只有连接稳定才证明真的连上了。
    // 若"握手成功→立刻被服务端关闭"(瞬连瞬断),计数不归零 → MAX_RECONNECT 正常触发,
    // 否则每轮 connected 都清零,自动重连死循环(日志:每3秒连一次永不停)。
    clearTimeout(t.reconnectClearTimer);
    t.reconnectClearTimer = setTimeout(() => { t.reconnectAttempts = 0; }, 15000);
    t.autoPwBuf = ''; t.autoPwSent = false; // 重置自动填充密码状态,迎接新会话的提示
    t.suAutoPw = null; t.suAutoPassSent = false; t.suAutoBuf = ''; t.suPending = false; // 重置切换 root 的自动密码状态
    t.suLastUser = 'root'; t.suAutoUser = 'root'; // 重连后第一次 su 默认按 root 归属
    if (t.reconnectTimer) { clearTimeout(t.reconnectTimer); t.reconnectTimer = null; }
    if (dot) dot.title = '已连接';
    setStatus(`已连接: ${t.title}`, 'var(--green)');
    detectOsForTab(t); // 探测系统类型(结果给 AI 助手用,标签上不显示徽标)
    startEncodingProbe(t); // 自动探测服务器字符集(仅默认 utf8 的 SSH 会话)
    // 编码探针不运行(手动指定了编码,如 H3C 堡垒机 GBK 设备)→ 掩码没有探针完成这个释放触发点。
    // 等 1.5s 让 banner 传完,然后清屏重印干净提示符(与探针完成的处理一致,同样不闪)。
    if (!t.encProbe && t.initMask) {
      t.encSettleTimer = setTimeout(() => finishInitClean(t), 1500);
    }
    updateAiHostList(); // AI 主机选择器刷新
    // 登录宏:连接成功后逐条发送会话里配置的 on_connect 命令(每行一条)。
    // 宏是"自动执行",不能绕过生产保护:含危险命令且会话属生产分组 → 连接时先确认,拒绝则整段跳过。
    if (t.session && t.session.on_connect) {
      const cmds = t.session.on_connect.split('\n').map((l) => l.trim()).filter(Boolean);
      if (!confirmDangerousOnTabs([t], cmds.join('\n'), '登录宏(连接后自动发送)')) {
        setStatus('登录宏已跳过(生产环境危险命令未确认)', 'var(--orange)');
        return;
      }
      cmds.forEach((cmd, i) => {
        setTimeout(() => {
          const tt = state.tabs.get(sessionId);
          if (tt && tt.status === 'connected') window.api.sshWrite(sessionId, cmd + '\r');
        }, 400 + i * 600);
      });
    }
  } else if (status.status === 'closed') {
    setTabStatus(sessionId, 'closed');
    t.initMask = false; t.initBuf = ''; t.encProbe = null; // 断开 → 复位初始化掩码(重连会重新设置)
    if (t.encSettleTimer) { clearTimeout(t.encSettleTimer); t.encSettleTimer = null; }
    if (t.noLogin) {
      // 账号没有登录 shell:服务器发完 nologin 提示就关闭,重连多少次都一样。
      // 在终端里给出明确原因和处理方式,并停止自动重连(用户换账号后手动重连即可)。
      t.term.write('\r\n\x1b[33m[Polaris] 远端账号没有可用的登录 shell(nologin),连接已被服务器关闭。\r\n'
        + '请换有 shell 的账号(资产右键可切换账号),或让管理员执行 usermod -s /bin/bash <账号>。\x1b[0m\r\n');
      setStatus('账号没有登录 shell(nologin),已停止自动重连', 'var(--red)');
    } else {
      t.term.write('\r\n\x1b[31m[连接已断开]\x1b[0m\r\n');
      setStatus('连接已断开', 'var(--red)');
    }
    state.recording.delete(sessionId); // 断线 → 录制被主进程收尾,这里清本地标记
    updateRecordBtn();
    // 非用户主动关闭、非手动断开 → 自动重连(nologin 不重连:账号问题重试无意义)
    if (!t.userClosed && !t.manualDisconnect && t.session && !t.noLogin) scheduleReconnect(t);
  } else if (status.status === 'error') {
    setTabStatus(sessionId, 'closed');
    t.term.write(`\r\n\x1b[31m[连接错误] ${status.error}\x1b[0m\r\n`);
    setStatus('连接错误', 'var(--red)');
    // 堡垒机直连会话(H3C token 解析出的 SSH 代理)连接失败 → 记入诊断包,定位"无法连接"根因
    if (t.session && t.session.bastionKey) bastionLog({ ev: 'ssh-error', sessionId, bastionKey: t.session.bastionKey, host: t.session.host, port: t.session.port, account: t.session.username, error: status.error });
    state.recording.delete(sessionId);
    updateRecordBtn();
    if (!t.userClosed && !t.manualDisconnect && t.session) scheduleReconnect(t);
  }
});

// =====================================================================
// keyboard-interactive 认证弹窗(域认证 / 双密码 / OTP 挑战)
// =====================================================================
// keyboard-interactive 认证:多个会话可能同时发起挑战(如批量连接域认证主机)。
// 用 Map<sessionId, {id}> 排队,弹窗一次只处理队首;应答/关标签后自动切下一个。
// 旧版用单例 kbdWaiter:后到的挑战覆盖先到,先到连接永久挂起。
const kbdWaiters = new Map();
function kbdShowNext() {
  const w = kbdWaiters.values().next().value;
  if (!w) { els.kbdModal.classList.add('hidden'); return; }
  els.kbdDesc.textContent = w.desc;
  els.kbdFields.innerHTML = '';
  for (const p of w.prompts || []) {
    const wrap = document.createElement('label');
    wrap.className = 'field';
    const span = document.createElement('span');
    span.textContent = (p.prompt || '').trim() || `第 ${w.prompts.indexOf(p) + 1} 项验证信息`;
    const input = document.createElement('input');
    input.type = p.echo ? 'text' : 'password'; // echo=false → 密码框
    input.autocomplete = 'off';
    input.placeholder = p.echo ? '输入内容' : '输入密码';
    wrap.appendChild(span);
    wrap.appendChild(input);
    els.kbdFields.appendChild(wrap);
  }
  els.kbdModal.classList.remove('hidden');
  const first = els.kbdFields.querySelector('input');
  if (first) first.focus();
}
window.api.onSshKbd((sessionId, data) => {
  const t = state.tabs.get(sessionId);
  if (!t) { window.api.sshKbdRespond(data.id, [], true); return; } // 标签已关:直接取消挑战
  const desc = (data.instructions || '').trim() || (data.name || '服务器要求额外的验证信息');
  kbdWaiters.set(sessionId, { id: data.id, sessionId, desc, prompts: data.prompts || [] });
  if (els.kbdModal.classList.contains('hidden')) kbdShowNext(); // 弹窗空闲才显示;忙则排队
});
function kbdSubmit(cancelled) {
  const w = kbdWaiters.values().next().value;
  if (!w) return;
  kbdWaiters.delete(w.sessionId);
  const answers = cancelled ? [] : [...els.kbdFields.querySelectorAll('input')].map((i) => i.value);
  window.api.sshKbdRespond(w.id, answers, cancelled);
  kbdShowNext(); // 显示队列里下一个(没有则关弹窗)
}
// 关闭标签/断开时,取消该会话挂起的认证挑战(否则主进程侧一直等应答直到超时)
function kbdCancelSession(sessionId) {
  const w = kbdWaiters.get(sessionId);
  if (w) {
    kbdWaiters.delete(sessionId);
    window.api.sshKbdRespond(w.id, [], true);
  }
  if (kbdWaiters.size === 0) els.kbdModal.classList.add('hidden');
  else kbdShowNext();
}
els.kbdOk.addEventListener('click', () => kbdSubmit(false));
els.kbdCancel.addEventListener('click', () => kbdSubmit(true));
// 回车提交;取消时保持关闭(注意 isComposing:输入法选字回车不应提交)
els.kbdFields.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); kbdSubmit(false); }
});

// =====================================================================
// ⌘K 命令面板:输入即达(动作 / 会话),VS Code / Linear 风格
// =====================================================================
const COMMANDS = [
  { name: '关于 Polaris', hint: 'ℹ️', run: () => openAbout() },
  { name: '新建会话', hint: '⌘N', run: () => openSessionModal(null) },
  { name: '快捷连接', hint: '', run: () => toggleQuickConnect() },
  { name: '切换账号（su）…', hint: '👤', run: () => switchAccountViaSu(state.activeSessionId) },
  { name: '切换 root（su - root）', hint: '', run: () => switchToRoot(state.activeSessionId) },
  { name: '新建分组', hint: '', run: () => newGroup() },
  { name: '连接/断开选中会话', hint: '⌘Enter', run: () => toggleConnectDisconnect() },
  { name: '广播模式', hint: '', run: () => toggleBroadcast() },
  { name: '分屏-垂直', hint: '', run: () => splitActivePane('v') },
  { name: '分屏-横向', hint: '', run: () => splitActivePane('h') },
  { name: '用 WinSCP 打开 SFTP', hint: '⌘⇧S', run: () => openSftpEntry() },
  { name: 'SSH 隧道', hint: '⌘⇧T', run: () => openTunnelModal() },
  { name: '批量执行', hint: '⌘⇧B', run: () => toggleBatchPanel() },
  { name: '快速命令', hint: '', run: () => openQuickModal() },
  { name: '命令记录', hint: '⌘⇧M', run: () => toggleCmdPanel() },
  { name: '命令推荐', hint: '', run: () => toggleRecommendMenu() },
  { name: '录制/回放', hint: '', run: () => toggleRecMenu() },
  { name: '输出过滤', hint: '⌘⇧F', run: () => openFilterModal() },
  { name: '锁定', hint: '⌘L', run: () => requestLock() },
  { name: '设置', hint: '⌘,', run: () => openSettingsModal() },
  { name: '调试面板', hint: '⌘⇧D', run: () => toggleDebugPanel() },
  { name: 'AI 助手', hint: '⌘⇧A', run: () => toggleAiPanel() },
  { name: '端口探测', hint: '', run: () => openProbeModal() },
  { name: '导入主机(Excel)', hint: '.xlsx', run: () => openImportModal() },
  { name: '导入 SSH 配置', hint: '~/.ssh/config', run: () => importSshConfigSelected() },
  { name: '导出会话', hint: '导出密码加密', run: () => exportSessions() },
  { name: '堡垒机面板', hint: '', run: () => openBastionPanel() },
  { name: 'JumpServer 资产', hint: '', run: () => openJmsModal() },
  { name: '折叠会话列表', hint: '⌘⇧P', run: () => toggleSessionPanel() },
  { name: '视图-网格', hint: '', run: () => setSessionView('grid') },
  { name: '视图-列表', hint: '', run: () => setSessionView('list') },
  { name: '视图-树形', hint: '', run: () => setSessionView('tree') },
  { name: '清空命令记录', hint: '', run: () => clearCmdHistory() },
  { name: '打开会话日志目录', hint: '', run: () => window.api.logOpenDir() },
];
let paletteItems = []; // [{ el, run }]
function openPalette() {
  els.paletteInput.value = '';
  renderPalette('');
  els.palette.classList.remove('hidden');
  els.paletteInput.focus();
}
function closePalette() {
  els.palette.classList.add('hidden');
  // 焦点还给当前活跃终端
  const t = state.activeSessionId ? state.tabs.get(state.activeSessionId) : null;
  if (t && t.term) { try { t.term.focus(); } catch { /* ignore */ } }
}
function renderPalette(q) {
  const box = els.paletteResults;
  box.innerHTML = '';
  paletteItems = [];
  const text = (q || '').trim().toLowerCase();
  // 动作:名字/快捷键提示 子串匹配
  const cmds = COMMANDS.filter((c) => !text || c.name.toLowerCase().includes(text) || (c.hint || '').toLowerCase().includes(text));
  // 会话:空格分词,名字/主机/用户名/分组 全匹配(不耦合搜索框 scope)
  const words = text.split(/\s+/).filter(Boolean);
  const sessions = (state.sessions || []).filter((s) => {
    const hay = `${s.name || ''} ${s.host || ''} ${s.username || ''} ${s.group_name || ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  }).slice(0, 20);
  if (!cmds.length && !sessions.length) {
    box.innerHTML = '<div class="palette-empty">没有匹配的命令或会话</div>';
    return;
  }
  // 鼠标点击也必须先关面板:面板是 fixed inset:0 的遮罩(z-index 高于普通弹窗),
  // 不关的话接下来打开的弹窗被压在面板下面,看起来"点了没反应"。
  const add = (el, run) => { el.addEventListener('click', () => { closePalette(); run(); }); paletteItems.push({ el, run }); box.appendChild(el); };
  for (const c of cmds) {
    const el = document.createElement('div');
    el.className = 'palette-item';
    el.innerHTML = `<span class="pi-name">${escHtml(c.name)}</span>${c.hint ? `<span class="pi-hint">${c.hint}</span>` : ''}`;
    add(el, c.run);
  }
  for (const s of sessions) {
    const open = !!findTabBySessionId(s.id);
    const el = document.createElement('div');
    el.className = 'palette-item';
    el.innerHTML = `<span class="pi-name">${escHtml(s.name)} · ${escHtml(s.host)}${s.username ? ' · ' + escHtml(s.username) : ''}${s.group_name ? ' · ' + escHtml(s.group_name) : ''}</span>${open ? '<span class="pi-connected">已连接</span>' : ''}`;
    // activateTab 要的是运行期 sessionId(sess-N)字符串,不是 tab 对象(旧版传 tab:
    // state.activeSessionId 变成对象 → 标签不高亮、终端显示错误标签、SFTP/工具栏全部失联)
    add(el, () => {
      if (!open) { connectToServer(s); return; }
      const tb = findTabBySessionId(s.id);
      if (tb) activateTab(tb.sessionId);
    });
  }
  if (paletteItems.length) paletteItems[0].el.classList.add('selected');
}
function paletteMove(dir) {
  if (!paletteItems.length) return;
  const idx = paletteItems.findIndex((p) => p.el.classList.contains('selected'));
  const next = (idx + dir + paletteItems.length) % paletteItems.length;
  if (idx >= 0) paletteItems[idx].el.classList.remove('selected');
  paletteItems[next].el.classList.add('selected');
  paletteItems[next].el.scrollIntoView({ block: 'nearest' });
}
function paletteRun() {
  const sel = paletteItems.find((p) => p.el.classList.contains('selected'));
  if (sel) { closePalette(); sel.run(); }
}
els.paletteInput.addEventListener('input', () => renderPalette(els.paletteInput.value));
els.paletteInput.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'ArrowDown') { e.preventDefault(); paletteMove(1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); paletteMove(-1); }
  else if (e.key === 'Enter') { e.preventDefault(); paletteRun(); }
  else if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
});
els.palette.addEventListener('mousedown', (e) => { if (e.target === els.palette) closePalette(); });

// ---------- 关于弹窗(版本 + 简介 + 检查/下载更新) ----------
let __checkingUpdate = false;
let __updateInfo = null;
let __updateDownloaded = false;
function setAboutUpdateMsg(text, cls) {
  if (!els.aboutUpdateMsg) return;
  els.aboutUpdateMsg.textContent = text || '';
  els.aboutUpdateMsg.className = 'about-update-msg' + (cls ? ' ' + cls : '');
}
function setUpdateButtons(showDownload, showRelease) {
  if (els.aboutDownload) {
    els.aboutDownload.classList.toggle('hidden', !showDownload);
    els.aboutDownload.disabled = false;
    els.aboutDownload.textContent = '⬇ 下载更新';
  }
  if (els.aboutRelease) els.aboutRelease.classList.toggle('hidden', !showRelease);
}
async function checkUpdate() {
  if (__checkingUpdate) return;
  __checkingUpdate = true;
  setAboutUpdateMsg('正在检查更新…');
  setStatus('正在检查更新…', 'var(--accent)');
  try {
    const r = await window.api.checkUpdate();
    if (!r || !r.ok) {
      const msg = (r && r.error) || '网络不可用';
      setAboutUpdateMsg('检查失败: ' + msg, 'bad');
      setStatus('检查更新失败: ' + msg, 'var(--red)');
      setUpdateButtons(false, false);
      return;
    }
    if (!r.hasUpdate) {
      __updateInfo = null; __updateDownloaded = false;
      setAboutUpdateMsg(`已是最新版本 v${r.current}`, 'ok');
      setStatus(`已是最新版本 v${r.current}`, 'var(--green)');
      setUpdateButtons(false, false);
      return;
    }
    __updateInfo = r; __updateDownloaded = false;
    setAboutUpdateMsg(`发现新版本 v${r.latest}（当前 v${r.current}）`, 'ok');
    setStatus(`发现新版本 v${r.latest}（当前 v${r.current}）`, 'var(--green)');
    setUpdateButtons(true, true);
  } catch (e) {
    setAboutUpdateMsg('检查失败: ' + ((e && e.message) || e), 'bad');
    setUpdateButtons(false, false);
  } finally {
    __checkingUpdate = false;
  }
}
async function downloadOrInstallUpdate() {
  if (!__updateInfo) return;
  if (__updateDownloaded) {
    const r = await window.api.installUpdate();
    if (!r || !r.ok) setAboutUpdateMsg('重启安装失败: ' + ((r && r.error) || '未知错误'), 'bad');
    return;
  }
  els.aboutDownload.disabled = true;
  setAboutUpdateMsg('正在准备下载更新…', 'ok');
  const r = await window.api.downloadUpdate();
  if (!r || !r.ok) {
    els.aboutDownload.disabled = false;
    setAboutUpdateMsg('下载更新失败: ' + ((r && r.error) || '未知错误') + '（可点「打开下载页」手动下载）', 'bad');
    return;
  }
  // 正常情况下 update:status(downloaded) 会先到;这里兜底
  if (!__updateDownloaded) {
    __updateDownloaded = true;
    els.aboutDownload.disabled = false;
    els.aboutDownload.textContent = '⟳ 重启安装';
    setAboutUpdateMsg('更新已下载，点「重启安装」完成', 'ok');
  }
}
function openAbout() {
  els.aboutModal.classList.remove('hidden');
  closeSettingsModal(); // 从设置弹窗进来时,顺手关掉设置,避免叠弹窗
  // 版本号来自主进程 app.getVersion()(与安装包/package.json 一致)
  window.api.appAbout().then((r) => {
    if (r && r.version) els.aboutVersion.textContent = 'v' + r.version;
  }).catch(() => { /* 取不到就保留占位 */ });
}
function closeAbout() { els.aboutModal.classList.add('hidden'); }
els.btnAbout.addEventListener('click', openAbout);
els.aboutCheck.addEventListener('click', () => checkUpdate());
els.aboutDownload.addEventListener('click', downloadOrInstallUpdate);
els.aboutRelease.addEventListener('click', async () => {
  if (!__updateInfo || !__updateInfo.url) return;
  const r = await window.api.openRelease(__updateInfo.url);
  if (!r || !r.ok) setAboutUpdateMsg('打开下载页失败: ' + ((r && r.error) || '未知错误'), 'bad');
});
// 主进程下载进度/完成/错误 → 弹窗状态与按钮
window.api.onUpdateStatus((d) => {
  if (!d) return;
  if (d.state === 'downloading') {
    if (els.aboutDownload) { els.aboutDownload.classList.remove('hidden'); els.aboutDownload.disabled = true; }
    setAboutUpdateMsg(`正在下载更新 ${Math.max(0, Math.min(100, Number(d.percent) || 0))}%`, 'ok');
  } else if (d.state === 'downloaded') {
    __updateDownloaded = true;
    if (els.aboutDownload) { els.aboutDownload.classList.remove('hidden'); els.aboutDownload.disabled = false; els.aboutDownload.textContent = '⟳ 重启安装'; }
    setAboutUpdateMsg('更新已下载，点「重启安装」完成', 'ok');
    setStatus('更新已下载,重启后安装', 'var(--green)');
  } else if (d.state === 'error') {
    if (els.aboutDownload) els.aboutDownload.disabled = false;
    setAboutUpdateMsg('更新下载失败: ' + (d.error || '未知错误') + '（可点「打开下载页」手动下载）', 'bad');
  }
});
$('about-close-x').addEventListener('click', closeAbout);
$('about-close').addEventListener('click', closeAbout);
els.aboutModal.addEventListener('mousedown', (e) => { if (e.target === els.aboutModal) closeAbout(); });
els.aboutModal.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeAbout(); });

// =====================================================================
// 启动:加载设置 + 会话列表
// =====================================================================
// 全局错误兜底:xterm 内部偶发异步报错,不打断 UI(记录但不影响使用)
window.addEventListener('error', (e) => console.warn('[渲染层]', e.message));

loadSettings();
applyFontPresets(); // 字体下拉按当前平台填充(Windows 只留 Windows 自带字体,不摆 mac 字体)
applyUiFontPresets();
computeOutputFilter(); // 启动时按持久化的过滤条件恢复生效关键词
resetIdleLock(); // 启动即开始闲置自动锁定计时
jmsRestore(); // 启动恢复 JumpServer 登录(静默重登已登录过的服务器;localStorage 丢失时回退 jms-servers.json 文件备份)
bastionRestoreFromFile(); // 已保存堡垒机连接文件恢复(Windows localStorage 偶发丢失时兜底,文件优先)
// 恢复堡垒机 web 标签页:保存过 bastionUrl(说明上次用了 web 堡垒机)→ 自动打开面板并加载。
// 用 setTimeout 而非 jmsRestore().then,避免重登未完成/抛异常时恢复被跳过。
setTimeout(() => { try { if (state.settings.bastionUrl) restoreBastion(); } catch { /* ignore */ } }, 600);
updateConnectBtn(); // 初始化"连接/中断"二合一按钮状态
applyTheme();
// auto 主题:系统明暗切换时即时跟随(仅 auto 模式下重应用,其他主题不受影响)
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (state.settings.theme === 'auto') applyTheme();
});
applyPanelCollapsed();
syncViewButtons();
fillVendorSelect(); // 填充 AI 厂商下拉框(启动时刷一次)
fillAiConfig();     // 把当前厂商配置填进 ⚙ 面板
updateCmdRecordBtn(); // 命令记录开关按钮状态
updateRecordBtn();    // 会话录制按钮状态(初始=未录制)
syncPanelButtons();   // 面板开关按钮激活态
// ---- 解锁后科幻开机过场(仅正式版 ?boot=1 播放;点击/按键可跳过) ----
// 简洁版:只保留一个能量环边框(去掉了数字雨/扫描线/logo/状态行),~1s 后淡出揭开主界面
(function bootIntro() {
  if (new URLSearchParams(location.search).get('boot') !== '1') return;
  const ov = document.getElementById('boot-overlay');
  if (!ov) return;
  // 过场动画设置:'full'完整1.6s | 'short'缩短0.7s | 'skip'跳过(设置 → 外观 → 启动过场动画)
  const mode = state.settings.bootIntro || 'short';
  if (mode === 'skip') {
    ov.remove();
    dlog('BOOT', `过场动画:设置已跳过 +${Math.round(performance.now() - __bootT0)}ms`);
    return;
  }
  const IS_FULL = mode === 'full';
  const PAUSE = IS_FULL ? 1100 : 700;      // 边框展示时长
  const FALLBACK = IS_FULL ? 1600 : 900;   // 兜底总时长
  ov.classList.remove('hidden'); // 揭开过场(正式版;dev 测试不播,overlay 保持 hidden 不挡界面)

  let done = false;
  function skip() {
    if (done) return;
    done = true;
    ov.classList.add('boot-done');
    dlog('BOOT', `过场动画结束(点击/按键可跳过) +${Math.round(performance.now() - __bootT0)}ms`);
    setTimeout(() => ov.remove(), 500);
  }
  ov.addEventListener('click', skip);
  window.addEventListener('keydown', skip, { once: true });
  setTimeout(skip, PAUSE);
  setTimeout(skip, FALLBACK); // 兜底:到点必结束
})();
loadCmdHistory();   // 加载持久化的命令记录
loadRecent();       // 加载最近连接
dlog('BOOT', `脚本初始化完成(设置/最近/命令已加载) +${Math.round(performance.now() - __bootT0)}ms`);
// 终端字体(如 SF Mono)加载完后再重适配一次,避免字体未就绪时算错行高、终端只占一半
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { refitAll(); packToolbar(); dlog('BOOT', `字体就绪,终端重排完成 +${Math.round(performance.now() - __bootT0)}ms`); });
packToolbar(); // 初始按当前窗口宽度算好工具栏间距(字体就绪后再算一次)
loadSessions();
updateTerminalVisibility();
setStatus('就绪');
dlog('BOOT', `主界面就绪(会话列表渲染完成) +${Math.round(performance.now() - __bootT0)}ms`);
