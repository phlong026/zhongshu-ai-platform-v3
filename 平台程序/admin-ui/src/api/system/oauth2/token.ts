import request from '@/config/axios'

// [审计 raw/02 补充] 后端不再返回 accessToken/refreshToken 原文（监控页只需元数据，强退按 id）
export interface OAuth2TokenVO {
  id: number
  userId: number
  userType: number
  clientId: string
  createTime: Date
  expiresTime: Date
}

// 查询 token列表
export const getAccessTokenPage = (params: PageParam) => {
  return request.get({ url: '/system/oauth2-token/page', params })
}

// 按 id 强制下线（后端按编号定位令牌，调用方无需持有令牌原文）
export const deleteAccessTokenById = (id: number) => {
  return request.delete({ url: '/system/oauth2-token/delete-id?id=' + id })
}
