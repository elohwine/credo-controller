/**
 * What a purchase order or an HSS invoice says, read from the document itself.
 *
 * Two layouts are known, both learned from the documents the jobs mailbox actually receives:
 *  - Lidl's purchase order, one field a line: "Order No.:", "Warehouse No.", "Type", "Model",
 *    "Problem Type", "Order Info", "Delivery Address", "Contact:", "Phone:".
 *  - HSS ProService's invoice: "CUSTOMER O/N ST00-1577", "CUSTOMER REF", "HSS ACCOUNT NUMBER",
 *    "SITE ADDRESS", and a goods line of "code description quantity price".
 * A document in any other layout, or one with no text layer, is left unread. Nothing is guessed.
 */
/** unpdf is ESM-only; a static import would be compiled to require() and fail to load. */
type Unpdf = {
  extractText: (data: unknown, options?: { mergePages?: boolean }) => Promise<{ text: string | string[] }>
  getDocumentProxy: (data: Uint8Array) => Promise<unknown>
}

const loadUnpdf = (): Promise<Unpdf> => new Function('return import("unpdf")')()

export interface PoLine {
  description: string
  quantity?: string
  amount?: string
}

export interface PoDocument {
  kind: 'lidl_po' | 'hss_invoice'
  /** "Type - Model - Problem Type - Order No", then the document's own words about the work. */
  description: string
  poNumber?: string
  /** The store the document names: "GB2007" and "ST00-1577" are both store numbers. */
  storeNumber?: string
  siteAddress?: string
  siteContactName?: string
  siteContactPhone?: string
  customerName?: string
  accountNumber?: string
  /** What was supplied or hired, one line each. */
  lines?: PoLine[]
  /** The file the values were read from, so a field can say where it came from. */
  source: string
}

const tidy = (value: string | undefined): string | undefined => {
  const text = String(value || '').replace(/\s+/g, ' ').trim()
  return text || undefined
}

/** "GB2007" and "ST00-1577" both name a store; the store is the number without its leading zeros. */
export function storeNumberOf(value: string | undefined): string | undefined {
  const match = String(value || '').match(/(?:GB|ST)\s*0*-?\s*(\d{1,6})/i)
  if (!match) return undefined
  return match[1].replace(/^0+(?=\d)/, '')
}

/** The text a PDF carries, one line per visual line. Empty when the document is a scan or cannot be read. */
export async function pdfText(bytes: Buffer): Promise<string> {
  try {
    const { extractText, getDocumentProxy } = await loadUnpdf()
    const doc = await getDocumentProxy(new Uint8Array(bytes))
    const text = (await extractText(doc, { mergePages: true })).text
    const joined = Array.isArray(text) ? text.join('\n') : text || ''
    return joined.replace(/[ \t]+/g, ' ').trim()
  } catch {
    return ''
  }
}

/**
 * Reads a document the jobs mailbox kept. A PDF whose layout is known comes back filled in;
 * anything else, including a PDF with no text, comes back undefined.
 */
export async function readPoDocument(bytes: Buffer, filename: string, mediaType?: string): Promise<PoDocument | undefined> {
  if (mediaType && mediaType !== 'application/pdf' && !/\.pdf$/i.test(filename)) return undefined
  if (!mediaType && !/\.pdf$/i.test(filename) && bytes.slice(0, 5).toString() !== '%PDF-') return undefined
  const text = await pdfText(bytes)
  if (text.length < 40) return undefined
  return readLidlPurchaseOrder(text, filename) || readHssInvoice(text, filename)
}

/** The words after the first label in the list, up to the line that carries the next known label. */
function blockAfter(lines: string[], labels: string[], stops: string[]): string | undefined {
  const start = lines.findIndex((line) => labels.some((label) => line.toLowerCase().startsWith(label)))
  if (start < 0) return undefined
  const collected: string[] = []
  const sameLine = lines[start].replace(new RegExp(`^(${labels.join('|')})[:.]?\\s*`, 'i'), '')
  // A label can share its line with the next one: "Walls Model" is the Type "Walls".
  const cutAt = stops
    .map((stop) => sameLine.toLowerCase().indexOf(stop))
    .filter((at) => at > 0)
    .sort((a, b) => a - b)[0]
  collected.push(cutAt ? sameLine.slice(0, cutAt) : sameLine)
  for (const line of lines.slice(start + 1)) {
    const lower = line.toLowerCase()
    if (stops.some((stop) => lower.startsWith(stop))) break
    // A label with nothing after it ("Model" on its own line) is the next field, not part of this one.
    if (stops.some((stop) => lower === stop.trim())) break
    collected.push(line)
  }
  return tidy(collected.join(' '))
}

const LID_STOPS = [
  'order no', 'warehouse no', 'fault no', 'type ', 'model ', 'manufacturer', 'problem type', 'order info',
  'delivery address', 'invoice address', 'benefit recipient', 'target date', 'contact:', 'phone:', 'mail address',
  'operational costs', 'avoidable costs', 'page ',
]

