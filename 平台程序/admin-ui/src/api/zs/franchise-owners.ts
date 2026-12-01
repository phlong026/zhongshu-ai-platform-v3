import request from '@/config/axios'
import type { PlatformId } from '@/utils/platformIdentity'
import type { OrganizationAccount } from '@/api/zs/platform-org'

export interface FranchiseBossAccount {
  userId: string
  name: string
  mobile: string
  loginName: string
  primary: boolean
  active: boolean
  userActive: boolean
}

const directory = (orgId: PlatformId) => '/platform/org/directory/' + encodeURIComponent(orgId)

export const getFranchiseBossAccounts = (orgId: PlatformId) =>
  request.get<FranchiseBossAccount[]>({ url: directory(orgId) + '/boss-accounts' })

export const setFranchiseBossStatus = (
  orgId: PlatformId,
  userId: string,
  data: { active: boolean; reason: string; requestKey: string }
) =>
  request.put({
    url: directory(orgId) + '/boss-accounts/' + encodeURIComponent(userId) + '/status',
    data,
    silentError: true,
    preserveBusinessError: true
  })

export const getFranchiseBossAccount = (orgId: PlatformId, userId: string) =>
  request.get<OrganizationAccount>({
    url: directory(orgId) + '/account/users/' + encodeURIComponent(userId),
    silentError: true,
    preserveBusinessError: true
  })

export const resetFranchiseBossPassword = (
  orgId: PlatformId,
  userId: string,
  data: { password: string; confirmedName: string; reason: string; requestKey: string }
) =>
  request.post({
    url: directory(orgId) + '/account/users/' + encodeURIComponent(userId) + '/reset-password',
    data,
    silentError: true,
    preserveBusinessError: true
  })
