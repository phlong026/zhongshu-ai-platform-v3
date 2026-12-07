export function cashYuan(value: string | number | null | undefined): string {
  if (value == null || !/^-?\d+$/.test(String(value))) return '—'
  const sign = String(value).startsWith('-') ? '-' : ''
  const digits = String(value).replace(/^-/, '').padStart(3, '0')
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return sign + whole + '.' + digits.slice(-2)
}
