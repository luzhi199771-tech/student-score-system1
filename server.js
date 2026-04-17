process.env.TZ = 'Asia/Shanghai';

const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const cors = require('cors');
const schedule = require('node-schedule');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const SECRET_KEY = 'your_secret_key_change_this';

app.use(cors());
app.use(express.json());
app.use(express.static('public'));

const db = new sqlite3.Database('./database.sqlite');

// 创建所有表
db.serialize(() => {
  // 用户表（明文密码）
  db.run(`CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    studentId TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('student', 'classrep', 'admin', 'superadmin'))
  )`);

  // 加扣分待生效表
  db.run(`CREATE TABLE IF NOT EXISTS score_pending (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    studentId TEXT NOT NULL,
    reason TEXT,
    points INTEGER NOT NULL,
    createdAt DATETIME DEFAULT (datetime('now', 'localtime')),
    status TEXT DEFAULT 'pending'
  )`);

  // 总分表
  db.run(`CREATE TABLE IF NOT EXISTS total_scores (
    studentId TEXT PRIMARY KEY,
    total INTEGER DEFAULT 100
  )`);

  // 建议信表
  db.run(`CREATE TABLE IF NOT EXISTS suggestions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fromName TEXT,
    fromRole TEXT,
    fromStudentId TEXT,
    toRole TEXT,
    content TEXT,
    createdAt DATETIME DEFAULT (datetime('now', 'localtime')),
    isRead INTEGER DEFAULT 0
  )`);

  // 班级公告表
  db.run(`CREATE TABLE IF NOT EXISTS announcements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT,
    content TEXT,
    publisher TEXT,
    createdAt DATETIME DEFAULT (datetime('now', 'localtime'))
  )`);

  // 班规表
  db.run(`CREATE TABLE IF NOT EXISTS class_rules (
    id INTEGER PRIMARY KEY CHECK (id=1),
    content TEXT DEFAULT '暂无班规'
  )`);
  db.run(`INSERT OR IGNORE INTO class_rules (id, content) VALUES (1, '1. 按时完成作业\n2. 尊重师长同学\n3. 积极参加班级活动')`);

  // 论坛帖子表
  db.run(`CREATE TABLE IF NOT EXISTS forum_posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT,
    content TEXT,
    authorName TEXT,
    authorStudentId TEXT,
    createdAt DATETIME DEFAULT (datetime('now', 'localtime'))
  )`);

  // 论坛回复表
  db.run(`CREATE TABLE IF NOT EXISTS forum_replies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    postId INTEGER,
    content TEXT,
    authorName TEXT,
    authorStudentId TEXT,
    createdAt DATETIME DEFAULT (datetime('now', 'localtime'))
  )`);

  // 禁言表
  db.run(`CREATE TABLE IF NOT EXISTS bans (
    studentId TEXT PRIMARY KEY,
    until DATETIME
  )`);

  // 操作日志表
  db.run(`CREATE TABLE IF NOT EXISTS logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    operatorName TEXT,
    operatorStudentId TEXT,
    action TEXT,
    target TEXT,
    createdAt DATETIME DEFAULT (datetime('now', 'localtime'))
  )`);

  // 加扣分建议表（班委发给管理员/我）
  db.run(`CREATE TABLE IF NOT EXISTS score_suggestions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    studentId TEXT,
    points INTEGER,
    reason TEXT,
    suggestedBy TEXT,
    suggestedByName TEXT,
    status TEXT DEFAULT 'pending',
    createdAt DATETIME DEFAULT (datetime('now', 'localtime'))
  )`);

  // 原因模板表
  db.run(`CREATE TABLE IF NOT EXISTS score_reason_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reason TEXT NOT NULL,
    points INTEGER NOT NULL,
    createdAt DATETIME DEFAULT (datetime('now', 'localtime'))
  )`);

  // 初始化示例用户（密码均为 123456）
  db.run(`INSERT OR IGNORE INTO users (name, studentId, password, role) VALUES 
    ('张三', '20240001', '123456', 'student'),
    ('李四', '20240002', '123456', 'student'),
    ('王班长', '20240003', '123456', 'classrep'),
    ('赵管理员', '20240004', '123456', 'admin'),
    ('我本人', '20240000', '123456', 'superadmin')`);

  // 初始化总分
  db.run(`INSERT OR IGNORE INTO total_scores (studentId, total) VALUES 
    ('20240001', 100),
    ('20240002', 100)`);
});

