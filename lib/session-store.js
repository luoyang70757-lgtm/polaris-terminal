'use strict';
/**
 * session-store.js — 用 SQLite 保存 SSH 会话配置(服务器列表)
 *
 * SQLite 是什么?
 *   - 一个"嵌入式数据库":数据存成单个文件,不需要单独安装数据库服务器
 *   - Node.js 22.5+ 内置了 node:sqlite 模块,所以本项目零额外依赖
 *
 * 会话 = 一条"服务器连接配置",存这些字段:
 *   name     给这台服务器起的名字(如 "我的网站服务器")
 *   host     IP 或域名
 *   port     SSH 端口(默认 22)
 *   username 登录用户名
 *   password 密码(教学先明文存;真实产品要用系统钥匙串加密,后面讲)
 *   group    分组(以后可以按组管理,现在先放默认分组)
 */

const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');
const os = require('os');

/**
 * 创建会话存储
 * @param {string} dbPath — .db 文件路径(不传就用 ~/.jms-terminal/sessions.db)
 * @returns 一组增删改查函数
 */
function createStore(initialBytes) {
  // 数据库改为全内存运行(配合 App 密码锁:启动时解密 data.bin → deserialize,
  // 每次变更 serialize() → 加密 → 落盘)。不再直接读写磁盘明文库。
  // 1. 打开内存库(不存在会自动创建空库)
  const db = new DatabaseSync(':memory:');
  if (initialBytes) {
    try { db.deserialize(initialBytes); } catch (err) {
      throw new Error('数据库解密/解析失败: ' + err.message);
    }
  }

  // 2. 建表(IF NOT EXISTS = 已存在则跳过,重复启动不报错)
  //    分组表:每个分组像一个文件夹;parent_id 预留以后支持"分组套分组"
  db.exec(`
    CREATE TABLE IF NOT EXISTS groups (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL,                       -- 同一父级下唯一(部分唯一索引保证;不同父级可同名)
      parent_id  INTEGER DEFAULT NULL,
      is_prod    INTEGER DEFAULT 0,                  -- 1=生产环境分组(红色高亮+危险命令确认)
      sort_order INTEGER DEFAULT 0,                   -- 同级手动排序(拖拽调序;间10留空隙,0=未排过→按名称)
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,  -- 自增主键
      name        TEXT NOT NULL,                      -- 会话名(必填)
      host        TEXT NOT NULL,                      -- 服务器地址(必填)
      port        INTEGER DEFAULT 22,                 -- SSH 端口
      username    TEXT NOT NULL,                      -- 登录用户(必填;telnet 时可空,自动登录用)
      password    TEXT DEFAULT '',                    -- 密码
      private_key TEXT DEFAULT '',                    -- 私钥文件路径(密钥认证用)
      passphrase  TEXT DEFAULT '',                    -- 私钥口令
      encoding    TEXT DEFAULT 'utf8',                -- 终端编码: utf8 / gbk / gb2312
      protocol    TEXT DEFAULT 'ssh',                 -- 连接协议: ssh / telnet
      accounts    TEXT DEFAULT '',                    -- 其他登录账号(加密 JSON;默认账号仍是 username/password)
      group_id    INTEGER DEFAULT NULL,               -- 所属分组(groups.id)
      created_at  TEXT DEFAULT (datetime('now')),     -- 创建时间(自动填)
      updated_at  TEXT DEFAULT (datetime('now'))      -- 更新时间(自动填)
    )
  `);

  // ---- 迁移:老库补新列(加列是幂等的,已存在就跳过)----
  const ensureCol = (table, col, sql) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!cols.some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${sql}`);
  };
  // 注意:SQLite 的 ALTER TABLE ADD COLUMN 只允许常量默认值,
  // 所以只补"真正新增"的列(created_at/updated_at 等老库一直有,不用补)。
  ensureCol('sessions', 'group_id', 'group_id INTEGER DEFAULT NULL');
  ensureCol('sessions', 'private_key', "private_key TEXT DEFAULT ''");
  ensureCol('sessions', 'passphrase', "passphrase TEXT DEFAULT ''");
  ensureCol('sessions', 'encoding', "encoding TEXT DEFAULT 'utf8'");
  ensureCol('sessions', 'tag_color', "tag_color TEXT DEFAULT ''"); // 标签颜色标记:'' 无 / red green yellow blue
  ensureCol('sessions', 'on_connect', "on_connect TEXT DEFAULT ''"); // 登录宏:连接后自动发送的命令
  ensureCol('sessions', 'jump', "jump TEXT DEFAULT ''"); // 跳板机(SSH 代理):JSON 字符串,见 main.js packJump
  ensureCol('sessions', 'protocol', "protocol TEXT DEFAULT 'ssh'"); // 连接协议: ssh / telnet
  ensureCol('sessions', 'su_password', "su_password TEXT DEFAULT ''"); // 切换 root 密码(加密存库,解密在 session-ipc)
  ensureCol('sessions', 'accounts', "accounts TEXT DEFAULT ''"); // 其他登录账号(加密 JSON 数组;默认账号仍是 username/password)
  ensureCol('groups', 'is_prod', 'is_prod INTEGER DEFAULT 0');

  // ---- 分组命名规则迁移:全局唯一 → 同一父级下唯一 ----
  // 旧库是 name TEXT NOT NULL UNIQUE,导致不同父级下也不能同名(例如两个父组下都有“生产”)。
  // SQLite 不能直接删除列上的 UNIQUE 约束 → 重建表(保留原 id,会话 group_id 不受影响)。
  // 唯一性改用两个部分唯一索引:
  //   ux_groups_root_name    : 根级分组(name 唯一)
  //   ux_groups_sibling_name : 同一 parent_id 下 name 唯一
  // 注意不能只写 UNIQUE(parent_id, name):SQLite 里 NULL 互不相等,多个根级同名会绕过约束。
  const groupsSqlRow = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='groups'").get();
  const legacyGlobalUnique = !!(groupsSqlRow && (/name\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i.test(groupsSqlRow.sql) || /UNIQUE\s*\(\s*name\s*\)/i.test(groupsSqlRow.sql)));
  if (legacyGlobalUnique) {
    db.exec('BEGIN');
    try {
      db.exec('DROP TABLE IF EXISTS groups_new');
      db.exec(`
        CREATE TABLE groups_new (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          name       TEXT NOT NULL,
          parent_id  INTEGER DEFAULT NULL,
          is_prod    INTEGER DEFAULT 0,
          created_at TEXT DEFAULT (datetime('now'))
        )
      `);
      db.exec(`INSERT INTO groups_new (id, name, parent_id, is_prod, created_at)
               SELECT id, name, parent_id, is_prod, created_at FROM groups`);
      db.exec('DROP TABLE groups');
      db.exec('ALTER TABLE groups_new RENAME TO groups');
      db.exec('COMMIT');
      console.log('[DB] 分组命名规则迁移完成:全局唯一 → 同一父级下唯一');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw new Error('分组表迁移失败: ' + err.message);
    }
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ux_groups_root_name ON groups(name) WHERE parent_id IS NULL');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ux_groups_sibling_name ON groups(parent_id, name) WHERE parent_id IS NOT NULL');

  // ---- 分组手动排序迁移 ----
  // 老库没有 sort_order 列 → 补列并全部置 0(0 表示“没排过”,排序时回退到按名称,
  // 保证升级后用户看到的顺序不变;用户拖拽过一次才会写入真实序号)。
  const groupCols = db.prepare('PRAGMA table_info(groups)').all();
  if (!groupCols.some((c) => c.name === 'sort_order')) {
    try { db.exec('ALTER TABLE groups ADD COLUMN sort_order INTEGER DEFAULT 0'); } catch { /* 已存在则忽略 */ }
  }

  // 老库的 sessions 用 group_name 文本列,转成 groups 表 + group_id
  const sessionCols = db.prepare('PRAGMA table_info(sessions)').all();
  // 只查根级同名分组:导入/迁移只给分组名、没有父级上下文,统一落到根级。
  const stmtGroupByName = db.prepare('SELECT id FROM groups WHERE name = ? AND parent_id IS NULL');
  if (!stmtGroupByName.get('默认分组')) {
    db.prepare('INSERT INTO groups (name) VALUES (?)').run('默认分组');
  }
  // 归一化:把"没有分组(group_id 为空)或分组已删除(孤儿)"的会话一律归到"默认分组"。
  // 这样不再存在"未分组"状态,所有连接都挂在某个真实分组下。
  {
    let def = stmtGroupByName.get('默认分组');
    if (!def) {
      db.prepare('INSERT INTO groups (name, parent_id) VALUES (?, ?)').run('默认分组', null);
      def = stmtGroupByName.get('默认分组');
    }
    db.prepare('UPDATE sessions SET group_id = ? WHERE group_id IS NULL OR group_id NOT IN (SELECT id FROM groups)').run(def.id);
  }
  // 老数据:把 group_name 文本转成对应的 group_id
  // 注意:只处理"还没分组"(group_id IS NULL)的会话 —— 否则每次启动都会用
  // 过期的 group_name 覆盖用户手动设好的分组,把主机全挪回"默认分组"。
  if (sessionCols.some((c) => c.name === 'group_name')) {
    const stmtInsertGroup = db.prepare('INSERT INTO groups (name) VALUES (?)');
    const stmtSetGroup = db.prepare('UPDATE sessions SET group_id = ? WHERE id = ?');
    for (const r of db.prepare('SELECT id, group_name FROM sessions WHERE group_id IS NULL').all()) {
      const gname = r.group_name || '默认分组';
      let g = stmtGroupByName.get(gname);
      if (!g) { stmtInsertGroup.run(gname); g = stmtGroupByName.get(gname); }
      stmtSetGroup.run(g.id, r.id);
    }
  }
  // 迁移完就把过时的 group_name 列删掉,以后彻底不再走这条迁移(防止再覆盖分组)
  if (sessionCols.some((c) => c.name === 'group_name')) {
    try { db.exec('ALTER TABLE sessions DROP COLUMN group_name'); } catch { /* 不支持则忽略,有 IS NULL 守卫兜底 */ }
  }

  // ---- 4. 准备 SQL 语句(预编译,比直接拼字符串安全,防注入) ----
  const stmtList = db.prepare(`
    SELECT s.*, g.name AS group_name
    FROM sessions s LEFT JOIN groups g ON s.group_id = g.id
    ORDER BY g.name, s.name
  `);
  const stmtGet = db.prepare('SELECT * FROM sessions WHERE id = ?');
  const stmtInsert = db.prepare(`
    INSERT INTO sessions (name, host, port, username, password, private_key, passphrase, encoding, protocol, accounts, group_id, tag_color, on_connect, jump, su_password)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const stmtUpdate = db.prepare(`
    UPDATE sessions
    SET name = ?, host = ?, port = ?, username = ?, password = ?,
        private_key = ?, passphrase = ?, encoding = ?, protocol = ?, accounts = ?, group_id = ?, tag_color = ?,
        on_connect = ?, jump = ?, su_password = ?, updated_at = datetime('now')
    WHERE id = ?
  `);
  const stmtDelete = db.prepare('DELETE FROM sessions WHERE id = ?');
  const stmtSearch = db.prepare(`
    SELECT s.*, g.name AS group_name
    FROM sessions s LEFT JOIN groups g ON s.group_id = g.id
    WHERE s.name LIKE ? OR s.host LIKE ?
    ORDER BY g.name, s.name
  `);

  // ---- 命令历史表(持久保存每台主机执行过的命令,重启不丢) ----
  db.exec(`
    CREATE TABLE IF NOT EXISTS cmd_history (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      host       TEXT NOT NULL,
      command    TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_cmd_host ON cmd_history(host)');

  // 归档记录表:每次归档把 cmd_history 搬过来,按批次(archive_id)保存
  db.exec(`
    CREATE TABLE IF NOT EXISTS cmd_archive (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      archive_id TEXT NOT NULL,
      host       TEXT NOT NULL,
      command    TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_arch ON cmd_archive(archive_id)');

  // 归档批次表:每次归档一条记录,标明归属主机和对应文件(按主机查看归档)
  db.exec(`
    CREATE TABLE IF NOT EXISTS cmd_archives (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      archive_id TEXT NOT NULL UNIQUE,
      host       TEXT NOT NULL,
      file       TEXT DEFAULT '',
      count      INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    )
  `);

  // ---- 会话录制表:每条录制的元数据(大体积的输出字节存在磁盘 JSONL 文件里)----
  // 注意:这里只存"元数据",不存输出内容。输出文件放 ~/.jms-terminal/recordings/,
  // 与 archives/ 目录同模式。这样 data.bin 加密库不会因为录制内容变大而膨胀。
  db.exec(`
    CREATE TABLE IF NOT EXISTS recordings (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      session_name TEXT NOT NULL,                 -- 会话名(连接时的名称)
      host         TEXT NOT NULL,                 -- 服务器地址
      port         INTEGER DEFAULT 22,
      username     TEXT DEFAULT '',
      encoding     TEXT DEFAULT 'utf8',           -- 输出编码(回放时按它解码)
      cols         INTEGER DEFAULT 120,           -- 终端列数(回放窗口用)
      rows         INTEGER DEFAULT 32,            -- 终端行数
      file         TEXT NOT NULL,                 -- JSONL 录制文件绝对路径
      started_at   TEXT,                          -- 录制开始时间
      duration_ms  INTEGER DEFAULT 0,             -- 录制时长(毫秒)
      size         INTEGER DEFAULT 0,             -- 文件大小(字节)
      created_at   TEXT DEFAULT (datetime('now', 'localtime'))
    )
  `);

  const stmtRecInsert = db.prepare(`
    INSERT INTO recordings
      (session_name, host, port, username, encoding, cols, rows, file, started_at, duration_ms, size)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const stmtRecList = db.prepare('SELECT * FROM recordings ORDER BY id DESC');
  const stmtRecGet = db.prepare('SELECT * FROM recordings WHERE id = ?');
  const stmtRecDelete = db.prepare('DELETE FROM recordings WHERE id = ?');

  // ---- 堡垒机资产缓存表(2026-08-14 新增)----
  // 捕获到的 H3C/JumpServer 资产列表持久化到这里(随整库 AES 加密落盘),重启不丢。
  // 资产不含密码(连接走堡垒机一次性凭证),所以可以直接明文入库;按堡垒机地址区分多台堡垒机。
  // 目录请求是渐进式补齐的,dir 字段可能为空(未分组),favorite 标记收藏。
  db.exec(`
    CREATE TABLE IF NOT EXISTS bastion_assets (
      bastion_url    TEXT NOT NULL,             -- 堡垒机 Web 地址(如 https://h3c-bastion.example)
      dev_id         TEXT NOT NULL,             -- 设备 ID(堡垒机侧唯一)
      name           TEXT NOT NULL,             -- 设备名
      ip             TEXT DEFAULT '',           -- IP
      port           INTEGER DEFAULT 22,        -- SSH 端口
      proto          TEXT DEFAULT 'ssh',        -- 协议
      accounts       TEXT DEFAULT '[]',         -- 可登录账号 JSON 数组
      recent_account TEXT DEFAULT '',           -- 最近使用的账号
      dir            TEXT DEFAULT '',           -- 主业务目录名(最后一个匹配的目录)
      dirs           TEXT DEFAULT '[]',         -- 所属全部业务目录名 JSON 数组(设备可属多个目录,网页每个都显示)
      dir_path       TEXT DEFAULT '',           -- 主目录 path JSON 数组
      favorite       INTEGER DEFAULT 0,         -- 1=收藏设备
      source         TEXT DEFAULT 'h3c',        -- 来源: h3c(webview 捕获) | jms(REST API)
      fav_group      TEXT DEFAULT '',           -- 手动收藏分组路径(如 "组1/组2";空=未加入手动收藏分组)
      updated_at     TEXT DEFAULT (datetime('now', 'localtime')),
      PRIMARY KEY (bastion_url, dev_id)
    )
  `);
  // 旧库迁移:补 dirs/source/fav_group 列(SQLite 的 ADD COLUMN 无 IF NOT EXISTS,先查再加)
  try {
    const cols = db.prepare('PRAGMA table_info(bastion_assets)').all();
    const has = (n) => cols.some((c) => c.name === n);
    if (!has('dirs')) db.exec(`ALTER TABLE bastion_assets ADD COLUMN dirs TEXT DEFAULT '[]'`);
    if (!has('source')) db.exec(`ALTER TABLE bastion_assets ADD COLUMN source TEXT DEFAULT 'h3c'`);
    if (!has('fav_group')) db.exec(`ALTER TABLE bastion_assets ADD COLUMN fav_group TEXT DEFAULT ''`);
  } catch { /* 迁移失败不影响使用,新增列走默认 */ }
  const stmtBastionUpsert = db.prepare(`
    INSERT INTO bastion_assets
      (bastion_url, dev_id, name, ip, port, proto, accounts, recent_account, dir, dirs, dir_path, favorite, source, fav_group, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', 'localtime'))
    ON CONFLICT(bastion_url, dev_id) DO UPDATE SET
      name=excluded.name, ip=excluded.ip, port=excluded.port, proto=excluded.proto,
      accounts=excluded.accounts, recent_account=excluded.recent_account,
      dir=excluded.dir, dirs=excluded.dirs, dir_path=excluded.dir_path, favorite=excluded.favorite,
      source=excluded.source, fav_group=excluded.fav_group,
      updated_at=datetime('now', 'localtime')
  `);
  const stmtBastionClear = db.prepare('DELETE FROM bastion_assets WHERE bastion_url = ? AND source = ?');
  const stmtBastionClearAll = db.prepare('DELETE FROM bastion_assets');
  // ESCAPE '\':分组名里的 % / _ 必须按字面匹配(否则删一个叫 "a%b" 的组会误清其他组的主机)
  const stmtFavGroupClear = db.prepare(`UPDATE bastion_assets SET fav_group = '' WHERE bastion_url = ? AND (fav_group = ? OR fav_group LIKE ? ESCAPE '\\')`);

  // ---- 手动收藏分组表(堡垒机收藏:用户自己建组、把主机放进去,不再依赖 H3C webview 收藏夹) ----
  // bastion_key = 堡垒机连接 origin(如 https://h3c-bastion.example / http://jms.example),收藏分组按连接隔离
  db.exec(`
    CREATE TABLE IF NOT EXISTS bastion_fav_groups (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      bastion_key TEXT DEFAULT '',
      name        TEXT NOT NULL,
      parent_id   INTEGER DEFAULT NULL,
      created_at  TEXT DEFAULT (datetime('now', 'localtime')),
      UNIQUE(bastion_key, name)
    )
  `);
  // 旧库迁移:早期版本 name UNIQUE、无 bastion_key 列 → 重建为 (bastion_key, name) 唯一
  try {
    const fgCols = db.prepare('PRAGMA table_info(bastion_fav_groups)').all();
    if (!fgCols.some((c) => c.name === 'bastion_key')) {
      db.exec(`
        ALTER TABLE bastion_fav_groups RENAME TO bastion_fav_groups_old;
        CREATE TABLE bastion_fav_groups (
          id INTEGER PRIMARY KEY AUTOINCREMENT, bastion_key TEXT DEFAULT '',
          name TEXT NOT NULL, parent_id INTEGER DEFAULT NULL,
          created_at TEXT DEFAULT (datetime('now','localtime')), UNIQUE(bastion_key, name)
        );
        INSERT INTO bastion_fav_groups (id, bastion_key, name, parent_id, created_at)
          SELECT id, '', name, parent_id, created_at FROM bastion_fav_groups_old;
        DROP TABLE bastion_fav_groups_old;
      `);
    }
  } catch { /* 迁移失败不影响使用 */ }
  const stmtFavGroupInsert = db.prepare('INSERT INTO bastion_fav_groups (bastion_key, name, parent_id) VALUES (?, ?, ?)');
  const stmtFavGroupRename = db.prepare('UPDATE bastion_fav_groups SET name = ? WHERE id = ?');
  const stmtFavGroupDelete = db.prepare('DELETE FROM bastion_fav_groups WHERE id = ?');
  const stmtFavGroupGet = db.prepare('SELECT id, name, parent_id, bastion_key FROM bastion_fav_groups WHERE id = ?');
  const stmtListFavGroups = db.prepare('SELECT id, bastion_key, name, parent_id FROM bastion_fav_groups ORDER BY bastion_key, name');
  const stmtFavGroupChildren = db.prepare('SELECT id, name, parent_id, bastion_key FROM bastion_fav_groups WHERE parent_id = ?');

  // ---- 快速命令表:保存常用命令,一键发送到当前终端或批量执行 ----
  db.exec(`
    CREATE TABLE IF NOT EXISTS quick_cmds (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL,
      command    TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    )
  `);
  const stmtQuickInsert = db.prepare('INSERT INTO quick_cmds (name, command) VALUES (?, ?)');
  const stmtQuickUpdate = db.prepare('UPDATE quick_cmds SET name = ?, command = ? WHERE id = ?');
  const stmtQuickList = db.prepare('SELECT * FROM quick_cmds ORDER BY id');
  const stmtQuickDelete = db.prepare('DELETE FROM quick_cmds WHERE id = ?');

  // 默认快捷命令:按名称补全"缺失"的默认项(幂等);并清理"已被服务器体检覆盖"的旧默认。
  // 注意:默认命令若被删除会按名称补回;想彻底去掉,改名字即可。
  const stmtQuickGet = db.prepare('SELECT command FROM quick_cmds WHERE name = ?');
  const stmtQuickDelByName = db.prepare('DELETE FROM quick_cmds WHERE name = ?');

  // 新"服务器体检":单行、紧凑"键:值"输出(系统/运行时长/CPU/内存/磁盘/用户),Linux+macOS 自动降级;
  // 磁盘只显示真实分区(/dev 开头),过滤 tmpfs 等伪文件系统,避免整块 df 刷屏
  const NEW_HEALTH =
    'printf "系统: %s%s\\n" "$(uname -srm)" "$(. /etc/os-release 2>/dev/null && printf \' · %s\' "$PRETTY_NAME")"; ' +
    'printf "运行: %s\\n" "$(uptime -p 2>/dev/null || uptime)"; ' +
    'printf "CPU: %s\\n" "$(command -v lscpu >/dev/null 2>&1 && lscpu 2>/dev/null | grep -m1 \'Model name\' | cut -d: -f2 | xargs || sysctl -n machdep.cpu.brand_string 2>/dev/null || echo 未知)"; ' +
    'printf "内存: %s\\n" "$(command -v free >/dev/null 2>&1 && free -h 2>/dev/null | awk \'NR==2{print "共"$2",已用"$3",余"$4}\' || echo 未知)"; ' +
    'printf "磁盘: %s\\n" "$(df -h 2>/dev/null | awk \'$1 ~ /^\\/dev/ {printf "%s:%s(%s) ", $NF, $2, $5}\' | sed \'s/ *$//\')"; ' +
    'printf "用户: %s · 在线 %s 人\\n" "$(whoami)" "$(who 2>/dev/null | wc -l | tr -d \' \')"';

  // 旧"服务器体检"有两种历史格式(多行 == 分节 / 上一版整块 df)→ 识别到就删,换成最新版(宽松判断,防白差异)
  const oldHealth = stmtQuickGet.get('服务器体检');
  if (oldHealth && (oldHealth.command.includes('== 系统 ==') || oldHealth.command.includes('echo "磁盘:"; df -h'))) {
    stmtQuickDelByName.run('服务器体检');
  }

  // 旧默认单条命令(已被"服务器体检"覆盖)→ 只有内容完全等于旧默认才删,避免误删用户自定义
  const LEGACY_REMOVE = {
    '查看磁盘空间': 'df -h',
    '查看内存': 'free -m',
    '查看系统负载': 'uptime',
    '系统信息': 'uname -a',
    '操作系统版本': 'cat /etc/os-release',
    '登录用户': 'who',
  };
  for (const [name, cmd] of Object.entries(LEGACY_REMOVE)) {
    const row = stmtQuickGet.get(name);
    if (row && row.command === cmd) stmtQuickDelByName.run(name);
  }

  // 精简后的默认集:不再与"服务器体检"重复
  const DEFAULTS = [
    ['服务器体检', NEW_HEALTH],
    ['进程占用 TOP', 'ps aux | sort -rk4 | head -15'],
    ['端口监听', 'ss -tlnp'],
    ['最近系统日志', 'journalctl -n 50 --no-pager'],
    ['网络连通性', 'ping -c 4 8.8.8.8'],
  ];
  for (const [name, command] of DEFAULTS) {
    if (!stmtQuickGet.get(name)) stmtQuickInsert.run(name, command);
  }

  const stmtCmdInsert = db.prepare('INSERT INTO cmd_history (host, command) VALUES (?, ?)');
  const stmtCmdCount = db.prepare('SELECT COUNT(*) c FROM cmd_history WHERE host = ?');
  const stmtCmdDeleteOldest = db.prepare('DELETE FROM cmd_history WHERE id IN (SELECT id FROM cmd_history WHERE host = ? ORDER BY id LIMIT ?)');

  // 分组操作语句(支持嵌套:parent_id 指向父分组)
  const stmtGroupInsert = db.prepare('INSERT INTO groups (name, parent_id, sort_order) VALUES (?, ?, ?)');
  const stmtGroupRename = db.prepare('UPDATE groups SET name = ? WHERE id = ?');
  const stmtGroupDelete = db.prepare('DELETE FROM groups WHERE id = ?');
  const stmtGroupProd = db.prepare('UPDATE groups SET is_prod = ? WHERE id = ?');
  const stmtListGroups = db.prepare('SELECT id, name, parent_id, is_prod, sort_order FROM groups ORDER BY sort_order, name');

  // 递归收集某分组及其全部后代分组的 id(删组时连后代 + 后代里的会话一起删)
  function collectGroupIds(rootId) {
    const out = [rootId];
    for (const r of db.prepare('SELECT id FROM groups WHERE parent_id = ?').all(rootId)) {
      out.push(...collectGroupIds(r.id));
    }
    return out;
  }

  // 同一父级下重名校验(根级单独判断:parent_id IS NULL)
  function normalizeParentId(parentId) {
    if (parentId == null || parentId === '') return null;
    const pid = Number(parentId);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  }
  function siblingNameExists(name, parentId, excludeId) {
    const pid = normalizeParentId(parentId);
    const row = pid == null
      ? db.prepare('SELECT id FROM groups WHERE parent_id IS NULL AND name = ? AND id != ?').get(name, excludeId || -1)
      : db.prepare('SELECT id FROM groups WHERE parent_id = ? AND name = ? AND id != ?').get(pid, name, excludeId || -1);
    return !!row;
  }

  // 把"分组"解析成分组 id:传了 groupId 直接用;传了 group(名称)则查/建
  function resolveGroupId(s) {
    if (s.groupId != null) return s.groupId;
    const name = s.group || '默认分组';
    let g = stmtGroupByName.get(name);
    if (!g) { stmtGroupInsert.run(name, null, 0); g = stmtGroupByName.get(name); }
    return g.id;
  }

  return {
    /** 列出全部会话 */
    list() {
      return stmtList.all();
    },

    /** 按 id 查单个会话 */
    get(id) {
      return stmtGet.get(id);
    },

    /** 新建会话,返回新记录的 id */
    create(s) {
      const r = stmtInsert.run(s.name, s.host, s.port || 22, s.username, s.password || '',
        s.privateKey || '', s.passphrase || '', s.encoding || 'utf8', s.protocol || 'ssh', s.accounts || '', resolveGroupId(s), s.tagColor || '', s.onConnect || '', s.jump || '', s.suPassword || '');
      return Number(r.lastInsertRowid);
    },

    /** 更新会话:未传的字段保留库里的原值(2026-12 起)。
     *  旧行为是整行覆盖 —— 保存 root 密码/改标签颜色/导入覆盖更新时只带部分字段,
     *  会把私钥、跳板机、su_password 甚至多账号列表清空。这里统一按"给了才改"处理。 */
    update(id, s) {
      const cur = stmtGet.get(id);
      if (!cur) throw new Error('会话不存在');
      const name = s.name !== undefined ? s.name : cur.name;
      const host = s.host !== undefined ? s.host : cur.host;
      const port = s.port !== undefined ? (s.port || 22) : cur.port;
      const username = s.username !== undefined ? s.username : cur.username;
      const password = s.password !== undefined ? (s.password || '') : cur.password;
      const privateKey = s.privateKey !== undefined ? (s.privateKey || '') : cur.private_key;
      const passphrase = s.passphrase !== undefined ? (s.passphrase || '') : cur.passphrase;
      const encoding = s.encoding !== undefined ? (s.encoding || 'utf8') : cur.encoding;
      const protocol = s.protocol !== undefined ? (s.protocol || 'ssh') : cur.protocol;
      const accounts = s.accounts !== undefined ? (s.accounts || '') : (cur.accounts || '');
      // groupId/group 都没传 = 保持原分组(不能像旧版那样默认落到「默认分组」)
      const groupId = (s.groupId !== undefined || s.group !== undefined) ? resolveGroupId(s) : cur.group_id;
      const tagColor = s.tagColor !== undefined ? (s.tagColor || '') : cur.tag_color;
      const onConnect = s.onConnect !== undefined ? (s.onConnect || '') : cur.on_connect;
      const jump = s.jump !== undefined ? (s.jump || '') : cur.jump;
      const suPassword = s.suPassword !== undefined ? (s.suPassword || '') : cur.su_password;
      stmtUpdate.run(name, host, port, username, password, privateKey, passphrase, encoding, protocol, accounts,
        groupId, tagColor, onConnect, jump, suPassword, id);
    },

    /** 列出全部分组 */
    listGroups() {
      return stmtListGroups.all();
    },

    /** 新建分组,返回新分组 id;parentId 传了就建为它的子分组。
     *  名称唯一性只在**同一父级**下检查(根级分组互相唯一;不同父级可同名)。 */
    createGroup(name, parentId) {
      const trimmed = String(name || '').trim();
      if (!trimmed) throw new Error('分组名不能为空');
      const pid = normalizeParentId(parentId);
      if (pid != null && !db.prepare('SELECT 1 FROM groups WHERE id = ?').get(pid)) throw new Error('父分组不存在');
      if (siblingNameExists(trimmed, pid, 0)) throw new Error(`同一级下已存在分组「${trimmed}」`);
      // 新分组排在同级最后(sort_order = 同级最大值 + 10;同级还没排过则用 0 让名称排序生效)
      const maxRow = pid == null
        ? db.prepare('SELECT MAX(sort_order) m FROM groups WHERE parent_id IS NULL').get()
        : db.prepare('SELECT MAX(sort_order) m FROM groups WHERE parent_id = ?').get(pid);
      const order = maxRow && maxRow.m > 0 ? Number(maxRow.m) + 10 : 0;
      const r = stmtGroupInsert.run(trimmed, pid, order);
      return Number(r.lastInsertRowid);
    },

    /** 拖拽移动分组:改父级 + 同级排序。
     *  parentId:新父分组(null=根级);beforeId:插到这个同级分组前面(null=排到最后)。
     *  安全校验:不能移到自己或自己的后代里(否则分组树成环,渲染会整棵消失)。 */
    moveGroup(id, parentId, beforeId) {
      const gid = Number(id);
      const pid = normalizeParentId(parentId);
      const target = db.prepare('SELECT id, name, parent_id FROM groups WHERE id = ?').get(gid);
      if (!target) throw new Error('分组不存在');
      if (pid != null) {
        const parent = db.prepare('SELECT id FROM groups WHERE id = ?').get(pid);
        if (!parent) throw new Error('目标分组不存在');
        if (pid === gid) throw new Error('不能把分组移到自己里面');
        // 根级「默认分组」是系统保留分组:可以在根级调序,但不能挂到别人下面
        if (target.name === '默认分组' && target.parent_id == null) throw new Error('「默认分组」是系统保留分组,不能移到其他分组下面');
        // 环检测:沿目标父级向上找,碰到自己 → 说明目标在自己的子树里
        let cur = pid;
        for (let guard = 0; cur != null && guard < 128; guard++) {
          if (cur === gid) throw new Error('不能把分组移动到它自己的子分组里');
          const row = db.prepare('SELECT parent_id FROM groups WHERE id = ?').get(cur);
          cur = row && row.parent_id != null ? Number(row.parent_id) : null;
        }
      }
      const before = beforeId != null ? Number(beforeId) : null;
      if (before != null && before === gid) return; // 插到自己前面 = 不动
      db.exec('BEGIN');
      try {
        db.prepare('UPDATE groups SET parent_id = ? WHERE id = ?').run(pid, gid);
        // 重排同级:把移动后的完整同级列表按顺序编号(间 10),彻底消除空洞/重复
        const siblings = pid == null
          ? db.prepare('SELECT id FROM groups WHERE parent_id IS NULL ORDER BY sort_order, name').all()
          : db.prepare('SELECT id FROM groups WHERE parent_id = ? ORDER BY sort_order, name').all(pid);
        let list = siblings.map((r) => Number(r.id)).filter((x) => x !== gid);
        const at = before != null ? list.indexOf(before) : -1;
        if (at >= 0) list.splice(at, 0, gid);
        else list.push(gid);
        const upd = db.prepare('UPDATE groups SET sort_order = ? WHERE id = ?');
        list.forEach((g, i) => upd.run((i + 1) * 10, g));
        db.exec('COMMIT');
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* ignore */ }
        throw err;
      }
    },

    /** 重命名分组(同样只要求同一父级下不重名) */
    renameGroup(id, name) {
      const trimmed = String(name || '').trim();
      if (!trimmed) throw new Error('分组名不能为空');
      const row = db.prepare('SELECT id, parent_id FROM groups WHERE id = ?').get(Number(id));
      if (!row) throw new Error('分组不存在');
      if (siblingNameExists(trimmed, row.parent_id, Number(id))) throw new Error(`同一级下已存在分组「${trimmed}」`);
      stmtGroupRename.run(trimmed, Number(id));
    },

    /** 标记分组是否为"生产环境"(1=生产,红色高亮+危险命令确认) */
    setGroupProd(id, flag) {
      stmtGroupProd.run(flag ? 1 : 0, id);
    },

    /** 删除分组:递归删掉它及全部后代分组,以及它们下面的所有会话(不可恢复)。
     *  数据层硬性安全门槛:默认分组不可删;一次最多涉及 1 个顶级分组(防任何路径误删一片) */
    deleteGroup(id) {
      const ids = collectGroupIds(id);
      // ① 默认分组是系统保留,任何调用方都不能删(只看根级:子分组允许叫别的名字)
      const target = db.prepare('SELECT name, parent_id FROM groups WHERE id = ?').get(id);
      if (target && target.name === '默认分组' && target.parent_id == null) throw new Error('默认分组是系统保留分组,不能删除');
      // ② 本次涉及的分组里,顶级分组只能有 1 个
      let topLevel = 0;
      for (const gid of ids) {
        const row = db.prepare('SELECT parent_id FROM groups WHERE id = ?').get(gid);
        if (!row) continue;
        const pid = row.parent_id;
        const hasParent = pid != null && db.prepare('SELECT 1 FROM groups WHERE id = ?').get(pid);
        if (!hasParent) topLevel++;
      }
      if (topLevel > 1) throw new Error('一次只能删除一个顶级分组,请逐个删除');
      const marks = ids.map(() => '?').join(',');
      // 两个 DELETE 包事务:中途失败整体回滚,不留"分组删了会话还在/会话没了分组还在"的残库
      db.exec('BEGIN');
      try {
        db.prepare(`DELETE FROM sessions WHERE group_id IN (${marks})`).run(...ids);
        db.prepare(`DELETE FROM groups WHERE id IN (${marks})`).run(...ids);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },

    /** 删除会话 */
    remove(id) {
      stmtDelete.run(id);
    },

    /** 搜索(按名称或 IP 模糊匹配,支持中文) */
    search(keyword) {
      const like = `%${keyword}%`;
      return stmtSearch.all(like, like);
    },

    /**
     * 批量导入(事务):一次插入多条会话配置。
     * 为什么用事务? 几十上百条插入时,如果中途出错,
     * BEGIN/ROLLBACK 保证"要么全部成功、要么全部回滚",不会留下半截数据。
     * @param {Array} list — [{ name, host, port, username, password, group }]
     * @returns {Array} 逐条结果 [{ ok, id?, name?, error? }]
     */
    importMany(list) {
      const results = [];
      db.exec('BEGIN');
      try {
        for (const item of list) {
          try {
            // 14 个占位符必须给满:node:sqlite 对缺省实参不报错,未绑定的列会写成 NULL
            // (而不是列默认值 '')→ 导入的会话 tag_color/on_connect/jump 变 NULL,与 create() 不一致。
            const r = stmtInsert.run(
              item.name, item.host, item.port || 22,
              item.username, item.password || '', item.privateKey || '', item.passphrase || '',
              item.encoding || 'utf8', item.protocol || 'ssh', item.accounts || '', resolveGroupId(item),
              item.tagColor || '', item.onConnect || '', item.jump || '', item.suPassword || ''
            );
            results.push({ ok: true, id: Number(r.lastInsertRowid), name: item.name });
          } catch (err) {
            // 单条失败:记下来,继续导其他的(不中断整个批次)
            results.push({ ok: false, name: item.name, error: err.message });
          }
        }
        db.exec('COMMIT'); // 全部跑完,提交
      } catch (err) {
        db.exec('ROLLBACK'); // 出大问题,整体回滚
        throw err;
      }
      return results;
    },

    /** 记录一条命令(持久保存);单主机最多保留 1000 条,超出删最旧 */
    addCmd(host, command) {
      const h = String(host || '').trim() || '未知主机';
      const cmd = String(command || '').trim();
      if (!cmd) return;
      stmtCmdInsert.run(h, cmd);
      const { c } = stmtCmdCount.get(h);
      if (c > 1000) stmtCmdDeleteOldest.run(h, c - 1000); // 只删超出部分的最旧记录
    },

    /** 列出全部命令记录(按插入顺序) */
    listCmds() {
      return db.prepare('SELECT host, command, created_at FROM cmd_history ORDER BY id').all();
    },

    /** 列出某台主机的命令记录(智能命令推荐用;主机为空则返回全部) */
    listCmdsByHost(host) {
      if (!host) return this.listCmds();
      return db.prepare('SELECT host, command, created_at FROM cmd_history WHERE host = ? ORDER BY id').all(String(host));
    },

    /** 清空全部命令记录 */
    clearCmds() {
      db.exec('DELETE FROM cmd_history');
    },

    /** 归档某台主机的命令:把该主机的 cmd_history 搬进 cmd_archive,并登记归档批次 */
    archiveCmds(archiveId, host, file) {
      const rows = db.prepare('SELECT host, command, created_at FROM cmd_history WHERE host = ? ORDER BY id').all(host);
      if (!rows.length) return 0;
      const ins = db.prepare('INSERT INTO cmd_archive (archive_id, host, command, created_at) VALUES (?, ?, ?, ?)');
      const insBatch = db.prepare('INSERT INTO cmd_archives (archive_id, host, file, count) VALUES (?, ?, ?, ?)');
      db.exec('BEGIN');
      try {
        for (const r of rows) ins.run(archiveId, r.host, r.command, r.created_at || new Date().toISOString().slice(0, 19).replace('T', ' '));
        db.prepare('DELETE FROM cmd_history WHERE host = ?').run(host);
        insBatch.run(archiveId, host, file || '', rows.length);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return rows.length;
    },

    /** 列出某台主机的归档批次(时间倒序) */
    listArchives(host) {
      return db.prepare('SELECT archive_id, host, file, count, created_at FROM cmd_archives WHERE host = ? ORDER BY id DESC').all(host);
    },

    /** 补写某批归档的文件路径(生成文件后再填) */
    setArchiveFile(archiveId, file) {
      db.prepare('UPDATE cmd_archives SET file = ? WHERE archive_id = ?').run(file, archiveId);
    },

    /** 查看某批归档的明细命令 */
    archiveDetail(archiveId) {
      return db.prepare('SELECT host, command, created_at FROM cmd_archive WHERE archive_id = ? ORDER BY id').all(archiveId);
    },

    /** 删除某批归档(明细表 + 批次表) */
    deleteArchive(archiveId) {
      db.prepare('DELETE FROM cmd_archive WHERE archive_id = ?').run(archiveId);
      db.prepare('DELETE FROM cmd_archives WHERE archive_id = ?').run(archiveId);
    },

    /** 新增一条快速命令,返回 id */
    addQuickCmd(name, command) {
      const r = stmtQuickInsert.run(String(name || '').trim() || '未命名', String(command || '').trim());
      return Number(r.lastInsertRowid);
    },

    /** 列出全部快速命令("服务器体检"固定排第一,其余按 id) */
    listQuickCmds() {
      return db.prepare("SELECT * FROM quick_cmds ORDER BY CASE WHEN name = '服务器体检' THEN 0 ELSE id END").all();
    },

    /** 更新一条快速命令 */
    updateQuickCmd(id, name, command) {
      stmtQuickUpdate.run(String(name || '').trim() || '未命名', String(command || '').trim(), Number(id));
    },

    /** 删除一条快速命令 */
    deleteQuickCmd(id) {
      stmtQuickDelete.run(Number(id));
    },

    /** 登记一条录制元数据,返回新 id(录制文件已写好之后调用) */
    addRecording(meta) {
      const r = stmtRecInsert.run(
        meta.sessionName || '未知会话', meta.host || '', meta.port || 22,
        meta.username || '', meta.encoding || 'utf8', meta.cols || 120, meta.rows || 32,
        meta.file, meta.startedAt || '', meta.durationMs || 0, meta.size || 0
      );
      return Number(r.lastInsertRowid);
    },

    /** 列出全部录制(新的在前) */
    listRecordings() {
      return stmtRecList.all();
    },

    /** 按 id 查单个录制 */
    getRecording(id) {
      return stmtRecGet.get(id);
    },

    /** 删除一条录制元数据;返回被删的那行(供主进程顺手删磁盘文件) */
    deleteRecording(id) {
      const row = stmtRecGet.get(id);
      if (row) stmtRecDelete.run(id);
      return row;
    },

    /** 批量保存某台堡垒机的资产(整批覆盖:先清空该堡垒机旧数据再插入,避免残留已下线的设备)
     *  source: 'h3c'(webview 捕获) | 'jms'(REST API);JMS 资产的 bastion_url 用服务器 origin */
    saveBastionAssets(bastionUrl, assets, source) {
      const url = String(bastionUrl || '').trim();
      if (!url) return 0;
      const src = source === 'jms' ? 'jms' : 'h3c';
      const list = Array.isArray(assets) ? assets : [];
      db.exec('BEGIN');
      try {
        stmtBastionClear.run(url, src);
        for (const a of list) {
          stmtBastionUpsert.run(
            url,
            String(a.devId != null ? a.devId : a.id || ''),
            String(a.name || ''),
            String(a.ip || a.address || ''),
            Number(a.port) || 22,
            String(a.proto || 'ssh'),
            JSON.stringify(Array.isArray(a.accounts) ? a.accounts : []),
            String(a.recentAccount || ''),
            String(a.dir || ''),
            JSON.stringify(Array.isArray(a.dirs) ? a.dirs : (a.dir ? [a.dir] : [])),
            JSON.stringify(Array.isArray(a.dirPath) ? a.dirPath : []),
            a.favorite ? 1 : 0,
            src,
            String(a.favGroup || a.fav_group || '')
          );
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return list.length;
    },

    /** 读出全部堡垒机资产(按堡垒机地址分组,dir/accounts 还原成对象) */
    loadBastionAssets() {
      const rows = db.prepare('SELECT * FROM bastion_assets ORDER BY bastion_url, name').all();
      const byUrl = {};
      for (const r of rows) {
        let accounts = [];
        try { accounts = JSON.parse(r.accounts || '[]'); } catch { /* 损坏则空 */ }
        let dirPath = [];
        try { dirPath = JSON.parse(r.dir_path || '[]'); } catch { /* 损坏则空 */ }
        let dirs = [];
        try { dirs = JSON.parse(r.dirs || '[]'); } catch { /* 损坏则空 */ }
        const asset = {
          devId: r.dev_id, name: r.name, ip: r.ip, port: r.port, proto: r.proto,
          accounts, recentAccount: r.recent_account, dir: r.dir, dirs,
          dirPath, favorite: !!r.favorite, source: r.source || 'h3c',
          favGroup: r.fav_group || '', updatedAt: r.updated_at,
        };
        (byUrl[r.bastion_url] = byUrl[r.bastion_url] || []).push(asset);
      }
      return byUrl;
    },

    /** 列出全部手动收藏分组(堡垒机收藏;用户自建,非 webview);每项含 bastion_key(连接 origin) */
    listBastionFavGroups() {
      return stmtListFavGroups.all();
    },

    /** 新建手动收藏分组,返回新分组 id;parentId 传了就建为它的子分组;bastionKey=连接 origin,按连接隔离 */
    createBastionFavGroup(name, parentId, bastionKey) {
      if (!name || !name.trim()) throw new Error('收藏分组名不能为空');
      const r = stmtFavGroupInsert.run(String(bastionKey || ''), name.trim(), parentId || null);
      return Number(r.lastInsertRowid);
    },

    /** 重命名手动收藏分组 */
    renameBastionFavGroup(id, name) {
      if (!name || !name.trim()) throw new Error('收藏分组名不能为空');
      stmtFavGroupRename.run(name.trim(), id);
    },

    /** 删除手动收藏分组(递归后代),并清掉**该连接**资产上指向该组(或其子组)的 fav_group */
    deleteBastionFavGroup(id) {
      // 收集该组全部后代 id
      const ids = [Number(id)];
      let cursor = [Number(id)];
      while (cursor.length) {
        const next = [];
        for (const gid of cursor) {
          for (const child of stmtFavGroupChildren.all(gid)) next.push(child.id);
        }
        ids.push(...next); cursor = next;
      }
      const marks = ids.map(() => '?').join(',');
      db.exec('BEGIN');
      try {
        // 清掉指向这些组路径的资产 fav_group("组A" 与 "组A/子组"),且只清同一 bastion_key 的连接
        for (const gid of ids) {
          const g = stmtFavGroupGet.get(gid);
          if (g) {
            // 子分组前缀匹配:LIKE 通配符(% _ \)先转义,再拼子组分隔符
            const prefix = String(g.name).replace(/[\\%_]/g, '\\$&') + '/%';
            stmtFavGroupClear.run(g.bastion_key || '', g.name, prefix);
          }
        }
        db.prepare(`DELETE FROM bastion_fav_groups WHERE id IN (${marks})`).run(...ids);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },

    /** 删除某台堡垒机的全部资产(用户删除堡垒机配置时调用);两种来源都清 */
    deleteBastionAssets(bastionUrl) {
      const url = String(bastionUrl || '');
      if (!url) return;
      const stmt = db.prepare('DELETE FROM bastion_assets WHERE bastion_url = ?');
      stmt.run(url);
    },

    /** 清空全部堡垒机资产(清除历史时调用) */
    deleteAllBastionAssets() {
      stmtBastionClearAll.run();
    },

    /** 序列化整个库为字节(主进程加密后落盘) */
    serialize() {
      return db.serialize();
    },

    /** 关闭数据库(程序退出时调用) */
    close() {
      db.close();
    },
  };
}

module.exports = { createStore };
