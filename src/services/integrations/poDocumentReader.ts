/**
 * What a purchase order or an HSS invoice says, read from the document itself.
 *
 * Three layouts are known, each learned from the documents the jobs mailbox actually receives:
 *  - Lidl's purchase order, one field a line: "Order No.:", "Warehouse No.", "Type", "Model",
 *    "Problem Type", "Order Info", "Delivery Address", "Contact:", "Phone:".
 *  - Lidl's later purchase order: "Order 2002839641 from 02.12.2026", the store on its own line
 *    ("GB1357"), the execution address under that, and a "Description" line for the fault.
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

/** One thing the job needs before the worker can start, as the order words it. */
export interface PoMaterial {
  text: string
  quantity?: string
}

export interface PoDocument {
  kind: 'lidl_po' | 'hss_invoice'
  /** The Order Info: the fault in the sender's words. The type and model are used only when the order says nothing. */
  description: string
  poNumber?: string
  /** The store the document names: "GB2007" and "ST00-1577" are both store numbers. */
  storeNumber?: string
  siteAddress?: string
  siteContactName?: string
  siteContactPhone?: string
  customerName?: string
  accountNumber?: string
  /** The supplier's own invoice number, when the document is an invoice. */
  invoiceNumber?: string
  /** What the invoice asks to be paid, when it prints a total. */
  amount?: number
  /** What was supplied or hired, one line each. */
  lines?: PoLine[]
  /** The order's Type ("Signage") and Model ("Informative signage (signs, vinyls etc.)"). */
  jobType?: string
  jobModel?: string
  /** What the order says is wrong, as its Problem Type. */
  problemType?: string
  /** The Order Info in full: what the worker is asked to do. */
  instructions?: string
  /** The order's own scope line ("Operational Costs - Entrance Mat Repair Only"). */
  scopeNote?: string
  /** What the order says is needed, read from its words. The office can correct the list. */
  requiredMaterials?: PoMaterial[]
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
  return readLidlPurchaseOrder(text, filename) || readLidlCommissionOrder(text, filename) || readHssInvoice(text, filename)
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


const PLACEHOLDER = /^(n\/?a|none|description in bo required|other|-+)$/i

/** Things a job is done with. A sentence naming one of these, or a quantity, is a material. */
const MATERIAL_WORDS = new RegExp(
  '\\b(signs?|signage|vinyls?|stickers?|decals?|posters?|banners?|lettering|panels?|boards?|posts?|poles?|brackets?|' +
    'fixings?|screws?|bolts?|nuts?|rawl|anchors?|adhesive|sealant|silicone|paint|primer|tiles?|glass|glazing|mirrors?|' +
    'doors?|handles?|locks?|hinges?|mats?|matting|cables?|lights?|lamps?|bulbs?|tubes?|pipes?|taps?|plates?|frames?|' +
    'laminate|timber|plywood|plasterboard|gates?|shelf|shelves|trims?|skirting|filler|castors?|wheels?|seals?|strips?)\\b',
  'i',
)
const QUANTITY = /(?:\bx\s?(\d{1,3})\b|\b(\d{1,3})\s?x\b|\b(\d{1,3})\s?(?:no|nr|pcs|pieces|off)\b|^(\d{1,3})\s+(?=[a-z]))/i
/** A sentence that only says to take something away or look at it does not need materials. */
const NOT_SUPPLY = /^(?:to\s+|please\s+)?(?:remove|dispose|scrap|clear|clean|inspect|attend|check|investigate|survey)\b/i
const DOES_SUPPLY = /\b(?:replace|supply|fit|install|provide|renew|new)\b/i

/**
 * What an order says the job needs, one entry each: the parts of its words that name a material or
 * give a quantity. It never invents: text with neither gives an empty list, and the office adds
 * or corrects items on the job's Brief.
 */
export function materialsFromText(text: string | undefined): PoMaterial[] {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  if (!clean) return []
  const parts = clean
    .split(/[.;\n]|,(?![^()]*\))|\s+\band\b\s+|\s+\bplus\b\s+|\s+\bwith\b\s+/i)
    .map((part) => part.trim())
    .filter(Boolean)
  const found: PoMaterial[] = []
  for (const raw of parts) {
    if (raw.length < 3 || raw.length > 160) continue
    if (NOT_SUPPLY.test(raw) && !DOES_SUPPLY.test(raw)) continue
    const quantity = QUANTITY.exec(raw)
    // A fault ("tap is dripping") names a thing but asks for nothing: it needs a count or a verb that brings something.
    if (!quantity && !(MATERIAL_WORDS.test(raw) && DOES_SUPPLY.test(raw))) continue
    const text = raw.replace(/^(?:to\s+|please\s+|also\s+)/i, '').replace(/[\s:\-]+$/, '')
    if (!text || found.some((item) => item.text.toLowerCase() === text.toLowerCase())) continue
    const count = quantity?.[1] || quantity?.[2] || quantity?.[3] || quantity?.[4]
    found.push({ text, ...(count ? { quantity: count } : {}) })
  }
  return found.slice(0, 20)
}

