import type { FranchiseOnboardResult, FranchisePreviewPayload } from '@/api/zs/platform-org'
import type { FranchiseBrand } from '@/api/zs/brand-management'

export interface AreaNode {
  id: number
  name: string
  children?: AreaNode[]
}

export function toProvinceCityTree(tree: AreaNode[]): AreaNode[] {
  return tree.map((province) => ({
    id: province.id,
    name: province.name,
    children: (province.children || []).map((city) => ({ id: city.id, name: city.name }))
  }))
}

export interface FranchiseFormFields extends FranchisePreviewPayload {
  adminMobile?: string
  remark?: string
}

export function orderedFranchiseBrands(brands: FranchiseBrand[], requiredBrand?: FranchiseBrand) {
  const result = new Map<string, FranchiseBrand>()
  if (requiredBrand) result.set(requiredBrand.id, requiredBrand)
  for (const brand of brands) {
    if (!result.has(brand.id)) result.set(brand.id, brand)
  }
  return [...result.values()]
}

export function organizationBrandText(organization: {
  brand: string | null
  brands?: FranchiseBrand[]
}) {
  return organization.brands?.map((brand) => brand.name).join('、') || organization.brand || '未登记'
}

export function findAreaNames(
  tree: AreaNode[],
  path?: number[]
): { province: string; city: string } {
  const province = tree.find((node) => node.id === path?.[0])
  const city = province?.children?.find((node) => node.id === path?.[1])
  return { province: province?.name || '', city: city?.name || '' }
}

export function buildPreviewPayload(fields: FranchiseFormFields): FranchisePreviewPayload {
  return {
    brand: fields.brand.trim(),
    province: fields.province.trim(),
    city: fields.city.trim(),
    area: fields.area.trim(),
    adminName: fields.adminName.trim(),
    areaPinyin: fields.areaPinyin?.trim().toLowerCase() || undefined,
    ownerPinyin: fields.ownerPinyin?.trim().toLowerCase() || undefined
  }
}

export function resetOverrideWhenSourceChanges(
  previousSource: string,
  nextSource: string,
  override: string
): string {
  return previousSource === nextSource ? override : ''
}

export function createPreviewGenerationGuard() {
  let generation = 0
  return {
    next: () => ++generation,
    isCurrent: (requestGeneration: number) => requestGeneration === generation,
    invalidate: () => ++generation
  }
}

export const canLeaveFranchiseOnboard = (submitting: boolean) => !submitting

export function buildCredentialCopyText(
  result: Pick<
    FranchiseOnboardResult,
    'orgName' | 'ownerName' | 'loginName' | 'initialPassword' | 'reusedUser'
  >
): string {
  const lines = [
    `加盟商名称：${result.orgName}`,
    `老板姓名：${result.ownerName || '请在加盟商详情中核对'}`,
    `老板登录账号：${result.loginName}`
  ]
  if (result.reusedUser) {
    lines.push('密码：沿用原账号密码')
  } else {
    lines.push(
      `初始密码：${result.initialPassword || ''}`,
      '提示：初始密码仅本次交付，请在48小时内登录并修改；微信登录后初始密码失效'
    )
  }
  lines.push('使用方式：进入小程序，选择账号密码登录，输入以上完整老板登录账号；不要输入姓名或简称')
  return lines.join('\n')
}
