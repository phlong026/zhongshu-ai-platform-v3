import request from '@/config/axios'
import type { PostTemplate, StaffAccountResult, Team } from '@/api/platform/staff'
import type { PlatformId } from '@/utils/platformIdentity'

const directory = '/platform/org/directory'

export const getFranchiseMemberOptions = (orgId: PlatformId, platformGeneration?: number) =>
  request.get<{ roles: MemberRoleOption[]; teams: Team[] }>({
    url: `${directory}/${orgId}/member-options`,
    platformGeneration,
    silentError: true,
    preserveBusinessError: true
  })

export type MemberRoleOption = PostTemplate & { roleName?: string }

export const createFranchiseMember = (
  orgId: PlatformId,
  data: (
    | { userId: string; name?: never; mobile?: never }
    | { name: string; mobile: string; createNew: true; userId?: never }
  ) & { roleCode: string; teamId?: PlatformId },
  platformGeneration?: number
): Promise<StaffAccountResult> =>
  request.post({
    url: `${directory}/${orgId}/member-accounts`,
    data,
    platformGeneration,
    silentError: true,
    preserveBusinessError: true
  })

export const createFranchiseBoss = (
  orgId: PlatformId,
  data: { userId: string; name?: never; mobile?: never } | { name: string; mobile: string; userId?: never },
  platformGeneration?: number
): Promise<StaffAccountResult> =>
  request.post({
    url: `${directory}/${encodeURIComponent(orgId)}/boss-accounts`,
    data,
    platformGeneration,
    silentError: true,
    preserveBusinessError: true
  })

export const updateFranchiseMemberMobile = (
  orgId: PlatformId,
  userId: string,
  mobile: string,
  expectedMobile: string
): Promise<boolean> =>
  request.put({
    url: `${directory}/${encodeURIComponent(orgId)}/members/${encodeURIComponent(userId)}/mobile`,
    data: { mobile, expectedMobile },
    silentError: true,
    preserveBusinessError: true
  })

export interface FranchiseCustomer {
  id: string
  name: string
  phone: string
  wechat: string | null
  summary: string | null
  status: string
  revision: string | number
}

export interface FranchiseCustomerUpdate {
  name: string
  wechat: string
  summary: string
  revision: FranchiseCustomer['revision']
  requestKey: string
  reason: 'PROFILE_CORRECTION' | 'CUSTOMER_REQUEST'
}

export const getFranchiseCustomers = (
  orgId: PlatformId,
  params: { keyword?: string; pageNo: number; pageSize: number }
): Promise<{ list: FranchiseCustomer[]; total: number }> =>
  request.get({ url: `${directory}/${orgId}/customers`, params })

export const updateFranchiseCustomer = (
  orgId: PlatformId,
  id: string,
  data: FranchiseCustomerUpdate
): Promise<FranchiseCustomer> =>
  request.put({ url: `${directory}/${orgId}/customers/${encodeURIComponent(id)}`, data })
