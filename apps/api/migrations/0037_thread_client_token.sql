-- 发帖幂等键（防重复提交）
--
-- 前端每次「提交意图」生成一个随机 clientToken（同一份内容重试复用同一 token，内容变更则换新），
-- 随 POST /api/threads 的 clientToken 上报。服务端按 (uid, client_token) 唯一约束去重：
--  - 双击/并发重复请求：后到者在 INSERT 冲突后回查并返回已创建主题的 tid/pid（不重复落库）；
--  - 客户端超时后用户重试：先按 token 命中既有主题，直接返回原 tid/pid。
-- 空串（旧客户端 / MCP / 未带 token）不参与唯一约束，保持原有行为。
ALTER TABLE bbs_thread ADD COLUMN client_token TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX bbs_thread_client_token ON bbs_thread (uid, client_token) WHERE client_token <> '';