/** The order's "Operational Costs - ..." line: the scope the contract allows. */
function scopeNoteOf(lines: string[]): string | undefined {
  const line = lines.find((item) => /^operational costs\b/i.test(item))
  return tidy(line?.replace(/^operational costs\s*[-:–]?\s*/i, ''))
}

/** Lidl's purchase order. The description is the Order Info (the fault). The type and model are only a fallback. */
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
  const fault = info && !/^(n\/?a|none|description in bo required)$/i.test(info) ? info : ''
  // "Order Info damage" with "Problem Type Kitchen cupboards damaged" is the longer line.
  // A real short fault ("drains blocked") is kept: it is not one word inside the problem type.
  const oneWord = Boolean(fault) && fault.split(/\s+/).length === 1
  const clearer =
    oneWord && problem && problem.length > fault.length + 8 && problem.toLowerCase().includes(fault.toLowerCase())
      ? problem
      : ''
  const description = clearer || fault || headline
  if (!description) return undefined

  return {
    kind: 'lidl_po',
    description: description.slice(0, 4000),
    poNumber: orderNo,
    storeNumber: storeNumberOf(warehouse?.[1]),
    siteAddress: tidy(delivery?.replace(/^Lidl Store\s*/i, '')),
    siteContactName: tidy(contact?.[1]),
    siteContactPhone: phone?.[1]?.replace(/\s/g, ''),
    ...briefOf({ type, model, problem, info: fault, scope: scopeNoteOf(lines) }),
    source,
  }
}

/** The Type, Model, problem and instructions of an order, leaving out the placeholders a form prints. */
function briefOf(input: { type?: string; model?: string; problem?: string; info?: string; scope?: string }): Partial<PoDocument> {
  const real = (value?: string) => (value && !PLACEHOLDER.test(value.trim()) ? value.trim().slice(0, 300) : undefined)
  const instructions = input.info ? input.info.slice(0, 4000) : undefined
  const requiredMaterials = materialsFromText([instructions, real(input.problem)].filter(Boolean).join('. '))
  return {
    ...(real(input.type) ? { jobType: real(input.type) } : {}),
    ...(real(input.model) ? { jobModel: real(input.model) } : {}),
    ...(real(input.problem) ? { problemType: real(input.problem) } : {}),
    ...(instructions ? { instructions } : {}),
    ...(input.scope ? { scopeNote: input.scope.slice(0, 300) } : {}),
    requiredMaterials,
  }
}

/**
 * Older jobs stored "Type - Model - order number. the fault". The card shows the fault.
 * Returns nothing when the stored words are already the fault, or too short to be one.
 */
export function poFaultDescription(stored: string | undefined): string | undefined {
  const text = String(stored || '').replace(/\s+/g, ' ').trim()
  const match = / - \d{6,}\.\s+(.+)$/.exec(text)
  const fault = match?.[1]?.trim()
  if (!fault || fault.length < 12 || fault === text) return undefined
  return fault.slice(0, 4000)
}

/**
 * Lidl's later purchase order. The fault is the Description line (and the lines under it).
 * The cover letter ("We hereby commission you to carry out the repair") is not the fault.
 * Learned from order 2002839641: the store is a line of its own ("GB1357") and the address
 * follows it, up to the country.
 */
