-- 匿名发帖插件（idx_anon_post）
--
-- 用户组功能位：allowanonymous=1 的组才能匿名发帖（是否可用还需插件在后台启用）。
-- 匿名关系落库：bbs_thread 与 bbs_post 各记一份（首帖随主题同批写入），真实 uid 继续保留在
-- uid/lastuid 等列（权限、积分、倒排、通知仍走真实身份），公开读接口按 anonymous=1 脱敏输出：
--   anonymous   1=匿名（对外不展示真实作者/头像/主页入口）
--   anon_name   匿名展示名（创建时由用户自定义或回落插件默认名，写入后定稿）
--   anon_avatar 随机预设头像路径（/avatars/0..56.png，创建时随机挑选并随帖保存）
ALTER TABLE bbs_group ADD COLUMN allowanonymous INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bbs_thread ADD COLUMN anonymous INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bbs_thread ADD COLUMN anon_name TEXT NOT NULL DEFAULT '';
ALTER TABLE bbs_thread ADD COLUMN anon_avatar TEXT NOT NULL DEFAULT '';
ALTER TABLE bbs_post ADD COLUMN anonymous INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bbs_post ADD COLUMN anon_name TEXT NOT NULL DEFAULT '';
ALTER TABLE bbs_post ADD COLUMN anon_avatar TEXT NOT NULL DEFAULT '';
