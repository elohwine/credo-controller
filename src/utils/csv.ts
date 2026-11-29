/** A cell a spreadsheet would run as a formula starts with a quote instead. A plain number (also negative) stays a number. */
export function csvCell(value: unknown): string {
  let text = value === undefined || value === null ? '' : String(value)
  if (/^[=+\-@\t\r]/.test(text) && !/^-\d+(\.\d+)?$/.test(text)) text = `'${text}`
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** A CSV file Excel opens cleanly: BOM, CRLF, every cell through `csvCell`. */
export function toCsv(header: string[], rows: unknown[][]): string {
  const lines = rows.map((row) => row.map(csvCell).join(','))
  return `\uFEFF${[header.map(csvCell).join(','), ...lines].join('\r\n')}\r\n`
}

/** Sends a CSV download from a tsoa route (`request.res`). Returns the text for callers without a response. */
export function sendCsv(request: unknown, filename: string, csv: string): string {
  const res = (request as { res?: any })?.res
  if (res) {
    res.status(200)
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', `attachment; filename="${filename.replace(/[^\w.-]/g, '_')}"`)
    res.send(csv)
  }
  return csv
}

/** A money figure for a CSV: plain number, two decimals, no currency sign (a leading minus is kept). */
export function csvMoney(value: number): string {
  return (Math.round(value * 100) / 100).toFixed(2)
}
