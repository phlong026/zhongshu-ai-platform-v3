import type { StaffAccountResult } from '@/api/platform/staff'

export const isRestrictedOwnerRole = (roleCode: string) =>
  ['boss', 'owner'].includes(roleCode.trim().toLowerCase())

export function buildStaffCredentialCopyText(
  result: Pick<
    StaffAccountResult,
    'name' | 'orgName' | 'loginName' | 'initialPassword' | 'reusedUser'
  >,
  boss = false
): string {
  const person = boss ? '老板' : '员工'
  const lines = [
    `${person}独立账号：${result.name}`,
    `所属门店：${result.orgName}`,
    `${person}登录账号：${result.loginName}`
  ]
  if (result.reusedUser) {
    lines.push('密码：沿用原账号密码；也可使用小程序官方微信手机号授权登录')
  } else {
    lines.push(
      `初始密码：${result.initialPassword || ''}`,
      '提示：初始密码仅本次交付，48小时内登录并改密；微信登录后初始密码失效'
    )
  }
  lines.push(`小程序登录时请输入以上完整账号，不要使用姓名或简称；仅供${person}本人使用`)
  return lines.join('\n')
}
