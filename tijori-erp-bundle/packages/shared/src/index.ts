export type JewelleryRateInput = {
  netMetalWeight: number
  ratePerGram: number
  makingCharges: number
  stoneValue: number
  otherCharges: number
  discount: number
  taxRate: number
  quantity?: number
}

export type JewelleryPriceBreakdown = {
  metalValue: number
  subtotalBeforeTax: number
  tax: number
  total: number
  perUnitTotal: number
  quantity: number
}

export type GoldBillBreakdown = {
  pureGoldWeight: number
  labourWeight: number
  otherTaxWeight: number
  billableWeight: number
  subtotal: number
  labourCharges: number
  otherTax: number
  total: number
}

export function calculatePureGoldWeight(netMetalWeight: number, purity: string): number {
  const purityText = purity.trim()
  const karatMatch = purityText.match(/^(\d+(?:\.\d+)?)\s*(?:k|kt|karat|carat)$/i)
  const purityValue = karatMatch ? Number(karatMatch[1]) / 24 : Number(purityText)
  if (!Number.isFinite(netMetalWeight) || netMetalWeight < 0 || !Number.isFinite(purityValue)) {
    throw new RangeError('Net weight and purity must be valid numbers')
  }

  const numericKarat = !karatMatch && Number.isInteger(purityValue) && purityValue >= 1 && purityValue <= 24
  const purityFraction = karatMatch || numericKarat
    ? (karatMatch ? purityValue : purityValue / 24)
    : purityValue > 1
      ? purityValue / 1000
      : purityValue
  if (purityFraction < 0 || purityFraction > 1) {
    throw new RangeError('Purity must be between 0 and 1000, or 0K to 24K')
  }

  return netMetalWeight * purityFraction
}

export function calculateGoldBill(input: {
  pureGoldWeight: number
  goldRatePer10g: number
  labourRate: number
  otherTaxRate: number
}): GoldBillBreakdown {
  const labourWeight = input.pureGoldWeight * input.labourRate
  const otherTaxWeight = input.pureGoldWeight * input.otherTaxRate
  const billableWeight = input.pureGoldWeight + labourWeight + otherTaxWeight
  const valuePerGram = input.goldRatePer10g / 10
  const roundCurrency = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100
  const subtotal = roundCurrency(input.pureGoldWeight * valuePerGram)
  const labourCharges = roundCurrency(labourWeight * valuePerGram)
  const otherTax = roundCurrency(otherTaxWeight * valuePerGram)

  return {
    pureGoldWeight: input.pureGoldWeight,
    labourWeight,
    otherTaxWeight,
    billableWeight,
    subtotal,
    labourCharges,
    otherTax,
    total: subtotal + labourCharges + otherTax,
  }
}

export function calculateJewelleryPrice(input: JewelleryRateInput): JewelleryPriceBreakdown {
  const quantity = Math.max(1, input.quantity ?? 1)
  const metalValue = input.netMetalWeight * input.ratePerGram
  const subtotalBeforeTax =
    metalValue + input.makingCharges + input.stoneValue + input.otherCharges - input.discount

  const tax = subtotalBeforeTax * input.taxRate
  const total = subtotalBeforeTax + tax

  return {
    metalValue,
    subtotalBeforeTax,
    tax,
    total,
    perUnitTotal: total / quantity,
    quantity,
  }
}

export function formatCurrency(value: number) {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(value)
}