// 辅助函数：记录日志
function logAction(operatorName, operatorStudentId, action, target) {
  db.run(`INSERT INTO logs (operatorName, operatorStudentId, action, target, createdAt) VALUES (?,?,?,?, datetime('now', 'localtime'))`,
    [operatorName, operatorStudentId, action, target]);
}

// 定时任务：每晚12点（北京时间）将待生效加扣分合并到总分
schedule.scheduleJob('0 0 * * *', () => {
  console.log('执行平时分更新任务（北京时间）...');
  db.all(`SELECT studentId, SUM(points) as delta FROM score_pending WHERE status='pending' GROUP BY studentId`, (err, rows) => {
    if (err) return;
    rows.forEach(row => {
      db.run(`UPDATE total_scores SET total = total + ? WHERE studentId = ?`, [row.delta, row.studentId], (err) => {
        if (!err) {
          db.run(`UPDATE score_pending SET status='applied' WHERE studentId=? AND status='pending'`, [row.studentId]);
        }
      });
    });
  });
});

// 中间件：验证token
function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return res.status(401).json({ error: '未登录' });
  jwt.verify(token, SECRET_KEY, (err, user) => {
    if (err) return res.status(403).json({ error: 'token无效' });
    req.user = user;
    next();
  });
}

// ===================== API 路由 =====================

// 登录
app.post('/api/login', (req, res) => {
  const { studentId, password, role } = req.body;
  db.get(`SELECT * FROM users WHERE studentId=? AND role=?`, [studentId, role], (err, user) => {
    if (err || !user) return res.status(401).json({ error: '学号或身份错误' });
    if (user.password === password) {
      const token = jwt.sign({ id: user.id, studentId: user.studentId, name: user.name, role: user.role }, SECRET_KEY, { expiresIn: '7d' });
      logAction(user.name, user.studentId, '登录', `${user.role}登录`);
      res.json({ token, role: user.role, name: user.name, studentId: user.studentId });
    } else {
      res.status(401).json({ error: '密码错误' });
    }
  });
});

