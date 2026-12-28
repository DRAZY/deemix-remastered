// UPC-A and EAN/GTIN may differ only by leading zeroes. Keep the release
// identity conservative: no missing, placeholder or non-numeric barcode matches.
export function normalizeAlbumBarcode(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const digits = String(value).trim()
  if (!/^(?:\d{8}|\d{12,14})$/.test(digits) || /^0+$/.test(digits)) return undefined
  return digits.padStart(14, '0')
}
