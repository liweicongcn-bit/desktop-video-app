import type { PlatformId } from '../shared/types'

export interface PlatformConfig {
  id: PlatformId
  /** 界面上显示的名字 */
  name: string
  /** 首次登录打开的页面 */
  loginUrl: string
  /** 登录成功后才有的 cookie 名（任一命中即视为已登录） */
  sessionCookies: string[]
  /**
   * 登录成功后页面上才出现的元素（任一可见即视为已登录）。
   * 只做辅助判断，主判断是上面的 session cookie；
   * 选择器是按未登录页面的结构反推的，平台改版后可能失效，
   * 失效时靠 cookie 判断 + “我已登录完成”按钮兜底。
   */
  loggedInSelectors: string[]
  /** 未登录时页面上的元素（用于反向判断：出现它且无 session cookie → 未登录） */
  loggedOutSelectors: string[]
}

export const PLATFORMS: Record<PlatformId, PlatformConfig> = {
  doubao: {
    id: 'doubao',
    name: '豆包',
    loginUrl: 'https://www.doubao.com/chat/',
    sessionCookies: ['sessionid', 'passport_csrf_token'],
    loggedInSelectors: [
      // 登录后右上角出现头像 / 用户菜单；未登录时这里是“登录”按钮。
      '[class*="avatar"]',
      'header [class*="user"]'
    ],
    loggedOutSelectors: ['button:has-text("登录")', 'a:has-text("登录")']
  },
  jimeng: {
    id: 'jimeng',
    name: '即梦国内版',
    loginUrl: 'https://jimeng.jianying.com/',
    // 即梦的登录态就是 sessionid（另有 sessionid_ss / sid_tt 同源）。
    sessionCookies: ['sessionid', 'sessionid_ss'],
    loggedInSelectors: ['[class*="avatar"]', 'header [class*="user"]'],
    loggedOutSelectors: ['button:has-text("登录")', 'a:has-text("登录")']
  }
}

export function platformName(id: PlatformId): string {
  return PLATFORMS[id].name
}
