import request from '@/config/axios'
import type { HandoverItem, HandoverResult } from '@/api/platform/staff'
import type { PlatformId } from '@/utils/platformIdentity'

export interface MemberCandidate {
  userId: string
  name: string
  mobile: string | null
  username: string
}

export interface MemberAppointment {
  postId: string
  userId: string
  roleCode: string
  roleName: string
  teamId: string | null
  teamName: string | null
  manageable: boolean
}

export interface MemberHandoverCandidate {
  userId: string
  name: string
  roleCode: string
  roleName: string
  teamId: string | null
  teamName?: string | null
}

export interface MemberHandoverPreview {
  items: HandoverItem[]
  candidatesByDomain: Record<string, MemberHandoverCandidate[]>
}

const directory = (orgId: PlatformId) => `/platform/org/directory/${encodeURIComponent(orgId)}`
const localErrors = { silentError: true, preserveBusinessError: true }

export const getMemberCandidates = (
  orgId: PlatformId,
  keyword: string,
  platformGeneration: number
) =>
  request.get<MemberCandidate[]>({
    url: `${directory(orgId)}/member-candidates`,
    params: { keyword },
    platformGeneration,
    ...localErrors
  })

export const getMemberAppointments = (
  orgId: PlatformId,
  userId: string,
  platformGeneration: number
) =>
  request.get<MemberAppointment[]>({
    url: `${directory(orgId)}/member-appointments`,
    params: { userId },
    platformGeneration,
    ...localErrors
  })

export const updateMemberAppointment = (
  orgId: PlatformId,
  postId: string,
  data: { roleCode: string; teamId: PlatformId | null },
  platformGeneration: number
) =>
  request.put({
    url: `${directory(orgId)}/member-appointments/${encodeURIComponent(postId)}`,
    data,
    platformGeneration,
    ...localErrors
  })

export const revokeMemberAppointment = (
  orgId: PlatformId,
  postId: string,
  platformGeneration: number
) =>
  request.delete({
    url: `${directory(orgId)}/member-appointments/${encodeURIComponent(postId)}`,
    platformGeneration,
    ...localErrors
  })

export const getMemberHandoverPreview = (
  orgId: PlatformId,
  userId: string,
  platformGeneration: number
) =>
  request.get<MemberHandoverPreview>({
    url: `${directory(orgId)}/member-handover-preview`,
    params: { userId },
    platformGeneration,
    ...localErrors
  })

export const handoverMember = (
  orgId: PlatformId,
  data: { fromUserId: string; receivers: Record<string, string> },
  platformGeneration: number
) =>
  request.post<HandoverResult>({
    url: `${directory(orgId)}/member-handover`,
    data,
    platformGeneration,
    ...localErrors
  })
