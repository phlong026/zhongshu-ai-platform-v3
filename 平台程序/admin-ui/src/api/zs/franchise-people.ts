import request from '@/config/axios'
import type { PostTemplate, StaffAccountResult, Team } from '@/api/platform/staff'
import type { PlatformId } from '@/utils/platformIdentity'

const directory = '/platform/org/directory'

export const getFranchiseMemberOptions = (orgId: PlatformId) =>
  request.get<{ roles: PostTemplate[]; teams: Team[] }>({
    url: `${directory}/${orgId}/member-options`
  })

export const createFranchiseMember = (
  orgId: PlatformId,
  data: { name: string; mobile: string; roleCode: string; teamId?: PlatformId }
): Promise<StaffAccountResult> =>
  request.post({ url: `${directory}/${orgId}/member-accounts`, data })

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
