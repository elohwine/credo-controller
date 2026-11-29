# The Credo flywheel: where we are and what comes next (2026-11-26)

Source: the "Assess SGK Readiness" review, the section "The Credo flywheel", and the earlier section
"Integrate first. Replace progressively." Connecting to existing systems is covered in
[Connected systems](./CONNECTED_SYSTEMS.md#connect-operate-take-over-2026-11-26); this doc covers the
whole loop and the stage it ends in, Improve and automate, which is where AI comes in.

## The loop

Connect existing systems → Understand the organisation → Configure through AI → Operate through Credo →
Observe outcomes → Improve and automate. What improves goes back into the organisation's setup, and the
loop turns again.

```mermaid
flowchart LR
  connectStage[Connect] --> understandStage[Understand]
  understandStage --> configureStage[ConfigureThroughAI]
  configureStage --> operateStage[Operate]
  operateStage --> observeStage[Observe]
  observeStage --> improveStage[ImproveAndAutomate]
  improveStage --> configureStage
  eventLog[OneEventRecord] --> observeStage
  eventLog --> understandStage
  builder[VersionedBuilder] --> configureStage
  permission[PurposePermission] --> improveStage
```

Rules kept from the review:

- The AI puts together the platform's own tested parts (steps, forms, roles, screens). It never writes
  code into a live organisation.
- Organisation data is read when it is needed and analysed. No model is trained on it.
- A person approves every change before it applies.
- An organisation's permission never overrides what one person is allowed to see.

## Why this order

- Win the daily work first, then add the next thing only when take-up clearly jumps
  ([Euclid](https://insights.euclid.vc/p/verticals-12-vertical-fintech),
  [Gusto Embedded](https://embedded.gusto.com/blog/embedded-fintech-user-experience/)). Operate is already
  strong, so AI setup pays off when the second and later organisations join, not for SGK first.
- Connecting to the accounting package keeps customers: in the
  [Capital on Tap case](https://codat.io/case-studies/capital-on-tap/) connected customers were three times
  less likely to leave.
- Rippling grew on one record every product joins on
  ([memo](https://rippling2.imgix.net/Investor-Memo-2024-Apr-public.pdf)). Here that record is the job and the
  business transaction it creates.
- Analysing how work flows needs an event log with volume. One pilot is a handful of jobs; patterns come
  from many organisations. That is why the AI stage is last.

## Gap matrix

| Stage | State | What exists | Missing | Ready when |
| --- | --- | --- | --- | --- |
| Connect | Mostly built, nothing live | `src/config/connectedCapabilities.ts`, `src/integrations/connected/`, Xero file, live read, sending and read-back (migration 174), SenseHR file and key, Zoho through the fiscal connection, the jobs mailbox, MyMobileWorkers CSV import, EcoCash, the partner API | Live Xero and Microsoft Graph credentials; QuickBooks and Sage; Zoho on the connected layer; a daily SenseHR pull; a second Zimbabwe payment provider (Paynow); Xero Starter holds only 5 organisations | One real organisation runs Xero and SenseHR live |
| Understand | Very little | Fixed setup suggestions (`suggestOrgSetup` in `src/config/orgModules.ts`); record links (`external_record_links`); the job → purchase → bill → payment chain (`business_transactions`, `workflow_handoff_links`) | One read model of the organisation (people, roles, jobs, money, outside ids); setup that learns from imported records | Setup can be proposed from what an organisation brought in |
| Configure through AI | Not built (deferred 2026-10-13) | Open step vocabulary (`stage.await_actor`); templates with unbuilt steps are refused (`ActionRegistry.missing`); "Who does what"; `GET /api/organizations/{id}/next-steps`; `StepHelp` | A workflow builder screen; versioned templates with preview, a trial run and undo; the owner-only setup assistant (`src/ai/` holds only payment adapters; no AI package is installed) | An owner reviews and approves a proposed workflow, and can undo it |
| Operate | Strong | Field jobs, purchases, school fees, leave, timesheets, documents, staff cards and books, on both apps | A counter-sale screen; collection-plan progress; one money summary on the job; partial receipts and credit notes | Already true for field jobs, purchases, fees and leave |
| Observe | Event log in place (2026-11-26) | `work_events` (migration 175): a step handed out, a step finished by a staff card, and money posted here, with or without a connection. A file brought in, a send and a read-back are extra rows when those happen. Who keeps what shows how many records started here. The jobs report gives the typical wait, stalled jobs and bills with no job | Repeated paths; one number for jobs run here each week, separate from the jobs report | Any step's waiting time can be read from one place. True for steps finished after this record existed |
| Improve and automate | Rule-based reminders, plus a plain report | Stuck-job reminders (daily and weekly); the Home next-step card; the jobs report now says how long a step waits, which jobs have not moved, and which bills are not on a job. No AI | Recommendations; a trial run before a change; limited automated actions with approval and undo | A recommendation is accepted and the before-and-after numbers show it helped |

### Across every stage

| Area | Today | Missing |
| --- | --- | --- |
| Trust | Steps are finished by sharing a staff card (`StageProofService`, `ProofVcPolicyService`); receipts and approvals are signed records | Nothing for the loop itself. This is the edge: the event log can show who did each step, backed by their card, which a log read from Xero cannot |
| Permission and privacy | `consent_records` covers a person sharing a card | Permission per purpose for AI use (discovery, analysis, setup help, automation), each revocable and on the organisation's audit, under Zimbabwe's Data Protection Act and UK GDPR |
| Leaving with your data | CSV exports per report and per list; record links are stored | An export of every record and its links |
| Network effects | Discovery, reviews, "N finished jobs" and pay links, customer to business | Work sent between organisations; a shared directory. Discovery is hidden on the SGK edition |
| Geography | Payroll uses Zimbabwe rules (NSSA, PAYE, AIDS levy, marked "2024 Estimates" in `src/services/payroll/plugins/StatutoryPlugins.ts`); ZIMRA fiscal devices; EcoCash | The UK edition exports payroll for a recognised product; EcoCash is the only real way to pay; the NSSA and PAYE rates need confirming before they are sold |

## Getting ready for Improve and automate, step by step

Each step builds on the one before. The anchor is the service that already owns that work; the new part is
added there, not copied beside it.

| # | Step | Depends on | Done when | Anchor |
| --- | --- | --- | --- | --- |
| 1 | One event record | — | Built 2026-11-26. A finished step, a ledger post, a file brought in, a send and a read-back each write one row. Work done here is written with no connection. A replay keeps the first row | `WorkEventService`, written from `WorkflowStageInboxService`, `StageProofService`, `BusinessTransactionService.queueLedger`, `ConnectedCapabilityService.recordRun`, `ConnectedPushService`, `ConnectedPullService.apply` |
| 2 | Counts of work run here | 1 | Built 2026-11-26. Who keeps what, on both apps, says how many customer invoices, supplier bills and pay runs started here, and how many records a file brought in. A connection is not required for "started here" | `ConnectedCapabilityService.routes` |
| 3 | A plain process report | 1 | Built 2026-11-26. The jobs report on both apps says how long a step typically waits, how many jobs have a step that has not moved, and how many bills are not on a job. No AI, and no connection | `JobRegisterService.report` |
| 4 | Workflow builder | — | An owner creates or edits a template, previews it, tries it, and can undo; only built steps can be chosen | `WorkflowTemplateRepository`, `ActionRegistry` |
| 5 | Permission per purpose | — | An owner turns each AI use on or off; every change is on the organisation's audit | `AuditService`, organisation settings |
| 6 | Organisation read model | 1 | One read-only view of people, roles, jobs, money and outside ids that tools can query | Record links, `business_transactions` |
| 7 | Setup assistant pilot | 4, 5, 6 | Owner only, behind a switch, on the website. Proposes setup answers and template drafts through step 4; never acts | `OrgSetupProfileService`, the 2026-10-13 plan in `SGK_FEPT_GAP_MAP.md` |
| 8 | Setup that reads imports | 6, 7 | Roles, steps and approval limits suggested from Xero and SenseHR records | Connected importers |
| 9 | Recommendations | 3, 5 | A suggested change shows the numbers before and after | Step 3 report |
| 10 | Limited automation | 4, 5, 9 | Actions that need approval and can be undone, sent once (`IdempotencyGuard`, the outbox). The phone shows what was done, never a chat | `OutboxService`, `IdempotencyGuard` |

Steps 1 to 3 are built and help an organisation straight away, with or without another system. An
organisation that keeps every job here still gets the event record, the "started here" counts and the
process report. Live Xero and SenseHR credentials are only needed when that organisation chooses to
connect; they are not a condition for these three steps. A second payment provider for Zimbabwe stays
outside the ladder.

Steps 4 and 5 can be built beside what is already in place.

## How we know it turns

| Stage | The number |
| --- | --- |
| Connect | Organisations with a live connection |
| Understand | Share of jobs held by each holder |
| Configure | Days to set up a new organisation |
| Operate | Jobs run here each week |
| Observe | Days a step waits |
| Improve | Recommendations accepted |
