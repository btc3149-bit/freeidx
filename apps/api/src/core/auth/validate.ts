/**
 * 输入校验（is_email/is_username/is_password，铁律 2）。
 * 口令入参为前端预哈希串（md5 32 hex）；is_password 的原文长度检查等效省略。
 * t 缺省 t0（zh-cn）：路由侧传 c.get('t')，单测直调不传参兼容。
 */
import { t0, type ApiT } from '../i18n';

const EMAIL_RE = /^[\w\-.]+@[\w\-.]+(\.\w+)+$/i;
// 用户名只允许中英文：汉字 + 英文字母（不含数字、下划线、空格、符号及其他语种）
const USERNAME_RE = /^[A-Za-z一-龥]+$/;
const HAN_RE = /[一-龥]/g;
const MD5_EMPTY = 'd41d8cd98f00b204e9800998ecf8427e';

export function isEmail(x: string, t: ApiT = t0): string | null {
  if (!EMAIL_RE.test(x)) return t('validate.emailFormat');
  return null;
}

export function isUsername(x: string, t: ApiT = t0): string | null {
  const len = [...x].length;
  if (len > 16) return t('validate.usernameTooLong');
  if (/\s/u.test(x)) return t('validate.usernameNoSpace');
  if (!USERNAME_RE.test(x)) return t('validate.usernameFormat');
  // 含中文时按中文口径至少 2 个汉字；纯英文至少 6 位
  const hanCount = (x.match(HAN_RE) ?? []).length;
  if (hanCount > 0 ? hanCount < 2 : len < 6) return t('validate.usernameTooShort');
  return null;
}

export function isPassword(x: string, t: ApiT = t0): string | null {
  if (x.length === 0) return t('validate.passwordEmpty');
  if (x.length !== 32) return t('validate.passwordLength');
  if (x === MD5_EMPTY) return t('validate.passwordEmpty');
  return null;
}
