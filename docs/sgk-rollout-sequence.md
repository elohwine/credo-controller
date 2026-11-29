# SGK Rollout Sequence (Existing Tenants)

## Goal
Backfill and activate SGK-aligned capabilities for existing tenants without interrupting active workflows.

## 1. Preflight

1. Confirm database backups are current.
2. Confirm tenant list and active sectors.
3. Ensure API version includes:
   - model registry parity updates
   - FEPT standalone-capture guard
   - contact capability routing
   - reconciliation policy packs

## 2. Definition Backfill

1. Restart API to trigger tenant model seeding via provisioning path for newly onboarded tenants.
2. For existing tenants, run a one-time seeding script/path to ensure missing definitions exist:
   - QuoteVC, PaymentReceiptVC, EscrowVC, DeliveryConfirmationVC
   - CreditEligibilityVC, ConsentVC, IdentityVerificationVC
   - PayslipVC, PayrollReportVC, DigitalTwinVC, PolicyVC
3. Validate with metadata endpoint:
   - GET /tenants/{tenantId}/.well-known/openid-credential-issuer
   - check credential_configurations_supported contains expected VC names.

## 3. Contact Capability Rollout

1. For each SGK supplier/partner contact, create capability records using:
   - POST /workflow-requests/contacts/{contactId}/capabilities
2. Include at least:
   - supportedRequestTypes
   - supportedWorkflows
   - paymentMethods
   - verificationPolicies
   - approvalPolicies
3. Verify with:
   - GET /workflow-requests/contacts/{contactId}/capabilities

## 4. Reconciliation Policy Activation

1. Set policy mode in request/workflow metadata as needed:
   - 2-way for approval + invoice flows
   - 3-way for approval + delivery/receipt + invoice
   - 4-way for approval + delivery/receipt + invoice + payment/completion
2. Run smoke flows and verify statuses:
   - RECONCILED
   - AMOUNT_MISMATCH
   - SETTLEMENT_MISSING
3. Verify RECONCILIATION_DECISION appears in audit event timeline.

## 5. FEPT Safety Validation

1. Confirm standalone capture blocks active FEPT evidence checkpoint refs.
2. Confirm mobile scan routes capture in-flow when run context exists.
3. Validate before/after checkpoint transitions via field task flow.

## 6. Production Cutover Checklist

1. Deploy API.
2. Run targeted tests:
   - tests/workflowEvidenceController.spec.ts
   - tests/fieldExecutionActions.spec.ts
   - tests/reconciliationPolicyPacks.spec.ts
   - tests/oidcMetadataExposure.spec.ts
3. Verify tenant metadata exposure and routing behavior for one pilot org before broad enablement.
4. Monitor reconciliation exceptions dashboard for first 48h and tune capability/policy metadata.

## 7. Stage 1 books and HR (2026-11-25)

- Deploy the API first. Migrations 166 to 171 add the ledger, bank statements, employment
  profile, leave balances, absence and documents, and attendance. On start-up the API posts
  existing money records to the ledger once (`LedgerPostingService.backfill`); re-running it
  adds nothing. Check the trial balance balances before anyone locks a month.
- Set the organisation's currency to GBP on the brand screen before importing opening balances.
  Opening balances: Books → Accounts → import the Xero trial-balance CSV, preview, then post.
- Set holiday rules (People → Holiday rules) before the first leave request: year start month,
  days a year, full-time hours, carry-over, and whether bank holidays come out of the allowance.
- Each worker needs a staff record linked to their app account for leave balances, documents and
  Work time to appear. A worker without one sees no Work time card.
- Walk once per role: a leave request shows working days and what is left; a document marked
  "must sign" reaches the worker's inbox and leaves it when signed; clock in, clock out, send the
  week, approve it, then download payroll inputs from People on the website.
- Xero and SenseHR stay on during stage 1. Do not file VAT or payroll from these exports
  without the accountant comparing them with Xero for at least one month.
- 2026-11-25: migration 172 adds "Who keeps what", record links and the import log. Order: jobs
  import, then the Xero trial balance (opening balances), then Xero unpaid invoices and bills,
  then SenseHR staff, then SenseHR absence. Preview each first; check the preview's total
  against the opening debtors. Re-running a file adds nothing.
- 2026-11-25: invited SGK staff are sent only their staff card and sign in with it. Before
  inviting, make sure each person's staff card reaches their inbox (People → the person →
  Send again). Owners keep signing in with their identity card.

## Jobs dashboard and UI checks

- Deploy the API before the portal and app dashboard updates. Migrations 159 and 160 add
  first-response targets, the location cache and employee qualifications. An older API
  returns 404 for response targets; this is a deployment mismatch, not an unset target.
- Response targets start blank. Only an explicit saved target enables first-response
  alerts for that priority. Do not enable address sharing as part of a smoke test:
  the jobs map requires the manager's explicit consent before contacting OpenStreetMap.
- Check both table and card views with imported, emailed and manually created jobs.
  Each opens the existing job details, progress timeline, history and assignment controls.
- Job assignment and creation pickers list only active organisation members with
  `invitePending: false`. Imported employees, contacts and unanswered invitations are
  not assignable until onboarding is complete. Confirm an enrolled field worker appears
  in the job timeline assignment, new-job form and incoming-job booking on both apps.
- Portal job forms use the API address from `EnvContext` (`/api/env`), not `window.__ENV`.
  A team-loading failure must be shown as an error rather than an empty team.
- Account menus show the current personal sign-in once, with other saved accounts in their
  own section. Preserve the same wallet's known name across PIN sign-in; never borrow a
  different wallet's name or use organisation names as personal identity.
- An empty payment-receipt response is normal. If its request fails, retain the rest of the
  inbox and show a retryable receipt-check warning, not a claim that receipts exist.
- The browser's `navigator.onLine` flag is advisory, not proof the API is unreachable.
  Do not block API requests or portal-settings loading solely on that flag. Startup
  settings failures offer a retry and retry again when the browser reports reconnection.
  Lists use the same short status labels and colours in both apps; detailed waiting
  instructions remain in the job itself.
- Check narrow screens and both colour schemes. A failed list load must show an error
  and retry, not "No jobs yet"; a failed refresh must keep previously loaded jobs visible.
  The app's Jobs refresh must reload jobs, not just payment links.
- Check a signed-out app load: show the loading state and redirect to sign-in without
  briefly displaying the signed-in dashboard.
