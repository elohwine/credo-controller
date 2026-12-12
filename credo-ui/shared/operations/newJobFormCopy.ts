/**
 * Labels, helpers and placeholders for New job on the website and the phone.
 * One place so the two forms stay aligned and do not repeat the same fact in
 * the subtitle, a description and a placeholder.
 */
export const NEW_JOB_COPY = {
  subtitle: 'Create a job and send it to the worker.',
  /** Unique process note under the form (not repeated in the subtitle). */
  footer: 'Payment after close is released by the person chosen under Who does what.',

  specialInstructions: {
    label: 'Special instructions',
    placeholder: 'e.g. Fix window leak, Block B',
  },
  orderType: {
    label: 'Order type',
    // Option labels already spell out Reactive and PPM — no description.
  },
  poNumber: {
    label: 'PO number',
    placeholder: 'e.g. PO-2026-004',
  },
  branch: {
    label: 'Branch',
    placeholder: 'e.g. Wednesbury',
  },
  problemType: {
    label: 'Problem type',
    placeholder: 'Search types',
  },
  contact: {
    label: 'Pick the client from contacts',
    description: 'Fills name, mobile and store.',
  },
  customer: {
    label: 'Customer',
    placeholder: 'Client or store name',
  },
  address: {
    label: 'Address',
    placeholder: 'Street, town, postcode',
  },
  clientPhone: {
    label: 'Client mobile number',
    description: 'Bill and quote texts go here.',
  },
  bookedFor: {
    label: 'Booked for',
  },
  amount: {
    label: 'Amount to invoice the client',
    // When the bill goes out is process detail — not repeated here.
  },
  workerPayout: {
    label: 'Worker payout (optional)',
    description: 'For a subcontractor or per-job worker. Leave empty for salaried staff.',
    placeholder: '0.00',
  },
  assignee: {
    label: 'Who goes out',
    // Proximity list already says who is close — no description.
  },
  hiddenWork: {
    label: 'Also photograph hidden work',
    description: 'Mid-job photo of work that will be covered up (wiring, pipework).',
  },
  store: {
    label: 'Store',
    description: 'Jobs, quotes and invoices for this store stay together.',
    placeholder: 'Store number, name or postcode',
  },
  van: {
    label: 'Van',
    // Placeholder carries the empty / choose state — no description.
  },
  paymentPlan: {
    label: 'How will the client pay?',
    // Option labels are enough; instalment timing is clear from the extra fields.
  },
  files: {
    title: 'Photos and documents',
    help: (maxFiles: number) =>
      `PO, PPM schedule or site photo. Goes on Job created. Photos and PDFs, up to ${maxFiles}, 8 MB each.`,
  },
  invoice: {
    sheetHelp: (label: string) =>
      `Already invoiced in ${label}? Add the number and PDF now, or later on the job.`,
    numberPlaceholder: 'e.g. INV-0042',
  },
  checker: {
    label: 'Who checks the work',
    description: 'Reviews the finished work. Not the person who does the job.',
  },
} as const
