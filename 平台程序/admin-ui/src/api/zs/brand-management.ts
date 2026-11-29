import request from '@/config/axios'

export interface FranchiseBrand {
  id: string
  name: string
}

const brands = '/platform/org/brands'

export const getFranchiseBrands = (params: {
  keyword?: string
  pageNo: number
  pageSize: number
}): Promise<{ list: FranchiseBrand[]; total: number }> => request.get({ url: brands, params })

export const getFranchiseBrand = (brandId: string): Promise<FranchiseBrand> =>
  request.get({ url: `${brands}/${encodeURIComponent(brandId)}` })

export const createFranchiseBrand = (name: string): Promise<FranchiseBrand> =>
  request.post({ url: brands, data: { name } })
