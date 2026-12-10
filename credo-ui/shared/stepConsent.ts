/**
 * The consent line a person ticks before sharing a card for a step. The phone consent screen
 * (`present.tsx`) and the portal step dialog (`StageProofModal`) both read it, so a step reads
 * the same on both.
 *
 * `mode` uses the phone names: `field-signoff`, `field-payout`, `workflow-step`,
 * `request-staff-card`, `ar-collection-consent`, `ap-workflow-transition`,
 * `requisition-approve`, `requisition-release`. `stage` is the step a workflow named itself
 * (`approve_shipment`) or the status a request moves to (`approved`).
 */
export function stepConsentLabel(mode?: string, stage?: string): string {
  if (mode === 'workflow-step') {
    const words = String(stage || '').replace(/_/g, ' ').trim()
    return words ? `I agree to share my staff card to ${words}` : 'I agree to share my staff card for this step'
  }
  if (mode === 'ar-collection-consent') return 'I agree to share the selected details for this collection step'
  if (mode === 'request-staff-card') {
    return stage === 'approved'
      ? 'I agree to share my staff card to approve this request'
      : 'I agree to share my staff card to finish this request'
  }
  if (mode === 'ap-workflow-transition') return 'I agree to share the selected details for this supplier-bill step'
  if (mode === 'field-payout') return 'I agree to share the selected details to release payment for this job'
  if (mode === 'field-signoff') return 'I agree to share my card to close this job'
  if (mode === 'requisition-release') return 'I agree to share the selected details to release the money'
  return mode === 'requisition-approve'
    ? 'I agree to share the selected details to approve this request'
    : 'I agree to share the selected details for this request'
}
