-- 匿名发帖插件（idx_anon_post）作者卡（「同用户名归并」统计）配套索引
--
-- 匿名主题详情页的作者卡与正常用户同构，统计口径按匿名展示名聚合：
--   SELECT COUNT(*) FROM bbs_thread WHERE anonymous = 1 AND anon_name = ? AND ok = 1
--   SELECT COUNT(*) FROM bbs_post   WHERE anonymous = 1 AND anon_name = ? AND isfirst = 0 AND ok = 1
-- 0035 没有为 (anonymous, anon_name) 建索引，这两条子查询只能整表/扫描 ok=1 索引，详情页每 miss 一次都付一遍；
-- 补两个覆盖索引，走等值前缀定位到同一个匿名展示名下的行。
-- （同名注册用户的实名部分走既有 bbs_thread_uid / bbs_post_uid。）
CREATE INDEX bbs_thread_anon_name ON bbs_thread (anonymous, anon_name, ok);
CREATE INDEX bbs_post_anon_name ON bbs_post (anonymous, anon_name, isfirst, ok);