/** Lidl's purchase order. The description is "Type - Model - Problem Type - Order No", then the order's own words. */
export function readLidlPurchaseOrder(text: string, source: string): PoDocument | undefined {
  const flat = text.replace(/\s+/g, ' ')
  if (!/Order No\.?:/.test(flat) || !/Warehouse No\.?/.test(flat)) return undefined
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean)
  const order = /Order No\.?:\s*(\d{6,})/.exec(flat)
  const warehouse = /Warehouse No\.?\s*((?:GB|ST)\s*0*-?\s*\d{1,6})/i.exec(flat)
  const type = blockAfter(lines, ['type'], LID_STOPS.filter((stop) => stop !== 'type '))
  const model = blockAfter(lines, ['model'], LID_STOPS.filter((stop) => stop !== 'model '))
  const problem = blockAfter(lines, ['problem type'], LID_STOPS.filter((stop) => stop !== 'problem type'))
  // "Lidl hereby order your services..." is the standard terms, not the fault.
  const info = blockAfter(lines, ['order info'], [
    ...LID_STOPS.filter((stop) => stop !== 'order info'),
    'lidl hereby',
  ])
  const contact = /Contact:\s*([A-Z][A-Za-z.'\-]+(?:\s+[A-Z][A-Za-z.'\-]+){0,3})(?=\s+Phone\b|\s+Mail\b|$)/.exec(flat)
  const phone = /Phone:\s*([\d ]{8,16})/.exec(flat)
  const delivery = blockAfter(lines, ['delivery address'], LID_STOPS.filter((stop) => stop !== 'delivery address'))

  const parts = [type, model, problem].filter((part): part is string => Boolean(part && !/^(n\/?a|description in bo required)$/i.test(part)))
  const orderNo = order?.[1]
  const headline = [...parts, orderNo].filter(Boolean).join(' - ')
  const description = [headline, info].filter(Boolean).join('. ')
  if (!description) return undefined

  return {
    kind: 'lidl_po',
    description: description.slice(0, 4000),
    poNumber: orderNo,
    storeNumber: storeNumberOf(warehouse?.[1]),
    siteAddress: tidy(delivery?.replace(/^Lidl Store\s*/i, '')),
    siteContactName: tidy(contact?.[1]),
    siteContactPhone: phone?.[1]?.replace(/\s/g, ''),
    source,
  }
}

/** HSS ProService's invoice. "CUSTOMER O/N ST00-1577" names the store as 1577. */
export function readHssInvoice(text: string, source: string): PoDocument | undefined {
  const flat = text.replace(/\s+/g, ' ')
  if (!/CUSTOMER O\/N/i.test(flat) || !/HSS ACCOUNT NUMBER/i.test(flat)) return undefined
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean)
  const customerOrder = /CUSTOMER O\/N\s*((?:ST|GB)\s*0*-?\s*\d{1,6})/i.exec(flat)
  const account = /HSS ACCOUNT NUMBER\s*([A-Z]{2}\d{3,6})/i.exec(flat)
  const invoiceNo = /INVOICE\s*NUMBER\s*(\d{5,})/i.exec(flat)
  const site = blockAfter(lines, ['site address'], ['invoice date', 'customer', 'period', 'hss '])
  const customer = blockAfter(lines, ['customer ref'], ['site address', 'invoice date', 'customer o'])
  const linesOfGoods = hssLines(lines)
  const store = storeNumberOf(customerOrder?.[1])
  const supplied = linesOfGoods.map((line) => line.description).slice(0, 4).join('; ')
  const description = [
    invoiceNo ? `HSS invoice ${invoiceNo[1]}` : 'HSS invoice',
    store ? `for store ${store}` : undefined,
    supplied ? `Supplying ${supplied}` : undefined,
  ]
    .filter(Boolean)
    .join('. ')
  return {
    kind: 'hss_invoice',
    description: description.slice(0, 4000),
    poNumber: customerOrder?.[1]?.replace(/\s/g, '').toUpperCase(),
    storeNumber: store,
    siteAddress: site,
    customerName: customer,
    accountNumber: account?.[1]?.toUpperCase(),
    ...(linesOfGoods.length ? { lines: linesOfGoods } : {}),
    source,
  }
}

/** A goods line is "code description quantity unit-price …", printed before the column headings. */
function hssLines(lines: string[]): PoLine[] {
  const linesOfGoods: PoLine[] = []
  for (const line of lines) {
    if (/^invoice\b/i.test(line)) break
    const found = /^(\d{3,8})\s+([A-Z][A-Z0-9 /(),.'\-]{3,80}?)\s+(\d+(?:\.\d+)?)\s+([\d,.]+)\s+[\d,.]+\s+[\d.]+$/.exec(line)
    const description = tidy(found?.[2])
    if (found && description) linesOfGoods.push({ description, quantity: found[3], amount: found[4] })
  }
  return linesOfGoods.slice(0, 20)
}