// 获取所有学生列表（姓名+学号）
app.get('/api/students/list', authenticateToken, (req, res) => {
  db.all(`SELECT name, studentId FROM users WHERE role='student'`, (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

// 学生：查看自己的总分和记录
app.get('/api/student/scores', authenticateToken, (req, res) => {
  if (req.user.role !== 'student') return res.status(403).json({ error: '无权限' });
  const studentId = req.user.studentId;
  db.get(`SELECT total FROM total_scores WHERE studentId=?`, [studentId], (err, totalRow) => {
    db.all(`SELECT * FROM score_pending WHERE studentId=? ORDER BY createdAt DESC`, [studentId], (err, pendingRows) => {
      res.json({ total: totalRow ? totalRow.total : 100, records: pendingRows });
    });
  });
});

// 学生发送建议信
app.post('/api/student/suggest', authenticateToken, (req, res) => {
  if (req.user.role !== 'student') return res.status(403).json({ error: '无权限' });
  const { toRole, content } = req.body;
  if (!toRole || !content) return res.status(400).json({ error: '缺少参数' });
  db.run(`INSERT INTO suggestions (fromName, fromRole, fromStudentId, toRole, content, createdAt) VALUES (?,?,?,?,?, datetime('now', 'localtime'))`,
    [req.user.name, req.user.role, req.user.studentId, toRole, content], (err) => {
      if (err) return res.status(500).json({ error: '发送失败' });
      logAction(req.user.name, req.user.studentId, '发送建议信', `给${toRole}: ${content.substring(0,20)}`);
      res.json({ success: true });
    });
});

// 班委：查看建议信
app.get('/api/classrep/suggestions', authenticateToken, (req, res) => {
  if (req.user.role !== 'classrep') return res.status(403).json({ error: '无权限' });
  db.all(`SELECT * FROM suggestions WHERE toRole='classrep' ORDER BY createdAt DESC`, (err, rows) => {
    res.json(rows);
  });
});

// 班委：发布公告
app.post('/api/classrep/announce', authenticateToken, (req, res) => {
  if (req.user.role !== 'classrep') return res.status(403).json({ error: '无权限' });
  const { title, content } = req.body;
  db.run(`INSERT INTO announcements (title, content, publisher, createdAt) VALUES (?,?,?, datetime('now', 'localtime'))`, [title, content, req.user.name], (err) => {
    if (err) return res.status(500).json({ error: '发布失败' });
    logAction(req.user.name, req.user.studentId, '发布公告', title);
    res.json({ success: true });
  });
});

// 班委：发送加扣分建议
app.post('/api/classrep/score_suggest', authenticateToken, (req, res) => {
  if (req.user.role !== 'classrep') return res.status(403).json({ error: '无权限' });
  const { studentId, points, reason } = req.body;
  db.run(`INSERT INTO score_suggestions (studentId, points, reason, suggestedBy, suggestedByName, createdAt, status) VALUES (?,?,?,?,?, datetime('now', 'localtime'), 'pending')`,
    [studentId, points, reason, req.user.studentId, req.user.name], (err2) => {
      if (err2) return res.status(500).json({ error: '发送建议失败' });
      logAction(req.user.name, req.user.studentId, '发送加扣分建议', `${studentId} ${points}分: ${reason}`);
      res.json({ success: true });
    });
});

// 管理员/我：获取加扣分建议列表
app.get('/api/admin/score_suggestions', authenticateToken, (req, res) => {
  if (req.user.role !== 'admin' && req.user.role !== 'superadmin') return res.status(403).json({ error: '无权限' });
  db.all(`SELECT * FROM score_suggestions WHERE status='pending' ORDER BY createdAt DESC`, (err, rows) => {
    res.json(rows);
  });
});

// 管理员/我：批准加扣分建议
app.post('/api/admin/approve_score', authenticateToken, (req, res) => {
  if (req.user.role !== 'admin' && req.user.role !== 'superadmin') return res.status(403).json({ error: '无权限' });
  const { suggestionId } = req.body;
  db.get(`SELECT * FROM score_suggestions WHERE id=?`, [suggestionId], (err, sug) => {
    if (!sug) return res.status(404).json({ error: '建议不存在' });
    db.run(`INSERT INTO score_pending (studentId, reason, points, status, createdAt) VALUES (?,?,?,?, datetime('now', 'localtime'))`, [sug.studentId, sug.reason, sug.points, 'pending'], (err2) => {
      if (err2) return res.status(500).json({ error: '添加失败' });
      db.run(`UPDATE score_suggestions SET status='approved' WHERE id=?`, [suggestionId]);
      logAction(req.user.name, req.user.studentId, '批准加扣分', `${sug.studentId} ${sug.points}分`);
      res.json({ success: true });
    });
  });
});

// “我” 直接添加加扣分记录（单条，保留原接口）
app.post('/api/superadmin/add_score', authenticateToken, (req, res) => {
  if (req.user.role !== 'superadmin') return res.status(403).json({ error: '无权限' });
  const { studentId, points, reason } = req.body;
  db.run(`INSERT INTO score_pending (studentId, reason, points, status, createdAt) VALUES (?,?,?,?, datetime('now', 'localtime'))`, [studentId, reason, points, 'pending'], (err) => {
    if (err) return res.status(500).json({ error: '添加失败' });
    logAction(req.user.name, req.user.studentId, '直接加扣分', `${studentId} ${points}分: ${reason}`);
    res.json({ success: true });
  });
});

// 批量加扣分（新接口）
app.post('/api/superadmin/add_score_batch', authenticateToken, (req, res) => {
  if (req.user.role !== 'superadmin') return res.status(403).json({ error: '无权限' });
  const { studentIds, points, reason } = req.body;
  if (!studentIds || !Array.isArray(studentIds) || studentIds.length === 0 || points === undefined || !reason) {
    return res.status(400).json({ error: '参数错误' });
  }
  const stmt = db.prepare(`INSERT INTO score_pending (studentId, reason, points, status, createdAt) VALUES (?, ?, ?, 'pending', datetime('now', 'localtime'))`);
  let successCount = 0;
  for (let studentId of studentIds) {
    stmt.run(studentId, reason, points, (err) => { if (!err) successCount++; });
  }
  stmt.finalize();
  logAction(req.user.name, req.user.studentId, '批量加扣分', `学生数:${studentIds.length} 分数:${points} 原因:${reason}`);
  res.json({ success: true, count: successCount });
});

// 修改加扣分记录
app.put('/api/superadmin/update_score/:scoreId', authenticateToken, (req, res) => {
  if (req.user.role !== 'superadmin') return res.status(403).json({ error: '无权限' });
  const scoreId = req.params.scoreId;
  const { points, reason } = req.body;
  db.run(`UPDATE score_pending SET points=?, reason=? WHERE id=?`, [points, reason, scoreId], (err) => {
    if (err) return res.status(500).json({ error: '修改失败' });
    logAction(req.user.name, req.user.studentId, '修改加扣分记录', `ID:${scoreId} 改为 ${points}分:${reason}`);
    res.json({ success: true });
  });
});

// 获取所有加扣分记录（超级管理员用）
app.get('/api/superadmin/all_scores', authenticateToken, (req, res) => {
  if (req.user.role !== 'superadmin') return res.status(403).json({ error: '无权限' });
  db.all(`SELECT * FROM score_pending ORDER BY createdAt DESC`, (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

// 获取所有扣分记录（points < 0）
app.get('/api/superadmin/deduction_records', authenticateToken, (req, res) => {
  if (req.user.role !== 'superadmin') return res.status(403).json({ error: '无权限' });
  db.all(`SELECT * FROM score_pending WHERE points < 0 ORDER BY createdAt DESC`, (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

// 获取所有学生当前总分（管理员/超级管理员）
app.get('/api/admin/all_total_scores', authenticateToken, (req, res) => {
  if (req.user.role !== 'admin' && req.user.role !== 'superadmin') return res.status(403).json({ error: '无权限' });
  const sql = `
    SELECT u.name, u.studentId, COALESCE(ts.total, 100) as total
    FROM users u
    LEFT JOIN total_scores ts ON u.studentId = ts.studentId
    WHERE u.role = 'student'
    ORDER BY u.studentId
  `;
  db.all(sql, (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

// 获取指定学生的加扣分记录（管理员用）
app.get('/api/admin/student_records/:studentId', authenticateToken, (req, res) => {
  if (req.user.role !== 'admin' && req.user.role !== 'superadmin') return res.status(403).json({ error: '无权限' });
  const { studentId } = req.params;
  db.all(`SELECT * FROM score_pending WHERE studentId = ? ORDER BY createdAt DESC`, [studentId], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

// 获取班级公告
app.get('/api/announcements', authenticateToken, (req, res) => {
  db.all(`SELECT * FROM announcements ORDER BY createdAt DESC`, (err, rows) => {
    res.json(rows);
  });
});

// 获取班规
app.get('/api/class_rules', authenticateToken, (req, res) => {
  db.get(`SELECT content FROM class_rules WHERE id=1`, (err, row) => {
    res.json({ content: row ? row.content : '' });
  });
});

// 修改班规（仅 superadmin）
app.post('/api/superadmin/update_rules', authenticateToken, (req, res) => {
  if (req.user.role !== 'superadmin') return res.status(403).json({ error: '无权限' });
  const { content } = req.body;
  db.run(`UPDATE class_rules SET content=? WHERE id=1`, [content], (err) => {
    if (err) return res.status(500).json({ error: '修改失败' });
    logAction(req.user.name, req.user.studentId, '修改班规', content.substring(0,50));
    res.json({ success: true });
  });
});

// 论坛相关
app.get('/api/forum/posts', authenticateToken, (req, res) => {
  db.all(`SELECT * FROM forum_posts ORDER BY createdAt DESC`, (err, posts) => {
    if (err) return res.status(500).json({ error: err });
    res.json(posts);
  });
});

app.post('/api/forum/post', authenticateToken, (req, res) => {
  db.get(`SELECT until FROM bans WHERE studentId=? AND until > datetime('now', 'localtime')`, [req.user.studentId], (err, ban) => {
    if (ban) return res.status(403).json({ error: '你已被禁言' });
    const { title, content } = req.body;
    db.run(`INSERT INTO forum_posts (title, content, authorName, authorStudentId, createdAt) VALUES (?,?,?,?, datetime('now', 'localtime'))`,
      [title, content, req.user.name, req.user.studentId], (err2) => {
        if (err2) return res.status(500).json({ error: '发帖失败' });
        logAction(req.user.name, req.user.studentId, '发帖', title);
        res.json({ success: true });
      });
  });
});

app.get('/api/forum/replies/:postId', authenticateToken, (req, res) => {
  const postId = req.params.postId;
  db.all(`SELECT * FROM forum_replies WHERE postId=? ORDER BY createdAt ASC`, [postId], (err, rows) => {
    res.json(rows);
  });
});

app.post('/api/forum/reply', authenticateToken, (req, res) => {
  db.get(`SELECT until FROM bans WHERE studentId=? AND until > datetime('now', 'localtime')`, [req.user.studentId], (err, ban) => {
    if (ban) return res.status(403).json({ error: '你已被禁言' });
    const { postId, content } = req.body;
    db.run(`INSERT INTO forum_replies (postId, content, authorName, authorStudentId, createdAt) VALUES (?,?,?,?, datetime('now', 'localtime'))`,
      [postId, content, req.user.name, req.user.studentId], (err2) => {
        if (err2) return res.status(500).json({ error: '回复失败' });
        res.json({ success: true });
      });
  });
});

// 禁言（管理员或superadmin）
app.post('/api/admin/ban', authenticateToken, (req, res) => {
  if (req.user.role !== 'admin' && req.user.role !== 'superadmin') return res.status(403).json({ error: '无权限' });
  const { studentId, hours } = req.body;
  const until = new Date(Date.now() + hours * 60 * 60 * 1000);
  const untilStr = until.toISOString().slice(0,19).replace('T', ' ');
  db.run(`INSERT OR REPLACE INTO bans (studentId, until) VALUES (?,?)`, [studentId, untilStr], (err) => {
    if (err) return res.status(500).json({ error: '禁言失败' });
    logAction(req.user.name, req.user.studentId, '禁言用户', `${studentId} ${hours}小时`);
    res.json({ success: true });
  });
});

// 获取用户禁言状态
app.get('/api/user/ban_status', authenticateToken, (req, res) => {
  db.get(`SELECT until FROM bans WHERE studentId=? AND until > datetime('now', 'localtime')`, [req.user.studentId], (err, row) => {
    if (row) {
      res.json({ banned: true, until: row.until });
    } else {
      res.json({ banned: false });
    }
  });
});

// superadmin: 添加单个用户（明文密码）
app.post('/api/superadmin/add_user', authenticateToken, (req, res) => {
  if (req.user.role !== 'superadmin') return res.status(403).json({ error: '无权限' });
  const { name, studentId, password, role } = req.body;
  db.run(`INSERT INTO users (name, studentId, password, role) VALUES (?,?,?,?)`, [name, studentId, password, role], (err) => {
    if (err) return res.status(500).json({ error: '添加失败，学号可能已存在' });
    if (role === 'student') {
      db.run(`INSERT OR IGNORE INTO total_scores (studentId, total) VALUES (?,100)`, [studentId]);
    }
    logAction(req.user.name, req.user.studentId, '添加用户', `${name} ${studentId}`);
    res.json({ success: true });
  });
});

// superadmin: 查看所有用户信息（含密码明文，用于前端但前端会隐藏）
app.get('/api/superadmin/users', authenticateToken, (req, res) => {
  if (req.user.role !== 'superadmin') return res.status(403).json({ error: '无权限' });
  db.all(`SELECT id, name, studentId, password, role FROM users`, (err, rows) => {
    res.json(rows);
  });
});

// superadmin: 删除用户及关联数据
app.delete('/api/superadmin/delete_user/:studentId', authenticateToken, (req, res) => {
  if (req.user.role !== 'superadmin') return res.status(403).json({ error: '无权限' });
  const studentId = req.params.studentId;
  db.run(`DELETE FROM users WHERE studentId=?`, [studentId], (err) => {
    if (err) return res.status(500).json({ error: '删除失败' });
    db.run(`DELETE FROM total_scores WHERE studentId=?`, [studentId]);
    db.run(`DELETE FROM score_pending WHERE studentId=?`, [studentId]);
    db.run(`DELETE FROM suggestions WHERE fromStudentId=?`, [studentId]);
    db.run(`DELETE FROM forum_posts WHERE authorStudentId=?`, [studentId]);
    db.run(`DELETE FROM forum_replies WHERE authorStudentId=?`, [studentId]);
    db.run(`DELETE FROM bans WHERE studentId=?`, [studentId]);
    logAction(req.user.name, req.user.studentId, '删除用户', studentId);
    res.json({ success: true });
  });
});

// superadmin: 查看操作记录
app.get('/api/superadmin/logs', authenticateToken, (req, res) => {
  if (req.user.role !== 'superadmin') return res.status(403).json({ error: '无权限' });
  db.all(`SELECT * FROM logs ORDER BY createdAt DESC LIMIT 200`, (err, rows) => {
    res.json(rows);
  });
});

// ============= 原因模板管理 =============
app.get('/api/superadmin/reason_templates', authenticateToken, (req, res) => {
  if (req.user.role !== 'superadmin') return res.status(403).json({ error: '无权限' });
  db.all(`SELECT * FROM score_reason_templates ORDER BY id`, (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

app.post('/api/superadmin/reason_templates', authenticateToken, (req, res) => {
  if (req.user.role !== 'superadmin') return res.status(403).json({ error: '无权限' });
  const { reason, points } = req.body;
  if (!reason || points === undefined) return res.status(400).json({ error: '缺少参数' });
  db.run(`INSERT INTO score_reason_templates (reason, points) VALUES (?, ?)`, [reason, points], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ id: this.lastID, reason, points });
  });
});

app.put('/api/superadmin/reason_templates/:id', authenticateToken, (req, res) => {
  if (req.user.role !== 'superadmin') return res.status(403).json({ error: '无权限' });
  const { reason, points } = req.body;
  db.run(`UPDATE score_reason_templates SET reason=?, points=? WHERE id=?`, [reason, points, req.params.id], (err) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ success: true });
  });
});

app.delete('/api/superadmin/reason_templates/:id', authenticateToken, (req, res) => {
  if (req.user.role !== 'superadmin') return res.status(403).json({ error: '无权限' });
  db.run(`DELETE FROM score_reason_templates WHERE id=?`, [req.params.id], (err) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ success: true });
  });
});

// 启动服务器
app.listen(PORT, () => {
  console.log(`服务器运行在 http://localhost:${PORT}`);
  console.log(`时区已设置为: ${process.env.TZ}`);
});