export function readLidlCommissionOrder(text: string, source: string): PoDocument | undefined {
  if (!/purchase order/i.test(text)) return undefined
  const order = /Order\s+(\d{6,})\s+from\s+\d{2}\.\d{2}\.\d{4}/i.exec(text.replace(/\s+/g, ' '))
  if (!order) return undefined
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean)
  const start = lines.findIndex((line) => /^description\b/i.test(line))
  if (start < 0) return undefined
  const fault: string[] = []
  const first = lines[start].replace(/^description\s*[:\-]?\s*/i, '')
  if (first) fault.push(first)
  for (const line of lines.slice(start + 1)) {
    if (/^(email sent\b|photos?\b|seite\b|page\b)/i.test(line) || /^\d{2}\.\d{2}\.\d{4}$/.test(line)) break
    fault.push(line)
  }
  const description = tidy(fault.join('. '))
  if (!description || description.length < 12) return undefined
  const storeLine = lines.findIndex((line) => /^(?:GB|ST)\s*0*-?\s*\d{1,6}$/i.test(line))
  const address: string[] = []
  if (storeLine >= 0) {
    for (const line of lines.slice(storeLine + 1)) {
      if (/^\d{2}\.\d{2}\.\d{4}$/.test(line) || /^description\b/i.test(line)) break
      if (/^united kingdom$/i.test(line)) break
      address.push(line)
    }
  }
  return {
    kind: 'lidl_po',
    description: description.slice(0, 4000),
    poNumber: order[1],
    storeNumber: storeNumberOf(storeLine >= 0 ? lines[storeLine] : undefined),
    siteAddress: tidy(address.join(', ')),
    ...briefOf({
      model: /^Model:\s*(.+)$/im.exec(text)?.[1],
      problem: problemTypeLine(lines),
      info: description,
    }),
    source,
  }
}

/** The line under a lone "Problem type" heading. */
function problemTypeLine(lines: string[]): string | undefined {
  const at = lines.findIndex((line) => /^problem type$/i.test(line))
  return at >= 0 ? lines[at + 1] : undefined
}

/** HSS ProService's invoice. "CUSTOMER O/N ST00-1577" names the store as 1577. */
export function readHssInvoice(text: string, source: string): PoDocument | undefined {
  const flat = text.replace(/\s+/g, ' ')
  if (!/CUSTOMER O\/N/i.test(flat) || !/HSS ACCOUNT NUMBER/i.test(flat)) return undefined
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean)
  const customerOrder = /CUSTOMER O\/N\s*((?:ST|GB)\s*0*-?\s*\d{1,6})/i.exec(flat)
  const account = /HSS ACCOUNT NUMBER\s*([A-Z]{2}\d{3,6})/i.exec(flat)
  const invoiceNo = /INVOICE\s*NUMBER\s*(\d{5,})/i.exec(flat)
  const total = /TOTAL AMOUNT DUE\s*£?\s*([\d,]+\.\d{2})/i.exec(flat)
  const amount = total ? Number(total[1].replace(/,/g, '')) : undefined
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
  const requiredMaterials = linesOfGoods
    .map((line) => ({
      text: line.description,
      ...(line.quantity ? { quantity: String(line.quantity) } : {}),
    }))
    .filter((item) => item.text)
    .slice(0, 20)
  return {
    kind: 'hss_invoice',
    description: description.slice(0, 4000),
    poNumber: customerOrder?.[1]?.replace(/\s/g, '').toUpperCase(),
    storeNumber: store,
    siteAddress: site,
    customerName: customer,
    accountNumber: account?.[1]?.toUpperCase(),
    invoiceNumber: invoiceNo?.[1],
    ...(amount && amount > 0 ? { amount } : {}),
    ...(linesOfGoods.length ? { lines: linesOfGoods } : {}),
    ...(requiredMaterials.length ? { requiredMaterials } : {}),
    source,
  }
}

/**
 * A goods line leads with its code. A sale is "code description quantity price …".
 * A hire is "code description quantity period rate Week …", with the size in the description.
 */
function hssLines(lines: string[]): PoLine[] {
  const linesOfGoods: PoLine[] = []
  for (const line of lines) {
    const hire = /^(\d{3,8})\s+(.+?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+([\d,]+\.\d{2})\s+(?:week|day|month|hour)s?\b/i.exec(line)
    const sale = /^(\d{3,8})\s+(.+?)\s+(\d+(?:\.\d+)?)\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})\s+[\d.]+$/.exec(line)
    const found = hire || sale
    const description = tidy(found?.[2])
    if (!found || !description || !/[A-Za-z]/.test(description)) continue
    linesOfGoods.push({ description, quantity: found[3], amount: hire ? hire[5] : sale![4] })
  }
  return linesOfGoods.slice(0, 20)
}
