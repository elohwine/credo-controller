## 2026-12-17 — Jobs list search and filters aligned (portal + phone)

Field jobs only. Portal `/finance/job-cards` and phone `/finance?tab=field` now share
`jobNeedsAttention` / `jobsListMatchesSearch` (including worker name). Needs attention means
the same rows on the chip, Status dropdown and Home `?status=failed`. Phone Show more uses the
raw API page length before dropping non-field runs; failed/urgent/archived/cancelled deep links
bump the load limit like Done. Clear resets status/dates/chips and the URL. Portal quiet refresh
writes the React Query cache; attention tile counts only loaded jobs. Calendar/Report stay on
`operations/jobs`. Excluded: purchases, school fees, collections, payroll.

## 2026-12-17 — Phone Application error after Capgo update (QueryClient)

Phone-only. Live 1.0.110 crashed signed-in Home / Operations / Inbox with
`No QueryClient set` because webpack kept two `@tanstack/react-query` copies
(Provider in `_app`, `useQuery` in a shared chunk). Fixed by aliasing TanStack
Query packages in `credo-ui/mobile/next.config.js` (same pattern as React) and
bumping `QUERY_CACHE_BUSTER` to `credentis-query-v3`. Republish with
`WEB_ONLY=1`. Portal unchanged.

## 2026-12-17 — Done today filter + open clock-in proximity

Field jobs (Home → Jobs Done tiles; Who goes out / assign). Purchases, school fees, sales, collections and payroll unchanged.

- **Done list was empty while Team workload showed Done counts:** most finished jobs are category `reconciled` (Closed), but Home and the Completed filter used `status=completed` only. Home now links `status=done` (+ `from`/`to`); the Jobs list treats `done` and legacy `completed` as completed **or** reconciled; board tile/dropdown say **Done**. Date range for that filter is the finish day (`completedAt`). Portal and phone (`fieldJobIsDone` / `fieldJobStatusIsDoneFilter` / `fieldJobFinishedDay`).
- **Proximity assign:** `dayClockPoints` keeps an **open** clock-in (and its lat/lng) even when `clock_in_at` is on an earlier UTC day, so overnight or multi-day open shifts still rank by distance (Clive Madande-style "Location unknown" while still clocked in). Closed shifts that start or end on the day still count for "clocked out".
- Excluded: live GPS tracking; changing how leave or jobs-that-day distance works.

## 2026-12-16 — Jobs office menu, assigned time, follow-up / pin / archive nav

Field jobs on portal and phone. Purchases, school fees, sales, collections and payroll unchanged.

- Jobs primary row: **New job** + overflow (Sync jobs, Mailbox & repeats, Stores & vans, New quote → Money in create, Export, Archived / Cancelled). Same words both apps. Portal Operations nav adds **Archived jobs** and **Cancelled jobs**.
- List/card row actions (office): Flag follow-up, Pin, Archive (never hard-delete) via `POST /workflows/runs/{id}/board-flags` and existing archive — portal Jobs **List and Cards**, phone Jobs cards (`JobBoardRowActions`). Register exposes `assignedAt`, `pinnedAt`, `followUpAt`; Jobs table/cards/calendar show Assigned time; pinned rows sort first.
- Mark **Not moving** when still `assigned` 48h after `assignedAt` (same wait as stuck-job stalled). Mark **Follow up** when flagged. Existing attention reminders unchanged.
- Excluded: Inbox Archive/Delete chrome; hard-delete; second Brand editor.

## 2026-12-16 — Office Related panel: possible repeat, same-store, failed links

Field jobs (Jobs list, booking, Details). Workers' Brief earlier visits stay; purchases, school fees, sales, collections and payroll unchanged.

- Waiting intakes expose `duplicateOf: { kind, id, reference }` on the Jobs register (and `duplicateTarget` on pending intake / store file), resolved from `duplicate_of`; gone targets drop the badge and link.
- Office-only **Related at this store** on Details (`JobRelatedPanel`, `seesJobOffice`): possible repeat, also at this store, failed/earlier visits with Open links. `FailedVisitPanel` stays for report/rebook. Brief `EarlierVisits` keeps worker view and gains Open when `jobId` is set.
- Jobs list, dashboard same-store rows, IncomingJobs booking, and store "Possible repeats to check" use `RelatedOpenLink` with `stopPropagation` so Open goes to the other job/intake, not only the current row.
- Excluded: new Details tab; change to how duplicates / same-store are decided; worker Home marks chrome.

## 2026-12-16 — Attendance report PDF fields (Order No. / Store)

Field jobs waiting on the Lidl contractor attendance (rapport) email. Purchases and other flows unchanged.

- A real rapport PDF (`625008815_GB1516_…_rapport.pdf`) prints **Order No.**, **Store: GBnnnn**, street/postcode, and a fault number even when the email subject is only "Contractor Attendance Report". Intake now reads those from PDF text (`attendanceReportFieldsFromText` / `attendanceReportOrderFromPdfBytes`) after subject and filename, and never fails the mailbox sync if the PDF is a scan or unreadable.
- Same match path as filename PO: clear `await_attendance_report` / Sync jobs catch-up. Excluded: non-attendance mail.

## 2026-12-16 — Jobs Sync jobs (manual mailbox + completion realign)

Field jobs (emailed store orders). Purchases, school fees, sales, collections and payroll unchanged.

- Jobs section button **Sync jobs** (was "Read mailbox") on portal and phone (`IncomingJobs`) and Integrations **Sync jobs**: `POST /api/platform/job-intake/mail/sync` still reads new job emails, and now the result includes `completionEmails` when a Lidl contractor attendance report was matched or catch-up cleared `await_attendance_report`. The snackbar says so, and the jobs board always refreshes after a sync (pause clear may leave no new intake row).
- Same words on portal and phone. Excluded: purchases, payables, school fees, payroll.

## 2026-12-16 — Jobs busy chrome + Lidl attendance report match by PDF name

Field jobs (emailed store orders). Purchases, school fees, sales, collections and payroll unchanged.

- **Busy chrome:** portal Jobs list refresh, `openJobById`, and omitted-file hydrate register shared tasks (`taskProgress`); phone `openFieldRunDetails` and file hydrate do the same. Status filter stays client-side (no fake spinner). Inbox → task-access blocking overlay unchanged.
- **Completion email:** after worker staff-card close, store POs pause at `await_attendance_report`. Lidl **Contractor Attendance Report** mail often puts the order digits only on the PDF name (`625008815_GB….pdf`), not the subject. Intake now reads PO digits from attachment names (`orderDigitsInText` / `attendanceReportOrderFromAttachments`), and mailbox catch-up no longer drops attendance reports whose subject lacks the PO when Graph search already matched the order.
- Stuck check target: PO `625008815`. Local DB has no run; production needs **Sync jobs** after deploy (or office `CompletionEmailPanel` mark-received) to clear the pause.
- Tests: `OperationsRegisterService.spec.ts` (late noreply + filename PO), existing `fept_chain` attendance cases.

## 2026-12-16 — Unified progress / loading (Zustand tasks + chrome)

Portal and phone. Field jobs, purchase approve / release, payable transition, collection consent, and staff-card share all use the same busy layers; button-level one-shot `loading` stays local.

- Shared `credo-ui/shared/state/taskStore.ts` owns named multi-step work (`job_open`, `job_create`, `share_finish`, `evidence_send`, `inbox_sync`, …). Phone `useUiStore.block` / `unblock` wrap blocking tasks. Portal OrgSwitcher / open-job / new-job / StageProofModal / WorkerJobSteps register the same kinds.
- Shared `SHARE_STEP_PHASES` / `SHARE_STEP_PERCENT` (`sharePhases.ts`): phone `present.tsx` and portal `StageProofModal` show the same sharing → checking → finishing words.
- Chrome: shared header progress bar + blocking overlay; portal Layout mounts them; axios + tasks (+ TanStack Query on both apps) drive “are we busy?”. SyncDialog no longer fakes a percent bar.
- Portal Jobs list loads through TanStack Query (`fetchQuery`); inbox load registers an `inbox_sync` task. Entity caches stay on Query, not Zustand.
- Excluded: rewriting every Button `loading` into the task store; App Router per-request stores.

## 2026-12-13 — Job close / stage OpenID4VP no longer fails every card with a status list

Field-job worker close (`acknowledgement` / `mode=field-signoff`), and every other OpenID4VP stage proof that shares a JWT or JSON-LD card. Purchases, school fees, counter sales, collection plans and payroll use the same share path when a step asks for a card.

- Cause: Credo's JWT (and JSON-LD) `verifyCredential` defaults `verifyCredentialStatus` to true, then hard-fails any credential that carries a `credentialStatus` entry with "Verifying credential status is not supported for JWT VCs". Every card we issue gets a Bitstring Status List entry. Login and offer redeem already passed `verifyCredentialStatus: false`; Credo's OpenID4VP verifier did not, so Share on close returned "One or more presentations failed verification," the verifier session went to Error, and Try Again showed "session expired."
- Fix: default that Credo check off (`patches/@credo-ts+core+0.7.0.patch`, `patches/@credo-ts+openid4vc+0.7.0.patch`) and soften the same default on the root agent in `src/cliAgent.ts`. Platform status checks stay in `CredoPresentationVerificationService` / `StageProofService` after protocol verification.
- After the share verified, finishing the step still refused a Job Assignment card: Credo's `W3cCredentialSubject` keeps claims under `.claims`, and `toPresentedCredential` only flattened them when the subject looked empty, so `jobId` / `assignment.assigneeId` were missing (`ActorCredentialProofService.ts`). Flatten claims (and prefer `toJSON` when present) so Job Assignment and other JWT cards match the job.
- Excluded: nothing on the share path. Cards without a status entry were already fine.

## 2026-12-07 — The Jobs list loads again when a step carries a large file

What broke: at 13:57 a 4.5 MB phone photo was added to one step of a job. Step files are kept inside the job, and `GET /workflows/runs` sent every job whole, so the 50-job list went from about 0.6 MB to 5.7 MB (3.6 MB compressed). The download stalled or was dropped, and the Jobs screen stayed on "Loading jobs…" on the website and the phone. The server answered 200 in about 0.2 s every time; nothing in the database was wrong and nothing in it was changed.

- The job list now leaves out the body of any step file over 256 KB (`STAGE_ATTACHMENT_LIST_INLINE_MAX`, `withoutLargeStageFiles` in `src/config/stageAttachment.ts`). The file keeps its name, step, type, purpose and code; it is marked `fileOmitted`. Opening one job (`GET /workflows/runs/{runId}`) still returns every file.
- Both apps read the open job once by itself when it has a file left out (`hasOmittedStageFiles`), and keep a file already read when the list refreshes (`keepLoadedStageFiles`): `JobCardsBoard.tsx` on the website, `pages/finance.tsx` on the phone.
- Reaches every caller of the run list: field jobs, and the school-fee, purchase and payroll screens that read the same list. Only field jobs carry step files, so the other lists are byte-for-byte the same. The single-job read and the audit trail are unchanged; the evidence pack and the invoice email are built from the open job, which now reads itself in full.
- Tests: `tests/job_list_large_files.test.ts`, plus the chain tests.

## 2026-12-07 — Field jobs: one "Job started" step, after the checks, on the server, the website and the phone

Field jobs only (`field_execution_fept`). Purchases, school fees, counter sales, collection plans and payroll do not use this list and are unchanged.

- The order a new job follows (made since 2026-12-03): Job created, Assigned, Arrived on site, Site inspection, Safety check, Before photos, Job started, Receipts, After photos, Work review, Sign-off, Contractor attendance report, Client invoice, Worker payout, Payout receipt, Job closed. The first step of the run carries `checksBeforeStart`; both apps read it.
- "Work in progress" was a second row for the same step as "Job started". It is gone from the website list, the phone list and the file picker (`STAGE_FILE_STEPS`, now in the same order as the timeline, with the attendance report after sign-off). Files saved against the old `WORK` key stay on the job.
- A saved organisation template is upgraded to the current steps unless its first step carries `checksBeforeStart`, so a template saved between the two changes cannot keep starting jobs in the old order.
- The step an inbox card asks for when the pause is not known is Confirm arrival on a new job and Start the job on an older one (`firstWorkerStep`, both copies).
- A job made before 2026-12-03 keeps the step list it was made with (start, then arrival and the checks): its steps are fixed when it is created. Nothing in the database was changed.
- Tests: `tests/job_stage_order.test.ts`, plus the chain tests (school fee, FEPT, request family, business transaction, workflow capabilities).

## 2026-12-07 — A job stays usable while its tabs change, and an opened file is either shown or explained

Field jobs on both apps, and every file opened from them. Purchases, school fees, counter sales, collection plans and payroll are unchanged.

- Switching a job's tabs was rebuilding the whole Jobs page, with every tab kept mounted, so the phone's main thread locked for seconds and scrolling, zooming and the next tap did nothing. The tab now lives with the tabs themselves, and only the open tab is mounted, on both apps.
- The guide ring sat on the job sheet's full-screen root, and its dimming caught every touch, so tabs and scrolling did nothing until the guide was dismissed. The ring now sits on the steps, and the dimming no longer takes touches. The guide words stay tappable.
- Opening a file drew the viewer underneath the job sheet, so the phone showed a spinner and no file and no error. The viewer now sits above the job sheet and any dialog. A real PDF is drawn as pages. A file that is not a complete PDF says "This file is not a complete PDF." A locked one says "This PDF is locked with a password." Anything else that cannot be drawn says "This file could not be shown here." The phone then offers Open with another app and Save a copy. The website keeps Save a copy.
- The code printed on a purchase order is shown as a QR image from the text already read off that file (`qrText` on the purchase order). The screen does not read the PDF again for that image. When no code was saved, it still looks in the PDF.

## 2026-12-07 — Android 1.0.56 can open a file in another app

Field jobs, on the phone. The website, purchases, school fees, counter sales, collection plans and payroll are unchanged.

- Android 1.0.56 (57) is published, signed with the same key. Opening a PDF or picture stays inside the app. On that viewer the phone offers Open with another app (Word, Copilot, Drive, or another). A file the app cannot show is handed to that chooser instead of a new tab. The website keeps the pages and Save a copy. A phone still on 1.0.54 needs that file copied on once.
- Screen updates on a phone that already has 1.0.55 apply by themselves. The install sheet opens only when the published screens will not run on that phone. The 1.0.56 install is not required for the screens, so that sheet stays closed.
- Settings → Automatic updates is on until the person turns it off (phone only). While it is on, the app checks for new screens every couple of minutes. When a download finishes it says the update will open when they leave the app. When that update is applied it says Updated. Turning it off waits for the next time they open the app.

## 2026-12-07 — Every job figure on Home opens the Jobs list already filtered; a worker's Home shows their own work

Home on both apps (portal `/`, phone `/`), the shared `JobsDashboard`, the portal Jobs board and the phone Jobs list. Field jobs only; purchases, payables, collections, school fees and staff cards are unchanged.

- One address on both apps: `status=<pending|assigned|active|on_hold|failed|completed|urgent>` (`/finance/job-cards?status=` on the website, `/finance?tab=field&status=` on the phone), from the shared `jobsListStatus`. The phone list now reads `status` (the old `attention=1` / `urgent=1` still work) and counts an arrived job under In progress, as the website board and the Home count do.
- A job row on Home opens that job (`runId`). The website Home's Recent activity job rows now link to the job.
- Someone in the organisation who is not owner, admin, dispatcher or manager gets "My jobs" on Home instead of a blank space: Assigned, In progress, On hold, Needs attention, Done (each opens the filtered list), "My open jobs" (booked day first; each opens the job) and "Recent" (about 5 on the phone, 8 on the website). Empty line: "Nothing yet. Jobs assigned to you will show here." Counts come from `GET /api/platform/operations/jobs`, which already returns only the caller's jobs.
- A field worker (`field_worker`, `technician`, `driver`, `worker`) never opens the organisation, so their own-space Home shows "My jobs · <organisation>" for each organisation they work in (shared `MyJobsHome`, both apps), with the same counts, list, Recent and empty line. They are not allowed into the Jobs list, so a count filters the list on Home ("In progress (1)", "Show all"). A job opens the job on the phone (`/finance?tab=field&runId=…&orgTenantId=…`, the one-job pass) and opens Inbox on the website, which has no worker job page. No office overview and no Move job. `/jobs`, `/attention` and `/my-recent-work` accept `orgTenantId` from the person's own sign-in when they are an active member there (`memberTenant`), still limited to their own jobs; without it they behave as before.
- A job row with no store, PO number or reference says "Job", never its record id.
- Recent is the new read `GET /api/platform/operations/my-recent-work` (`JobAuditLogService.recentForActor`): the caller's own `work_events` rows (step finished, photo or file added, note, failed visit, re-booked, hold sorted), in the same words as the job history.
- Known gap: the Unassigned and "Nobody on it" figures also count emailed jobs not yet booked; those sit in the jobs mailbox, not the Jobs list. "Done today / this week" open Completed without a date.

## 2026-12-07 — Giving out or moving a job always says what happened, at the top of the job

Field jobs only (`POST /workflows/runs/{runId}/reassign`, the first assignment of a booked or emailed job, and Move job; failed-visit rebooking reaches the same path). Purchases, payables, collections, school fees and staff cards are unchanged.

- Root cause of "nothing happens": the live log shows the first click assigned the job (200, real work), but the website showed no message on success, so the office clicked again and every later click was a silent 200 no-op for the same person. On the phone the picker sends `member:<id>`, which the shared `selectedJobMember` did not read, so the phone refused every choice with "Choose an active member…". A first assignment whose assign step failed also answered 200.
- `selectedJobMember` reads `member:` values. Both apps use the shared `jobGivenFeedback` words: "Job given out" / "Job moved" (snackbar, bottom on the phone), or "No change: … already has this job". A refusal shows inside the section as "Could not move this job" with the server's reason.
- The server answers `unchanged: true` when the person already had the job (no History line, no van move), and a failed first assign step is a 409 with the reason; the job goes back to waiting for someone to be chosen.
- "Who does this job" is one shared section (`JobAssignSection`) at the top of the job on both apps. Updated later on 2026-12-07: everyone who opens the job sees who has it there ("Now: Admore" or "Not assigned"); the picker shows only for an owner or admin while the job is waiting on a step — the same people the server lets reassign. A worker, dispatcher, manager or supervisor sees the name without the picker, and the server refuses them with 403 "Only an owner or admin can give out or move a job." (`tests/booked_job_assignment.test.ts`). The old "Field worker" box at the bottom of the job is gone on both apps; the website job cards and the shared Jobs list say "Assigned to …" or "Not assigned" at the top of each card.
- The section names the person who has the job, the owner included ("Now: Organization owner"), not "Someone on the team". On the phone the "Waiting for:" line and the job's assignee row name them too, instead of "The person assigned".
- A worker is never told to "Choose who does the job". The worker's job card carries the step key `assign_field_worker` (the step of the person doing the job), and the shared `stepRequiredLabel` (`financeStages.ts` ↔ `uxCopy.ts`) now reads it as the worker's own step: the step the job waits on when that is a worker step (for example "Confirm arrival"), otherwise "Start the job". "Choose who does the job" is shown only while the job waits for someone to be chosen (`await_assignment`), which is the office's card. A moved job's card for the new worker now also carries the job's stage and pause, and the phone inbox reads the job's live pause for older cards. Purchases, payables, collections and staff cards do not use this key and are unchanged (`credo-ui/shared/__tests__/stepRequiredLabel.spec.ts`).
- The shared section also offers "Not assigned" first in the picker for an assigned job, on both apps (updated later on 2026-12-07; it was "No worker — remove assignment"). A dialog asks "Take Admore off this job?" before anything changes. Removing them (`FieldExecutionActions.unassignRun`, through the same `/reassign` endpoint) clears every assignee field, takes away their access and their Inbox card, withdraws any issued job record, and records the removal in History. When the job waits on a worker step (arrival, site or safety check, start, photos) the job goes back to the office: it waits as "Not assigned" (`await_assignment`, with `state.unassigned` remembering the step) and the owner and admins get the "Choose who does the job" card, which says who was taken off. The next person chosen carries on from that step (`reassignRun` restores it). An office step (review, sign-off, invoice) stays where it is. The snackbar says "Admore no longer has this job. It is back with the office: choose who does it." (shared `jobRemovedFeedback`, re-exported from `financeStages.ts` and `uxCopy.ts`). Tests: `tests/job_assignment_record.test.ts`.

## 2026-12-07 — Typing in a job adds PPM, three cleaning kinds, and its files

Typed-in field jobs on both apps (website New job, phone Jobs → New job). Emailed and booked jobs, purchases, school fees, counter sales, collection plans and payroll are unchanged.

- "Order type" sits next to PO No: "Reactive (a request or call-out)" (the default) or "PPM (planned preventive maintenance)". It is saved as `orderType` on the job's input. A PPM job shows a PPM badge on the job sheet (both apps), the website job cards and the shared Jobs list (`orderType: 'ppm'` on `GET /platform/operations/jobs` rows and the job register). Lists are not filtered by it yet.
- The problem types are one shared list on the server (`DEFAULT_PROBLEM_TYPES`) and the screens (`FIELD_PROBLEM_TYPES` in `credo-ui/shared/operations/jobOptions.ts`): Cleaning, High level cleaning and Litter picking are added. An emailed job that names one of those is tagged with it; the longest name wins, so "high level cleaning" is not tagged plain Cleaning.
- "Photos and documents" adds up to 6 files (8 MB each) to the new job. They are attached after the job is made, on the job's first step, through the existing `POST /workflows/runs/{runId}/attachments`, with the note "Added when the job was made". A switch says the PDF is the client's purchase order or work order; then the PDF is saved as the purchase order and the details typed on the form win over what is read from it. A file that fails is named in an orange message; the job itself is kept.

## 2026-12-07 — The office emails the client invoice from the job, with the evidence

Field jobs, on both apps, for an owner, admin, dispatcher or manager (the job office). Purchases, supplier bills, school fees, counter sales, collection plans and payroll are unchanged. Sending invoices to Xero is unchanged.

- "Email the invoice" is on the job's Client billing section (see the 2026-12-07 evening line) and, once the client invoice PDF is on the job, also on the Client invoice step. A sheet (bottom sheet on the phone) shows To, Cc, Subject and Message, filled from the job (To is the address that emailed the job in, when there is one; the subject and message name the invoice number, the PO or reference, the work and the place), and the files: the invoice PDF, the original purchase order PDF, and one zip of the evidence (photos, documents, the History CSV) built on the device from the same pack as Download the evidence. It shows each size and the total; over 25 MB, more than 20 files or more than 10 addresses is refused before sending.
- `GET /workflows/runs/{runId}/invoice-email` gives the draft and whether the jobs mailbox can send ("The jobs mailbox is not connected for this organisation." or "Sign in to the jobs mailbox first." otherwise). `POST` sends it from the Microsoft 365 jobs mailbox (`MicrosoftGraphMailIntakeService.sendNew`: a draft, attachments, then send; large files go through an upload session; the draft is removed on failure). A repeat with the same `requestId` returns the first result and sends nothing. The send is kept on the job (`state.invoiceEmails`), shown as "Sent before" in the sheet, and History says "Invoice emailed". Tests: `tests/job_invoice_email.test.ts`, `tests/evidence_pack.test.ts`.
- Superseded the same day (see below): the client invoice no longer waits for sign-off or the attendance report.

## 2026-12-07 — Client billing on every job: External invoice ref, Invoice ref, and the job invoice under Money in

Field jobs, on both apps, for the job office. Reached: the field job details, the jobs table and cards (Jobs board on the website, Field jobs list on both apps), the Client invoice step, Money in / AR rows (all of them get the shared reference line), and the job's client bill start (`tpl-payment-collection`). Excluded and unchanged: purchases, supplier bills (Money out / AP), school fees, counter sales, collection plans, payroll, sending to Xero, and the worker's own steps, stage order and who does each step.

- Two references on every job, the same words on both apps (`JOB_INVOICE_REF_LABELS`, `jobInvoiceRefs` in `src/config/jobClientInvoice.ts`): **External invoice ref** is the number on the customer's or the Xero invoice, typed or uploaded by the office; **Invoice ref** is the receipt raised here for the job (`reconciliation.receiptId` / `clientBill.receiptId`), kept for a later sync to the accounts software (the sync is not built). Empty shows a dash; the column is never hidden. They show on the job details (Client billing section), as two columns in the jobs tables, and as a line on each job card.
- **Client billing** (`JobBillingSection`, sheet `OutsideInvoiceSheet` titled "Client billing") is on every job, also one made with no client and no billing details ("No client or billing details on this job yet. Add them now or later; the work carries on without them."). It is a subset of the new job form: Customer, Client mobile number, Amount to invoice the client and Currency, plus Made in, External invoice ref, Invoice id, an optional invoice PDF (a Xero PDF is fine) and the read-only Invoice ref. The Client invoice step's Edit opens the same sheet; "Attach / Change the invoice" is gone, "Email the invoice" stays.
- No sign-off wait: `officeMayRecordClientInvoice` only refuses a cancelled job and an organisation that bills from here. The PDF is optional; a PDF already on the job stays when none is chosen.
- `POST /workflows/runs/{runId}/client-invoice` now takes `ClientBillingInput` and returns `{ invoice, moneyIn, message }` (`FieldJobSheetService.saveClientBilling`). Client and amount are saved through `jobIntakeRepository.saveJobDetails(..., { billing: true })`, which also works on a job past sign-off.
- **A job invoice is a client receivable.** With an External invoice ref and an amount, and nothing owed on the job yet, it adds one receivable on the job's `field_job` money record (`source_type 'job_bill'`, `metadata.importedFrom` = the provider so it is not sent back to Xero, `externalInvoiceRef`, `jobReference`) and a pay link that is never sent (`kind: 'invoice'`, `parentRunId` = the job). It shows under Money in / AR as "Job SGK-… · External invoice ref INV-…" (`moneyInReferenceLine`), and the job's billing exception row is hidden by `sourceRunId`. If the job already has its bill or a Xero invoice brought in, that one gets the ref; no second amount. Never an AP bill: a supplier bill for materials stays under Money out. The job's client bill start records `not_needed` ("Invoice … is already under Money in") so the job is not billed twice. `businessTransactionService.jobReceivableIds` is the one lookup, shared with the Xero import (`AccountsImportService.jobBilled`).
- Tests: `src/services/__tests__/AccountsImport.spec.ts` (client billing on a job), plus the chain tests.

## 2026-12-07 — A UK number invited from the office is accepted on the join page

Team invites on both apps (`/join`). Field jobs, purchases, school fees, counter sales, collection plans and payroll are unchanged.

- Root cause, from the live log: the join page's phone field started on Zimbabwe, so a UK number typed as 07… became +263 7…, and the server answered "That is not the phone number this invite was sent to". An email invite to someone who already signed in by phone hit the other account and failed with a 500.
- The invite now tells the join page which country the number was sent to (`phoneCountryDigits`), and the field starts there. The server accepts the same number written with another country code or in 07 form, and keeps the number the invite was sent to. When the invite and an existing sign-in are clearly the same person, the accounts are joined and the current one is kept. "That email belongs to …" / "That phone number belongs to …" is a 409 with that sentence, not a 500. Tests: `tests/member_invite.test.ts`.
- Re-inviting someone who was taken off the team, or sending an invite again, uses the phone and email saved on the person now (the People record first, then the team contact). The same person's earlier account that never signed in is reused, so there is one membership and one open invite for them.
- Editing the phone or email on People (added 2026-12-07, later): the People record, the team contact (so the team list) and the invite all take the edit, and nothing else is rewritten. An invite already sent keeps working with the phone and email it was sent with: the invited account keeps signing in with them until the person is invited again, so the join page never says "not the phone number this invite was sent to" because of an edit. A new invite (Send again, or invite after removal) carries the saved phone and email, retires the older link as every new invite does, and points the account's sign-in at them. Someone who already chose a PIN keeps the sign-in they chose; only they change it, from their own app. On both apps the person's panel says so in the same words ("An invite already sent still works with the number it went to; send it again to use this one." and, after saving, "Saved. The invite already sent still works. Send it again to use the new details.") from the shared `PeopleDirectory`. Test: `editing a saved phone or email keeps the invite already sent working…` in `tests/member_invite.test.ts`. Field jobs, purchases, payables and collections do not reach this path.

## 2026-12-07 — An invoice made in Xero lands on its job

Field job client invoices, and the Xero import and read (file, Bring in from Xero, and the 15-minute read), on the website and the phone. Purchases, supplier bills, school fees, counter sales, collection plans and payroll are unchanged. Sending invoices from here to Xero is unchanged.

- A Xero sales invoice that matches one field job is written on that job as its client invoice, read from Xero (`clientInvoice.source: connected`, with Xero's id when the live link has it). It works when this edition raises no client bill of its own (SGK). The Xero PDF is not fetched yet.
- A job now also matches on its own PO number, its reference and the invoice number already recorded on it. Two jobs that both fit are settled by the client name and total; if they still tie, the invoice goes under no job and the import row names both jobs. Supplier bills match as before.
- The office's invoice with the same number is linked, not repeated. A different number recorded by the office is kept, and History says Xero has another number.
- A job that already has its bill here gets no second amount owed or pay link from the Xero invoice. A job without one gets them as before. Nothing is sent to the client.
- The read now runs for every organisation with a live Xero link, not only those that send, and brings in sales invoices that are not linked yet through the same importer. Linked records keep the payment and void path unchanged.
- The Client invoice step on both apps says where the invoice came from: "In Xero as INV-0042 · From Xero" or "In Xero as INV-0042 · Recorded by hand". The job status badge still says "In Xero as INV-0042".

## 2026-12-06 — An invite no longer puts back someone else who held that email

Team invites, on the website and the phone. Field jobs, purchases, school fees, counter sales, collection plans and payroll are unchanged.

- Taking someone off the team leaves their People record, without the app account linked to it.
- Inviting a different person with an email or phone that still signs the removed person in, or that the office has already taken off their People record, uses a new account. Inviting the same person again puts them back.
- An email that is still on the People record of someone on the team is refused, and the message names that person.

## 2026-12-05 — A job records the invoice made outside, and which provider made it

Field jobs, on the website and the phone. Purchases, supplier bills, school fees, counter sales, collection plans and payroll are unchanged. Sending an invoice from here to Xero is unchanged.

- While customer invoices stay in outside software, the office does not raise a bill on the job. On the Client invoice step they record which provider made the invoice, its number and the PDF. The provider's invoice id is optional. Saving does not move the job. The step then says "In Xero as INV-0042" (the provider's own name) and the PDF opens in the viewer as "Invoice from Xero". The worker can open it. Only the office can record or change it. A change is listed under History, in Changes.
- Nothing is hard-coded to Xero. "Made in" is a choice of the accounts systems this edition offers for client invoices (`invoiceProviders()` in `src/config/jobClientInvoice.ts`, the client-invoicing row of "Who keeps what", minus "Kept here"). SGK offers Xero. The server refuses a provider that is not on that list. The record (`clientInvoice.provider`) and the PDF both keep the provider. While that invoice is still missing, the job says "Waiting: Xero invoice" and the next step asks the office to record it. Once it is recorded, the same places say "In Xero as INV-0042" and stop asking for it, including the phone Inbox step line.
- A store order still waits for the attendance report before that step asks for the invoice.
- The evidence pack on the job includes the photos, that invoice PDF, and the files that came with the email. A later live link writes the same invoice record (`source: connected`), so the pack does not change.

## 2026-12-05 — A phone can open a file in another app

Field jobs, on the phone. The website, purchases, school fees, counter sales, collection plans and payroll are unchanged.

- Opening a PDF or picture stays inside the app. On that viewer the phone offers Open with another app (Word, Copilot, Drive, or another). A file the app cannot show is handed to that chooser instead of a new tab. The website keeps the pages and Save a copy. The chooser needs the 1.0.56 install; a phone already on 1.0.55 does not have it until that install.

## 2026-12-05 — A job list shows the step, not only "In progress"

Field jobs, on the website and the phone. Purchases, school fees, counter sales, collection plans and payroll are unchanged.

- The Jobs table and the job cards keep the status word (In progress, Assigned, and the rest) and add the step the job is on: "Waiting: Worker arrival", "Waiting: Work review", "After photos taken". The same line is on Home, the calendar, the store file and the phone Jobs list. A job nobody has been given, and a finished job, keep their status word only.

## 2026-12-05 — The purchase order code waits for the file

Field jobs, on the website and the phone. Purchases, school fees, counter sales, collection plans and payroll are unchanged.

- The code on the purchase order sits under the photos. A large purchase order is read after it has arrived, so the code is shown even when the download takes longer than a minute. Opening the purchase order still draws it inside the app. The same wait covers Open on that file.

## 2026-12-04 — On SGK, getting started says staff card

Sign-in and the getting-started guide. Field jobs, purchases, school fees, counter sales, collection plans and payroll are unchanged.

- Where the staff card is what people sign in with, a member who was sent no identity card is not asked to accept one. The step says "Accept your staff card". Sign-in that cannot find a card says "Accept your staff card in Inbox, then try again." The team list does not describe an identity card. The main edition still says identity card.

## 2026-12-03 — A field worker's inbox has no organisation banner, and a new job has no visit yet

Field jobs. Purchases, school fees, counter sales, collection plans and payroll are unchanged.

- On the website, a field worker's inbox does not show "Personal context", Switch organization or Onboard Organization. An owner or admin in their own space still sees that note. The phone inbox never had it.
- "Could not finish the visit" is on the job only after the worker has arrived. A job still waiting for arrival has no Visits section, on the website and the phone. A visit that already failed still shows.

## 2026-12-03 — A job card in the inbox opens the job, on both apps

Field jobs and platform request cards in the inbox. Purchases, school fees, counter sales, collection plans and payroll keep their own screens. Other request types on the website still show Details, Receipts and History.

- The website inbox uses the same "Open for your organisation" dialog as the phone: the job, the step, what the step means, and Continue. A job card there is the short card (the step and Open job). The steps, details and history are the job timeline, not a second copy in the inbox.
- On the phone, Open job sits above Mark as new, Archive and Delete.
- Opening the job switches to a pass for that job. The inbox list cannot be loaded with that pass. That is no longer shown as "Inbox did not refresh", and the pass stays while the job is open.
- A guide that says to tap a card lets the tap through to the card.

## 2026-12-03 — An invite link opened from WhatsApp loads on the website

Team invites. Field jobs, purchases, school fees, counter sales, collection plans and payroll are unchanged.

- The website join page reads and accepts the invite on its own address. A phone that opens the link inside WhatsApp no longer has to call the API host itself, which was reported as a connection error while the account had already been created. A slow start uses the API address built into the website and does not tell the person their connection failed. The phone app's join page uses the same words.

## 2026-12-03 — Guides stay on, and a practice job never bills

Field jobs only. Purchases, school fees, counter sales, collection plans and payroll are unchanged.

- An owner or admin lands in the organisation they last opened after sign-in. A field worker stays in their own space. The account line says Working as, or Your own space.
- The getting-started guide stays on the website Home and Inbox and on the phone Inbox until every step is finished and the practice job is done. The only way to hide it after that is Do not show again. Show me, a new job, the first opening of a section and the first opening of a job use the same glowing ring. A new job says Tap to open. Discover on the website shows the same organisations tip as Orgs + Contacts on the phone. Scan stays on the phone.
- A field worker's guide ends with a practice job, then where real jobs arrive. An owner or admin is shown the organisation they are in, the practice job, inviting the team, and the jobs mailbox.
- The practice job is a real field job flagged Practice. It is left out of bills, payouts, the ledger, Xero, work counts, the Jobs list, store files and reports. The person who started it can see it. Arrival is not refused for being away from a site. A second start reuses the open one.

## 2026-12-03 — A pasted photo and the purchase order both stay on the job

Field jobs from the mailbox. Purchases, school fees, counter sales, collection plans and payroll are unchanged.

- A photo pasted into the email is kept even when Outlook says the email has no attachments, and a long list of files is read page by page. The purchase order stays under Documents. The photo stays under Photos, on the website and the phone. The job's words stay the "Description:" line, not an arrival time. A hire notice, a Microsoft security mail, a quote and an invoice query are still not jobs. Jobs already read are checked once more on the next mailbox read.
- Checked against MyMobileWorkers on job 624968911. Their special instructions are the same sentence. Their attachments are the same three screenshots and the same purchase order. Their Media tab is the photos taken on site. Our Photos and Documents tabs stay as they are.

## 2026-12-03 — A field worker opens a job from the inbox

Field jobs, purchases, school fees, counter sales, collection plans and payroll. The phone already kept a one-item pass. The website now does the same.

- Opening a job, request, purchase or fee from the inbox asks to continue as the organisation, then opens that item. A field worker is not sent back to the inbox, and does not see "Only owners and admins can open the organisation." Owners and admins still open the organisation itself.

## 2026-12-03 — A removed person invited again is back on the team

Field jobs, purchases, school fees, counter sales, collection plans and payroll are unchanged. Leave and the other request menus stay hidden.

- Inviting someone who had been taken off the team puts that membership back, with the role on the invite. They see the organisation again. Someone already on the team is left as they are.

## 2026-12-03 — Request menus are hidden; jobs stay

Field jobs. Leave, expenses, salary advances and the other requests are unchanged underneath, and their screens still open from a direct address. Purchases, school fees, counter sales, collection plans and payroll are unchanged.

- The buttons that start or open those requests are hidden, on the website and the phone, in the personal account and in an organisation: Make a request, Ask for something, My requests, All requests, Staff requests, and Ask for time off. A new job is still started from Jobs.

## 2026-12-03 — One sign-in for a phone or an email, and People edits send a new staff card

Field jobs and the team. Purchases, school fees, counter sales, collection plans and payroll runs are unchanged.

- A person signs in with their phone number or their email, and with a PIN or a password. The same account works with fingerprint, face or screen lock, and with the wallet sign-in. Someone invited by email can join without a phone number and add one later.
- Only the person adds or changes the phone or email they sign in with, from Settings, Sign-in and security, on the website and the phone. A code goes to the new one, and their current PIN or password confirms it.
- An owner or admin edits a person's name, phone, email, staff number and skills on People with nothing locked. Changing the name, email or staff number sends that person a new staff card to accept. Editing the number on People does not change how they sign in.

## 2026-12-03 — One person for an imported worker and their invite, and waiting starts on 1 December

Field jobs and the team. Purchases, school fees, counter sales, collection plans and payroll runs are unchanged. An HSS invoice already recorded stays a purchase.

- Staff brought in from the old system and then invited are one person. The match is the phone number, or the name: the same name, a surname one letter apart (Gilson Kamau and Gilson Kamal), or a first name with "UK" or "SGK" after it when only one imported person has that first name. Two people who share a first name, such as the two Innocents, are left as two. The imported name, login and staff number are kept, and the invite's sign-in is moved onto that row. The spare row is closed.
- "Not assigned" and "waiting" days, on Home and the Jobs list, are counted from 1 December 2026. A job that arrived before that day is still open, and its age is the days since 1 December, not since the email arrived. The weekly chart still uses the day the job arrived.

## 2026-12-02 — An invite link for someone already on the team is a success

Field jobs and team invites. Purchases, school fees, counter sales, collection plans and payroll are unchanged.

- Sending an invite on WhatsApp still goes out when that person already chose a PIN. Opening the link, on the website and the phone, says they are already on the team and sends them to sign in. A person who has not chosen a PIN still confirms their name and chooses one.

## 2026-12-02 — A note sits on the job's history, and a worker sees only the job they are doing

Field jobs only. Purchases, school fees, counter sales, collection plans and payroll are unchanged.

- Someone in the office adds a note on the job's History, on the website and the phone. The note is one line in the same history as the other things that happened, with who wrote it and when. Special instructions stay the description of the work. A worker does not see History. (Changed 2026-12-08: a worker now sees the job's history, but not the notes list or the original email; see the 2026-12-08 lines at the end.)
- A worker does not open the organisation. From the inbox they open the one job they are doing, and only its details, so they can carry out the step. The jobs board, the price, photos, receipts, documents and history stay with the office. An owner, admin, supervisor, dispatcher, manager or finance person still sees the whole job.

## 2026-12-02 — An HSS invoice is a purchase on the job, and out of hours is marked

Field jobs, and the materials purchase an HSS invoice raises. School fees, counter sales, collection plans and payroll are unchanged. A "Buy materials" request raised in the app is unchanged; the invoice uses that same link and does not hold the job.

- An HSS invoice is recorded as a purchase for the job at the store printed on it (ST00-1577 is store 1577). The title is "Materials for" that job's number, the job number is the project, the site address is where it is delivered, and the purchase shows under the job's Related work. The customer order, the customer name and the HSS account are written on the purchase, with the goods and the amount. The invoice PDF and the other files on that email are kept on the purchase, and with the job's files when the job is known. The same invoice is recorded once. An invoice that arrives before its job is linked when the job is opened, including purchases already recorded. The organisation has already received the invoice, so the purchase is marked Invoice received. It is not sent for approval, it does not wait, and it does not open a purchase order after it. A collection note or a delivery note is not a purchase: when the site postcode matches a store, the note is kept with that job's files.
- Out of hours is an urgent mark, shown on Home and the Jobs list on the portal and the phone, ahead of the other marks. The mailbox sets it when the email itself says "(OOH)" or "out of hours". The time the email arrived is not used.

## 2026-12-02 — A job email's description is the fault, and its files stay with the job

Field jobs only. Purchases, school fees, counter sales, collection plans and payroll are unchanged.

- The description on the job card and the Jobs table is the Description line in the email when the sender wrote one. A Lidl purchase order with no such line uses the Order Info (the fault), not "Type - Model - order number". When that Order Info is a single word already inside a longer Problem Type ("damage" under "Kitchen cupboards damaged"), the description is the Problem Type. A short fault of more than one word ("drains blocked") stays as written. Lidl's later purchase order ("Order 2002839641 from 02.12.2026") uses its Description lines, the store printed on its own line (GB1357 is store 1357) and the address under that. The cover letter is not the description. A description someone in the office typed is left as they typed it. Jobs already opened pick this up on the next mailbox read.
- A quote sent for review, a PPM "completed tasks / not executed" report, a Microsoft security mail, and an office note that asks someone to review invoice queries are not opened as jobs. One that was opened and is still waiting, with nobody on it, is closed on the next mailbox read. A closed one stays off the Jobs list until Status is set to Cancelled. An order number in the subject keeps the email as a job. An HSS invoice is not a job: it is a materials purchase for the job at that store, described in the section below. A store email that names an order stays a job, and every file on that email is kept: the purchase order, and photos pasted into the mail. A signature logo, or an inline image of only a few kilobytes, is still left out.
- Photos from the email show under Photos, and the purchase order under Documents, on the portal and the phone. The same files sit on the Job created step.

## 2026-12-02 — Job filters fold away, and a job's History is what happened

Field jobs only. Purchases, school fees, counter sales, collection plans and payroll are unchanged.

- The Jobs list on the portal, the phone and the calendar/report uses one filter bar. Search stays out. Source, status, store, worker and a date range (today, this week, this month, last 30 days, or two dates) fold under Filters on the website and open in a bottom sheet on the phone. A count shows how many are on, and Clear turns them off. The same bar filters the portal's cards and table.
- A job's History is the email it came in on, the replies, and one list of what happened: who changed which detail (the old value and the new one), who the job was moved to, the price, a failed visit, a re-booking, a safety hold sorted out, a step handed out or finished, a photo, money, and a notice. The step timeline stays on Details. History does not show it again.

## 2026-12-02 — Home shows today, and open jobs carry urgent marks

Field jobs only. Purchases, school fees, counter sales, collection plans and payroll are unchanged.

- Home on the portal and the phone opens on today: jobs that came in, jobs booked, jobs from today with nobody on them, jobs on site now, jobs done, and failed visits from today. This week is the same six figures from Monday. A job from an earlier day is not counted in those tiles. All open keeps the longer view, including the eight-week chart. Jobs brought in from the old system are not counted in today or this week.
- An open job is marked in its own colour, on Home and on the Jobs list, on both apps. Out of hours (indigo) comes first: the job's priority is out of hours, or the email says "(OOH)" or "out of hours". Failed / repeat (red) is a failed visit, a return visit, or a job number ending `_1` or `_2`. Also at this store (orange) is a new job at a store where someone is already on another job; the hourly check tells that worker and the office once, so the same person covers both. Waiting a week (violet) is an open job with nobody on it that came in more than seven days ago. A finished job carries none of these.
- Home names each of those jobs with its store, order number, site and worker, and lists each worker's open jobs, jobs done today and failed visits.
- A jobs-mailbox check that fails says the mailbox could not be checked, and offers Refresh. It does not say the mailbox is not connected.

## 2026-12-02 — Production jobs before 1 December were removed for SGK

The first run used the local organisation id, so it removed nothing. The second run, against the production SGK organisation, removed workflow steps 434, work events 91, job intake attachments 89, job mail messages 172, job intakes 215, job history 444, job attention log 2, job map geocodes 25 and workflow runs 661. The purge flag was then removed. Mail is still read only from 1 December.

## 2026-11-21 — A client’s job link keeps the store signature apart from sign-off

Field jobs only. The link a client opens names the work first, then the job number, and says “Worker booked” rather than a stage code. The store person’s signature is shown on its own. “Signed off” stays the office step, so a signature does not mark the job signed off.

## 2026-11-21 — Bring in stores, jobs, vans and rates from a file; bills stay on the store

Field jobs and the organisation's contacts only. Purchases, school fees, counter sales, collection plans and payroll are unchanged, except that a store (a contact with a store number) no longer appears as someone who can go out on a job, and no longer appears in a supplier list.

- Stores & vans → Import, on the portal and the phone, reads a CSV (or a JSON list) saved from the old system. Stores and clients become outside contacts, one per store number. Open jobs wait to be booked. Finished and cancelled jobs are history: they show in the Jobs list and the report, and they never start a job, send a bill or pay anyone. Vans and rates join the registers that already exist. The same file again adds nothing. A row with a problem is skipped and the reason is shown.
- Picking a store fills the job's store number as well as the client name and phone. The job's bill is stored against that store contact, so Money in and the store's open bills find it whether the number was typed `0772…` or `+263…`. A store with no phone is labelled as such, because a text cannot be sent. Money out leaves stores out of the supplier list.

## 2026-11-21 — Field jobs: one list, the mailbox thread, and what is filled in on site

Field jobs only. Purchases, school fees, counter sales, collection plans and payroll are unchanged.

- The Jobs list on the portal and the phone reads one register: booked jobs and jobs still waiting in intake (mailbox or written down by the office), filtered by source, status, store, worker and dates. The day or week calendar, the report and the spreadsheet export use that same list.
- A reply in the mail conversation that started a job, including the office's answer in Sent Items, stays on that job. It does not become a second job.
- The job sheet, the store signature, the client link, the rate card and the daily van check are stored for field jobs. They do not move a workflow step, so a job that skips them follows the same steps as before. On the phone, the person doing the job can open Stores & vans to record the daily check. Booking a job that is waiting stays with the office.

## Organisation setup: progressive disclosure

- Portal and mobile share the same next-step overview: one suggested action,
  visible progress, and an expandable full checklist. Request availability stays
  separate from checklist completion; branding and team invitations do not imply
  that every request is blocked.
- Organisation settings use visible group headings — **People and
  responsibilities**, **Work and communication**, **Advanced settings** (one
  collapsed section) and **Support** — and each row shows its current status as
  supporting text (for example "3 members", "None yet", "Standard look") rather
  than a description where a value is known. Existing record-settings deep links
  still open the checks panel. Mobile retains its existing owner/admin visibility
  rules; items without a mobile screen (Stand-ins, Trusted partners) stay portal-only.
- Navigation keeps Settings after the work items, with **Help & Feedback** last:
  portal sidebar group "Settings" (Organisation setup for admins, Settings, Help &
  Feedback), the settings home, the mobile account drawer and the organisation
  settings list. The page formerly titled "Setup & settings" is now
  "Organisation setup", matching the label that opens it. The duplicate
  "Set up your organisation" tip no longer appears above the next-step overview.
- `/help` (portal) and `/help/` (mobile) share `HelpAndFeedback`: short common
  questions that each link to the relevant setting, "Show the getting-started
  guide again", and feedback. Feedback links come from the optional
  `NEXT_PUBLIC_FEEDBACK_EMAIL` / `NEXT_PUBLIC_FEEDBACK_WHATSAPP`; without them
  the page offers "Copy a feedback note".
- The five-question guide keeps existing defaults, payment choices, approval
  rules and the preview-before-save contract. Existing-software choices are
  expandable, with the current operating mode visible in the summary. Short,
  shared explanations clarify each question and distinguish practice payments
  from real money.
- Starting an unanswered checklist opens the full guided setup rather than
  saving disconnected individual answers. Saved answers remain editable one at
  a time.
- Guided-setup answers are kept as a per-organisation draft on the device
  (`credoOrgSetupDraft`) once the owner interacts. Returning restores the saved
  question with a "Picked up where you left off" notice and **Start again**; the
  setup overview shows a single **Resume setup** card (with **Discard answers**)
  in place of the next-step card. Confirming the review clears the draft.
  Nothing reaches the organisation until the review is confirmed. Single-question
  edits are not drafted and say so.
- Portal type checking: `types/phone-modules.d.ts` declares the
  `country-flag-icons/react/3x2` and `libphonenumber-js/min/metadata` subpaths,
  which `tsconfig` `paths` maps to runtime `.js` files for Next.

Design references: Android guidance for
[onboarding](https://developer.android.com/design/ui/mobile/guides/patterns/onboarding),
[help content](https://developer.android.com/design/ui/mobile/guides/patterns/help-content)
and [settings](https://developer.android.com/design/ui/mobile/guides/patterns/settings).

## Shared-browser follow-up: request details and credential offers

- Live SGK acceptance exposed an organisation request opening the personal
  `/mine/{id}` endpoint. Operational rows now retain their organisation context;
  both clients reject empty/mismatched details rather than rendering a fabricated
  "Request / Draft". Missing personal details return 404. Purchase requests use a
  descriptive type, not their initiation CTA.
- List and detail progress now use the same persisted events. The existing SGK
  materials request shows its actual actors/history, purchase-request type and
  4/5 progress; the unrecorded fulfilment step is not invented. History Table and
  parent job -> purchase-request navigation were exercised in the shared browser.
- Manage records (formerly "Credential operations") reuses the original branded cards, modal and claims-form
  presentation found in Git commit `497f84c`. A clean card catalogue, focused
  issuance popup and dedicated offer page replace the always-visible raw form.
  Offers and issued credentials have separate tabs; lifecycle actions request a
  reason in a confirmation dialog.
- Tenant-seeded definitions are capabilities, **not tenant selections**. The new
  catalogue follows the existing questionnaire/entitlement/workflow configuration
  and enabled record settings. Unconfigured, disabled and foreign templates add
  nothing; unrelated health/commerce/staff models do not appear on SGK. Direct
  issuance and replacement enforce the same catalogue server-side. Source-backed
  records keep their workflow approvals/evidence; generic configured types are
  not guessed from sector names.
- The original offer-page presentation now reads an existing pending offer through
  an owner/admin, issuer-scoped API. It does not issue on page load or treat opening
  a wallet as acceptance. Expired/accepted/resolved offers cannot supply a current
  link. Copy failures are visible; the raw link is collapsed by default. Legacy
  issuance entry pages lead to the same workspace; explicit verification mode is
  preserved.
- Live SGK browser checks confirm the scoped catalogue and existing pending-offer
  page. Some historical offers contain `localhost` addresses: the page explicitly
  warns they cannot be redeemed from a phone. Resending the same link cannot fix
  its origin; source-controlled replacement is required. No records were replaced,
  revoked or accepted during these read-only checks.
- Focused credential/questionnaire regression: **3 suites / 25 tests pass**.
  Isolated browser checks exercise required claims, typed numeric/boolean/structured
  values, backend/schema failures, holder-identity override rejection, source-flow
  gates, narrow cards and the dedicated offer page. Fixture submissions are not
  live issuance evidence.
- The request follow-up reached **12 suites / 182 tests**. Portal typecheck and
  integrated TSOA/OpenAPI/API build pass; credential catalogue/controller lint is
  clean. The previously delivered Android 1.0.15 (16) predates these follow-up
  request-detail fixes and is not evidence of their installed-device acceptance.

Still outstanding: the raw commerce-oriented New Request form, the complete live
family create/action/outcome matrix, installed-phone acceptance, and configured
consented WhatsApp delivery. This follow-up does not declare the architecture plan
complete.

## Shared request experience: implemented increment

The request layer now has one data-only
[experience contract](../src/config/requestExperience.ts), consumed by both apps.
It reuses the existing request lifecycle, workflow engine, actor resolution,
history and related-work components; it is not another workflow engine.

### Behaviour

- Exact family declarations cover purchases/AP, collections/AR, fees,
  commerce, staff and field requests. An unknown request name uses an explicitly
  logged generic review, not a requisition guessed from name fragments.
- A tenant's persisted workflow template can declare its family, review action,
  optional fulfilment action, phase labels and decision-only semantics.
  The owner/admin-only
  `PUT /api/organizations/{orgTenantId}/workflows/{templateId}/request-experience`
  accepts `{ expectedVersion, experience }`. Revision checking and saving occur
  in one SQLite transaction. Foreign templates, stale revisions, unsupported
  versions and phases fail explicitly. Since 2026-10-27 a template may also name a
  step the platform does not ship (`isStageAction`: lowercase words joined by
  underscores); it is routed and proof-gated like a built-in one.
- These declarations also supply actor requirements to existing setup/readiness
  reports and determine request inbox routing. Metadata does not register new
  executable actions, grant permissions, waive proofs or activate modules.
  Existing payment-request follow-up retains its `record_payment` actor.
- Request lists/details include resource-bound progress. Portal operational
  requests offer Cards/Table; personal requests on portal and mobile use the same
  progress projection and existing history Timeline/Table components.
  Details load persisted events and actor names. Late responses from a previously
  selected personal request cannot overwrite the next selection.
- Review completion uses the decision event's actor/time, not the review-start
  actor/time. Resubmission begins a fresh progress attempt while retaining old
  events in history. Declined/cancelled/expired work does not complete later steps.
  Leave approval needs no invented finance release or FEPT checkpoint.
- Inbox cards carry authoritative request identity, including custom request
  names and delegated cards. Notifications link to an exact `inbox?item=...`
  when a recipient-owned item is available; foreign-holder/organisation items
  cannot provide that link. Missing items display an explicit unavailable message.
  Opening a link does not approve the task or submit a proof.

### Verification and delivery

- **11 suites / 175 tests pass**, covering request experiences, request-type SSI,
  request families/handoffs, workflow handoffs, task context, organisation
  configuration/readiness/membership and transactional notifications.
- Backend, portal and mobile typechecks pass. Focused metadata/repository/routing
  lint passes. TSOA routes/OpenAPI were regenerated and patched; integrated API
  compilation and the Android release build pass. Mobile's web release command
  skips its own lint; this is not a claim of a full repository lint pass.
  A broader check of the existing organisation controller/request service remains
  non-clean with formatting/import debt; unrelated file-wide reformatting is not
  included in this increment.
- Intercepted-API browser checks on both apps verify leave and
  purchases/AP/AR/fees/commerce/field progress, a custom equipment declaration,
  recorded actors in history Timeline/Table, late-detail isolation, and exact
  inbox selection without approval. Portal operational Table opens the existing
  request detail/history. These are UI checks, not live per-family delivery.
- Signed APK **1.0.15 (16)** includes this request UI. Signature, packaged version,
  Capacitor App plugin and wallet schemes were checked. It targets the current
  HTTPS test tunnel; tunnel availability remains necessary.
- The local API was rebuilt/restarted. Migration 125 and its template metadata
  column are persisted. Local/tunnel health and portal sign-in return HTTP 200;
  the new configuration route returns 401 without authentication. An isolated
  real Credo holder still resolves a live signed login request and rejects a
  changed outer `client_id`.

### Scope and remaining gates

This contract describes **request progress**, not arbitrary workflow-run
execution. Approval/completion of a request does not establish payment
settlement, credential issuance, holder acceptance or closure of its whole
related-work family. Existing specialist finance/FEPT and credential operations
surfaces remain authoritative for those states. No second child history is added.

Future supported request types need a valid domain/create handler and existing
authorisation/module/proof policy, a tenant template declaration (or a code-owned
family declaration), configured actors and legitimate source events. The shared
list/detail/inbox renderer then needs no new per-type switch. Publication in the
request catalogue and specialist business outcomes still require explicit wiring;
this does not make arbitrary templates executable.

Template experience configuration is resolved live, not snapshotted per request.
There is currently no dedicated visual editor for this metadata. Full live
create -> actor action -> related outcome journeys across every family remain
an acceptance gate. Installed-phone cold/warm links and approval-to-portal login
remain unverified; WhatsApp needs approved sender/template/consented-recipient
configuration before live acceptance. No live messages or payments were sent
in this increment. Service broadcasting remains deferred.

## Local phone-to-portal wallet sign-in

- Start the API with `PUBLIC_BASE_URL` set to its public HTTPS tunnel before agent
  initialization; the APK API URL and OID4VP request/response URLs must reach the
  same API instance. The local portal can use localhost for that same instance.
- CORS admits Capacitor's `https://localhost` / `capacitor://localhost` origins,
  the wallet sign-in `x-login-poll-token`, and the ngrok warning-bypass header.
- Portal and mobile PIN login use one phone-or-email field. Portal wallet polling
  stops when the QR dialog closes, a newer attempt starts, or the page unmounts.
- A build, a displayed QR, and successful pending polling do not establish a
  completed native wallet login; scan, holder approval, and portal session
  collection still need to be exercised on the installed APK.
- Authorization links now preserve the complete SDK-generated request in wallet
  login, partner verification and workflow stage proofs. Rebuilding a link from
  only `request_uri` discarded `client_id` and caused real holder resolution to
  fail before consent. An isolated real Credo holder resolved a live signed login
  request after this fix and still rejected a deliberately mismatched `client_id`.
  This verifies request resolution, not physical-phone login completion.

## Wallet scanning and contextual Home actions

- Scan offers camera or paste without first choosing an exchange type. OpenID4VP
  sign-in/sharing requests go to the existing personal-holder credential
  selection and consent screen, never the credential-offer acceptance endpoint.
  Previously, choosing “Save Credential” incorrectly sent presentation requests
  to issuance and could report an expired offer.
- Credential-offer QRs retain their existing acceptance path; unknown QRs are
  not treated as offers by the default scanner. Explicit workflow scan modes
  and their requisition/run context remain supported.
- Home keeps Scan and one contextual Request entry, plus its existing
  pending-work/inbox sections, rather than duplicate receive/share/pay/navigation
  buttons. Removing Request entirely was a regression: the existing request sheet
  is mounted again. Members can request items/purchases where purchases are
  selected, leave/expenses where staff tools apply, records again, and services
  from other organisations. The API still checks membership and work-area access.
  Request choices/status words now have one shared implementation for both apps.
  Field-job shortcuts require employee context, an active field workflow and
  assigned work. Organisation scan actions are hidden in personal context even
  if an organisation token remains stored.
- QR dispatch has 12 regression cases. Browser checks with intercepted APIs
  verify presentation routing, offer acceptance and simplified personal Home;
  they do not prove cryptographic verification or native phone sign-in.
- Native scanning offers camera or manual paste before requesting camera access;
  a camera failure is no longer required to paste a copied wallet link.
  The Android app registers the supported OpenID wallet schemes and uses the
  Capacitor App plugin for warm/cold link events. This is custom-scheme handling,
  not verified HTTPS app-link association for an arbitrary tunnel domain.
- The preceding signed Android test build was **1.0.14 (15)**. Its packaged signature,
  Capacitor App plugin and wallet-scheme declarations were checked. Launch URLs
  are consumed once rather than replayed on each navigation, while a subsequent
  warm-link event can reopen the same request after leaving its consent screen.
  Installed-device cold/warm navigation and approval-to-portal completion remain
  unverified because no Android device was attached.

### Verification boundary for this increment

- Eight combined suites pass **94 tests**, covering canonical wallet/partner
  request URLs, missing-request failures, QR dispatch, member item requests,
  organisation configuration/readiness gates and transactional notifications.
- The integrated API build, portal typecheck and signed Android release build
  pass. The restarted local API, public tunnel and portal login respond; an
  isolated real holder still resolves a live signed request and rejects a
  mismatched outer `client_id`.
- Real phone approval and WhatsApp provider acceptance/delivery are not implied
  by these tests. No live WhatsApp messages were sent.
- At that milestone the shared future-flow contract and broad
  purchases/AP/AR/fees/commerce/staff rollout were outstanding. The shared request
  increment above supersedes that status for request presentation/routing, not
  for every specialist business journey.

## Wallet credentials are held under the person's own key (latest)

- Accepting an offer and sharing a proof now run in the person's own wallet. Each credential
  is bound to that wallet's own key, so only that person can present it. Before this, every
  card was bound to the platform's key, and wallet sign-in could not prove who held it.
- Cards already in wallets are replaced automatically, with the same details from the same
  issuer, at PIN sign-in or when the inbox loads. The old copy is withdrawn as "replaced".
  Withdrawn cards are not brought back.
- Checked locally on existing accounts:
  - a platform identity, organisation staff cards (SD-JWT), job and request records, and a
    checkout receipt were all replaced;
  - wallet sign-in then succeeded, and a replayed answer was refused;
  - a payout proof from the owner's wallet was accepted by the organisation's verifier.

## Inbox acceptance follow-up: isolated local browser verification

The next acceptance order is inbox/task-context parity first, then the SGK job and
billing journey. Verification found and repaired two additional UI-context gaps:

- All supported task-route branches now reject conflicting item identifiers,
  repeated identity parameters and conflicting run aliases. Photo, payment,
  requisition and proof links cannot introduce another business item. The job-card
  route cannot be used to change to another finance tab. Proof-session request IDs
  remain distinct from business-item IDs.
- Portal organisation-switch responses and the mobile inbox consent/switch flow
  check that the initiating account/task context has not changed before applying
  the result. A delayed switch cannot overwrite a newer stored account/task choice.
  A failed portal switch no longer ends a different task selected while it waited.
  This guard does not establish that every asynchronous data loader is race-safe.

Seven new route cases failed before the shared guard fix. The final focused
regression set passes **10 suites / 114 tests**, including the actual portal switch
helper with delayed responses, shared route checks, existing run-access decisions,
assignment lifecycle, truthful billing/history and two-player field jobs.
Backend, portal and mobile typechecks pass. No controller contract changed in this
follow-up, so API regeneration was not required.

The earlier separate organisation-configuration baseline was **6 passing / 5 failing**;
the bounded setup-contract follow-up below supersedes it. Focused root-test lint also
reports existing dependency/import and fixture-accessibility rules; lint is not
claimed clean.

### Organisation setup contract follow-up

The later focused baseline was **13 passing / 8 failing** across configuration,
readiness resolution and execution gates. Fixture-only repair reduced this to
**18 passing / 3 failing**: the fixture had ignored `{ setup: 'new' }` and seeded
no setup rows after migration 117. It now explicitly mirrors new provisioning
(`unconfigured`) and migrated organisations (`legacy`), with project-local databases.

The remaining service defects are repaired:

- Scope answers (kinds, modules or operating model) require the current revision
  on both legacy and explicit configurations. Staff-card settings alone do not.
- Legacy staff-tool saves retain their effective finance/kind-derived scope.
  Explicit selections remain separate from entitlements; an unentitled selection
  stays selected but cannot run.
- Catalogue template identities and their instantiated IDs are shared by setup
  gating and readiness resolution, rather than trusting generic `finance` or
  `utilities` categories. Meaningful custom categories retain their fallback.
- Module removal checks requests and concrete workflow identities. Pending,
  running and paused runs block removal; completed, cancelled and failed history
  remains readable and unchanged. Retrying failed history rechecks selected scope
  and readiness before changing the run.
- Direct starts and nested `workflow.start` / `workflow.trigger` starts enforce
  the child workflow's scope. SSI prerequisites and checkpoint proof logic are
  unchanged; these tests do not establish live wallet proof acceptance.

Validation: `NODE_OPTIONS=--experimental-vm-modules npx jest
tests/org_configuration.test.ts tests/org_readiness_resolver.test.ts
tests/org_readiness_gate.test.ts --runInBand --forceExit` passes **3 suites / 28 tests**.
Adding `tests/stage_proof_dcql.test.ts` and `tests/workflow_handoff.test.ts` passes
**5 suites / 47 tests**, including organisation-template-specific prerequisites.
Backend (`npx tsc --noEmit -p tsconfig.build.json`) and focused service/test
typechecks pass. Earlier runs encountered transient errors in concurrently edited
outbox/request services; the final checks pass without edits to those parent-owned
sections. No controller or generated API contract changes were required.

| Acceptance area                                                           | Evidence                                                                                                                           | Remaining requirement                                       |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Same-item routing, proof/photo/payment links, duplicate/conflicting IDs   | Automated regression pass                                                                                                          | Mounted portal/mobile browser journeys                      |
| Stored account/task changes while switch response is pending              | Shared guard and actual portal-helper tests pass                                                                                   | Cross-tab and mobile interaction acceptance                 |
| Personal-context restoration and same-org entry                           | Shared portal close/current-stage inbox verified; shared mobile consent, reload, close and manually active same-org entry verified | Completion, expiry/error and linked-child browser matrix    |
| Current vs former worker, inactive membership, checker, audit-only access | Existing controller/access regression pass                                                                                         | Production-authenticated actor journeys                     |
| SGK assignment/materials/billing/history                                  | Existing focused and two-player regression pass                                                                                    | Live end-to-end demonstration without real provider effects |
| Linked-child navigation and all delayed data loaders                      | Not established by these tests                                                                                                     | Explicit item-scoped browser acceptance                     |

An isolated local API and portal now run against session-specific SQLite/Askar data,
without provider credentials or real messaging/payment effects. The shared browser
verified personal inbox → organisation consent → assigned job in a task-only shell.
Starting the job persisted `await_arrival`; reload showed the arrival controls.
Closing returned to the personal inbox, whose existing job continuation now says
“Confirm arrival”. The initial immediate snapshot preceded this refresh; it is not
evidence of a failed start. The logged `WORKFLOW_PAUSE` was expected control flow,
not an action failure; it no longer produces an error-level “Action failed” entry.

Fresh-organisation issuance exposed a missing JobAssignment model registration,
now repaired with a first-use regression. The latest focused assignment, route and
portal-switch run passes **3 suites / 50 tests**; the later combined job, access,
handoff, proof, context and two-player run passes **8 suites / 99 tests** with
open-handle detection. All three typechecks pass.
Portal and mobile step submissions now check the shared result assertion before
showing success, including when HTTP succeeds but the workflow result reports failure.
Mobile shared-browser login and current-stage inbox loaded. Receipt sync exposed
missing context headers in the API CORS allowlist; all three existing mobile headers
are now permitted, verified by an HTTP 204 preflight against the rebuilt local API.
Browser focus emulation resolved hidden-tab animation-frame suspension without app
changes. Normal shared-browser mobile clicks then verified consent → exact arrival
step, checkpoint form, reload, close → personal inbox, and the same path when the
organisation was already manually active. Task mode now hides the account/settings
entry points and organisation-wide bottom navigation. Its header sits below the
task drawer so the real close button remains clickable at phone width; ordinary
personal/organisation shell behaviour is unchanged. Browser assertions confirmed
zero bottom-nav/settings entry points during the task and personal context on return.

The complete SGK billing/materials journey, task completion/error/linked-child matrix
and browser permission-denied background queries remain outstanding. No real payment,
message or external-wallet cryptography pass is claimed; no pilot data was changed.

## Linked parent-child navigation closure (latest)

- Related work links now open explicit server-linked children and parents inside the same inbox task scope, without allowing unrelated organization routes.
- Existing timelines/history views were kept; they now show compact “Open …” actions for recorded related items instead of adding a second timeline.
- Mobile and portal both preserve the original task `startedAt`, admit only validated linked targets, and reject stale/cross-org/context-changed path extension.
- Portal request deep links now load the exact request item during task mode (not broad list loaders), and close/back returns to personal inbox without triggering a new org-switch prompt.
- Mobile sheet back handling now respects task route history for parent/child navigation and no longer strips task URLs as generic drawer history.

Validation:

- Focused tests: `tests/inbox_task_context.test.ts` + `tests/job_workflow_alignment.test.ts` (**2 suites / 52 tests passed**).
- Combined regression: assignment + run access + handoff + task context + stage proof + SGK + portal org context (**8 suites / 109 tests passed**).
- Typechecks: mobile, portal and backend build configs all pass.

## Materials and wallet sign-off: latest isolated acceptance

The shared portal/mobile journey now reaches a closed local demo job through the
existing engine, not a second workflow or timeline:

- Owner approved the linked USD10 materials request. Approval left the parent held
  at receipts; it did not imply that materials had been bought.
- The linked request's family strip had accidentally hidden approval, receipt and
  completion controls. Only redundant routing explanations now depend on whether
  a family strip exists; actions and the recorded receipt remain visible.
- Owner completed the purchase through the existing receipt form with an explicitly
  labelled synthetic receipt. An empty save was rejected. A transient connection
  reset did not record completion; after checking that state, retry saved exactly
  one completion event with the owner as actor.
- Mobile reused that purchase receipt and its SHA-256 hash in the parent, then
  advanced to after photos. The worker submitted a labelled synthetic after photo
  and simulated GPS. These are test fixtures, not evidence of actual site work.
- Owner reviewed the photos/receipt and recorded a clearly labelled demo review.
  Sign-off then required the actual personal wallet's staff credential.
- Portal had silently omitted staff/role credential offers from personal inbox.
  It now uses the existing record acceptance path with the personal token, while
  organisation record offers keep their organisation token and storage scope.
- Wallet review now displays loading, missing-request, no-match and failure states
  instead of silently falling back to the records list. Retry and a simulated 503
  were verified in the shared browser; no Share action was exposed on failure.
- A failing regression reproduced portal task scope rejecting its own wallet proof
  review route. The guard now admits only approval review with one request source,
  the same organisation and the same job/requisition. General wallet navigation,
  conflicting identifiers and unrelated items remain rejected.
- After an old proof session correctly reported expiry, a fresh request completed
  the real local holder presentation and proof-complete calls (both HTTP 200).
  SQLite records the owner's acknowledgement as verifiable with
  `EmployeeCredential`, and the job as completed. No plain-resume bypass was used.
- Reload showed the closed job in mobile. Closing its drawer restored the personal
  inbox and removed the task marker and temporary organisation token. Portal also
  returned to personal context without retaining those values.

Client billing remains an independent fact: the projection shows USD150 owed and
USD0 received, with invoice delivery needing attention. Worker payout and its
receipt are skipped because this job has no worker payout. No real purchase,
payment, provider delivery or production/external-wallet assurance is claimed.

The job-to-billing task-route gap described during this acceptance is now closed;
see the scoped billing results below. Client settlement and personal purchase-stage
summary hydration remain outstanding.

Validation: **9 suites / 113 tests pass** with open-handle detection, including
receipt deduplication/actor history, parent advancement, task routing, assignment,
run access, stage-proof DCQL and two-player SGK tests. Portal and mobile typechecks
pass. The separately run legacy `request_handoff` suite has **4 failing / 3 passing**
tests: four fixtures omit required organisation procurement setup and are rejected
by the existing setup gate. Those failures were not bypassed or counted as passing.

## Scoped client billing: isolated acceptance

- Both portal job billing buttons now register only the recorded job/payment-link
  route as a linked target. This preserves the original task, its start time and
  personal inbox return; it does not admit the general finance area.
- In task mode the portal reads the exact authorised run first, checks its recorded
  link ID, then reads that link and checks the reciprocal `sourceRunId`. Missing or
  expired context cannot fall through to organisation-wide finance loading.
- Mobile reuses its existing billing drawer from both job billing entry points.
  A simulated HTTP503 showed an explicit billing error and left the job available
  rather than dismissing it first.
- Exact payment-link reads return `{ link }`. Billing opens and refreshes on both
  apps now unwrap that envelope. Delayed results/errors are discarded if the
  initiating account or task changed.
- Shared-browser owner portal and assigned-worker mobile checks verified the job,
  billing and return-to-job controls. Portal reload and browser Back retained scope;
  closing either billing drawer restored personal inbox and cleared temporary
  task/org credentials. The worker's edit/resend/renew controls were disabled.
- Resource timing after a scoped portal reload showed the exact run and link reads,
  not finance collection/list requests. Opening mobile billing fetched just the
  exact recorded payment link.
- These billing checks used the already-completed local demo job. Since its
  actionable inbox item was resolved, task-resumption markers were explicitly
  seeded for browser acceptance after normal authenticated organisation switching.
  This verifies scoped continuation, not a newly delivered inbox notification.
- Owner used the existing resend and renew/resend buttons against disabled local
  messaging providers. Both attempts were recorded as **Not sent**, with channels
  skipped. Renewal changed the short URL, not the link record or debt: SQLite still
  contained one payment link and one receivable, with the same obligation ID and
  USD150 outstanding / USD0 received. No real message or payment occurred.

Validation: **9 suites / 114 tests pass** with open-handle detection, including
recorded billing target admission, conflicting link/run/query rejection, preserved
return/start time, and existing delivery/renewal/debt invariants. Portal, mobile
and backend typechecks pass. A delayed-response browser probe did not confirm
response completion; it is not counted as passing coverage. Legacy
configuration/procurement fixture failures, client settlement, live-provider
delivery, delayed/cross-tab browser acceptance and broader
SSI/outbox architecture work are not claimed complete.
No controller contracts changed, and no generated routes were edited.

## Existing simulated checkout: settlement and receipt follow-through

The isolated demo invoice has now been paid with the **existing Simulated pay**
provider. No second simulator, payment engine, receivable or timeline was added.

- Organisation setup already selected the simulated provider. Public checkout had
  ignored that selection and advertised only EcoCash. It now reads the existing
  payment setup, exposes Simulated pay when selected, and reuses
  `ExternalActions.initiateEcoCashPayment` with explicit simulation and no live API
  key. An unrelated organisation cannot enable that method for another merchant.
- The owner signed into a personal wallet and acted as the labelled demo payer;
  this was not an independent real client. Portal checkout showed the no-real-money
  method and used the existing public-pay, webhook, settlement and receipt path.
- Payment reference `SIM-D9238119` settled the original USD150 obligation
  `REC-C4B6533B`. Persistence still contains one link and one obligation. The billing
  child completed; the parent job stayed completed/RECONCILED, with no worker payout.
- Both portal and assigned-worker mobile billing showed **USD0 outstanding /
  USD150 received**, and no resend/renew controls for the paid link. Prior skipped
  delivery attempts remain truthfully recorded as Not sent.
- Checkout had claimed the receipt was already saved, while portal inbox omitted
  payment/invoice offers. It now directs the holder to their inbox and describes
  offers rather than claiming automatic storage. Portal reuses its existing
  personal-token Keep record action for these offers.
- A real pending-receipts query failed silently: it referenced a nonexistent
  merchant column and `ack_payment_receipts.resolved_at` had no migration.
  Migration 119 adds the resolution column through normal startup. Merchant data
  is read from existing payment metadata; query failures now surface explicitly.
  The holder accepted the invoice and receipt in the browser, and both appeared in
  saved records. Receipt resolution and invoice acceptance persisted after reload.
- Inspection of that first receipt exposed a pre-existing attribution bug: the
  webhook used the payer tenant as merchant/issuer. Corrected future issuance to
  use the payment's recorded merchant tenant, while retaining the payer as holder.
  A controller integration regression exercises the actual simulation, webhook,
  ledger allocation, correct merchant claims/header, and duplicate replay.
  **The earlier demo credential was not rewritten or silently replaced**; its
  pre-fix attribution remains a fixture limitation, not production SSI sign-off.

Validation: **11 suites / 125 tests pass** with open-handle detection; portal,
mobile and backend typechecks pass, and the existing compile command regenerates
TSOA routes/OpenAPI. An expanded run additionally tried legacy FEPT/school-fee
chain suites: **7 failures** stop at missing organisation setup prerequisites
(4 field-job, 3 collections fixtures), before checkout. They were not bypassed.
Logs are retained in the session workspace as `simulated-settlement-focused.log`
and `simulated-settlement-regression.log`.

Remaining: personal purchase-stage hydration, receipt-count parity on portal
home/navigation, delayed/cross-tab/expiry browser acceptance, corrected-merchant
live receipt/replacement acceptance, and the broader SSI assurance/outbox work.
No real funds, provider messages, production data, commits or deployments.

## Billing, assignment records and job histories: current implementation qualification

These changes extend the existing workflow engine, record dispatcher and payment
link service; they do not introduce another engine or a capability-selection UI.

- Billing-only retry keeps a closed job closed and reuses the existing billing
  child and debt. Resend and renewal retain the same receivable; renewal invalidates
  the old link. Delivery attempts distinguish provider acceptance from failure,
  and neither is evidence that the client paid. Portal/mobile use the same billing
  details and truthful job-stage outcomes.
- New field-job templates issue `JobAssignmentVC` to the actual assigned worker.
  Old field-job action snapshots naming `RequisitionVC` are normalised at issuance.
  An existing legacy assignment record can be replaced explicitly by an active
  organisation owner/admin in either app, without resetting job progress.
- Assignment offers request a 30-day issuer offer/session lifetime through Credo's
  top-level `expirationInSeconds` option. This is not credential validity and does
  not extend access-token lifetime. Current unclaimed expired offers can be renewed;
  cancelled, replaced, saved or withdrawn offers cannot be used to recover old
  assignments.
- Reassignment withdraws old offers, revokes saved assignment records and delivers
  the replacement to the current worker. Revocation also uses the run's saved
  record reference if its inbox row is missing. Issuer-side checks reject stale
  bearer offers, including replaced legacy records, outside the app's accept API.
  Named external workers retain item-scoped eligibility; explicitly inactive
  organisation membership prevents assignment-record issuance.
- If record transfer fails after reassignment, the API explicitly reports that the
  job moved but record delivery failed. Retry the same reassignment to recover
  delivery without adding another reassignment event. If offer renewal fails after
  withdrawal, the old link stays withdrawn; an authorised operator can recover
  delivery by reassigning to the same current worker.
- Current-stage inbox continuations resolve obsolete cards, name the existing job
  and required action, and do not present the continuation as a new request.
  Organisation-held records remain in the organisation wallet. Portal/mobile
  histories and exported tables retain skipped/held reasons and do not equate
  job closure with invoice delivery, payment collection or worker payout.

Verification: nine focused suites / 95 tests pass together, covering assignment
lifetime, renewal, reassignment, replacement, issuer guards, billing/history
alignment, run access, task context, handoffs, stage proofs, canonical HR and the
two-player field-job journey. Backend, portal and mobile typechecks pass. Focused
assignment backend lint passes; repository-wide lint is not claimed. Routes and
OpenAPI were regenerated from controllers rather than edited by hand.

External issuance/payment providers are stubbed in these tests. Live browser,
external-wallet cryptographic issuance, production authentication and status-list
publication acceptance remain outstanding. Inbox back/error/reload/cross-tab and
linked-child journeys still need live acceptance. Assignment renewal/transfer is
serialised per run within one process, not through a distributed durable lock.
These results do not establish full architecture or production readiness.

## Access and inbox-task closure: earlier baseline qualification

Onboarding is answer-driven. It does not display a capability/module catalogue for
selection; answers determine relevant work areas and setup prompts. Internal module
identifiers are a server configuration contract, not a new onboarding UI.

- Run reads, list results and generic resume now use the shared run-access policy.
  Current assignment takes precedence over stale input, and historical checkpoints
  do not grant ongoing access. Explicitly inactive membership revokes named-worker
  access; named external contacts without a membership row retain the existing
  actor model's item-specific eligibility.
- Reading is distinct from acting: only the worker/admin advances worker stages,
  the existing actor resolver controls inspection/review, and acknowledgement/payout
  must use the wallet-proof endpoints. An audit permission is not a mutation grant.
  Resume accepts only current-stage fields, so submitting a future checkpoint or
  changing actors/proof requirements cannot pre-fill a later step.
- Inbox task markers are bound to an item rather than the entire finance area.
  Mobile and portal share the route contract. Expiry restores personal context,
  and the marker is stored alongside the shared organisation context so another
  tab cannot retain an unmarked temporary organisation session. Account-picker
  switches deliberately clear the temporary marker. Opening an inbox item also
  starts a task when its organisation is already active; this does not turn the
  account picker itself into a temporary switch.
  Same-item proof, requisition scan, photo and known payment-code routes are
  supported without opening the whole finance area. Successful mobile proof
  completion restores the personal inbox.
- The task pages provide a personal-inbox return and hide the organisation lists
  behind the opened item. Portal and mobile close handlers return to the inbox.
  Browser/back-navigation and linked-item acceptance remain release checks; helper
  tests alone do not establish end-to-end UI completion.
- Purchase kind and receiving confirmation remain explicit answers. Missing
  automatic-handoff inputs create no child and surface a needs-input explanation.
  The handoff request-context schema accepts these business metadata fields.

The old operations service was replaced by the shared request engine, not another
HR-specific engine. The portal's HR Operations page already creates/lists
`hr.leave` and `finance.expense_claim` through `/api/platform/requests`.
The dangling legacy operations controller and its dead audit-route mappings have
now been removed. Approvals, employee record offers and expense payment handoffs
remain owned by `PlatformRequestService` and the existing request handoff service.
Legacy leave/expense tables are retained for historical reporting; no rows have
been deleted or reassigned from the old `default` tenant.

Verification: 5 focused suites / 42 tests for HTTP-controller access, shared
task-context, workflow handoff, stage-proof queries and canonical HR request
families pass together. HR coverage checks foreign-tenant/unauthorised decision
denial, one employee leave record and the expense-to-payment handoff. These tests
use test principals and a stub issuer; they do not establish production JWT or
cryptographic issuance acceptance.

At this earlier baseline, regeneration removed stale generated references to
then-absent billing-retry, assignment-replacement and payment-link-send methods.
Those methods are implemented and regenerated in the current slice above.
Configuration/SSI assurance and live browser/back/error/linked-child acceptance
remain separate work. Do not treat the earlier all-complete report, or these
focused checks, as evidence of full release readiness.

/\*\*

- Platform Remodel Workflow Alignment Document
-
- Clarifies the architectural boundaries and integration points for the
- platform-remodel branch, aligning with:
- - Existing WorkflowService (no second engine)
- - Platform Request Lifecycle Service
- - SSI Evidence Layer
- - Organizational Authorization Service
-
- This is NOT a generic workflow builder, credential demo, or procurement system alone.
- It is a **verifiable organizational workflow platform** where:
- - Platform owns business state, authorization, workflow orchestration
- - SSI provides cryptographic evidence and trust
- - Authorization = Member + Role + Authority + Delegation + Credential + Policy
-
- @file Platform Remodel Workflow Alignment
  \*/

// ============================================================================
// 1. ARCHITECTURAL PRINCIPLES
// ============================================================================

/\*\*

- Core Principle 1: SSI Boundary
-
- WALLET OWNS:
- - Private keys
- - Seed phrases
- - Credential payloads
- - Presentation capability
- - Holder cryptographic operations
-
- PLATFORM OWNS:
- - Workflow state
- - Business requests
- - Authorization decisions
- - Policy evaluation
- - Verification outcomes
- - Credential references (not payloads)
- - Trust decisions
- - Audit records
-
- Do NOT persist:
- - Raw VC payloads
- - Raw VP payloads
- - Private keys
- - Seed phrases
    \*/

/\*\*

- Core Principle 2: Credential ≠ Authorization
-
- A valid credential alone does NOT grant authorization.
-
- Authorization decision must be based on:
-
- ┌─────────────────────────────────────┐
- │ AUTHORIZATION DECISION │
- ├─────────────────────────────────────┤
- │ ✓ Authenticated subject │
- │ ✓ Active organization member │
- │ ✓ Role has permission │
- │ ✓ Authority within limit │
- │ ✓ Department/cost centre match │
- │ ✓ Delegation valid & constrained │
- │ ✓ Separation of duties honored │
- │ ✓ IF policy requires credential: │
- │ - Credential exists │
- │ - Credential status = valid │
- │ - Credential issuer trusted │
- │ - Credential not expired │
- │ ✓ Policy evaluation result │
- └─────────────────────────────────────┘
-
- Credential is ONE INPUT among many.
  \*/

/\*\*

- Core Principle 3: No Second Workflow Engine
-
- The platform has ONE workflow service: WorkflowService
-
- ├── WorkflowService (existing)
- │ ├── ActionRegistry
- │ │ ├── credential.issue
- │ │ ├── credential.verify
- │ │ ├── finance.calculate_invoice
- │ │ ├── external.ecocash_payment
- │ │ ├── external.call_provider
- │ │ ├── trust.update_score
- │ │ ├── consent.capture
- │ │ ├── request.wait_for_task
- │ │ └── request.complete_task
- │ ├── WorkflowRepository
- │ ├── WorkflowRunRepository
- │ └── WorkflowRun tracking/audit
-
- Request task integration maps onto WorkflowService:
- - request_tasks table stores task references
- - Workflow action: request.wait_for_task (pauses workflow)
- - Human completes task (updates task record)
- - Workflow action: request.complete_task (resumes)
    \*/

/\*\*

- Core Principle 4: Platform Request Lifecycle
-
- Generic request lifecycle (platform-scoped, business-independent):
-
- draft
- ↓
- submitted (requester transitions, authorization required: request.submit)
- ↓
- in_review (optional, depends on policy)
- ↓
- approved (non-requester transitions, authorization required: request.approve)
- ↓ (optional rejection: request.reject → rejected)
- ↓
- in_fulfilment (fulfiller transitions, authorization required: request.execute)
- ↓ (optional cancellation: request.cancel → cancelled)
- ↓
- completed (audit → closed)
-
- PlatformRequestService handles:
- - Lifecycle state machine
- - Visibility filtering (requester sees own, privileged see broader)
- - Authorization at every transition
- - Audit event recording
- - Context validation
    \*/

/\*\*

- Core Principle 5: Policy Decision Recording
-
- Every authorization decision must be recorded in policy_decisions table:
-
- ┌──────────────────────────────────────┐
- │ policy_decisions │
- ├──────────────────────────────────────┤
- │ id UUID │
- │ tenant_id tenant context │
- │ organization_id org context │
- │ actor_person_id who decided │
- │ action request.approve │
- │ resource_type request │
- │ resource_id request_id │
- │ authorized true/false │
- │ decision_reason policy result │
- │ constraint_context { amount, dept... }│
- │ credentials_checked [ cred_ref... ] │
- │ delegation_chain [ delegation_id...] │
- │ timestamp ISO8601 │
- └──────────────────────────────────────┘
-
- This enables:
- - Complete audit trail
- - Maker-checker validation
- - Dispute resolution
- - Compliance reporting (e.g., "show all approvals > USD 1000 in Feb 2026")
- - Attribution (who decided, when, why)
    \*/

// ============================================================================
// 2. DATA MODEL: ORGANIZATIONAL SCHEMA
// ============================================================================

/\*\*

- Organizations are multi-tenant, have roles, authority grants, departments.
-
- ┌────────────────────┐
- │ organizations │
- ├────────────────────┤
- │ id UUID │ ← primary key
- │ tenant_id string │ ← Credo tenant context
- │ name string │
- │ sector string │
- │ status string │ (active, archived)
- │ created_at date │
- └────────────────────┘
-         │
-         ├─→ ┌─────────────────────┐
-         │   │ org_memberships     │
-         │   ├─────────────────────┤
-         │   │ id            UUID  │
-         │   │ org_id        FK    │
-         │   │ user_id       opaque│
-         │   │ role_id       FK    │
-         │   │ status        string│
-         │   │ joined_at     date  │
-         │   └─────────────────────┘
-         │
-         ├─→ ┌─────────────────────┐
-         │   │ people              │
-         │   ├─────────────────────┤
-         │   │ id           UUID   │
-         │   │ org_id       FK     │
-         │   │ subject_ref  opaque │ ← pairwise identity
-         │   │ status       string │
-         │   │ metadata     JSON   │
-         │   └─────────────────────┘
-         │
-         ├─→ ┌─────────────────────┐
-         │   │ roles               │
-         │   ├─────────────────────┤
-         │   │ id           UUID   │
-         │   │ org_id       FK     │
-         │   │ name         string │
-         │   │ permissions  JSON[] │
-         │   └─────────────────────┘
-         │
-         ├─→ ┌──────────────────────────┐
-         │   │ authority_grants         │
-         │   ├──────────────────────────┤
-         │   │ id              UUID     │
-         │   │ person_id       FK       │
-         │   │ domain          string   │ (finance, procurement...)
-         │   │ max_amount      number   │
-         │   │ currency        string   │
-         │   │ delegatable     bool     │
-         │   │ delegated_from  FK       │ (optional, for delegation chain)
-         │   │ status          string   │ (active, suspended)
-         │   │ valid_until     date     │ (optional, temporal validity)
-         │   └──────────────────────────┘
-         │
-         ├─→ ┌─────────────────────┐
-         │   │ delegations         │
-         │   ├─────────────────────┤
-         │   │ id           UUID   │
-         │   │ grantor      FK     │ (authority_grant who grants)
-         │   │ delegatee    FK     │ (person receiving delegation)
-         │   │ scope        JSON   │ (constrained permissions)
-         │   │ valid_until  date   │
-         │   │ status       string │
-         │   └─────────────────────┘
-         │
-         ├─→ ┌──────────────────────┐
-         │   │ departments          │
-         │   ├──────────────────────┤
-         │   │ id           UUID    │
-         │   │ org_id       FK      │
-         │   │ name         string  │
-         │   │ code         string  │
-         │   │ manager_id   FK      │ (optional)
-         │   │ status       string  │
-         │   └──────────────────────┘
-         │
-         └─→ ┌──────────────────────┐
-             │ service_catalog      │
-             ├──────────────────────┤
-             │ id           UUID    │
-             │ org_id       FK      │
-             │ service_type string  │ (payment, notification, audit...)
-             │ name         string  │
-             │ is_active    bool    │
-             │ metadata     JSON    │ (provider, mode, endpoints...)
-             └──────────────────────┘
  \*/

// ============================================================================
// 3. REQUEST LIFECYCLE INTEGRATION
// ============================================================================

/\*\*

- Requests are the unit of work in the platform.
-
- ┌─────────────────────────────────────┐
- │ requests │
- ├─────────────────────────────────────┤
- │ id UUID │
- │ org_id FK │
- │ actor_person_id FK │
- │ request_type string │ (ecommerce_order, procurement_requisition...)
- │ title string │
- │ description text │
- │ amount number │
- │ currency string │
- │ priority enum │
- │ status string │
- │ target_module string │ (finance, hr, field_ops...)
- │ context JSON │ (biz-specific: items[], invoice data, etc)
- │ created_at timestamp │
- │ updated_at timestamp │
- └─────────────────────────────────────┘
-         │
-         ├─→ ┌────────────────────┐
-         │   │ request_items      │
-         │   ├────────────────────┤
-         │   │ id           UUID  │
-         │   │ request_id   FK    │
-         │   │ description  text  │
-         │   │ quantity     number│
-         │   │ unit_price   number│
-         │   │ item_type    string│
-         │   │ metadata     JSON  │
-         │   └────────────────────┘
-         │
-         ├─→ ┌──────────────────────┐
-         │   │ request_approvals    │
-         │   ├──────────────────────┤
-         │   │ id            UUID   │
-         │   │ request_id    FK     │
-         │   │ approver_id   FK     │
-         │   │ action        string │ (approve, reject)
-         │   │ reason        text   │
-         │   │ timestamp     date   │
-         │   │ policy_decision_id FK│
-         │   └──────────────────────┘
-         │
-         ├─→ ┌──────────────────────┐
-         │   │ request_tasks        │
-         │   ├──────────────────────┤
-         │   │ id            UUID   │
-         │   │ request_id    FK     │
-         │   │ workflow_run_id FK   │
-         │   │ title         string │
-         │   │ description   text   │
-         │   │ assigned_to   FK     │
-         │   │ status        string │ (pending, completed)
-         │   │ due_date      date   │
-         │   │ completed_at  date   │
-         │   └──────────────────────┘
-         │
-         ├─→ ┌──────────────────────┐
-         │   │ request_events       │
-         │   ├──────────────────────┤
-         │   │ id            UUID   │
-         │   │ request_id    FK     │
-         │   │ action        string │
-         │   │ actor_person_id FK   │
-         │   │ timestamp     date   │
-         │   │ details       JSON   │
-         │   └──────────────────────┘
-         │
-         └─→ ┌──────────────────────────┐
-             │ policy_decisions         │
-             ├──────────────────────────┤
-             │ id               UUID    │
-             │ request_id       FK      │
-             │ actor_person_id  FK      │
-             │ action           string  │
-             │ authorized       bool    │
-             │ decision_reason  text    │
-             │ credentials_checked JSON │
-             │ timestamp        date    │
-             └──────────────────────────┘
  \*/

// ============================================================================
// 4. WORKFLOW INTEGRATION POINTS
// ============================================================================

/\*\*

- WorkflowService orchestrates business outcomes.
- Workflows are templates that define sequences of actions.
-
- Action Types (extend as needed):
- ├─ credential.issue
- │ ├─ Input: {credentialType, claims, subject, issuerRef}
- │ └─ Output: {credentialId, offerUri}
- │
- ├─ credential.verify
- │ ├─ Input: {credentialId, presentationPayload, verifyOptions}
- │ └─ Output: {verified, credentialStatus, issuerTrusted}
- │
- ├─ finance.calculate_invoice
- │ ├─ Input: {requestId, items}
- │ └─ Output: {totalAmount, taxAmount, invoiceNumber}
- │
- ├─ external.ecocash_payment
- │ ├─ Input: {amount, currency, msisdn, metadata}
- │ └─ Output: {paymentRequestToken, statusCheckUrl}
- │
- ├─ trust.update_score
- │ ├─ Input: {subjectRef, scoreType, delta}
- │ └─ Output: {newScore}
- │
- ├─ consent.capture
- │ ├─ Input: {purpose, consentType, retention}
- │ └─ Output: {consentId}
- │
- ├─ request.wait_for_task
- │ ├─ Input: {taskTitle, assigneeDepartment, dueDate}
- │ └─ Output: {taskId} — workflow pauses
- │
- ├─ request.complete_task
- │ ├─ Input: {taskId}
- │ └─ Output: {} — workflow resumes
- │
- └─ workflow.trigger
- ├─ Input: {trigger, payload}
- └─ Output: {triggeredWorkflows}
-
- Example: ecommerce_delivery workflow
- ─────────────────────────────────────
- 1.  Issue ReceiptVC (credential.issue) when payment confirmed
- 2.  Calculate invoice (finance.calculate_invoice) for ledger
- 3.  Create delivery task (request.wait_for_task) → assign to driver team
- 4.  On driver completion (request.complete_task) → update request status
- 5.  Issue delivery proof (credential.issue) for record
- 6.  Update trust score (trust.update_score) based on outcome
      \*/

// ============================================================================
// 5. SSI CREDENTIAL LAYER INTEGRATION
// ============================================================================

/\*\*

- Credential Models (referenced, not stored as raw payloads)
-
- ┌─────────────────────────────────────┐
- │ CredentialReferenceRepository │
- ├─────────────────────────────────────┤
- │ id UUID │
- │ organization_id FK │
- │ subject_ref opaque │
- │ credential_type string │
- │ issuer_ref string │ (did: or short ref)
- │ format string │ (jwt_vc, jsonld, sd_jwt)
- │ external_ref string │ (credential_id in external system)
- │ status enum │ (issued, valid, revoked, suspended)
- │ issued_at timestamp │
- │ expires_at timestamp │
- │ last_verified_at timestamp │
- │ digest string │ (hash for integrity)
- │ metadata JSON │
- └─────────────────────────────────────┘
-
- Credential types (examples for Zimbabwe + broader):
- ├─ PaymentReceipt
- │ └─ credentialSubject: {paymentRequestToken, amount, currency, timestamp}
- │
- ├─ ReceiptVC
- │ └─ credentialSubject: {orderId, items, totalAmount, merchant, timestamp}
- │
- ├─ InvoiceVC
- │ └─ credentialSubject: {invoiceNumber, amount, vendor, issueDate, dueDate}
- │
- ├─ EmployeeCredential
- │ └─ credentialSubject: {employeeId, department, title, issueDate}
- │
- ├─ MerchantCredential
- │ └─ credentialSubject: {merchantId, businessName, trustScore}
- │
- ├─ VehicleInsuranceCredential
- │ └─ credentialSubject: {vehicleReg, insuranceExpiry, provider}
- │
- └─ DriverVerificationCredential
- └─ credentialSubject: {driverId, verificationStatus, timestamp}
-
- Credential Status (W3C Bitstring Status List v1.0):
- - Platform NEVER issues/modifies status list directly
- - Status list is issued by credential issuer (Credo agent)
- - Verifier checks status list periodically via HTTPS
- - Status bits: 0 = valid, 1+ = revoked/suspended (depends on statusSize)
    \*/

// ============================================================================
// 6. AUTHORIZATION SERVICE INTEGRATION
// ============================================================================

/\*\*

- AuthorizationService enforces policy decisions.
-
- Core method:
- ─────────────
- async canActOn(
- authenticatedTenant: string,
- subjectRef: string,
- action: string,
- resourceType: string,
- resourceId: string,
- constraints?: {
-     amount?: number,
-     currency?: string,
-     department?: string,
-     projectId?: string,
-     credentialRequired?: {
-       type: string,
-       credentialId?: string,
-       issuerTrusted: boolean,
-       statusMustBeValid: boolean,
-     }
- }
- ): Promise<{
- authorized: boolean,
- reason: string,
- policyDecision: PolicyDecision
- }>
-
- Checks performed:
- 1.  Subject is authenticated in tenant
- 2.  Subject is active org member
- 3.  Role has permission for action
- 4.  Authority limit not exceeded (if amount constraint)
- 5.  Delegation valid & within scope (if delegated)
- 6.  Separation of duties honored (if SoD policy)
- 7.  If credential required:
- - Credential exists
- - Credential status = valid
- - Credential issuer trusted
- - Credential not expired
- 8.  Policy evaluation passes (custom business rule)
-
- Result is recorded in policy_decisions table for audit.
  \*/

// ============================================================================
// 7. SSI TRUST KERNEL
// ============================================================================

/\*\*

- Trust anchors and issuer registration
-
- ┌──────────────────────────────┐
- │ trust_anchors │
- ├──────────────────────────────┤
- │ id UUID │
- │ organization_id FK │
- │ issuer_did string │
- │ root_cert PEM │ (or public key)
- │ trust_purpose string │ (credential_verification, presentation_verification)
- │ status string │ (active, revoked)
- │ added_at timestamp │
- └──────────────────────────────┘
-
- ┌──────────────────────────────┐
- │ verifier_registrations │
- ├──────────────────────────────┤
- │ id UUID │
- │ organization_id FK │
- │ verifier_ref string │ (identifier for verifier)
- │ verifier_did string │
- │ trusted_issuers JSON[] │ (DIDs or issuer refs)
- │ query_language string │ (dcql, pex_v2)
- │ expected_credentials JSON[] │
- │ purpose string │
- │ status string │
- │ created_at timestamp │
- └──────────────────────────────┘
-
- ┌───────────────────────────────────┐
- │ presentation_requests │
- ├───────────────────────────────────┤
- │ id UUID │
- │ organization_id FK │
- │ verifier_registration_id FK │
- │ purpose string │
- │ query_language string │ (dcql, pex_v2)
- │ dcql_query JSON │
- │ presentation_definition JSON │
- │ credo_verification_session_id str│
- │ verifier_client_id string │
- │ authorization_url string │
- │ expiresAt timestamp │
- │ status string │
- │ holder_presentation JSON │ (if DCQL result mapping)
- │ credentials_verified JSON[] │ (credential refs, not payloads)
- │ verification_result JSON │
- │ created_at timestamp │
- └───────────────────────────────────┘
-
- Key flow:
- 1.  Organization registers trusted issuers (trust_anchors)
- 2.  Verifier registers expected credential types + query language
- 3.  On verification need, create presentation_request with DCQL
- 4.  Call Credo OpenID4VP to get authorization URL
- 5.  Holder scans QR, consents, presents credentials
- 6.  Credo verifies and returns presentation
- 7.  Platform checks status list, issuer trust, then records verification_result
- 8.  Authorization service uses verification_result in policy decision
      \*/

// ============================================================================
// 8. EXAMPLE WORKFLOW: E-COMMERCE ORDER → RECEIPT → DELIVERY VERIFICATION
// ============================================================================

/\*\*

- Scenario:
- - Customer places order
- - Platform creates request
- - Workflow: issue receipt VC, initiate payment, wait for delivery, verify & close
-
- Workflow definition (workflow_templates):
- ──────────────────────────────────────────
- {
- id: 'wf-ecommerce-delivery',
- name: 'E-Commerce Order → Receipt → Delivery',
- category: 'ecommerce_delivery',
- triggers: ['order.placed', 'payment.confirmed'],
- actions: [
-     {
-       id: 'issue_receipt_vc',
-       type: 'credential.issue',
-       title: 'Issue Receipt VC',
-       onEvent: 'payment.confirmed',
-       input: {
-         credentialType: 'ReceiptVC',
-         claims: {
-           orderId: '${orderId}',
-           items: '${items}',
-           totalAmount: '${amount}',
-           merchant: '${merchantId}',
-           timestamp: '${timestamp}'
-         },
-         recipientDid: '${holderDid}'
-       },
-       onSuccess: 'wait_delivery',
-       onFailure: 'issue_failed'
-     },
-     {
-       id: 'wait_delivery',
-       type: 'request.wait_for_task',
-       title: 'Await Driver Delivery',
-       input: {
-         taskTitle: 'Deliver order to customer',
-         assigneeDepartment: 'Logistics',
-         dueDate: '+24h'
-       },
-       onSuccess: 'verify_delivery',
-       onFailure: 'delivery_failed'
-     },
-     {
-       id: 'verify_delivery',
-       type: 'credential.verify',
-       title: 'Verify Delivery Proof',
-       input: {
-         credentialRequired: {
-           type: 'DriverVerificationCredential',
-           issuerTrusted: true,
-           statusMustBeValid: true
-         },
-         dcqlQuery: {
-           credentials: [{
-             meta: {issuer: '${logisticsIssuerDid}'},
-             claims: ['$.credentialSubject.orderId', '$.credentialSubject.timestamp']
-           }]
-         }
-       },
-       onSuccess: 'close_request',
-       onFailure: 'verification_failed'
-     },
-     {
-       id: 'close_request',
-       type: 'workflow.trigger',
-       title: 'Order Closed',
-       input: {action: 'mark_fulfilled'}
-     }
- ]
- }
-
- Execution trace:
- ───────────────
- 1.  Customer creates order
- → POST /api/platform/requests {requestType: 'ecommerce_order', ...}
- → status = 'draft'
-
- 2.  Platform receives payment confirmation (webhook)
- → Trigger workflow with orderId
- → Status transitions to 'in_fulfilment'
-
- 3.  Workflow executes action: issue_receipt_vc
- → Calls CredentialIssuanceService
- → ReceiptVC signed by issuer agent
- → Credential reference stored (not payload)
- → Returns credential_id + offer_uri
-
- 4.  Workflow executes action: wait_delivery
- → Creates request_task
- → Assigns to driver/logistics team
- → Workflow PAUSES
-
- 5.  Driver completes delivery (mobile app)
- → Mark task complete
- → POST /api/platform/requests/{requestId}/complete-task
- → Workflow RESUMES
-
- 6.  Workflow executes action: verify_delivery
- → Creates presentation_request with DCQL
- → Queries for DriverVerificationCredential
- → Returns authorization URL
- → Driver scans QR in wallet
- → Wallet sends VP
- → Credo verifies
- → Status list checked
- → Issuer trust validated
- → Result recorded
-
- 7.  Workflow executes action: close_request
- → Updates request status to 'completed'
- → Audit trail closed
-
- Authorization checkpoints (at each transition):
- ──────────────────────────────────────────────
- Request.submit:
- ✓ Requester (subject_ref) is active member
- ✓ Role has 'request.submit' permission
- ✓ Action 'request.submit' allowed
-
- Request.approve (logistics manager):
- ✓ Approver is active member
- ✓ Role has 'request.approve' permission
- ✓ Approver ≠ requester (SoD)
- ✓ Amount within authority limit
- ✓ If EmployeeCredential required: credential valid + trusted + status OK
-
- Request.complete:
- ✓ Fulfiller is active member
- ✓ Role has 'request.execute' permission
- ✓ All tasks completed
- ✓ Delivery verification credential valid
  \*/

// ============================================================================
// 9. TESTING STRATEGY
// ============================================================================

/\*\*

- End-to-end tests should verify:
-
- 1.  Request Lifecycle
- ✓ draft → submitted → approved → fulfilled → completed
- ✓ Status transitions respect authorization
- ✓ Audit trail complete at each step
-
- 2.  Workflow Execution
- ✓ Actions execute in order
- ✓ Pause/resume for human tasks works
- ✓ Error handling + rollback
-
- 3.  Credential Issuance
- ✓ VC signed with tenant DID
- ✓ Credential reference stored (no raw payload)
- ✓ Offer URI generated for wallet
-
- 4.  Credential Verification
- ✓ Status list check passes for valid credential
- ✓ Status list check fails for revoked credential
- ✓ Issuer trust validated
-
- 5.  Authorization
- ✓ Credential alone does NOT grant access
- ✓ Role + authority + SoD honored
- ✓ Delegation chain valid & constrained
- ✓ Policy decision recorded with reason
-
- 6.  Failure Scenarios
- ✓ Revoked credential → verification fails
- ✓ Untrusted issuer → authorization fails
- ✓ Expired delegation → authorization fails
- ✓ Amount exceeds authority → authorization fails
- ✓ Maker = checker → SoD violation
  \*/

export {}

## 2026-10-04 — Evidence is progressive, and the portal matches the phone app

- Job photos are taken live, one phase per step. The paused step decides whether the worker takes a
  before photo, an after photo or a receipt photo; before and after photos come from the camera only
  (no gallery), and after photos stay locked until the worker confirms the work is finished. The device
  time is fixed at capture (`deviceCapturedAt`) and the server seals its own time (`capturedAt`).
  Detail: `docs/SGK_FEPT_GAP_MAP.md`, section "Evidence capture".
- The portal job drawer shows before and after photos as a pair with both times, the location and a
  sealed mark, and its Documents tab now lists the records the job actually issued. The placeholder
  purchase-order document is gone.
- A requisition shows one next step at a time (manager approval, finance approval, release, delivery),
  the same way on the portal and the phone app (`requisitionNextStep` in both). Disabled buttons for
  steps that are not current are no longer shown.
- Delivery confirmation issues its record through the same outbox path as the approval and release
  records (`workflow.vc.issue`), so the step no longer depends on a pre-registered credential
  definition and the requisition closes even if issuance is slow.
- Both apps separate Operations (Jobs, Purchase requests, School fees, Shop/services) from Money (Money in and Money out).

## 2026-10-05 — Purchase-request setup: one confirmation or two, and departments on the phone

- Manager approval and finance approval are separate steps, so each can be a different person. A purchase request can be set to **one person confirms** (one proof covers the approval) or **manager and finance each confirm** (two separate proofs). The choice is on Who does what, on the portal and the phone, with three ready-made setups: Owner handles money, Manager then finance, and Director confirms once.
- Director is a role you can give someone, on both apps. On the phone you can also add departments and change a person's role. The portal People page can change a role the same way.
- Until an organization chooses otherwise, requests still need both confirmations.

## 2026-10-05 — Platform identity stays in the inbox until it is accepted

- Opening the inbox no longer drops a platform identity card when the issuer details fail to load. The card stays until the person accepts it.
- If Accept cannot claim the platform identity card, the platform sends a fresh one and accepts that.
- Refreshing issuer details keeps the credential definition and the proof types the holder needs, and it no longer replaces the issuer's existing list.
- Changing someone's role sends a fresh employee card, so the card matches the role they have now.

## 2026-10-05 — Payment method is a choice: Click n Pay, EcoCash, or simulated pay

- Organisation payments, on the portal and the phone, offer the same three methods as the school-fees payment dialog, in the same order: Click n Pay, EcoCash, then Simulated pay. Picking one turns the others off, and it can be changed later.
- Simulated pay is its own method. It is no longer stored as an EcoCash connection.

## 2026-10-05 — Employee offers last, and phone setup shows every area

- Employee and role-card offers asked for a week, but the issuer code expired after 10 minutes, so Accept failed with "this offer has expired" before anyone opened it. The code now lasts as long as the offer (a day by default, a week for employee and role cards). If an offer is already dead, Accept sends a fresh employee credential or role card and takes that one.
- Phone organisation setup lists every area (organisation, team, roles, who does what, partners, payments) with Done or how many are left. "All covered" on who-does-what now says "Owner standing in" when the owner is only filling in because nobody was chosen. The portal uses the same words.

## 2026-10-05 — Wallet proof shows what will be shared before it is sent

- Sign-off and payment release on a job, and approval, release, and delivery confirmation on a request, open a review first. The person sees which details will be shared, agrees, then shares.
- On the portal the review is on this device. On the phone the first button is "Review and share in this app". A code or link still opens this app or any other wallet.
- Steps that do not ask for that proof no longer say "Confirmed from a wallet".
- Sharing uses the records in that person's wallet. The phone and the portal then finish the step from the verifier's accepted share, including when the wallet sends it straight across instead of returning a redirect.

## 2026-10-05 — Names, the review screen, and the receipt line

- A person saved as "Team member" before their identity card was accepted is named from that card the next time the team or Who does what is opened. Job history and the field-worker line use that name. A placeholder is no longer shown as if it were the person's name; the role is used until the name is known.
- The review before a share leaves out workflow type and assignment mode. The receipt step on a job uses the same person as payment release, so a finished receipt no longer says nobody was chosen.

## 2026-10-05 — Setup shows only what is still missing

- Organization setup on the website and the phone no longer opens with a percent bar, status badges, or a list of areas that are already done. A ready organization shows one line, the kinds of requests that are open (Jobs, Purchase requests, and so on), and links to Who does what and What happens next. Anything still missing is a short line with a link.
- Who does what lists the step and the person, with short step names such as Who does the job, Site check, Work review, Customer sign-off, and Payment release. Stage keys, requirement badges, and fallback essays are gone from that screen. The phone uses the same labels.

## 2026-10-05 — Onboarding asks three questions; money setup is shared by every kind of request

- Nobody picks or adds a workflow any more. After the welcome screen the owner answers one short question at a time: what the organization does (pick all that apply), who approves and releases money (one of three ready-made setups), and how payments are taken. Purchase requests, supplier bills and customer payments are prepared for everyone; jobs, school fees and counter payments follow from the first answer. Each kind of request opens on its own once what it needs is in place.
- The money answer is set once, on purchase requests. Releasing a job payout, paying a supplier bill, confirming a remittance and issuing a receipt use the same people unless someone else is picked for that step under Who does what. Coming back when a money step already has a person, including a job payout, offers "Keep what is set now" so the answers do not replace them.
- The phone asks the same questions. How the setup screen is laid out is in the next note.
- Design spec: `credentis-onboarding-flow.md` (dated section at the top).

## 2026-10-07 — Saved accounts, stage records, and a quiet offline screen

- The account menu on the portal and the phone lists the people who have signed in on this browser or phone, and can add another, the same way GitHub keeps several accounts on one computer. Switching opens that person's own session. It does not mix the two. A different browser still has to sign in. On the phone the list is in Settings (every screen) and in the organisation menu.
- Every stage that issues a record follows the organisation's record settings. A record marked off is not issued. An optional record is issued unless the organisation turned optional records off (on by default since 2026-10-27). A site inspection record and the completion record are issued into the organisation wallet, and they show in the organisation inbox with the step "Keep the record" (portal: Keep record; phone: Accept).
- Only an owner or admin sees and keeps the organisation's records. A field worker in the organisation inbox does not get them, and keeping one from a worker's sign-in is refused with "Only an owner or admin can keep this record for the organisation."
- With no connection the last screen stays up. The app does not pop up a warning and does not wait until a request times out. New messages and new actions wait until the connection is back.

## 2026-10-08 — Record settings, job timeline, portal home

- Owners and admins choose which records a workflow in use should issue, on the website Setup page and on the phone under Organisation, Record settings. Each record is Always, Only when optional records are on, or Off. Off means that record is not created. Jobs already running keep the steps they started with.
- Issued records sit on the job timeline with the photos: the job card on Assigned, the site inspection on Site inspection, the material receipt on the after photos, and completion on Sign-off. The site check names the assigned field worker. A job waiting for that worker says "Start the job". The job screen does not show the raw run id, and stage history uses plain names.
- The website menu is a left sidebar (Work, Records, and Organisation for owners and admins). Home is a dashboard: status tiles, what needs you, recent activity and recent records. The phone's bottom bar uses a pill on the current tab, inner pages put the page name in the top bar, and sheets close with the Android Back button.
- 2026-10-08: A sign-off or payment step only offers a card that can complete that step. A withdrawn card, an expired card, a card for someone who has left, and a staff card whose steps do not include this step stay off the list. The review still shows Shared and Not shared, with the full step list, before the person agrees. When Who does what changes — including an owner choosing themselves — the changed step list queues a replacement staff card. The old card does not gain the new step; accepting the replacement withdraws it.
- 2026-10-08: When a step falls to "an owner" by role — the built-in owner stand-in, an Owner entry in the backup list, or an Owner role default such as the Owner handles money setup — every active owner and admin gets the inbox card and the step on their staff card, so whichever owner is on duty can finish it. A step that names one person still goes to that person only, so a backup list that names a specific account sends cards to that account alone.
- 2026-10-08: The same rule covers purchase requests: the other owners get the approval card too, and the card closes for everyone once one of them approves or declines. If an approval stops after the staff card was shared, the phone inbox card shows "Resume approval". Resuming finishes that same approval without sharing the card again, and a repeated finish returns the first result instead of approving twice. If the approval has ended, the phone says so and the person taps Approve again to start fresh. The website has no resume step; Approve there always starts a fresh request.
- 2026-10-08: A card that replaces one the person already holds says so in the inbox, on the phone and on the website. The badge reads "Replaces your current card", "Replaces your current card: steps changed", "Replaces your current card: role changed", or "Sent again", and the line under it says what changed (added or removed steps) and whether the earlier card stops now or once the new one is accepted. The same note appears on any inbox item that carries it, including a step card or a record sent again. Settings on the phone shows one scope in use. The other scope is listed under Switch to, and the phone numbers under Sign-ins are logins, not a second scope that is also on. Organisation settings stays a separate page for owners and admins.
- 2026-10-08: Resume now works the same for every step finished from the phone's share screen — purchase approve, release and acknowledge, job sign-off and payment, payable transition and collection consent (`FINISHING_MODES` in `present.tsx`). If the finish stops after the card was shared, the inbox card shows "Resume step" (or "Resume approval"); resuming skips the share and finishes on the same request, the server replays the first result on a repeat (every finish call carries a stable idempotency key; the job step also replays on its request id), and if the step has ended the phone says so and clears the resume so the person starts fresh from the inbox. The website has no resume step by design. The rule `.cursor/rules/workflow-parity.mdc` says a fix on one workflow lands in the shared helper so all workflows, including future ones, get it.

## 2026-10-08 — Payments and supplier bills have a server

- Purchase requests, supplier bills and customer payments are already prepared for every organisation from the setup answers. Their routes are payment links, collections, suppliers, bills, payments, and the shared step that moves a bill (`/api/payment-links`, `/api/finance/ar`, `/api/finance/ap`). Who handles the money is still the purchase-request people. Purchase requests now live under Operations; their linked balances appear under Money.
- 2026-10-12: A field job now keeps one client debt while payment links remain retryable collection attempts. Job billing can be one payment, fixed instalments, or recurring; every scheduled amount is an obligation on the job's transaction, and the job can close while the balance remains open. The portal and phone show the same owed, received, next-due, reminder and cancellation controls.
- 2026-10-12: Purchase requests now ask the same explicit questions on both apps: goods or service, supplier or immediate payment, and whether delivery/service confirmation is required. Required confirmation uses three-way matching (order, receipt, bill); when it is intentionally waived, payables use two-way matching (order, bill) and do not invent a delivery receipt. Field-job Buy materials uses these same choices. Field sign-off/payout, collection consent and staff-card replacement continue through their existing shared paths.

## 2026-10-08 — Cards that no longer work look different

- 2026-10-08: A live card keeps its own colour. A replaced card is amber, a withdrawn card is red, and an expired card is grey, on the phone and on the website (`cardLife` in both `lib/cardLife.ts`, colours on the record cards). A replaced or withdrawn card is filed under Archived on its own and stays on the device; it is not deleted and it cannot be shared. An expired card stays with the live cards, in grey, and the screen asks the person to archive it, because the end date is the cue to renew. Filing an expired card is remembered on that browser.
- 2026-10-12: The phone inbox files an expired offer or payment link under Archived on its own (`isArchived` in `credo-ui/mobile/pages/inbox.tsx` treats `isExpiredItem` as filed), the same way a replaced or withdrawn card is filed. It no longer sits beside live items, no longer counts on the Activity badge, and cannot be unarchived; the detail sheet says it was filed and offers Remove. Expired items are plain cards with a grey "Expired" label, not red; red stays for a decline or an error. "Clear N expired" lives on the Archived tab only. The website inbox has no Archived tab by design (`RequestWorkspace.tsx`: receipts and archive live on the phone only).

## 2026-10-08 — Light and dark mode stay readable

- 2026-10-08: Tab rows on the phone and the website work like Android's tab bar (WhatsApp style). When the tabs fit they share the width; when there are more than fit, each keeps its name on one line and the row scrolls sideways, with the chosen tab brought into view and the underline across the whole row. Counts sit in a small pill next to the name instead of "(3)". This comes from the theme (`Tabs` classNames → `.app-tabs-list` / `.app-tabs-tab` in `styles/globals.css`) and `useActiveTabInView` in `lib/tabs.ts`, mounted once in `_app.tsx` on both apps, so every tab row, present and future, gets it without page changes.
- The website has the same Light / Dark switch as the phone, in the top bar. Record cards keep their own colours, so the status stays readable in both modes. The phone's coloured record cards use white words on a darker card, with the status on a dark pill.

## 2026-10-08 — Android popup alerts

- The phone asks to show alerts, then a waiting job or record can drop a banner on the Android screen the way other apps do, including while Credentis is in the background. The same alert puts a white bell in the top status bar; the bell is blue on the alert card itself. Tapping the banner opens the inbox. Signing out on that phone stops alerts for it. The website does not show these banners.
- The banner only arrives after two setup files that are not in the project: `google-services.json` in the Android app, and `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL` and `FCM_PRIVATE_KEY` on the server. The installed app needs a rebuild before the banner can appear. A build without `google-services.json` skips alert sign-up, so the app still opens; it just shows no banners.

## 2026-10-09 — Safety check: a clear choice, an organisation hold, and the worker re-checks

- 2026-10-09: The safety check on the phone is a choice, "Safe to start" or "Not safe - hold the job", not two boxes. Leaving the choice out, or choosing Safe without ticking the protective-equipment box, is a plain error ("Choose whether it is safe to start…", "Confirm you have the protective equipment…") and nothing is recorded. It no longer puts the job on hold. The worker cannot delay a job by leaving a box blank.
- "Not safe" needs a written reason and a live photo of the hazard before it is accepted. With both, the job goes on hold once: the hold is stored on the job with its own id, who raised it and when, the reason and the photo; the organisation gets an inbox card "Safety hold on job FR-…" (step "Sort out the safety hold", routed to the person set for `resolve_safety_hold`, otherwise supervisor, operations manager, dispatcher, manager, then the owner); a `RISK_ASSESSMENT_HOLD_RAISED` event and a `field.checkpoint.held` outbox message are recorded. Sending the same hold again (a retry, same reason and photo) adds nothing. The phone shows an orange "Job on hold" message, not a red error.
- The organisation does not pass the check for the worker. An owner or admin, or the `resolve_safety_hold` person, marks the issue resolved with a note of what was done (`POST /workflows/runs/{runId}/holds/{holdId}/resolve`, idempotent on the hold id, and the person who raised the hold cannot resolve their own unless they are an owner or admin). That closes the organisation's card, records `RISK_ASSESSMENT_HOLD_RESOLVED` and `field.checkpoint.hold_resolved`, and sends the worker an inbox card "Job FR-…: safety issue resolved" that opens the same job. The hold stays live until the worker redoes the safety check.
- While a hold is live, a Safe answer must also say what changed since the hold. A passing check marks the hold cleared, closes both cards, and keeps the hold, the resolution note and "what changed" on the job timeline (phone and website, with the photo thumbnail and a state line: waiting for the organisation, waiting for the worker to re-check, cleared). Moving the job to another worker ends any live hold and closes its cards.
- Plain resume is guarded too: a repeated resume on the same run with the same idempotency key replays the first result.
- Only the field job has a safety check, so this fix is field-job only; purchase requests, payables, collections and staff cards are not affected. The "Sort out the safety hold" step shows on the Who does what list (recommended, defaults to the owner) and on staff cards like every other step.
- 2026-10-10: A job still in progress names the step it is actually waiting on. The phone inbox says "Waiting: Worker safety check" and "Your step: Safety check" while the safety check is open, and "Before photos" only after that check has passed. The same pause words are used on the website job board.
- 2026-10-10: Job payment release uses whoever releases the money on purchase requests. Naming a role and no person on the job (for example the field worker) is not an override. If that money person is unset, If nobody is chosen applies. Naming a person on the job still overrides. Purchase requests, supplier bills and collections use the same rule for their borrowed money steps.

## 2026-10-07 — Android-safe phone navigation and useful home dashboards

- The phone keeps its header, back button, sheet close buttons and bottom navigation clear of Android and iPhone system bars. Android supplies the real status-bar, cutout and navigation-bar sizes to the web screen; changing light or dark mode also changes the Android system-bar icons so they remain visible.
- Every phone screen except Home has an in-app Back button. Sheets still close by their large close button, by the Android Back action, or by touching outside when that sheet allows it.
- The phone uses the device's own interface font (Roboto on Android) and 44-pixel controls instead of downloading a web font. Role names use plain words such as "Field worker".
- Portal Home now follows the phone's calm priority layout in both personal and organisation contexts: what needs attention comes first, followed by links that apply to the current context. Personal Home does not show organisation administration tools.

## 2026-10-07 — Inbox, record check, who a job is waiting for, and photo location

- The organisation inbox and the personal inbox stay separate, even when the same person runs the organisation. Personal cards stay on the personal inbox. Organisation work stays on the organisation inbox.
- Checking a record from its details, and the portal Check a record page, asks whether a record issued here is still valid. No sign-in is required for that check.
- "Waiting for" on a job names the person who has to act. It says "you" only when the person looking is that person in their own account. Looking as the organisation shows the person's name.
- Before and after photos on a job ask for the phone's location first, the same way other phone apps ask, and the job does not take the photo until location is allowed.

## 2026-10-07 — Inviting someone opens their account if they do not have one

- Inviting a team member no longer stops when that phone has not signed up. The organisation opens their account, adds them as an employee contact, and queues their staff card. They are sent a message. The organisation does not choose their PIN. The first time they sign in, the PIN they type becomes theirs, and the staff card is already waiting.

## 2026-10-07 — A saved contact is not in the app until their phone matches an account

- Saving someone, especially an outside contact, does not mean they can receive a job card. The contact list checks the phone (and email) against people who have already signed up. In the app means they can be sent work. Invite means they are only saved, and the list offers a message asking them to sign up with that phone number. Once they sign up, the same saved contact shows as in the app.

## 2026-10-07 — Roles follow the setup answers; outside contacts stay off the team

- The Roles page was empty even when someone was already a field worker with a staff card. Those are two lists: the team role on the person, and the Roles page. Opening Roles, or finishing the setup questions, now fills Roles from those answers (Owner always; field worker and supervisor when the organisation sends people out; the money roles named by the money answer; cashier for a shop) plus any role already given to someone.
- Inviting someone, and adding a contact who is on the team, offers those roles. If that phone already has the app they join the team and get a staff card. An outside contact has no role. Sending them a job does not add them to the team; they get the job card only when they already have the app.

## 2026-10-06 — A staff card can be withdrawn, and the person is told

- Every staff card carries a status entry and an id. The organisation keeps a record of each card it issued; a step refuses a withdrawn card and tells the person to accept the newer card in their inbox.
- Role change: a new staff card arrives in the inbox with a sentence that says what changed and what happens to the earlier card. The organisation chooses on the People page whether the earlier card stops straight away only when the new role has fewer steps (recommended) or stops straight away every time. Accepting the new card withdraws every earlier staff card from that organisation. Leaving the organisation withdraws them all.
- "Send again" works for an accepted staff card too; the fresh card replaces the one they hold once accepted.
- A withdrawn card stays on the device marked "No longer valid" until the person removes it from Records (phone) or My Saved Items (website) with "Remove from this device". The organisation's record of what it issued is not affected.
- Inbox cards (phone) and inbox rows (website) show "Your step: …" so the person sees the action a card asks of them (Start job, Sign off job, Release payment, Approve request, Accept card…).

## 2026-10-06 — One staff card lists the steps a person confirms

- A person gets one staff card for an organization. It says their role and every step they confirm (approving a request, releasing payment, signing off, and so on). The team list shows those steps on the staff card. A separate card per kind of request is no longer sent, and any of those still waiting in the inbox are cleared when the staff card is sent.
- Cards already saved in a wallet still work for the steps they list. A staff card that lists steps only confirms those steps. The organization checks that when the step is confirmed.
- 2026-10-06: The staff card and the role card are now selective-disclosure cards. A step asks for the details it needs (organisation, role, status, the steps that person confirms). The share screen lists those under Shared and the rest of the card under Not shared. A card already saved as a whole record is still accepted and the screen says the whole record is shared. New requests use the newer query (DCQL). The older query (presentation exchange) remains for wallets that only speak that, and when the newer request cannot be built (`PROOF_REQUEST_QUERY=pex`).

## 2026-10-06 — Setup answers do not write a workflow list

- Saving what the organization does, who handles money, or how payments are taken stores those answers only. It does not add rows to the workflow catalog. A request is available because the organization said it does that work and the purchase-request money people are in place. The same money people cover every later money step.
- Readiness does not block on people who are not the money person. Who goes out and who checks the work is asked when a job is created, on the website and the phone. Who does what shows the money people once, and says the job people are asked on the job.
- The onboarding write-up no longer describes a "choose a workflow" screen.

## 2026-10-06 — The `sgk` branch hides non-SGK surfaces rather than deleting them

- One project. The setup question (what the organisation does) turns school-fee invoices, counter sales, the store, the catalog and publishing on. An organisation that does not sell or advertise is not listed for others to find, and cannot publish a store. Discovery lists only organisations that chose to sell or advertise and have published.

## 2026-10-05 — Setup is one question per window

- On the website and the phone, setup is a checklist of four steps: Say what you do, Choose who handles money, Pick how you take payments, Invite your team. Start opens that one question on its own, with which question of 3 you are on. On the phone the organisation list steps aside until you save or cancel. Change opens a question again. After a save, Next continues and Finish later returns to the checklist. The page says how many of the four are done.
- Answers are saved on the server (`PUT /organizations/{org}/setup/profile`). The screen does not send a list of workflows to turn on.
- Who does what is one category per window: Money, then each kind of request, then If nobody is chosen, then Role cards, with Back and Next. Money is shown once. A step that still needs a chosen person names who is standing in for now. Other kinds of request can use those same people, or pick someone else on that request's window.
- Steps such as who goes out on a job are asked the first time. They do not block the checklist. Kinds of requests lists what is open and what still needs a person.

## 2026-10-05 — Attached photos and documents show as small previews

- While adding photos (or a wallet record for a receipt), the phone shows a thumbnail for each one, with Add and a remove button, before they are saved. Extra photos from the same step are kept with the sealed photo.
- The job shows the same small previews on the phone and in the portal job drawer, for photos and for an attached record.

## 2026-10-06 — A job is checked after the worker arrives

- The worker accepts the job and heads out, then proves they are on site. The site check and the safety check come after that, then the before photos. A check of the site cannot be recorded before anyone has arrived.
- A job that was already started keeps the steps it began with. New jobs follow this order, on the website and the phone.

## 2026-10-06 — The website Progress list names who really did each step

- Each step's "Who" line comes from the job history (`whoDidStages` in `jobAuditTrail.ts`, same helper in the portal and phone copies). Before, it showed the person planned for the step, so sign-off read as the field worker when the supervisor had signed. The planned person is still shown for steps that have not happened yet.
- A full job run with four people on the SGK Trial organisation closed cleanly through the screens; the open findings are listed in `docs/SGK_FEPT_GAP_MAP.md` under the same date, including that the site check is not yet limited to the chosen inspector and that the share screens list records from other organisations.

## 2026-10-06 — Choosing who handles money ticks that setup step

- Saving Owner handles money, Manager then finance, or Director confirms once ticks "Choose who handles money" on the website and the phone. The circle is not a box you tick yourself.
- When that choice names people who are not on the team yet, the step stays ticked and says who to invite. The owner stands in until they join.
- Each choice says who confirms a request and who releases the money. Payment choices show a short explanation under the name.

## 2026-10-10 — Inbox shows new, opened, and done

- The phone inbox and the website inbox use the same four filters: New, Opened, Done, and All. New has not been opened. Opened has been looked at and is still waiting. Done is approved, declined, finished, or filed away. Opening a card marks it opened; accepting or finishing it is what makes it done.
- All groups cards by the kind of work (jobs, purchase requests, payments, and so on). The kind tabs stay, for the same kinds on both screens. Newest first. A new card is bold with a dot. The time is short (2h, 3d) until it is a week old.
- The website inbox no longer prints internal flow names or proof labels on the list. Those stay off the list a person reads. The Requests page is unchanged.
- 2026-10-10: On a job, the short History under the steps repeated job created, assigned, and where the job is now. That list is gone on the phone and on the website job preview. The step list stays. See the full history (phone) and the job card History tab (website) still show who did each step, when, and the proof.

## 2026-10-10 — A purchase is finished when it is bought, not when it is approved

- An approved purchase request, purchase order or payment request is no longer the end. The person who releases money gets a follow-up card: Mark as bought (receipt number and amount paid), Mark as delivered (supplier bill number and amount), or Mark as paid (receipt number and amount paid). The server checks those fields (`PlatformRequestService.nextStepFor`); the card stays under New or Opened until it is done. Phone: the inbox card. Website: the Requests page row and detail (the website inbox does not list request cards yet).
- Purchase order → supplier payment now starts when the order is marked delivered, carrying the supplier bill number, not when the order is approved (`RequestHandoffService`; migration 110 moves saved organisation settings). An approved parent closes itself once everything under it is finished.
- Buy materials from a job asks for a supplier. No supplier means a cash purchase (purchase request → Mark as bought). A supplier means purchase order → Mark as delivered → supplier payment → Mark as paid. The job panel shows each step and the receipt and bill numbers as they come back.
- What happens next (organisation setup, website and phone) has a new choice per job link, The job continues: When it is bought and the receipt is in (default for Buy materials) or As soon as it is approved. A decline anywhere in the chain stops the link.
- The job's receipt step can use the purchase receipts instead of a photo (phone: Use these receipts). They are stored as the receipt evidence with their own fingerprint. The receipt step is phone only.
- Parity walk: purchase approve / release / acknowledge get the follow-up card through the shared inbox router (`routeWorkflowStageInbox` with a `stageAction` override) and the shared `inboxAttention` (`stillOpen`). Field sign-off / payout, payable transition, collection consent and staff card re-send do not go through platform requests and are unchanged. Excluded: the supplier bill is not yet written to the payables ledger.
- 2026-10-10: Mark as bought / delivered / paid needs a receipt photo (or a receipt record already in the person's wallet) on the phone and on the website, not just a number. Those images come back to the job as its receipt evidence. The receipt step asks for no location: a receipt is read where it is kept, not where the work is. Hand-offs (Buy materials, Quote for extra work) are offered on jobs started from the organisation's copy of the built-in field template too, not only on the raw template id (`WorkflowHandoffService.runWorkflowType` reads the workflow category). When the purchase finishes, the job panel on the phone updates by itself and offers Use the purchase receipts without a reload.

## 2026-10-10 — One answer to "may this person do this step"

- Who gets a step's card, which steps are printed on a staff card, who may press the finishing button, and which card the share screen offers were four separate checks that could disagree. A supervisor named as the sign-off person on a job got the card and passed the finishing check, but the share screen said No card for this step because her staff card did not list sign-off.
- One answer now: `OrgWorkflowActorService.mayAct` — the person the job names for the step (`namedPersonOnRun`: the sign-off person chosen at job creation, the assigned worker for worker steps), then the person the organisation chose, then anyone holding the step's role (`roleStandIns`: every active member in that role, owner and admin counted as one role), then an owner or admin standing in. The finishing endpoints (`WorkflowController.assertStageActor`, safety-hold resolve) call it; the inbox router and staff-card step list use the same role stand-ins; the wallet-proof check (`evaluateOrgEvidenceProof` / `cardCoversStep`, `StageProofService.presentableCandidates`) accepts the named person's card even when that card does not list the step. The phone sends the job id with the share request so the server knows who the job names.
- Field sign-off belongs to supervisor, inspector, manager or dispatcher (`ROLE_FALLBACK_BY_WORKFLOW_STAGE`); the field worker is no longer in that list, so a worker never signs off their own job through the role order. When sign-off is waived on a job and nobody is chosen, the owner is recorded as the person who closed that step.
- Parity walk: field sign-off / payout (`mayAct` + named person), safety hold (`mayAct`), purchase approve / release / acknowledge, payable transition and collection consent (same `roleStandIns` through `routeWorkflowStageInbox` / `notifyStageDelegates` and the same `presentableCandidates` on the share screen), staff card re-send (`coveredStageActions` uses `roleStandIns`, so each supervisor's card lists sign-off). Only the field job names a person per run today; requests and payables have no named person and go by configured person, role, then owner.
- Verified on the screens 2026-10-10: job FR-1791644376331 (SGK Trial) ran Kuda (owner, website) → Tendai (worker, phone: start, arrival, site check, safety check, before photos, Buy materials, purchase receipts, after photos) → Rudo (supervisor, phone: work review and sign-off from her staff card) → Chipo (finance manager, phone: payout) and closed with Photos (2) and Receipts (1) on the website job card.
- 2026-10-10: A job keeps one step button. Quote for extra work sits under More for this job, closed until opened, on the phone and the website. Request materials (Buy materials) is on the Receipts step of the Progress list (2026-11-27). A wallet step keeps one button, Review and share; scanning, another wallet and copy link sit under Other ways.

## 2026-10-11 — A child says which job it belongs to

- One family object (`WorkflowHandoffService.familyOf`) is attached to a request list row and a request page. It names the job, or the request this one follows, then each step: Purchase request, Purchase order, Supplier payment. A request with no parent and no job has no family.
- Website Requests rows show "Part of job …" (opens the job) and a "From a job" or "From a purchase order" badge, plus a "Linked to a job" filter. The request page shows "Where this fits" instead of the routing box when a family exists. The same strip is on Related work, and each step opens the child. A paused job that is waiting on a purchase says "Waiting for:" the child's name.
- New inbox cards for a job's purchase say "Part of job …" and "The job waits for this purchase." Finishing that card says "The job continues." The website inbox now lists those purchase cards as well as job cards. The phone has no separate purchase page; tapping the child opens the inbox card when one is waiting.
- Left as they were: only a field job names a person per run; the website still has no wallet (receipt upload only); the receipt step stays on the phone.
- 2026-10-11: A fresh database now creates the contacts table the actor list reads (`org_contacts`), so organisation readiness checks can run. A share now asks for the one step, not the whole list. The card is issued so each step can be revealed on its own. The share screen says which step, and the job and amount when it has them ("Release worker payout · Job FR-… · 95"). The wallet signs that line. A card issued before this still has the list as one unit, so the next staff card replaces it ("shares one step"). Wallets that only speak the older query still can (`PROOF_REQUEST_QUERY=pex`).
- 2026-10-11: Where this fits is a row of cards. On a purchase, Open on the job goes to that job's Receipts tab when the purchase is finished, or the job details while it is still waiting. On the job, Open on the purchase opens that purchase. On the phone the purchase opens as a sheet on the job, and Open on the job returns to the receipts or the related-work section.
- 2026-10-11: Phone Back closes the open sheet first, then leaves the page. The top bar stays above the sheet so Back can be pressed. Closing a job removes it from the address so a refresh does not open it again. The bottom bar replaces the current page, so Back does not walk Home, Jobs, Inbox one at a time.
- 2026-10-11, later: A share now sends only the step it asks for. Credo hands back an empty step list for a card whose steps are revealed one at a time, so the step is picked from the card by the value the request asks for (`splitSdJwtShare` + `wantedListItems`) and Credo is told exactly which position to reveal. The wallet names its card for the job line it signs (`transactionDataSigners`), on both the in-app share and the wallet share screen. The share line shows the client amount on sign-off and the payout amount on payout. The person a job names (the sign-off person, the worker) may answer with who they are when their card does not list the step. The share screen lists the other steps as "Other steps on your card" under Not shared, on the phone and the website. Checked on job FR-1791718401539: the sign-off sent only "sign off" and the payout only "release payout"; role, name and other steps stayed on the phone. Applies to every step that asks for a staff card (field sign-off / payout, purchase approve / release / acknowledge, payable transition, collection consent).
- 2026-10-11, open: after sign-off, the client follow-on (`tpl-payment-collection`) gives the client invoice and payment receipt to the payout person, not the client, records a simulated payment of the full amount at once, and its invoice totals are 0 because the job sends no lines. The website job form never asks for the client's phone (`customerMsisdn`). The quote for extra work (`tpl-quote-invoice-receipt`) fails as soon as it starts (`workflow.pause_for_event` is not an action), and the job shows it as Declined.
- 2026-10-11: Home, inbox, activity, finance lists and their details show when a transaction happened, date and time (11 Oct 2026 15:08), on the website and the phone. A due date or a scheduled day stays a date.
- 2026-10-11: A job's heading is the work (client and site under it), on the website job card and the phone job sheet. Every reached stage shows a green tick, including on a closed job. Opening a photo or a record shows the picture and what was recorded.
- 2026-10-11: The phone job sheet keeps workflow actions at the top, then the same tabs as the website job card: Details, Photos, Receipts, Records and History. Photos, receipt photos and issued records use the same words and the same counts. History is the tick timeline; a stage opens for its notes, and a photo or record opens the picture and what was recorded.
- 2026-10-11: A phone on the job is the actor when Who does what has not named one. A known role is used for the step it fits (a field worker goes out, a supervisor checks the work, a finance officer releases the payout). Someone who already has the app but is not on the team gets this job only. A new number given as who goes out or who checks the work is invited. The client number stays the bill contact unless that person already has the matching role. A workflow that declares no organisation needs (the quote calculation) is not asked for an owner, members or an issuer.
- 2026-10-11, closed: the client is billed by phone. The job form on the website and the phone asks for the client's mobile number (`customerMsisdn`; the phone form also gained the client name). On sign-off the bill (`tpl-payment-collection`) and the extra-work quote (`tpl-quote-invoice-receipt`) both run `client.request_payment`: a pay link (`PaymentLinkService`, shared with the merchant API) goes to the client by text, and the run waits (`await_client_payment`). The text opens `/pay/{code}` on the phone app; the website has the same page (`clientPayCopy` in `uxCopy.ts` ↔ `financeStages.ts`). The client pays there; the payment webhook gives the client the receipt and the paid link continues the run (`settlePaid`). `client.record_payment` rejects any other resume, so only real money moves the bill on. A quote can be declined on the same page; that cancels the quote run (`WorkflowService.cancelRun`) and the job stops waiting on it ("Declined"). The invoice and receipt no longer go to the payout person. Quote lines count (`quantity` as well as `qty`); a quote gets its own invoice number (`FR-…-Q…`) so the client keeps one invoice per bill. Run on job FR-1791721053299: materials bought, quote USD 69 (60 + 15% tax) paid by the client, bill USD 240 paid by the client, payout by Chipo, job closed; a second job checked Decline. Excluded: purchases, payables and staff cards do not bill a client.
- 2026-10-11: Phone Details starts with the same Progress list as the website. Its reached stages show the person and role, confirmation, photos and records; photo and record cards open a full preview. The full History on both surfaces can switch between Timeline and Table. Both views use the same `JobAuditTrail` step projection and the customer-facing choices are called Timeline and Table.
- 2026-10-11: `GET /workflows/runs/{runId}/audit` is the organization-scoped reporting projection over the append-only reconciliation events. Saved workflow steps are used only when a run has recorded no events, so a field job is not listed twice. `format=csv` sends a CSV file (not a JSON wrapper). Owners, admins and the read-only Auditor role can export. Finance reports now use the signed-in organization instead of the `default` tenant.
- 2026-10-11: On the job History, owners, admins and auditors see Export CSV and Export JSON next to Timeline / Table, on the website and the phone. That file is the same rows as the table on screen (step, date and time, status, person, evidence and records, confirmation). The audit endpoint is the recorded-event log and can have a different count, because "Job created" and "Client invoice" are not recorded as their own events.
- 2026-10-11: A purchase order marked delivered records the supplier bill in the payables ledger, and the supplier payment marked paid settles that bill (`AccountsPayableLedgerService`). The bill keeps the request and the job reference. Money in is client debt and collection; Money out is supplier debt and payment. A step in the job's purchase chain opens its owning purchase under Operations or its linked balance under Money, with the same Timeline / Table history and export as a job, on the website and the phone. The material receipt record is held by the organisation.
- 2026-10-11 parity: field sign-off/payout has domain events for assignment, checkpoints, evidence, wallet confirmation, payout and closure. Purchase approval/release/acknowledge, payable transitions and collection consent currently enter the normalized audit through their persisted workflow steps; staff-card replacement remains in the organization audit log because it is not a workflow run. Those are explicit fallbacks until each workflow emits the same domain-event detail as field execution.
- 2026-10-12: Every Finance list on the website and the phone (Payments · money in, Invoices, Requisitions, Jobs, Supplier bills · money out) can switch between Cards and Table (`FinanceViewToggle`, remembered on the device). Both views come from one row array per tab (`FinanceListRow`, mirrored `FinanceListCard` / `FinanceListTable`), so a table row opens the same detail as its card. Table rules on both surfaces: the table scrolls inside its own container (the page never scrolls sideways), header and first column stay put, status is a badge, amounts line up on the right, rows are keyboard-reachable; the job History table uses the same frame. The phone Finance page now also lists supplier bills (money out, with the job reference) and purchase requests raised from jobs, and a client payment has a History button; all three open the same Timeline / Table panel as a job. Exports: owners, admins, auditors and finance managers may export; in Table view "Export CSV" downloads the rows on screen for that tab; inside the Android app the file goes to the phone's share sheet (save to Files or Drive, send on WhatsApp) through `@capacitor/filesystem` + `@capacitor/share`, in a browser it downloads. Request history shows who did each step: the server returns the actor's user id on each request event and both apps resolve it to the member's name. Left out on purpose: a phone version of the website Reports page, server-side CSV endpoints for requests, bills and payment links (the visible rows are exported client-side; only job runs have `GET /workflows/runs/{id}/audit?format=csv`), and merging purchase-chain rows into the job's own History (linked purchases show under the job in Related work). The cross-organisation payables action queue on the phone stays a list of actions, not a table.
- 2026-10-12 (follow-up, verified on both apps in the SGK Trial organisation): the History drawer of a purchase chain is headed by the member you opened (`chainHistoryTitle`: a purchase request or order keeps its own title; only the supplier payment is headed "Supplier bill BILL-…", because the bill number is shared by the whole chain); purchase rows show their date (platform requests use `updated_at` / `created_at`); the website uses the same plain type words as the phone (`JOB`, `REQUISITION`, not `FEPT`); a paid bill shows the amount paid, not a zero balance; long status badges no longer collapse to "WAITING: RECEI…" in tables. Known gap, not changed: `PlatformRequestService.list` grants "see every request" only through an explicit `authority_grants` row (`request.read`), never from the member's role permissions, so a finance manager with no grant sees an empty Requisitions tab on both apps while the owner (as requester) sees them. Decide whether role permissions should feed `AuthorizationService.decide` before the pilot.
- 2026-10-12 — Requests from Home (one entry, three groups, context-aware). Home on the phone keeps Scan · Receive · Pay · Share and adds a fifth tile, **Request**; the website header CTA becomes "Share a record · Request" and Home shows the same catalogue as cards ("Ask for something"). Both open the same sheet (`RequestSheet.tsx` on each surface) fed by one payload, `GET /api/platform/requests/options` (`PlatformRequestService.optionsForSubject`, personal wallet token, no context switch), filtered by the mirrored `requestCatalog.ts` (`requestKindsFor`). Groups: _My organisations_ (one block per membership: Ask for leave `hr.leave`, Claim an expense `finance.expense_claim`, Ask for my payout `finance.payout_request` only while a finished job of mine waits for its payout, Something else `platform.general`); _My records_ (Get my staff card / receipts / payslips on this phone → `POST /api/wallet/credentials/resend-mine`; payslips answer `ask_org`, which turns into a `platform.general` request with `purposeCode: resend_record`); _Other businesses_ (Ask for a quote / bill / Book a service → phone Network → Discover → organisation page, website inline search in the sheet; both end in `POST /workflow-requests` with `targetOrgTenantId`, which creates the organisation-side contact on first contact). In organisation context the sheet shows only _Organisation actions_ (purchase request, new field job, collect a payment, gated by active workflow types); personal kinds stay with the person. Raising goes through `POST /api/platform/requests/raise` (type whitelist `MEMBER_REQUEST_TYPES`, payout eligibility checked server-side, `IdempotencyGuard`). "My requests" (`/my-requests` phone, `/requests/mine` website) merges `GET /api/platform/requests/mine` and `GET /workflow-requests/outbound`; an organisation request opens the same History drawer (`trailFromRequest`).
- 2026-10-12 — Routing and who decides (one fix, every workflow). `resolveStageRoute`: `hr.leave` / `finance.expense_claim` → `hr_requests/approve_request` (role fallback manager → hr_manager → director → approver, else owner; `STAGE_PERMISSION_ALIASES.approve_request`); `finance.payout_request` → `field_execution_fept/trigger_payout`, the card carries `workflowRunId` so on both apps it opens the job's **Release worker payout** step (no approve form); when the payout is triggered, `FieldExecutionActions.triggerPayment` calls `platformRequestService.closePayoutNudges`, which completes the nudge and clears its cards. Approvals of hand-raised requests use the existing platform transition path (`POST /api/platform/requests/transition`, now idempotent on `requestId:toStatus`) from the inbox on both apps; there is no VP share on this step, so **no new `FINISHING_MODES` entry was needed** (deviation from the plan, which assumed the requisition share path). `AuthorizationService.decide` gained the role-permissions fallback the 2026-10-12 note above asked for: after grants, delegation and owner/admin, a member whose `roles.permissions` (by `membership_role`, else the starter catalogue) carry the permission is allowed (`request.approve` implies review/reject; `finance.release|pay` imply fulfil/complete), still subject to separation of duties. Verified in SGK Trial: Tendai raises leave → card to Kuda (owner; no manager role exists) → Chipo (finance manager, no `request.approve`) is refused → Kuda reviews and approves, replaying the same key is a no-op, the card leaves the inbox; Tendai's payout nudge for FR-1791718368527 lands with Chipo (`trigger_payout`), Chipo releases the payout by the normal share step and the nudge completes itself. Approval is the last step for `hr.leave`, `platform.general`, `finance.payout_request` (`DONE_WHEN_APPROVED`); an approved expense claim gets a typed finishing step, **Mark as paid back** (`receiptRef`, `amountPaid`), routed to finance (`release_funds`). "My requests" lists only roots (`parent_request_id IS NULL`); follow-ons (purchase order, supplier payment) show in the parent's History.
- 2026-10-12 — Approval records. Approving `hr.leave` sends a **Leave approved** record (`LeaveApprovalVC`) to the requester's wallet; approving `finance.expense_claim` sends an **Expense approved** record (`ExpenseApprovalVC`). Both go through `WorkflowVcOfferDispatcher.issueToHolder` (same inbox card as a job record, no second verify path) after `ensureRequestRecordModels` registers the model on that organisation. The person keeps it and can show it. A payout nudge does not get its own record; the job's payment record is the proof. Already-approved leave and expenses are sent once when the API starts. Deciding from the website inbox switches into the organisation that owns the request before `POST /api/platform/requests/transition`, so a personal session can approve the card it was sent.
- 2026-10-12 — Discovery and clients. `src/controllers/discovery/DiscoveryController.ts` (public, read-only) now backs the phone's Network → Discover, organisation page, mini-store and the website sheet: `GET /api/discovery/organizations|search|organizations/{id}|organizations/{id}/storefront`, limited to organisations that chose to sell (setup kind `shop`, the 2026-10-06 rule) and set themselves public. The dead `POST /api/vc-requests` calls on the phone (organisation page, `/shop`) were re-pointed to `POST /workflow-requests`. A person's wallet tenant is not in the canonical tenant store, so `PersistenceTenantMirrorService` mirrors a minimal `USER` row from `ssi_users` when such a person writes to an FK-bound table (the FK on `workflow_requests.requester_tenant_id` otherwise refused every client request). Excluded on purpose: payroll bulk payout, wallet backup/migration file, parent school-fee request kind (pay-by-link exists), unauthenticated public requests. The legacy `OperationsController` (`/api/operations/leave|expenses`, tenant-less) is marked deprecated and kept only for the website HR Operations page, which is not yet re-pointed.
- 2026-10-12 — People & payroll is a module an organisation chooses, not a given. Setup asks a fourth question, "Do you manage staff leave and payroll here?" (portal `onboarding.tsx`, phone `settings/org.tsx`, mirrored `orgProfile.ts`); the answer is `org_setup_profiles.modules` (`["people_payroll"]`, migration 113). A small plan layer sits beside it: `org_plans` (tier `free` | `premium`, `granted_modules`, `note`) read through `OrgEntitlementService.hasModule(orgTenantId, 'people_payroll')` = chosen in setup **and** allowed by the plan (premium, or granted; an organisation with no plan row is free with People & payroll granted, note `pilot`, so the UI says "Part of the paid plan. Free during the pilot."). Existing organisations were backfilled on only when they already had `hr.leave` / `finance.expense_claim` requests or an HR/payslip workflow template (SGK Trial is on). Gates, one place each: `OrgSetupProfileService.requestTypesFor` adds `hr_requests` ("Staff requests") to the organisation's request types only when the module is usable, so the Staff requests inbox tab (`inboxTabConfigured('people')` ← `hrOps` ← `hr-requests` token in both `workflowCapabilities.ts`) and the readiness list follow it; `PlatformRequestService.optionsForSubject` leaves out Ask for leave / Claim an expense / payslips for memberships whose organisation is off, and `create` refuses `hr.leave` / `finance.expense_claim` with the plain line "Your organisation has not switched on People & payroll. Ask the owner to turn it on under Organization setup." (`RequestController.raise` → 403). `hr_requests` has its own prerequisite ("Who approves leave and expense claims", `approve_request`) and `OrgStarterRoles` adds the _Manager_ starter role when the module is on. Inbox filing on both apps: `isPeopleRequestType` (hr._, finance.expense_claim) puts the approver's leave/expense card **and** the Leave approved / Expense approved record under **Staff requests**, never under Jobs — `issueToHolder` no longer writes `workflow_run_id` for a request record; it writes `metadata.requestType` instead (migration 113 fixed the three existing LeaveApprovalVC offers). `GET /api/wallet/credentials/pending-offers` returns that metadata as `claims`, so the phone reads `claims.requestType`. Walked end to end on Harare Field Co (off → 403; on → Tendai raises, Kuda's card says `hr.leave`, in_review → approved, "Annual leave approved" from Harare Field Co lands under Staff requests with no run id; off again → not offered, record stays). Portal `RequestWorkspace.tsx` has the same `people` tab and `isPeopleLikeRequest`; the website still shows no personal record offers (phone only). Excluded on purpose: `finance.payout_request` and `platform.general` stay available to every organisation (they are not HR), and the deprecated `/api/operations/_` page is not gated.
- 2026-10-12 — My Records filed by workflow (both apps). The phone Records page (`credo-ui/mobile/pages/proofs.tsx`) and the website wallet (`credo-ui/portal/pages/wallet/index.tsx`) used three separate regex taxonomies (Identity / Payments / Employment / Education / Healthcare / Government / Other on the phone; Receipts / Invoices / Other Credentials on the website; a fourth copy on the phone Home), so a **Leave approved** record fell into "Other", every empty section was still drawn, and job records read "Generic ID · Issued by Cryptographic Key Issuer" under Identity. Both pages (and phone Home) now call one mirrored helper in `workflowCapabilities.ts` (`recordSectionOf`, `RECORD_SECTION_ORDER`, `RECORD_SECTION_LABELS`, `recordCardTitle`): sections use the inbox-tab words (Identity, Staff cards, Jobs, Purchase requests, Staff requests, School fees, Money in, Counter sales, Other), only non-empty sections render, and a job record is titled "Job card · FR-…" from its claims even when its type is the older generic one. Two server causes fixed: (1) `CredentialIssuanceService.createOffer` fell back to the first supported issuer config when `RequisitionVC_jwt_vc_json` (and SiteInspectionVC, ExecutionAckVC, QuoteVC, PaymentReceiptVC, DeliveryProofVC, PayslipVC) was not registered on the organisation, so job cards were issued as `GenericIDCredential`; it now calls `modelRegistry.ensureRecordModels` (the same path `ensureRequestRecordModels` used for leave/expense) before falling back — verified: "Registered record model on first use", RequisitionVC now on SGK Trial. (2) `WorkflowVcOfferDispatcher` adds `orgName` to every record's claims, and `GET /api/wallet/{id}/credentials/list` returns `issuerName` for older cards without it (issued-card register, else the accepted inbox offer with the same reference), because every card is signed with the shared platform key and the issuer DID cannot name the organisation. Not changed: the "Role card (older)" still shows its raw `field_execution_fept` claim on the website.
- 2026-10-12 — Personal activity: who has your data, what you shared, for what (one log, every workflow). Every share a wallet makes is written by `StageProofService.recordShareFromWallet` — the embedded-wallet path (`presentFromEmbeddedWallet`, used by field sign-off / payout in `WorkflowController`, purchase approve / release / acknowledge in `RequisitionController`, payable transitions and collection consent) and the phone path (`WalletController.usePresentationRequest`) both end there, so no workflow gets its own writer. `verifyStageProof` writes the answer (`share_verified`, or `share_refused` with the plain reason: card withdrawn, job line did not match, step not on the card). The phone share screen gained **Not now**, which posts `POST /api/wallet/activity/declined` (`share_declined`) and goes back; a stable `source_id` (`requestId:outcome`) makes every retry a no-op, matching the `IdempotencyGuard` rule for finishing steps. Cards: `WalletCredentialsController.acceptOffer` writes `card_received` (outcome `replaced` when the offer carries `metadata.replaces`, so a re-sent staff card shows "replaces your earlier one"); `CredentialLifecycleService.revokeStaffCards` writes `card_withdrawn`. Deviation from the plan: there is no separate `share_requested` row — the names of the cards and claims asked for live on the `shared` row (and on the `share_declined` row), because a request the wallet never answered is already an inbox card and would otherwise appear twice. Approvals of the person's own requests stay in "My requests". Readers: `GET /api/wallet/activity` (cursor paged, `kind`, `orgTenantId`, `format=csv`) and `/partners`; UI twins `holderActivity.ts` and `PersonalActivityPanel.tsx` (phone `/activity` personal lens with "Payments, receipts and job history →" to the organisation view, website `/activity`; Home strips in personal context read the same endpoint, organisation context unchanged). Verified: migration 114 and the start-up backfill (49 cards, 46 past shares from the `ack` / `payment` presentation stamps); the writers with a runtime check (`shared` with requested / shared / withheld names and the signed line "Release worker payout · Job FR-1791721983617 · 110", `share_verified`, `share_refused` with reason, replay deduped, `share_declined`, paging, CSV, partners); the pages on both apps in the browser (Tendai: Harare Field Co "3 cards · no shares · you are a member", SGK Trial "no working card", 14 entries, detail sheet, identity card attributed to IdenEx Credentis). Not driven live this round: a fresh share → verified → "Not now" → card withdrawn through the two UIs, because no step was waiting on either signed-in account; the next job that reaches sign-off exercises the same path. Excluded on purpose: organisation-side audit (`/workflows/runs/{id}/audit`, finance reports) is unchanged; the staff-card re-send itself is still logged on the organisation audit, the person sees it as `card_received · replaced`.
- 2026-10-12 — Design rule, recorded after the "one job, linked workflows" review: work, money owed and proof stay three separate records, and the field job is the parent only for its own hand-offs. **Work** is the field-job run (`field_execution_fept`) with the FEPT stage list (assign, evidence checkpoints, sign-off, payout); its children — materials purchase → purchase order → supplier payment (`RequestHandoffService` `DEFAULT_REQUEST_HANDOFFS`), extra-work quote, client bill, worker payout — are their own runs or platform requests with their own id and status, linked by `workflow_handoff_links` / `parent_request_id` (`WorkflowHandoffService`, durable link row first so a retry never starts a child twice). **Money owed** lives in its own ledgers: supplier bills in `AccountsPayableLedgerService` (money out), client payment links and receipts (money in), the worker payout as a step on the job; closing the work, the client paying and releasing the payout are three events, and approval is never payment. **Proof** is issued only where another person or organisation must check it later (staff card, job card, receipt, leave or expense approval); internal status changes are append-only audit events, never credentials. The job screen assembles the chain without merging lifecycles (`familyOf`, Where this fits / Related work); purchase rows stay out of the job History. Out of scope on purpose, so later work does not collapse these chains: no stock check, issue-to-job or inventory (MVP_GOALS); no job-costed payroll, timesheets, pay runs or deductions (People & payroll is leave, expenses and resending a payslip; a contractor who invoices is a supplier bill, not payroll); no supplier bill or payment allocated across several jobs (one chain, one job reference — add allocation only when a real invoice arrives that way); no second, generic job status machine beside the FEPT stages; no general ledger, tax or fiscalisation; no credential per internal hand-off; no supplier-facing verifier product this pass. School fees, counter sales and checkout keep their own parents — the field job is one parent, not the centre of the platform. Known limits left until a pilot asks: partial receipt / partial payment / deposits / returns and credit notes are not first-class states; an expense claim is not tied to a job; the job has no single money summary (materials spent, supplier owed, client to pay, payout to release) — Related work and the Finance tabs show the pieces, and a short summary on the job that still opens each item in its own module is the one UI idea worth keeping for later.
- 2026-10-12 — The other centres, checked against the same rule. `WORKFLOW_HANDOFF_CATALOG` starts children only from `field_execution_fept` (materials purchase, extra-work quote). No other live flow hangs a purchase, a client bill and a worker payout off one parent. The same link (`parent_request_id`, own id, own status, the next person still acts) is reused by shorter chains that are their own centre: a purchase raised from organisation Home (`procurement.requisition` → purchase order → supplier payment; cash stops at the receipt), an expense claim (`finance.expense_claim` → expense payment → mark as paid back, not tied to a job), a quote asked from Discover (`quote` → `invoice` → `finance.payment_request`; the quote template is the job's child only when the job starts it), and site access → inspection → maintenance (no client bill, no supplier bill, no payout). Standing alone, one transaction each: school fees (`tpl-education-fee`), a counter sale (`tpl-cash-counter`), collect a payment (`tpl-payment-collection` when no job started it), leave (`hr.leave`, approval is the last step), something else and send-it-again (`platform.general`; a payslip sent again is not a pay run), and the staff card and identity card (membership, not a transaction). `tpl-ap-payables` and `tpl-ar-collections` stay templates: money out is the purchase chain plus the payables ledger, money in is the pay link and the receipt. Shared with the field job, and only that: a child never takes the parent's status, a retry does not start the child twice, and a credential is issued only where someone else must check it later.
- 2026-10-12 — AP and AR now enforce that rule in persisted data (migration 115, `BusinessTransactionService`). A purchase — whether raised from a field job or directly from Home — is one `business_transaction`; the approved order, delivery/service receipt (`purchase_receipts`), supplier bill (`ap_invoices`) and payable (`financial_obligations`) are separate linked facts. The normal UI now raises `procurement.requisition` through the platform request chain instead of the legacy finance-only route. A supplier-payment request starts only after ordered, received and billed values match; a mismatch is a disputed payable until an authorised person accepts the stated difference. A sale, fee or field-job bill is the centre on the money-in side; its receivable survives failed or expired `payment_links`, because those links are collection attempts rather than the debt itself. A payment produces one idempotent `settlement_allocation` and can partly reduce an obligation; instalment plans have one transaction and one receivable per instalment. Finance on the website and phone shows transaction, owed and received/paid separately, and balance-sheet reporting reads open obligations instead of treating pending carts or expense claims as debts. Existing request, invoice and payment ids remain authoritative in their modules and are linked, not replaced. Proof remains at a person/organisation boundary (staff card, approval, invoice/receipt or payment record); matching, ageing, reminders and balance arithmetic remain ordinary auditable application data. Explicit limits remain: this is not a general ledger, tax or inventory system, and one supplier bill is not allocated across several jobs.
- 2026-10-12 — Duplicate staff cards in My Records, and the Records screen that kept refreshing (debugged with runtime logs, verified on both apps). **Cause 1, duplicates:** the wallet listing decided "withdrawn" only from the issued-card register (`issued_credentials`, keyed by the card's `id` / `jti`). Cards issued before the register existed have no row there and most carry no `id` or `jti` at all, so `revocationOf(undefined)` always said "valid" even when the inbox row that delivered the card said `withdrawn: replaced by a newer staff card`. Tendai showed five live staff cards; the Activity page already said SGK Trial held none. Fix: `CredentialLifecycleService.heldCardLife` — register first; when the register has nothing, a staff card is paired with the accepted `org_employee` inbox row for the same organisation whose `accepted_at` is nearest the card's `createdAt` (same request, within two minutes), and that row's `withdrawn:` note, or a newer accepted row for the same membership, ends the card. `WalletController.allWalletCards` calls it with the bare wallet id (Credo's `contextCorrelationId` is `tenant-<id>`; the first attempt matched nothing because of that prefix). **Cause 2:** memberships that accepted two staff cards before the 2026-10-08 rule ("accepting a new card withdraws the earlier ones") were never swept; `withdrawSupersededStaffCards` runs on every start, keeps the newest accepted card per (wallet, organisation, person) and withdraws the rest through `revokeStaffCards`, so the person's Activity log gets the "withdrew your staff card" line. First run: one older Harare Field Co card for each of four people; second run: nothing. Result: phone Records Active 11 → 7, Archived 1 → 5; website wallet files Kuda's older Harare card under Archived. **Cause 3, refreshing:** `proofs.tsx` re-fetched the wallet every 15 s and on every focus / visibility event (including `hidden`), each time setting `loading = true`, so the list was swapped for a spinner every 15 s (five requests per cycle), and `_app.tsx` ran a second full snapshot sync every 30 s. Now: the last known list paints first from the offline copy; the network load follows; a background refresh (`focus`, `online`, `visibilitychange` → visible only) is silent — cards stay on screen and the new list swaps in; only first load, pull-to-refresh and the Refresh button show the spinner; one request in flight at a time; no timer. The offline snapshot sync is event-driven the same way with a five-minute ceiling while the app is open. **Cause 4, offline copy:** `normalizeCredentialRows` in `walletSnapshotSync.ts` read `id` / `type` / `addedOn` but the list endpoint returns `vc_id` / `vc_type` / `issued_at`, so every card collapsed to one key and the background sync overwrote the cache with a single card (the first paint showed "Active (1)"). One exported `normalizeWalletCredentialRows` now serves the Records screen and the sync. Not changed: the three "Annual leave approved" cards in Tendai's inbox are three distinct approved requests raised during testing, one record each, not a duplicate offer; the Records banner "16 records are waiting" counts every unresolved offer while the inbox files three of them under Archived — the two counts come from different rules (`pending-offers` vs `isArchived` in `inbox.tsx`) and were left as is this round.
- 2026-10-12 — "Check it is still valid" failed on every record. `GET /api/verify/:vcId` read columns `issued_credentials` does not have (`type`, `claims`, `issuer_did`, `expires_at`); the document lives in `credential_data`, so `JSON.parse` threw and the catch answered `invalid`, which both apps showed as "not found". `CredentialLifecycleService.checkRecord` reads the register properly (type and subject from the stored document, standing from `revoked`) and falls back to an accepted `wallet_pending_offers` row; the controller only calls it. The public page `credo-ui/portal/pages/verify` (also the `?id=` short-link target; the raw-id `[vcId]` page is gone), both Home dashboards (phone quick action "Check", website header button "Check a record") and both record-detail screens render the same `RecordCheckPanel`, with the words and claim rows in the mirrored `recordCheck` helper. A check that comes back revoked marks the card withdrawn on that device.
- 2026-10-12 — The "16 records waiting" banner was not a second copy of the cards already in My Records. Of the 16 unresolved inbox rows, three were the same annual leave (20–21 Oct, SGK Trial) queued once per approved request, because `issueToHolder` only skips a repeat when the request id matches. `PlatformRequestService.collapseDuplicateApprovalOffers` keeps one card per leave window (or per expense amount and description) and closes the rest (`superseded: same approval already offered`); `issueApprovalRecord` now refuses a second card for that same window. Verified on Tendai: first pass closed 2, second pass closed 0, Records banner 16 → 13. The remaining 13 are different things still waiting to be kept: 7 job cards (different job numbers), 3 completion records, 2 replacement staff cards, and 1 leave record. The job-assignment step is no longer counted on the Records banner; it stays in the inbox. The phone inbox was still showing the closed copies because `mergeWithInboxCache` put every previously seen card back on a successful load. A successful load now replaces the cache (`authoritative`); the cache is used only when the load fails, which is the offline case. Verified: Staff requests 3 → 1, inbox 12 new → 10 new, cache merge log `resurrected: 0`. Phone only for the cache; the website inbox does not keep that copy. The website wallet has no waiting-count banner.
- 2026-10-12 — Navigation now follows the transaction model. Work is the action queue (Inbox, Approvals, All requests); Operations owns Jobs, Purchase requests, School fees and Shop & services; Money shows only Money in and Money out; People exposes Staff requests and Payroll when enabled. The phone uses the same Operations/Money split inside its organisation hub. `classifyBusinessCentre` in both mirrored `workflowCapabilities.ts` copies classifies the owning field job, purchase, fee, commerce/service or People flow before inbox filing; AR, AP, payment methods and delivery/service confirmation remain attached capabilities. Old `/finance?tab=field|requisitions|invoices` website links redirect to the canonical Operations page without losing the selected job, request or fee. Intentional phone difference: People administration remains website-only; the phone opens Staff requests in the inbox.
- 2026-10-12 — School fees run on the same pay-link rail as a field job's bill. Both apps start one `education_fee_payment` run per fee with `POST /workflows/education_fee_payment/execute` (portal `/finance/school-fees` "New fee", phone Operations → School fees "New school fee"); the old `/api/finance/invoices/issue` path is no longer used by either screen. `tpl-education-fee` is now `finance.calculate_invoice` → `client.request_payment` (`transactionType: 'fee_assessment'`, waits on `AWAIT_CLIENT_PAYMENT`) → `client.record_payment` → `credential.issue SchoolFeeReceiptVC` (`holder: 'organization'`, so the school keeps its copy; the parent gets the invoice and receipt from the pay page). A fee that has no parent job owns its debt: `ReceivablePlanService.createForJob` makes the `fee_assessment` business transaction, one pay link and one amount owed per instalment, and `PaymentLinkService.settlePaid` resumes the run. Progress words come from the mirrored `schoolFeeProgress` / `schoolFeeStatusWords` / `schoolFeeTitle` (`financeStages.ts` ↔ `uxCopy.ts`); the Paid step names the parent ("Rudo Moyo (parent)"), the receipt step names the stage actor. Fixes found on the live walk reach every pay link, not only fees: the phone `/pay/[code]` page opens for signed-out payers (`PUBLIC_ROUTES` and the `/api/public/pay/` API prefix); links made by `ReceivablePlanService` carry `kind: 'invoice'`, so paying a bill or instalment no longer also sends the payer a quote; Money in shows "School fee" instead of "Sale" for education links (mirrored `moneyInKindWord`). Excluded, because they do not use `client.request_payment`: purchases, payables, counter sales and payroll. Verified: portal run `090fdf6d-e4a5-462d-8ab2-d8d08014766d` (BTX-E1CF9ECB, link 8AEASG) paid on the phone pay page and completed; phone run `89d215d5-b7b0-46b6-86cf-b94d1bed9ae7` (BTX-F41EF8B6, 3 × $300 links TQVX8Q / 5JGSNA / TGK3PQ) shows the same row and steps on both apps.
- 2026-10-12 — Readiness of every central business transaction, measured against the field job, is recorded in `docs/SGK_FEPT_GAP_MAP.md` ("How ready each business transaction is"). Usable: field job, purchase, school fee, and leave/expense requests. Split or partial: sale (a job's bill is on the pay-link rail; a counter sale is not) and collection plans. Payroll stays the website `/api/payroll` page and is not a transaction type. Next, when asked: counter sales, then collection-plan progress words. Shared leftovers (the record stays `open`, `tests/fept_chain.test.ts`) are fixed once for every type. Gaps 4 and 6 in that same file (generic labels, jargon on the job card) are closed by the plain-words remodel.
- 2026-10-13 — GenUI (Vercel AI SDK, AI Elements) reviewed for guidance; not the next build. Recorded in `docs/SGK_FEPT_GAP_MAP.md` ("Guidance with GenUI"). Order: a deterministic next-step layer on both apps (`GET /api/organizations/{id}/next-steps`, mirrored `nextSteps.ts`, one Home card), then a shared `StepHelp` popover on both apps, then a portal-only, owners-only setup assistant pilot under `src/ai/` that proposes and never acts. The phone, sharing and consent stay without an assistant; no claim values, phone numbers, keys or tokens go to a model.
- 2026-10-13 — Next step and shared help, no assistant. `GET /api/organizations/{id}/next-steps` returns at most five items: unresolved inbox cards for this person's wallet (and pending requests assigned to them, or unassigned ones for an owner, admin, manager or approver), then setup blockers only for an owner or admin. Both Home screens show one Next step card from the mirrored `nextSteps.ts`. `StepHelp` replaces the phone finance hover card and is also on Setup, the share review and job progress, on both apps. It follows Android's labelled control plus bottom sheet, because a hover card does not show on a phone. Reaches every inbox card (jobs, purchases, fees, approvals). Excluded: payroll, and any assistant.
- 2026-10-13 — Material 3 cleanup on the phone, per `.cursor/rules/android-material-3.mdc`. Touch targets 44 → 48 (top bar, bottom nav, sheet close, Help on both apps); theme shape scale (Paper 12dp, Modal 28dp); the last `Tooltip` (scan modes) is now plain inline text. Every bottom sheet was full height because Mantine never defines `--drawer-size-auto`; `styles/globals.css` now sets it, so Help, Settings, Scan modes and the Money sheets size to their content. `StepHelp` sets the same token itself so the portal sheet matches, and shows bullets under the portal's CSS reset. Phone Money help rewritten in plain words (Money in, Purchases, Money out). One "Progress" header per step list: `StageActorTimeline` takes an optional `title` on both apps, and the portal request, requisition and Money in wrappers no longer print a second one; the phone purchase detail label is "Progress" too. Reaches jobs, purchases, supplier bills, school fees and collections wherever they show steps or a sheet. Excluded: the docked Scan FAB and the glass top bar (known deviations, unchanged).
- 2026-10-13 — Help chip is 32dp on the action row (48dp tap target) on both apps, beside New job, New payment link, New school fee, New purchase and Record supplier bill on the phone. The phone Home attention card lists only what is waiting (wallet offers, or the organisation next-step inbox items) and says "All caught up" only when that list is empty; recent activity stays in its own list. Portal request details say "Purchase request" instead of `procurement.requisition`, and "Raised for this organisation" instead of `Source: platform`. Reaches jobs, purchases, fees, collections and supplier bills. Excluded: payroll.
- 2026-10-13 — Parent → child open restored on both apps. When the portal Money page was cut to Money in / Money out, its `tab=requisitions` redirect sent a child opened from a job ("Where this fits" / Related work, `financePathForChainMember`) to `/requests?tab=…&requestId=…`, which `RequestWorkspace` did not read, so nothing opened. Now `RequestWorkspace` reads `?tab=<category>` (also fixes the sidebar "Staff requests" link) and `?request=` / `?requestId=`, and fetches a request that is not on the loaded page; the redirect and the Purchases "New" page send `/requests?tab=requisitions&request=<id>`; a legacy `requisitionId` goes to `/finance/requisitions/<requisitionId>`; the job's client-payment button goes to Money in (`tab=ar`), not the removed `tab=payments`. On the phone, Open on a child now leaves the job sheet and lands on that child's tab with its History drawer (Purchases for a purchase request, expense claim or quote; Money out for an order, supplier bill or payment request), the same as the website; this supersedes the 2026-10-11 "opens as a sheet on the job" note. `AppShellMobile` steps over a stale sheet history marker on back so the Jobs tab and list come back cleanly. `financePathForChainMember` (both copies) also routes "payment request" to Money out. Reaches field-job children, purchase → order → supplier bill, expense claims, quotes / invoices / payment requests and the job's client bill. Excluded: school fees and counter sales (no parent/child link). `tests/fept_chain.test.ts` and two `tests/request_family_chain.test.ts` cases (readiness and the people_payroll module gate) were already failing before this change and are untouched by it.
- 2026-10-16 — Credential lifecycle operations has a unified organization workspace at `/organization/credential-operations` and backend API (`/api/organizations/credential-operations/*`) over the existing engine. It tracks queued offers and issued credentials, supports reasoned reoffer/replacement, and revokes through the existing status-list service. Suspension/reactivation are deliberately not exposed: current issued credentials carry revocation-purpose entries, so changing a bit for suspension would be interpreted as irreversible revocation by verifiers. Direct issue is restricted to configured standalone credential types; source-backed types stay tied to authoritative workflows. Receipt "send again" queues inbox offers for explicit holder acceptance rather than auto-accepting on behalf of holders.
- 2026-10-17 — Sign in with Credentis for partner platforms. Organisations register partner clients (migration 122 `partner_clients` / `partner_verification_sessions`; `PartnerClientService`; `/api/organizations/partner-clients`; portal _Organisation → Sign-in partners_). The secret is shown once and stored hashed. Changing the release policy, issuing a new secret, and turning a client off are all audited. Partners verify people through `/api/partner/v1/verifications` (`PartnerVerificationService`). It reuses `SSIAuthService.verifiedPlatformIdentity` (holder binding, trusted platform issuer, status, account control), so VC login and partner sign-in cannot drift. Each session is bound to the caller's `bindingRef`, and the result is read once (a second read gives 410). The partner gets a pairwise subject and allow-listed claims; with `org_members`, only active members get through, and their role is added. The hosted bridge (fork of `ssi-to-oidc-bridge`, branch `credentis`, `CREDENTIS.md`) runs Ory Hydra with vclogin delegating to that API via `x-bridge-key`. `HydraAdminClient` keeps Hydra clients in sync when `HYDRA_ADMIN_URL` is set. Verified live: authorize → wallet QR → presentation → code → id_token with the pairwise `sub` (equal to the direct-API subject), `name`, `credentis_org_role`, and no DID or contact claims. Also verified: a replayed code or a reused login challenge is refused; a non-member gets `access_denied`; the old secret is refused after rotation; revoke removes the Hydra client; dynamic registration and the legacy bridge routes are off. Fixed during the live run: Hydra v2 login challenges are about 1.5k characters, so the `bindingRef` limit is now 4096 (only its hash is stored). Excluded: credential types other than PlatformIdentityCredential, per-client trusted issuers, and a branded Hydra error page.
- 2026-10-27 — Inbox auto-save and the getting-started checklist. Saving cards from the inbox claims each offer first, skips workflow records (job, leave, expense), and does not mark an already accepted card as failed. A network failure releases the claim so the next inbox open can try again. The identity step is done only after that card is accepted. Closing the shared checklist on the website does not hide "Sign in with this phone" on the phone. A guide load that finishes after a local dismiss does not bring the guide back. Reaches every inbox card the holder can save automatically once they opt in (staff, role, receipts). The identity card always waits for a tap. Excluded: tasks, bills, payment requests, proof requests, and workflow records, which still wait for a tap.
- 2026-10-27 — Honest template list and payroll access. `GET` templates lists only templates whose steps are all registered (`ActionRegistry.missing`), and `WorkflowService` refuses to start one with a missing step before a run is created. Counter sales (`tpl-cash-counter`, `external.cash_capture`) are registered; supplier payments (`tpl-ap-payables`) are hidden. `/api/payroll` now needs an organisation session, a payroll role (owner, admin, payroll, HR, finance manager, accountant) and the People & payroll module; another organisation's run answers 404. Reaches every template start. Excluded: no screen starts a counter sale yet.
- 2026-10-27 — Records close when settled. `BusinessTransactionService.refreshTransactionStatus` sets a business transaction to `settled` once every amount owed is paid or cancelled (`cancelled` if all were cancelled) and back to `open` when a new amount is added; it runs after every settlement and cancellation. A job's client bill is an amount owed on the job's own record (`job_bill`, keyed on the parent run), and a worker payout is a `worker_payout` amount owed, settled by the release. Reaches field jobs, purchases, sales (counter and quote), school fees and payment plans. Excluded: payroll (not a transaction type).
- 2026-10-27 — One purchase path and one staff-card check. `POST /api/finance/requisitions/request` (the old Purchases form) creates a platform request (`procurement.requisition`, context `department`, `supplierRef`, `paymentMethod`); approve, release and acknowledge stay for older requisitions. A request step that asks for a staff card uses `StageProofService` through `POST /api/platform/requests/{id}/proof/request|complete|embedded-wallet`, with `IdempotencyGuard` and a natural key on the proof request id. Phone mode `request-staff-card` is in `FINISHING_MODES`; the portal uses `StageProofModal` and its wallet page; "Approve with staff card" (`STAFF_CARD_APPROVE_LABEL`) is on both. Money-step inbox cards (supplier bills and payment plans) come from `WorkflowStageInboxService.upsertMoneyStepInboxCard` / `resolveMoneyStepInboxCards`, which also call `notifyStageDelegates`; the copies in `AccountsPayableController` and `ArController` are gone. Reaches purchase approval, supplier bill steps and payment plan steps. Excluded: the supplier bill and payment plan proof builders stay outside `StageProofService`, because they bind the proof to the transaction (`apWorkflowBindingError`).
- 2026-10-27 — One History, export and cancel path. `RecordController` serves `GET /api/records/{kind}/{id}/history` (JSON, or CSV for owner, admin or `report.read`) and `POST /api/records/{kind}/{id}/cancel` for `request`, `supplier_bill` and `collection`, with rows from `WorkflowAuditService.readRecord` in the same shape as a job's audit. A request's history is readable by whoever may open the request (requester, the person deciding it, `request.read`). Cancel calls the owning service (`transitionBySubject`, `AccountsPayableLedgerService.cancelBill`, `ReceivablePlanService.cancelPlan`; `ArController.cancelPlan` uses the same call). Both apps use `RecordActions` (portal drawer; phone bottom sheet plus a confirm dialog) on requests, supplier bills and payment plans. Job events are now found by the job's own reference (`jobEventReference`), which also names the payment events a job writes. Reaches requests, supplier bills, payment plans and job history. Excluded: jobs keep `/workflows/runs/{id}/audit` and their own cancel.
- 2026-10-27 — School fees and purchases on the shared screens, plain words. School fees use `StageActorTimeline` (`schoolFeeStages`, `schoolFeeWhoDid`, `SCHOOL_FEE_HELP`), `JobAuditTrailPanel` (`trailFromSchoolFee`) and a Related work strip (`schoolFeeRelated`: pay link, payment plan) on both apps; the helpers are in both `financeStages.ts` / `uxCopy.ts` and both `jobAuditTrail.ts` copies. Purchases opened from Finance show request progress (`requestExperienceForRow`, `requestWhoDid`) and the Related work strip on both apps. A trail now records what it is about (`subject`: job, request, supplier bill, payment, school fee), so a bill no longer reads "Job …"; the progress help is titled after the list it explains instead of "Job progress". The portal Money in rows open a payment's history (`trailFromPaymentLink`). Finance list badges and statuses use `credo-ui/shared/financeWords.ts` on both apps (no more "MONEY IN", "AP PAYABLE", "INVOICE FLOW", raw status codes), and the phone supplier, payment plan and inbox panels drop SSI and credential names and raw proof ids. Reaches field jobs, purchases, supplier bills, client payments, school fees and payment plans. Excluded: payroll (website only).
- 2026-10-27 — Any workflow, present or onboarded later, gets the field-job architecture: a step it names for itself routes to an inbox and asks for a staff card. The step vocabulary is open (`RequestStageAction` is a plain `string`, checked by `isStageAction`: lowercase words joined by underscores, 3–48 characters; `KnownRequestStageAction` still names the steps the platform ships labels and actor defaults for). A template declares one step, `stage.await_actor` with its own `stageAction` (`src/services/workflow/actions/StageGateActions.ts`), and inherits the whole chain without a line of per-workflow code: `prerequisites.ts` adds `stage_actor:<step>` to "Who does what", so the organisation names the person or role (`OrgWorkflowActorService.upsertDefault`, delegation and role stand-ins unchanged); the action routes the card through `WorkflowStageInboxService.routeWorkflowStageInbox` / `notifyStageDelegates` and pauses on `await_stage:<step>` (`src/services/workflow/stageGate.ts`: `stageGateReason`, `stageGateOf`); `ProofVcPolicyService.proofActionForStage` derives the key `stage:<step>` so the organisation's accepted staff cards apply (`stageActionForProofAction` decodes both forms); `RunAccessPolicy` lets the named person open that one run with their own token and refuses a resume that has not come through the wallet; `WorkflowController.stageConfig` builds the proof request for the step the run is actually waiting at, and the organisation's device-trust policy decides whether a money step needs the enrolled phone — the same rule a job payout is held to. Both apps finish it through the shared screens: portal inbox rows (`wstep:` in `RequestWorkspace.tsx`) and the portal wallet page, phone inbox card plus mode `workflow-step`, which is in `FINISHING_MODES`, so "Invalid session" resumes and a replayed `x-idempotency-key` is a no-op. Words are derived from the step name ("Confirm: approve shipment"), so a new workflow reads in plain language with no copy change. Reaches every workflow that declares a step: field jobs (unchanged — sign-off and payout keep `ack` / `payment` and the keys `field_ack` / `field_payout`), purchases, supplier bills, collections, school fees, leave and expenses, and anything onboarded by hand or by the builder. Excluded: steps that are not a person's decision (`client.request_payment` waits for money, not a card) and payroll, which is not a workflow run. Verified: `tests/custom_workflow_stage.test.ts` (6 tests) proves a `shipment_release` template's own `approve_shipment` step gets the prerequisite, a registered action, the paused run with its card, the access and resume rules, the derived proof key, and that `field_ack` / `field_payout` still resolve; `fept_chain`, `school_fee_chain`, `request_family_chain`, `counter_sale_quote_chain` (20), `request_staff_card`, `record_history`, `org_readiness_gate`, `BusinessTransactionService.spec`, `WorkflowCapabilitiesUi.spec` (40) pass. `tests/device_trust.test.ts` was already failing before this change (checked by stashing the server edits) and is untouched. Live on both apps with a seeded `shipment_release` run (`scripts/seed-custom-stage-demo.ts`): the staff card re-issued itself with "Added: approve shipment", the portal personal inbox and the phone inbox both show "Approve the shipment" with one action, "Approve with staff card". The proof request itself cannot complete in this environment: the agent's Askar key store answers `Cannot read properties of undefined (reading 'sessionFetchKey')` for every flow, including job sign-off and credential issuance, so `createAuthorizationRequest` fails with "Error creating key". One boundary lesson worth keeping: an open vocabulary that crosses the API must be declared as plain `string`, because tsoa compiles `T | (string & {})` into an intersection with an empty object literal and the generated routes then refuse every plain string ("Validation Failed").
- 2026-10-27 — Creation forms are a tap away, not always on screen, and look like the credential tile. A shared `FormCard` (`credo-ui/portal/components/shared/FormCard.tsx` ↔ `credo-ui/mobile/components/shared/FormCard.tsx`, identical) gives any creation form the same branded header the credential-issuance tile already used (the Credentis gradient, an icon, the issuing organisation's name, a title and a one-line subtitle) over a plain field `Stack`. Forms that used to sit open on the page are now behind a "+ New …" CTA that opens a `Modal` (portal) or `Drawer` / `BottomSheet` (phone) wrapping that card: portal Money in ("Collect a client payment"), Money out ("Record a supplier bill"), trusted partners ("Add a partner"), credential operations ("Issue a record"), school fees ("New school fee") and purchase requests ("New purchase request"); phone credential operations ("Issue a record", plus a confirm dialog for reoffer/replace/revoke reasons, since those are a yes/no not a form), organisation settings ("Add a department"), and the existing supplier invoice / payment link / school fee / requisition / job sheets on the Operations page. `NewJobModal` (portal) and the phone "New job" sheet got the same header. Reaches every stand-alone creation form found in this pass on both apps. Excluded: list rows and detail panels keep their existing layout; only the creation forms moved behind a CTA.
- 2026-10-27 — A contact field on a creation form offers the organisation's own contacts first, with manual entry as the fallback that was always there. The existing `ContactPickerSelect` / `PickerContact` (`credo-ui/portal/components/finance/ContactPickerSelect.tsx` ↔ `credo-ui/mobile/components/shared/ContactPickerSelect.tsx`) already rendered nothing when an organisation had no usable contact, which is exactly "fall back to typing it in"; this pass wires that picker above every manual name/phone field still missing it, sourced from `GET /api/contacts` (internal + external, deduped by id): portal supplier-bill supplier, portal school-fee parent/guardian (plus loading contacts on that page for the first time), portal purchase-request supplier (plus loading contacts on that page for the first time), portal `NewJobModal` client (its local `Contact` type gained the `id` field the picker keys on), phone purchase-request supplier, and phone supplier-invoice form (added alongside, not replacing, its separate AP-ledger "saved supplier" list, which was relabelled "Or choose a supplier you have billed before" to disambiguate). Already in place before this pass, used as the reference pattern: phone AR customer, phone New job client, phone school-fee parent. Verified live: adding a test org contact made the portal `NewJobModal` picker list it and fill both Client / site name and Client mobile number; removing it restored the empty state. Reaches every creation form with a contact-like field on both apps. Excluded: trusted partners ("Add a partner") stays a manual organisation identifier, because a trusted partner is a cross-organisation reference, not a phone contact.
- 2026-10-27 — Card and record defaults, and the getting-started checklist. Saving new cards from the inbox is off until the person turns it on (`HolderSettingsService.get`: no saved choice means off). The identity card is never in that list. Optional records are issued unless the organisation turns them off (`sendOptionalOffers !== false` in `credentialOfferAllowed`, `configuredCredentialCatalogue`, `sanitizeRecordSettings` and both Record settings cards). Reaches every workflow that issues an optional record (field jobs, purchase requests, payables, collections, shipment release) and every card the holder can save automatically once they opt in (staff, role, receipts, connected records). Excluded: the identity card always waits for a tap; device trust stays off by default because it blocks website approvers; tasks, bills, payment requests and proof requests still wait for a tap. A background save never sends a fresh offer (`__autoSaving` in `acceptOffer`), and an issuer 500 at the token step counts as "try again later" (`classifyOfferFailure`), so a failing card can no longer queue a new staff card on every inbox read. Native Askar is registered before the ESM `@credo-ts/askar` build loads (`src/index.ts`, `src/cliAgent.ts`, `samples/startServer.js`); before this, the issuer token step failed for every offer (`askar.sessionFetchKey` undefined) and no card or record could be accepted. The personal checklist shows only the identity card until it is accepted, then the saving choice, then a waiting staff card, unfinished organisation setup, or "What do you want to do?" (`checklistFor`, both apps). The Operations tip copy follows the person's role (`tipCopyFor`).
- 2026-10-27 — Inbox filters no longer share a word, and the newest step stays on top. "Any status" is New, Opened and Done together. "All kinds" is every kind of work (Jobs, Purchase requests, and the rest). They are two filters. `buildInboxFeed` (both `inboxAttention.ts` copies) keeps time order: a newer item is never placed under an older one that still needs a step. "Needs your action" heads only the newest items, and only while those newest items are the ones waiting. A stage card sorts by its latest stamp (`updatedAt`, `resolvedAt`, or `createdAt`), on the phone and on the website, including when a job row and its step card are the same item. Reaches every inbox list (field jobs, purchases, supplier bills, collections, school fees, staff requests, cards and records). Excluded: the activity log's own "Everything", which is a different screen.
- 2026-10-27 — A new field job can name its worker from Who does what. `issueJobAssignmentRecord` checks the worker again after the assignment record is issued. On a new job that choice is still only in memory, so the check now uses the in-memory worker until the run has saved one. Reaches field job creation and later reassignment of the same record. Excluded: other workflows do not issue `JobAssignmentVC`.
- 2026-10-27 — First login does not assume an organisation. Creating an account on either app lands in Inbox and asks the person to accept the identity card. Saving other cards stays off until they choose it, and that choice is offered only after the identity card is accepted. They can then keep cards only, find a business (website Discover services, phone Network → Discover services), or start an organisation. A waiting staff card or unfinished owner setup still comes first. Reaches every new personal account and every card the holder can save automatically. Excluded: field jobs, purchases, school fees, collections and payroll are unchanged; device trust stays off.
- 2026-10-27 — A paid link closes its instalment immediately. `PaymentLinkService.settlePaid` calls `ReceivablePlanService.recordLinkPaid`, so the plan is completed when the last instalment is paid. Opening Money in still repairs an older paid link. A field job with an open client invoice does not record "Payment reconciled" until that invoice is paid (see 2026-10-31). Jobs with no invoice still settle when the work finishes. Reaches every pay link: field-job bills, school fees, collection plans and counter sales. Excluded: purchases, supplier bills and payroll do not use this plan.
- 2026-10-28 — A WhatsApp inbox link opens the sign-in it was sent to. `GET /api/wallet/credentials/inbox-item/{id}` answers only whether that card is in the calling wallet. The phone inbox asks each other saved sign-in and switches to the one that has the card, then opens it in the personal inbox. That lookup is the one call allowed to use another saved sign-in's token; every other call still refuses a token that is not the one on screen. A card for another member of the same organisation is not treated as yours. Request screens name who asked and who each step is with (`parties` from `PlatformRequestService.castFor`, `requestStageNames`), on the phone inbox decision sheet, the phone organisation Requests page, My requests on both apps, and the website request workspace. Organisation Home "Make a request" starts a purchase, a job, or a bill this organisation turned on in setup. It does not send a request to another supplier. Scan checks a record someone shows you. Personal Home and Inbox gained My requests, the same tracker the organisation Requests page is for incoming work. Reaches leave, expenses, purchases and every other request that uses the shared request steps. Excluded: field-job sign-off and payout keep their own job progress; payroll is not a request.
- 2026-10-27 — Unread inbox items read the way a WhatsApp chat does. A new item keeps its place in time order. Its title and preview are bold, the time is Credentis blue, and a blue count sits on the right (`UnreadCount`, shared). A group counts every new step in that one badge. Opening it clears the count. The phone Inbox tab and the website Inbox menu use the same blue count. Opened and Done stay plain. Reaches every inbox row (field jobs, purchases, supplier bills, collections, school fees, staff requests, cards and records). Excluded: the activity log.
- 2026-10-30 — A request is decided in its organisation, after the switch, the same way as a job step. On both apps an inbox request card now shows only a short summary of the step: which step it is, who does it, who asked and which organisation it is for. Its one button is **Review and decide** (or **Open request**). That button asks before switching (phone `ensureOrgContextForApproval`, website `setOrgSwitchPrompt` with purpose `request`), switches, and opens `/requests?request=<id>` in that organisation. The request drawer there shows the step waiting now with **Approve**, **Approve with staff card** and **Decline** (a reason is needed). The Details and History tabs sit under that card. The phone uses `lib/platformRequestDecision.ts`. A staff-card approval returns to the same request. This replaces the earlier wording that requests are approved "from the inbox" (2026-10-12) and the "phone inbox decision sheet" (2026-10-28). The website personal inbox no longer switches without asking (`tokenToDecide` still runs once you are inside the organisation). Loading the request detail keeps the organisation the inbox card belongs to (`inboxCard` and `ownerOrgTenantId`), so the switch is still asked after the detail arrives. Also in this change:
  - Request History lists the records sent (`request.record_issued`) under Records issued, in both `jobAuditTrail.ts` copies.
  - The requester can withdraw their own request from My requests with their personal sign-in (`RecordController.cancel` calls `PlatformRequestService.cancelMine`). Before this it answered 403.
  - "Who:" stays hidden while Who does what is loading (`actorsLoading` on `StageNowCard` / `StageActorTimeline`, off by default), instead of briefly showing "Nobody chosen yet".
  - Personal Home now names both halves of the request sheet: your organisation (time off, an expense) and a business you deal with (a quote, a bill, a service).

  Reaches leave, expense claims, purchases, payout nudges and general requests (every `/api/platform/requests` row). Excluded: job steps (`wstep:` / `wsa:` cards) and older requisition, payable and collection inbox rows keep their own Open job, Open payment and Open collection buttons. A request with a finishing step (`nextStep`, for example Mark bought) is still finished from the inbox.
- 2026-10-30, later — A wallet share is asked for only where it is checked and where it is needed (rule and table: `docs/SSI_PRODUCTION_PROFILE.md`, "Which steps ask for a wallet share"). Changes:
  - **Release funds** on an older purchase (`/api/finance/requisitions/{id}/release`) now verifies the staff-card share (`StageProofService.verifyStageProof`, key `requisition_release`, bound to the purchase) before any money record is written. Before, the release took the share on the phone and website but the server never checked it. The phone (`present.tsx` `requisition-release`, embedded release in `finance.tsx`) and the website wallet page now send the share with the release.
  - **Approve** on an older purchase refuses the plain-signature fallback when the organisation requires the card for that amount (`stepAssuranceFor(…, 'requisition_approval', amount)`), same rule as request-path purchases.
  - **Confirm delivery** on an older purchase is a signed-in step on both apps: no wallet share (the server never checked one). The phone `requisition-ack` share mode and "Scan to acknowledge" are gone. `/ack/request` and `/ack/embedded-wallet` stay for phone builds up to 1.0.49 and are marked deprecated.
  - Request-path purchases: **Mark as delivered** on a purchase order uses `requisition_ack` (signed in) instead of `requisition_release` (always the card), and the card-required check now covers every step that has a card key, not only Approve.
  - Supplier bills: **Issue the receipt** needs no share (`required_proof_type` is empty for `issue_receipt_vc`). The phone inbox finishes a no-share step directly when the server answers that the step needs no proof.

  Reaches older purchases (approve, release, confirm delivery), request-path purchases, purchase orders and payment requests, and supplier bills. Unchanged: job sign-off and worker payout (share always), collection consent and the other supplier-bill steps (share always), custom workflow steps that ask for proof, wallet and partner sign-in, and leave and expense requests (signed in). Phone builds up to 1.0.49 cannot release funds on an older purchase once this API is deployed (they do not send the share); the next phone build can.

- 2026-10-30, evening — Purchase approve / release and request approvals use the job sign-off share screen, and organisations choose which request approvals need the staff card.
  - Phone, older purchases: **Approve** and **Release funds** open only the in-app share screen (the step title, "Approve this request" / "Release funds", the server's purpose line with the amount, who is asking, what the card shares and keeps back, "I agree"). The "Scan a code from the portal" option and the phone scan modes `approve-requisition` / `release-funds` ("Scan To Approve", "Scan To Release Funds") are gone; the no-consent embedded approve/release handlers in `finance.tsx` are removed. "Use Embedded Fallback Approval" reads "Approve without a card" (the server refuses it when the card is required). `/approval/request` and `/release/request` return `purposeLine`; `StageProofService.shareFacts` reads an older purchase's amount from its "raised" ledger event, so the share signs it.
  - Requests: one rule per step, `PlatformRequestService.cardRuleFor`, used by the transition guard, the decision both apps show and the share. **Settings → Who approves requests** (portal `RequestFlowSettings`, phone `RequestFlowSettingsCard`, shared `credo-ui/shared/requestFlowSettings.ts`) has "Usual approver needs the staff card" and "Finance needs the staff card" (switched on when finance is added); saved as `requireProof: true` on the step of the organisation's own flow. Expense claims and salary advances now offer the card like a purchase approval and need it above the organisation's staff-card amount. A later step is checked against its own step key (`stage:finance_approve_requisition`); the usual approver of a purchase or payment keeps `requisition_approval`.
  - Phone share screen for a request step (`request-staff-card`): its own header ("Approve this request" + the request title) and consent line ("…to approve this request", no longer "purchase step"); `staffCardApprovalRoute` passes the purpose line and title.

  Reaches older purchases (approve, release), every member request type (leave, expense, salary advance, purchase, general) and their own flows. Unchanged: job sign-off and payout, supplier bills, collections, custom workflow steps (`stage.await_actor` gates keep `requireProof`), sign-in shares. Leave and general requests stay signed-in unless the organisation marks the step. Portal purchase approve / release already used the share-review page and is unchanged; the phone-only scan modes were removed by design.

- 2026-10-31 — A marked request approval asks for the staff card of that flow, and the share screen reads in plain words.
  - `hasResolvedStageActor` takes the request flow's workflow type, and counts the person Who does what names (`main_person` with a wallet) as well as a role or owner stand-in. Before, a leave approval marked "needs the staff card" asked for the platform identity card (`whole_card_identity`), which the wallet could not match ("No card for this step").
  - The wallet share line includes the currency the request signs (`USD 180`). "Who is asking" uses the organisation in use. Card bookkeeping on the share screen reads as words (other steps once each, "Allowed to", "Issued 30 Oct 2026", "Access: Runs the organisation"); `source` and the platform name stay off the screen.
  - Older purchases: the progress list says "Delivery confirmed" is signed in (phone `confirmedBy`, portal `proof: Record`). The inbox card after release says "Confirm delivery", not "Sign off job" or "Acknowledge Completion Required". Purchases whose id is not `REQ-` (for example `FR-`) still open from the phone list.

  Reaches every member request approval that needs a staff card, and older purchases (progress list, inbox card, opening a purchase). Unchanged: job sign-off wording ("Sign off job"), release and payout (still always the card), supplier bills, collections, and leave or general requests the organisation has not marked.

- 2026-10-31 — A team invite is only described as sent on WhatsApp when a WhatsApp sender is switched on. Otherwise it goes by text message, and when that cannot be sent either the person inviting gets the one-time link to pass on. Agreeing to WhatsApp no longer queues a message that fails later and throws the link away. The link keeps a path on the wallet address (for example `/app`). Reaches every team invite. Excluded: task, bill, receipt and payment alerts, which still need a sender and are skipped when none is configured.

- 2026-10-31 — Quotes, invoices and receipts use the organisation's brand, on the document and on the signed record. Brand and documents (both apps) now takes a VAT rate and whether prices already include VAT. `documentClaims` (`src/services/documentFacts.ts`) writes the issuer's name, address, contact, registration, tax and VAT numbers and the brand version onto QuoteVC, InvoiceVC, ReceiptVC, PaymentReceiptVC, SchoolFeeReceiptVC and RemittanceAdviceVC, and the VAT inside the amount onto the first four. Every issuer goes through it: the pay link (field-job invoice, extra-work quote, school fee, collection plan), the EcoCash receipt, a receipt sent again, the WhatsApp cart, the workflow record step (`WorkflowVcOfferDispatcher`, so a later workflow that issues one of these types gets the same record), and the older finance invoice and receipt routes. The price step uses that VAT when the request and the template set none; school fees stay exempt (`taxExempt` on `tpl-education-fee`). The amount the payer is asked for does not change unless the organisation chose "Add VAT to prices". The phone and the website pay page, the payer's inbox bill and My Records draw the same document (logo, colour, lines, VAT, terms). A VAT-registered issuer's bill reads "Tax invoice"; anyone else reads "Invoice". Material receipts, payslips and staff cards are not bills and are left out. WhatsApp and email still send the organisation's name and a link; they do not attach the branded PDF.

- 2026-10-31 — Four defects from the SGK walk.
  - Job progress names the person. `GET /workflows/runs` and `GET /workflows/runs/{id}` include `people` (the same names as the member list, from organisation contacts). Both job histories (`peopleOnJob` in both `jobAuditTrail.ts` copies) use that list, so a phone that did not load the member directory still shows "Farai Ncube" rather than "Team member · a4283a". The Assigned step names the field worker who was given the job. Reaches field jobs on both apps. Excluded: requests, school fees, supplier bills and collections keep their own name lookup.
  - Outbox topics that are records, not deliveries, are marked processed: `field.stage.changed`, `field.checkpoint.completed`, `field.checkpoint.held`, `field.checkpoint.hold_resolved`, `field.evidence.captured`, `field.task.assigned`, `wallet.vc.accepted`, `workflow.handoff.started`, `workflow.handoff.finished`. The inbox card is still the one `WorkflowStageInboxService` already sends; these rows are not a second card. Rows that had already failed as "Unknown outbox topic" are put back to pending on the next drain. Reaches every workflow that writes those topics. Excluded: WhatsApp, SMS and email delivery are unchanged.
  - A field job with an open client invoice closes (`JOB_CLOSED`) but does not record "Payment reconciled" until the client pays. The payment is written on the job reference as "Client paid", then settlement. A job with no invoice still settles at close. School fees, counter sales, quotes and purchases are unchanged: they have no field-job parent waiting on an invoice.
  - The website share screen uses the same plain rows the phone already used (`sharedRows` / `withheldRows` / `basisLine`). "Permissions: request.approve" reads "Allowed to: approve requests", and "Organisation access: manage" reads "Access: Runs the organisation". Reaches every staff-card share on the website. The phone share screen was already correct.

- 2026-10-31 — Three cosmetic items left over from the SGK walk.
  - The phone Network screen's "My Organizations" row showed `Issuer: did:key:z6Mk…` for any organisation without a public domain, and counted its member total as "N services". It now shows "You: Owner" (or the member's own role, `roleLabel` from `credo-ui/shared/orgPeople.ts`) and "N members" next to the category badge. The website has no equivalent "my organisations" list (its own org switcher shows name only), so there is no twin to change.
  - "Credential operations" (Advanced settings row, both apps, and the page it opens) is now "Manage records" everywhere: the shared label in `credo-ui/shared/orgSettings.ts`, both settings-list rows, both page titles, and the one cross-reference in the website's `offer` error text. Reaches every organisation's Advanced settings on both apps.
  - The phone's "Who approves and releases money" question showed "Keep what is set now" even for a brand-new organisation with nobody chosen yet, misleadingly implying something was already set. The website only shows that choice once a money step already has a person (`hasMoneySetup`, derived from `GET workflows/actors` the same way the website's onboarding does); the phone now does the same and defaults to "Owner handles money" instead when nothing is set. Reaches every organisation's money-approval setup on both apps.
- 2026-10-31 — Getting started on the phone now includes the two security switches, and sheets stay above the keyboard. "Sign in with this phone" was already a step; "Confirm money with your fingerprint" is added for anyone whose role releases, pays out or records money (`handlesMoney` from the same role list as those steps). A field worker does not see it. Both open Settings, Sign-in and security, with the switch to turn on. The website checklist stays without them and its welcome screen says to turn fingerprint sign-in on in the phone app. Discover on both apps offers "Start an organisation" in the same words. Phone sheets and dialogs lift by the keyboard height (Android reports it; a browser uses the visual viewport) so the organisation name stays visible. Does not change who may approve, release, sign off or pay.

- 2026-11-01 — A booked field job with a client and no price waits for the office instead of closing with no bill. `workflow.start` for `tpl-payment-collection` pauses on `await_job_price` when `needsJobPrice` is true (a client mobile, no amount, not marked no charge, and either booked in the app or `priceLater`). Owners and admins get an inbox card "Set the price". `PUT /workflows/runs/{runId}/billing` (owner or admin, idempotency key) saves the amount, currency and payment plan, or "No charge". A price set before sign-off is billed automatically at sign-off. A job already past the bill step with no bill is billed when the price is saved, and a settled close is put back to awaiting payment until the client pays. "Client billed" is written on the job when the pay link goes out. Both apps show "Price and payment" on the job (`jobPriceState` in `financeStages.ts` and `uxCopy.ts`) with the same plan fields as New job. A job created in the office with its amount and plan is unchanged and never waits. Reaches booked field jobs, and the "Client billed" event on every field-job bill. Excluded: school fees, counter sales, quotes and purchases, which do not use this price step.

- 2026-11-01 — Cross-checked where a bill's details go once a pay link is created, and fixed two WhatsApp defects found in that check. The in-app inbox card already carried amount, reference and the pay link (`billDocumentClaims`), and SMS always carried the composed text with the link, but WhatsApp carried neither reliably: `NotificationService.sendWhatsAppText` queued the event type and an inbox item id only, silently dropping the `body` it was given, and when no inbox item matched (the payer has no Credentis account yet, or a different wallet is signed in on this phone) the send fell back to a bare "There is an update in your inbox. Sign in to view it." with no amount and a dead `/inbox` link — nothing a payer with no account could ever open. And when an item did match, the button was `/inbox?item=...`, which only resolves for the one wallet account the bill matched; opening it on a phone signed into a different account (or none) is the "jumps into any open wallet, then errors" report. Both are now fixed in the one shared place: `queueWhatsApp`/`sendWhatsAppText` keep `body` and `actionUrl` on the queued notification, and `sendWhatsAppIntent` (a) falls back to that real text instead of the empty default when no item is found, and (b) for `payment_link` and `remittance` always points the button at `actionUrl` — the bill's own public `/pay/{code}` page or the remittance acknowledgement link — never at `/inbox?item=...`, matched item or not, since that page needs no particular account open. `task`/`vc_offer`/`proof_request`/`invite` alerts are unchanged (still `/inbox?item=...`; a contact invite's one-time claim token is still never put in a WhatsApp body). Reaches every caller of `dispatchContactNotification`/`dispatchRemittanceNotification` with one shared fix: field job bills, school fee instalments (`ReceivableReminderService`), AR collections and collection plans (`ArActions`), and remittance advice. `docs/WHATSAPP_COMMERCE_SETUP.md` updated to match. Not yet done: Meta has not been asked to approve a branded `payment_link`/`remittance` template whose own button URL is `/pay/`/the ack path (today those branded templates still register `/inbox?item=`, but this fix makes the code skip that branded template for these two events and always use the generic approved one with the real link, so no new Meta approval is required for the fix to take effect).

- 2026-11-04 — A demonstration age-restricted page (`/demo/gate` on the phone) can ask a wallet whether the person is 18 or over, and will admit them only when the share contains that answer and nothing else. The answer comes from the same platform identity card, issued again as a selective-disclosure copy once a date of birth is known. Sign-up still issues the plain identity card. The person can opt in, on sign-up or later under Settings → Date of birth, to ask the Central Registry to confirm that date. The registry is not connected, so the request waits and no date of birth is invented. Entering a date of birth themselves reissues that same card (`identityVerification: self_attested`) and does not create another credential type. Field jobs, purchases, collections and payments do not use this check and are unchanged.
- 2026-11-04 — LuckyPlay (`demo-site/luckyplay`, its own site on port 7000) is a labelled demonstration betting site, not part of the phone app or the portal. It signs a person in with the same platform identity card and learns only "18 or over", plus a member number for that site alone (a hash of the card's holder key and the site; the key is not returned). The same wallet gets the same number on the next visit and a different one on any other site. Its verifier is separate (`site-` id prefix, `client_name` "LuckyPlay") so an organisation's own verifier, used by every workflow step, is never the one it picks. Entering a date of birth no longer withdraws a waiting Central Registry request; the request stays open so a later confirmation can replace the self-entered date. The share screen names the card's other facts in plain words (Checked, Date of birth from, Member since) and says the identity card is from Credentis. Field jobs, purchases, payables, collections and payments do not use this site and are unchanged.

- 2026-11-04 — The platform identity card can carry an optional date of birth and a derived “18 or over” fact, and can be issued as a selective-disclosure copy so a site is shown only that fact. The copy used to sign in stays the whole card. A Central Registry request is recorded only (`registry_identity_requests`); fulfilling it, when that connection exists, reissues the same card. Reaches sign-up on the phone and the website, and Settings → Date of birth on both. Staff cards, job shares, purchases, collections and payments are unchanged.

- 2026-11-04 — Finishing a job no longer fails when the people on it already have an inbox notice with no card link. The "job is complete" notice is not a credential offer, so its link is blank. The unique check on open offers treated that blank as the offer itself, so a second notice for the same person aborted the save. The phone then said the staff card was not shared and the job stayed running, even though the payout, receipt and close had already been written. Open credential links stay unique. Blank notices can repeat. Reaches every workflow that posts a finished or cancelled update: field jobs, purchases, payables and collections. Offers that carry a real link are unchanged.

- 2026-11-04 — A field worker opening one job from the inbox on the phone web app (`/app`) now sees the job. The page decided the task was not this job because it compared the browser path, which includes `/app`, with the task path, which does not. It now strips that prefix first (`appRoute`). The native app has no prefix, so it is unchanged. Reaches field jobs, purchases and other inbox tasks opened on the phone's Money and Operations page. The website does not use this prefix.

- 2026-11-04 — Approvals, reviews and sign-offs by the owner now show the owner's name ("Tatenda Moyo") instead of "Personal wallet". Every "Who:" line on both apps reads the person from the organisation's internal contact (`OrgWorkflowActorService.listOrgMembers`), and the contact list call (`ContactController.ensureOwnerContactForOrg`) used to rename the owner's contact to their wallet's default label each time it ran. It now calls `OrganizationService.syncMemberContact`, which takes the name from the person's own identity card, and `cleanPersonName` treats "Personal wallet" as a placeholder so contacts already renamed are repaired on the next load. Reaches every workflow timeline that names a person: field job progress and history, purchase requests, payables, collections and the phone "My requests" view. Members other than the owner were never renamed and are unchanged.

- 2026-11-10 — Zoho Books and ZIMRA fiscalisation belong to this platform. The wallet post that had been added to the neighbouring fiscalisation app was removed. An owner connects Zoho here (`src/integrations/fiscal/zoho.ts`, `POST /api/organizations/books-fiscal/zoho/start`). A fiscal device on the organisation signs and submits the receipt (`src/integrations/fiscal/fdms`), including a simulator device for a rehearsal. After acceptance, a Customer bill card is offered when the invoice has a phone and that record type exists. The fiscal receipt is not undone if the card cannot be sent. QuickBooks and Sage Pastel are still not connected. Field jobs, purchases, school fees, counter sales, collection plans and payroll are unchanged.
- 2026-11-05 — An outside accounts package can credentialise a document. The file upload and `POST /api/partner/v1/records` remain for packages that are not connected yet. The type must not be named invoice, receipt, payment, tax or fiscal (those words are reserved); "Customer bill" is the working name. QuickBooks Online is not connected yet. Sage Pastel Partner has no public REST API (SDK or CSV only), so its ready path is the file upload. Field jobs, purchases and school fees are unchanged. Detail in `docs/CONNECTED_SYSTEMS.md` ("Accounts packages").

- 2026-11-05 — Kenac's products are the system of work; Credentis stays the proof. KenFlowERP (finance, sales, inventory, procurement, HR, fleet, service desk — Kenac's September 2026 webinar) is the books. Credentis already does the thin edge of that (a purchase, a supplier bill, a client pay link, leave and expense requests) and `MVP_GOALS.md` plus `docs/CONNECTED_SYSTEMS.md` already say it does not replace an ERP, an accounts package, HR or a school system. Inventory, a general ledger, fleet and a service desk stay out. SignFlow (prepare, approve, sign, track, verify a document) overlaps our approval steps and "Check a record", and does not overlap a general document store or signing an arbitrary PDF. AgriPoint (livestock: identity, health, breeding, feeding) is out of scope; a farm could send a certificate through a connected system. No Kenac product page named MineFlow was found; Kenac's mining page is transformation work (IoT, procurement, safety), and mineflow.ai is a different company. A mine's purchase and worker sign-off can use the field job. Mine automation is not a Credentis module. No screen was added.

- 2026-11-05 — A public transaction explorer, in the Bitcoin or Ethereum sense, does not fit. Those explorers list every transfer because the network cannot agree on the next block unless everyone sees every transfer, and even the addresses get grouped back to people. A Credentis fee, wage or job bill is between named people; a public list of organisations, amounts and times would identify them. The page that does fit is the one that already exists: "Check a record", which answers only when the caller already has the reference, and the pay page, which opens only with its own link. An organisation's audit log and the person's own activity stay signed in. A future shared-ledger view may look up one reference and show its type, status, digest and time, and may not list recent records or search by person or organisation. Written up in `docs/SSI_PRODUCTION_PROFILE.md` ("A public transaction explorer does not fit"). No screen was added. Reaches every public check and every pay link. Field jobs, purchases, collections and staff cards are unchanged.

- 2026-11-12 — Matching, the shop and WhatsApp follow-up. A business can switch off "Taking new work" (Where you work on the website, Found in Discover on the phone); while it is off, matching, `/find`, the WhatsApp reply and connected systems leave it out, and its open work carries on. Among businesses that already fit, finished work (paid bills plus fulfilled requests) and ratings move a business up or down; they never let in one that does not fit. "N paid or finished jobs on Credentis" is shown as a reason. Each request sent by "Ask the best three" keeps the reasons it was matched on (`payload.matchReasons`), and the business sees them as "Why you were asked" on the deposit panel in the inbox on both apps. A shop basket holds one business: adding a product from another business, or adding to a basket already at checkout, is refused (`POST /api/wa/cart/{cartId}/items`), and the website shop says so in plain words. The phone shop was already one business per basket. A WhatsApp message of "status" answers with the sender's own latest requests, and `/find` links each business to "Ask for a quote" in the phone app. Under Offers, both apps show how many of the people who asked for offers sent the business a request in the 7 days after the latest offer (`GET /api/organizations/{id}/broadcasts/latest`, counts only). Reaches provider matching, offers, the website shop, the WhatsApp reply and `/find`. Field jobs, purchases, school fees, counter sales, collection plans, payroll, staff cards and alert delivery are unchanged. Not in this step: issuing what a business offers, where it works or its track record as credentials.

- 2026-11-12 — A quote that came from matching a business can take a deposit (`/workflow-requests/{id}/deposit`). The organisation inbox opens that deposit with the quote's own id, and the row uses the quote's title and description when the request has them. The customer pays the business through the same payment link as any other bill. Credentis does not hold the money. While the customer says the work was not done, the business cannot mark the job done. Offers are a separate list from WhatsApp alerts (`marketing_opt_ins`, `POST /api/discovery/organizations/{id}/offers` on Discover and the phone business page). Saving an offer counts who asked and messages nobody; one a day; STOP turns offers off after alert opt-out has succeeded. A connected system with the `discover` operation can search the same match (`POST /api/partner/v1/discovery/search`) and receives no phone, email or tenant id. Sign-in clients are not given that operation. Field jobs, purchases, school fees, counter sales, collection plans, payroll, alert delivery and the worker payout that already waits for sign-off are unchanged.
- 2026-11-13 — Opening stock is stored against a shop location, so a quantity entered with a product is actually tracked. The website can remove a product, the same as the phone. Reaches the shop catalogue. Unchanged: field jobs, purchases, school fees, counter sales, collection plans, payroll, staff cards and WhatsApp delivery.
- 2026-11-13 — A product name is part of matching, so a shop that sells cement is found for "cement" even when its services do not say cement. The website has the same "Found in Discover" switch as the phone. Reaches provider matching and the public profile. Unchanged: field jobs, purchases, school fees, counter sales, collection plans, payroll, staff cards and WhatsApp delivery.
- 2026-11-13 — A business that saves what it offers, how it is paid and how the work is done gets its own record of those facts (`ServiceCapability`, `PaymentCapability`, `DeliveryCapability`). Matching says "Their record covers: …". A registrar's credential still says "Checked: …". A saved offer is shown on Discover, on the phone, on `/find` and in the WhatsApp reply; nobody is messaged. Adding a product can set a starting quantity, and the shop then says how many are left. A paid basket can be marked refunded (`POST /api/wa/cart/{id}/refund`); the business pays the customer back and Credentis does not move the money. Goods can be added on the website (Where you work) and on the phone. Reaches provider matching, the shop and the basket. Unchanged: field jobs, purchases, school fees, counter sales, collection plans, payroll, staff cards and WhatsApp delivery. Not in this step: sending offers on WhatsApp, and reading free text with a model.
- 2026-11-13 — A paid payment that no workflow run owns gets its own reconciliation trail. When the receipt is issued (`EcoCashWebhookController`, simulated or EcoCash), `ReconciliationService.recordPaidCheckout` records payment, receipt and, once the debt is matched (`settlement_allocations`), settlement on the payment reference, once per reference. A Money in request (`metadata.arModule`) has nothing to deliver, so it is Reconciled at that point even for a shop; a WhatsApp cart or other pay link keeps the tenant's delivery rule. Client billing on the website and the phone (shared `clientBillingStages`) adds "Receipt issued" and "Matched to the bill" from `GET /api/payment-links` `reconciliation`. The pay page names the business from the organisation register when a link has no saved name. The website can record a supplier payment from a direct supplier bill's panel ("Record payment", `POST /api/finance/ap/payments`, matched to the bill's debt as on the phone); the phone form uses the same words. Reaches Money in requests and their instalments, WhatsApp carts, public store links and direct supplier bills. Unchanged: field-job bills and any bill a workflow run waits on (on the run's own trail, `ClientPaymentActions`), purchase-request bills (paid by releasing the request), payroll and staff cards.

- 2026-11-14 — Confirming delivery on a paid receipt (`POST /api/receipts/confirm-delivery`) and on the phone delivery scan (`POST /v/{code}/confirm`) both call `ReconciliationService.confirmHandover`. That marks the payment delivered and records delivery on its reconciliation trail, once. A shop sale that was already matched then becomes Reconciled. Money in shows "Handed over" once delivery is on the trail, on the website and the phone. The public pay page on both apps shows the same business, amount, description and billing stages for a paid sale. A payment with nothing to deliver has no handover step. Confirming again does not add a second delivery event. A cart that has not been handed over still waits. Reaches shop receipts and their Money in trail. Unchanged: field-job bills, school fees, purchases, payroll and staff cards.
- 2026-11-14 — A paid shop basket is recorded in Money in. When the simulated or EcoCash payment has no payment link of its own, `PaymentLinkService.recordPaidCart` writes a paid sale for that basket and matches it to the bill. If the payment was already on the reconciliation trail, the settlement is added once. A shop that delivers still waits for delivery before Reconciled; the Money in stage "Matched to the bill" is done once the settlement is recorded. A payment with nothing to deliver is Reconciled at payment and receipt. Reaches shop baskets and their Money in sale. Unchanged: field-job bills, school fees on a workflow, purchases, payroll and staff cards.
- 2026-11-14 — A shop receipt that WhatsApp accepts stores its message id (`notification_deliveries`, status accepted). A later sent, delivered or read callback updates that same row. This does not opt anyone in. A pay link still sends only after the payer turns alerts on. Reaches shop receipts. Unchanged: field jobs, purchases, school fees, payroll and staff cards.
- 2026-11-14 — The six branded WhatsApp templates are registered and approved on the platform account (UTILITY, language en). Sends still fall back to `credentis_inbox_update` when Meta's copy does not match. A shop can import the WhatsApp product catalog into its own catalogue (`PUT /api/organizations/{id}/offerings` with `importWhatsAppCatalog`, or `node scripts/import-whatsapp-catalog.js <orgTenantId>`). A product already in the shop matches on its code, then its name, and is refreshed; a new product is added. The website (Where you work) and the phone (Goods) both say "Import from WhatsApp". The platform WhatsApp account has no product catalog linked, so the import says so and changes nothing. Reaches the shop catalogue only. Unchanged: field jobs, purchases, school fees, counter sales, collection plans, payroll, staff cards and message delivery.
- 2026-11-13 — A standalone pay link (not a field job or school fee) sends its receipt on WhatsApp when the payer has said yes to payment alerts. `EcoCashWebhookController` queues a `payment_link` WhatsApp text (`dedupeKey` `receipt:<txn>`) after the receipt is issued, so it goes through the same consent, test-recipient and approved-template checks as any other alert. A payer who has not opted in is recorded as `skipped` with "No recorded consent or opted out", and the pay page still shows the receipt. Money in requests and public store links are covered; carts keep their existing `send-receipt` call; field-job bills, school fees on a workflow, purchases, payroll and staff cards are unchanged. The direct supplier bill is paid from the portal and the phone. Each supplier payment writes its own trail under the payment id (`APPAY-…`, source `ap_payment`): payment out, "Remittance advice issued" once the `RemittanceAdviceVC` offer is accepted, "Matched to the bill" from the bill's settlement, and "Reconciled automatically". The bill's History (`/api/records/supplier_bill/{id}`, the same on the website and the phone) lists those steps. `RemittanceAdviceVC` is now a registered record model, and the payment registers it on the buyer organisation before the offer, because earlier organisations were refused with a 400 and no advice was issued. A payment whose advice still fails is recorded and shown as Paid, not Reconciled.

- 2026-11-12 — A match now says three different things: what the business itself claims ("They say they do this."), what a credential still in force checks ("Checked: …" or "Not checked with a credential yet."), and that it is taking work now. An expired or revoked registration credential takes the business out of matching the same way a withdrawn badge does; an offer that was never issued does not. Shown on Discover on the website and the phone, on `/find`, in the WhatsApp reply, and on the partner search. Reaches provider matching only. Unchanged: field jobs, purchases, school fees, counter sales, collection plans, payroll and staff cards. Not in this step: new capability credential types, sending broadcasts, refunds, or reading free text with AI.

- 2026-11-12 — Marketplace, next step. A whole request sentence is read for trade, quantity, place, delivery or collection, day and payment method (`providerMatch.readRequest`), on WhatsApp and `/find`, which show "Looking for: …" first. Revoking a credential through the issuer also withdraws the matching trust badge (`OrgOfferingsService.withdrawBadgeForCredential`); a business whose registration badge is withdrawn is no longer matched. Badges that were only offered (never issued) are not affected until they are issued. Stock comes from `inventory_projections`: the shop shows "Sold out" or "N left" on both apps, and the basket and the storefront checkout refuse more than is left; products with no stock record are not limited. A basket moves only along fixed steps (`cartMoveRefused`: open → quote → checkout → paid, or emptied before payment), with a new "Empty basket" on the website shop (`POST /api/wa/cart/{id}/cancel`); a paid basket cannot be emptied or added to. Pay links already list only the business's own payment methods. Reaches: the shop, WhatsApp basket and storefront product checkout, provider matching. Unchanged: field jobs, purchases, school fees, counter sales, collection plans, payroll, staff cards and the payment link itself. Not in this step: richer capability credentials, reading free text with AI, and "Empty basket" on the phone shop (it has Buy now only, no basket).

- 2026-11-12 — A WhatsApp message to the business number is answered in that chat with businesses that fit (`/find`), once per message, and only when delivery is turned on. It does not opt the person into alerts. A sentence such as "construction in Harare" is read as the trade plus the place, and words such as "in" are not treated as the service. A rating can be left by someone who has a paid bill with that business or whose request it accepted, one rating each, on Discover on the website and the business page on the phone. Staff cannot rate their own business. The rating is a number and a comment, not a credential. Field jobs, purchases, school fees, collections, payroll and alert delivery are unchanged. Not in this step: broadcasts, holding a deposit until sign-off, or an open network other apps can search.

- 2026-11-12 — A customer can describe what they need and see which listed businesses fit, with the reason (`POST /api/discovery/match`). Asking sends the best three the same quote request Discover already uses (`POST /workflow-requests/ask`), so it lands in each organisation's inbox. A business says where it works, its hours, whether it comes to you, delivers or you collect, and how it gets paid, on the phone (Found in Discover) and on the website (Brand and documents). A suspended business is never offered. One that has stated an area, a payment method or a way of doing the work is left out when that does not fit; one that has not stated it is still offered, and the gap is named. Reaches quote requests created from Discover on the website and the phone. Field jobs, purchases, school fees, counter sales, collection plans, payroll and the existing one-business request are unchanged. Not in this step: a WhatsApp conversation, broadcasts, reviews tied to a receipt, or holding a deposit until sign-off.

- 2026-11-20 — Branch `sgk-jobs` is the SGK pilot only. The app name is SGK. Setup and the menus offer field jobs, the team (staff cards, and People and payroll when it is switched on), and the modules a job uses: purchase requests for materials, supplier bills, and the client's payment. School fees, the shop, and Discover are not offered. The code for those flows is still in the tree; a saved school or shop answer is ignored when the organisation profile is read or saved. The phone Network tab opens Contacts. Reaches this branch only. The `sgk` branch is unchanged.

- 2026-11-04 — Personal data in the register and the account record. The issued-card register no longer keeps the person's own claims (name, phone, date of birth, photos, notes); it keeps the card's type, dates and standing, and a digest of the document as issued (migration 145, `redactForRegister`). The public check (`GET /api/verify/{id}`, no sign-in) repeats only an allow-list of claims about the work, the money or the organisation (`publicRecordClaims`), and its log no longer stores the caller's address (migration 146). Phone numbers and email addresses used to find an account are now a keyed hash (`CONTACT_HASH_PEPPER`); a PIN is a slow per-account hash, and five wrong attempts lock that account for 15 minutes (migration 147). An older open digest or shared-salt PIN still signs in, and is rewritten on that sign-in. Reaches every issued card and every sign-in: field jobs, purchases, payables, collections, school fees, staff cards and the identity card. What did not change: an organisation's saved contacts, the phone number on a bill, and the number a person asked to be reached on stay in the clear, because a message cannot be sent without them. The wallet itself stays on the server; a lost phone is recovered with the same number and PIN. The full account is in `docs/SSI_PRODUCTION_PROFILE.md` ("Personal data, custody and recovery").

- 2026-11-21 — The attendant file is not a new staff list. Staff number, skills and the work file (jobs, failed, completed, holidays, off sick, van, accidents) sit on the payroll employee (`employees.staff_number`, `skills_json`, `user_id`, migration 153), opened from Payroll → Employees. Stores & vans keeps stores and vans only. Members and organisation setup are unchanged. Reaches field jobs and payroll employees. Phone has no payroll admin screen, so the file is on the website.

- 2026-11-21 — SGK branch (`sgk-jobs`): store numbers, a van register and the jobs mailbox. Store numbers sit on the client contact and every job, quote, invoice, call-out and cancelled job for that store is listed in its file (`OperationsRegisterService.storeFile`). Each attendant is a payroll employee with a staff number and skills, and a file of job cards, failed and completed jobs, holidays, off sick, van and accidents (see the line above). Vans have a register and a file (service day, MOT, drivers, accidents). Booking a job (new job form and Waiting to be booked, both apps, shared `JobScheduleFields` / `IncomingJobs` in `credo-ui/shared/operations`) picks a van and warns about other open jobs for the store, a worker or van already booked that day, an expired MOT and the service day; a repeat of a booked store and PO needs confirming (409 otherwise). The Microsoft 365 jobs mailbox (`MicrosoftGraphMailIntakeService`) feeds the same intake queue. People and payroll is always on in this edition and suggested for field organisations. Reaches: field jobs and job intake only. Excluded: purchase requests, payables, collections, school fees, sales and payroll runs are unchanged (no shared code path was altered for them). The onboarding guide on both apps now shows a staff card and a first job card.

- 2026-11-21 — SGK branch: People & payroll is set up like the jobs. It is always on for every organisation that has answered setup, on the server (`withEditionModules`), in the menu on both apps (`getWorkflowCapabilityFlags` now reads `editionAlwaysOn`, so Jobs and the People group no longer depend on the saved answers or the loaded templates), in the setup question (shown ticked and locked, "Always on in SGK", shared `isLockedModule` / `withLockedModules`), in the saved profile read back on the device (`readOrgProfile`), and in the setup preview, which now plans the HR main person and the operations main person even when the form left them out (`buildOrgSetupPlan`). The portal menu's People group is People & HR (`/hr`), Staff requests and Payroll & employees. `/hr` was already built but nothing linked to it; it is now a summary (employees, time off waiting, expenses waiting, recent requests) and no longer carries its own Add employee form or employee table, which duplicated Payroll → Employees. Its dead "Employee onboarding" link (no such page) is gone. Only the plan can still switch People & payroll off (`org_plans`). Connect-only organisations still get no forced areas. Reaches field jobs, payroll, leave and expense requests, organisation setup and the menu on both apps. The phone has no payroll admin screen by design; leave and expense claims are raised from the phone's request sheet and decided in the inbox. Tests that assumed the platform's opt-in model (`org_configuration`, `org_structure_bootstrap`, `payroll_access`, `org_public_offerings`, `org_setup_journey`) were rewritten for this edition; three shop-goods tests in `org_public_offerings` are skipped here because the shop is not offered on this branch.
- 2026-11-21 — SGK branch: one list of people, the payroll employee. Invite, role, app access, staff number, skills, van and work hang off that record (`PayrollService.syncTeam` adds an `employees` row for every active team member, linking an existing unlinked row by phone, with salary 0 so a payroll run skips them until a salary is set). Organisation setup no longer has its own team or user-management section. The website Members address (`/organization/people`) opens People & payroll, the Members menu item is gone, and the phone settings team block is the People page (`/people`). Pay is set on the website. Staff number and skills for someone with no app account are edited on the website. Saving pay sends only the fields the payroll API accepts. Reaches payroll employees, field-job attendants and organisation setup on both apps. Excluded: purchase requests, payables, collections, school fees and counter sales.

- 2026-11-21 — SGK branch: a stuck job is announced, then reminded. A field job that has stopped, is late, has nobody on it, or has not moved, and a mail or hand-written job nobody has booked, is listed under Needs attention on both apps (`GET /api/platform/operations/attention`, `JobAttentionService`). Owners and admins get one inbox card when it is first seen (the worker too, when the job is theirs and is not moving). An hourly check sends one daily summary from 06:00 UTC of everything still stuck a day or more, and on Monday one weekly list instead. Thresholds live in code: nobody assigned or waiting to be booked after 24 hours, no progress after 48 hours, a running step after 1 hour. Problems older than 14 days are listed but not announced one by one. The cards are the same inbox kind as a finished job, so WhatsApp follows the same consent rule as every other card. A job that is no longer stuck drops off the list and its card is closed. `job_attention_log` (migration 154) only remembers what was already said. Reaches field jobs and job intake only. Excluded: purchase requests, payables, collections, school fees and counter sales.

- 2026-11-21 — SGK branch: a visit that could not be finished is a failed visit, then a re-booking. The worker (or whoever books jobs, for them) records why, from the job on either app (`FailedVisitPanel`, `POST /workflows/runs/{id}/failed-visit`). Reasons are one list (`failedVisit.ts`): no access, store closed, nobody on site, parts needed, more work than booked, wrong details, weather, other. The job stays on the step it reached and shows as Needs attention until someone who books jobs gives it a new date, and optionally another worker or van (`POST .../failed-visits/{id}/rebook`). The office gets one inbox card; the same worker is told the new date, and a moved job uses the existing reassignment so the job card goes with it. The failed visit stays on the attendant file of the person who had it. Work cannot continue until it is re-booked. Reaches field jobs only. Excluded: purchase requests, payables, collections, school fees and counter sales.

- 2026-11-21 — SGK branch: the jobs mailbox now follows the LDK website's Microsoft Graph set-up. Same app-only sign-in (`Mail.Read` application permission) and the same setting names (`MICROSOFT_GRAPH_TENANT_ID`, `_CLIENT_ID`, `_CLIENT_SECRET`, `_PRIMARY_MAILBOX`, plus `_ORG_TENANT_ID`; the old `MS_GRAPH_*` names still work and example values such as `your-…` / `REPLACE_…` count as unset). Added from LDK: only links on `graph.microsoft.com/v1.0` are followed (the token is never sent elsewhere), ids that stay the same when mail is moved (`IdType="ImmutableId"`), drafts and no-reply / postmaster / bounce mail are skipped, and the mailbox status and the API start-up log name the settings still missing (names only). Kept different: a timed delta read instead of webhooks (no public address needed, and the read position only moves when a page was saved). Reaches: the field-jobs intake (`job_intakes`, Waiting to be booked, both apps' `IncomingJobs` status) only. Excluded: purchase requests, payables, collections, school fees, sales and payroll are untouched. Tested against a mocked Graph only, not a live mailbox.

- 2026-11-22 — SGK branch: no onboarding questions. The organisation's setup is preset in `src/config/productEdition.ts` (`editionPresetSetup()`: sends people out to do jobs; jobs, people and payroll, purchases, supplier bills and client payments). `OrgSetupProfileService` saves it when an organisation is created (`initializeNew`) and on first read of an unanswered one. It keeps the preset kinds and work areas on every read and save, so the gate for every request type (`assertModule`) sees the same five areas. `OrganizationService` fills the starter roles and main people at creation, which the questions used to do. The website `/organization/onboarding` opens Organisation setup. The shared checklist (`setupChecklist`) drops the two question steps, and its money and payment steps open Who does what and Payments on both apps (`PRESET_STEP_SETTING`). The "finish your setup" prompt (`GettingStartedService.setupToFinish`) and the "stop halfway" help topic are off. The multi-organisation platform keeps the questions: with the preset off (`setEditionPresetSetup(null)`, used by the platform's setup tests) every path behaves as before. Reaches organisation setup for field jobs, purchase requests, supplier bills, client payments and people and payroll on both apps. Excluded: school fees and counter sales, which this edition does not offer. Legacy organisations keep their legacy setup.

- 2026-11-23 — SGK branch: long lists are ready for imports and the jobs mailbox. No data-table library: `mantine-datatable` 8.3 needs React 19 (both apps are on Next 14 / React 18), `mantine-react-table` stops at Mantine 7, and a headless table would only hold state the API must own anyway. Instead there is one list component for both apps, `credo-ui/shared/DataTable.tsx`. On a wide screen it is a table with sortable headers, a sticky first column and its own sideways scroll; on a phone it shows cards. Both have a "1–50 of 1,234" count, page buttons and 25/50/100 per page. Paging and sorting rules live once in `src/config/listPage.ts` (`sortRows`, `pageRows`, `pageLimit`; empty values sort last; pages hold at most 500 rows), and the API and both apps use them. `GET /api/platform/operations/jobs` takes `sort` (received, date, reference, store, client, status, amount), `dir`, `limit` and `offset`, and returns `{ items, total, offset, limit }`. The Jobs board (`JobBoard`) fetches one page at a time: a table on the website and cards on the phone, with the same "Sort by" choices. The calendar fetches only the days on screen. Removed silent caps that hid data: 2,000 job runs, 500 jobs waiting to be booked, 2,000 imported finished jobs, and 2,000 payment links when finding a job's bill. Past those numbers, jobs disappeared from the list, reports and store counts, and an older job showed no bill. The finance lists (`FinanceListRows`, `FinanceListCard` and `FinanceViewToggle`, which were mirrored per app) are now one file, `credo-ui/shared/FinanceList.tsx`, paged 25 at a time with sortable columns. Unchanged: small settings tables (roles, departments, authorities and similar), which stay plain Mantine tables. Finance lists are still loaded whole and paged on the device.

- 2026-11-25 — SGK edition, stage 1 (accounts core and HR basics). The lines above that say "not a general ledger", "no timesheets" and "HR stays in the organisation's own system" (2026-10-12 AP/AR, 2026-11-05 Kenac) still hold for the multi-organisation platform. On the `sgk-jobs` branch they are lifted: a GBP ledger fed from `BusinessTransactionService`, bank statement matching, reports from the ledger, and HR basics (profile, leave balances, absence, documents, clock-in, timesheets). Payroll and VAT go out as CSV; HMRC filing stays outside. Safety fixes in the same change: onboarding routes now need a signed-in owner, admin, HR or finance manager of the organisation (the tenant comes from the session, never the body; the candidate opens their own case with the invitation token), and the contract record no longer says "Software Engineer at Credo Demo Corp"; a payroll run with a failed payment is no longer marked paid and can be paid again; `finance.ap.payment.recorded` and `finance.ap.invoice.state.changed` are recorded outbox topics instead of failing as unknown; an organisation picks the currency for its books on the brand screen (both apps), and new bills, pay links and supplier bills default to it (GBP for this edition) instead of USD. Existing rows keep their currency.

- 2026-11-25 — SGK edition, stage 1 built (`sgk-jobs`). What it reaches, and what it leaves alone:
  - **Books.** Every money event already written by `BusinessTransactionService` (job bills, pay links, school-fee and collection instalments, supplier bills, worker payouts, expense claims, salary advances, payroll runs) queues one `ledger.post` outbox message; `LedgerPostingService` turns it into one balanced journal on the UK chart (`LedgerService`, migration 166), with VAT split from the bill's own facts. Old history is posted once at start-up. The flows themselves are unchanged: no bill, pay link, fee or payout screen reads the ledger, and a failed post never blocks a payment. A locked month refuses new journals; earlier months stay locked when a later one is unlocked.
  - **Bank.** Statement files go in per bank account (migration 167, `BankReconciliationService`, the same CSV reading as the job import). A line is matched to a journal, or booked as a new one; nothing changes the payment it matches.
  - **Reports.** Profit and loss, balance sheet, trial balance, VAT summary and the journal now come from ledger lines (`ReportingService`), on the website's Reports page and the phone's Books page (`BooksWorkspace`, one shared component). CSV for the accountant; HMRC filing is not done here.
  - **HR basics, People page on both apps.** Profile and role history (migration 168); holiday allowance, bank holidays and booked days (169): approving `hr.leave` books the working days, and both Request sheets count them the same way (`LeaveDaysSummary`); absence records and staff documents (170): a document that must be signed lands in the person's inbox as a `staff_document` card ("Read and sign", My documents on both apps) and the card goes when they sign; the signature box is the one job sheets use (`SignaturePad`, `checkedSignature`); clock-in and timesheets (171): Work time card on both home screens, a job arrival starts the day if the worker had not clocked in (`FieldExecutionActions` → `AttendanceService.startDayFromArrival`, never blocks the arrival), the week goes for approval as `hr.timesheet` through the normal request inbox (finished when approved, not in the Make a request menu), and approved hours, leave, sickness and expenses still owed go out as the payroll inputs CSV (website People page only: pay is not shown on the phone).
  - **Excluded.** Field job steps, purchase requests, school fees, counter sales, collection plans and payouts behave as before; only their money events are copied to the ledger. Sick days recorded by the office show on the worker's file but do not raise a request. The multi-organisation platform still does not offer the ledger or timesheets outside this edition.

- 2026-11-25 — SGK edition: Xero and SenseHR imports connect before they replace. Each job (customer invoices, supplier bills, bank matching, statements and VAT; staff records, holiday and absence, hours worked, payroll) has one holder, "Kept here", Xero, SenseHR or Zoho Books (`connectedCapabilities.ts`, `ConnectedCapabilityService`, migration 172). Every imported row is linked from its outside id to the record here, with `linked` / `failed` and the last error, and each import writes one sync run. The importers read adapters (`src/integrations/connected/xeroFile`, `senseHrFile`), so a live link later goes through the same rules. Unpaid Xero invoices become customer obligations through `BusinessTransactionService` (under their job when the reference names one) without posting opening debtors twice; paid ones only link to the job history; Xero bills become supplier bills through the AP path; `LedgerPostingService` posts what is new. SenseHR staff update the payroll employee (pay is kept), absences book leave or record sickness. Endpoints: `GET/PUT /api/finance/ledger/connected[/{capability}]`, `GET/PUT /api/hr/connected[/{capability}]`, owner or admin to change. Reaches customer obligations and their pay links (`PaymentLinkService.create` is not called by the import; pay links are made from Money in as before), supplier bills, the ledger, payroll employees and leave. Excluded: field job steps, purchase requests, school fees, counter sales, collection plans and payouts are untouched; the multi-organisation platform keeps the Zoho Books connection unchanged. HMRC filing is not built. Live links are the next dated line.

- 2026-11-25 — Live Xero and SenseHR links use the same importers as the files. Xero OAuth (`XERO_CLIENT_ID`, `XERO_CLIENT_SECRET`, `XERO_REDIRECT_URI`) stores the token on `org_external_connections` (migration 173), separate from Zoho Books. SenseHR takes the API key and the two Automate endpoint addresses the organisation was given; any other address is refused. `POST /api/connections/xero/import` and `POST /api/connections/sensehr/import` turn the live records into an `AccountsAdapter` or `PeopleAdapter` (`how: 'api'`) and call `AccountsImportService.commit` / `HrImportService.commit`, so obligations, supplier bills, the ledger, staff and leave follow the file rules. Working SenseHR events are left out and sickness reasons are not stored. Connect and disconnect are owner or admin; the status calls never return a token or key. Reaches the same money and people records as the file import. Excluded: field job steps, purchase requests, school fees, counter sales, collection plans, payouts and the Zoho Books connection are unchanged. Until the Xero app credentials are on the server, Connect Xero reports that and the CSV import still works.

- 2026-11-25 — An approved leave request shows the days the server booked. `LeaveService.bookApprovedRequest` counts working days (weekends and bank holidays out) and writes that number back onto the request when the form had saved a different one. My requests on the phone and the website then reads the leave type and those days as the title, and the dates as the line; a timesheet reads the hours and the week; a purchase reads what was bought, the amount and where it went, not the job reference. Reaches leave approval and the My requests lists. Excluded: the other request types keep their saved titles; field jobs, purchases' approval steps, school fees, counter sales, collection plans and payouts are unchanged.

- 2026-11-25 — Invited members and the identity card. SGK edition (`editionStaffCardSignsIn()`): an invited member is not sent the identity card; their organisation's staff card signs them in. Wallet sign-in (`WalletLoginService.start`) asks for the identity card or an active staff card, either one; a staff card is checked by the same rules as opening an organisation (`verifyPresentedStaffCard`, shared with `OrganizationEntryProofService`: holder-bound, signed by the organisation's current issuer, issued and not withdrawn, live role matches), then the account's enrolled phone must approve, as before (`SSIAuthService.loginWithVerifiedStaffCard`). The team list no longer shows an identity card step, the getting-started checklist skips it when none was sent, and "Send again" says no identity card is needed. Owners who signed up keep their identity card and sign in with either. Multi-organisation edition: sign-in still asks for the identity card only, and accepting an invite now sends the identity card when none was sent or the last one expired, not only when the name changed (`OrgMemberOnboardingService.identityCardState`). Reaches phone and website wallet sign-in, PIN second factor, invite acceptance, team status and the getting-started checklist on both apps. Excluded: step proofs (sign-off, payout, purchase approve, release and acknowledge, payable transition, collection consent) already use the staff card and are unchanged; partner sign-in ("Sign in with Credentis") still needs the identity card.

- 2026-11-25 — Xero connect asks for granular scopes, because Xero apps created from 2 March 2026 refuse `accounting.transactions`. From 2026-11-26 those scopes are `accounting.invoices`, `accounting.payments` and `accounting.contacts`, so the same connection can send. `docs/CONNECTED_SYSTEMS.md` now states the model: one platform app per system, one connection per organisation; SenseHR is the exception (the organisation supplies its own key). Reaches the Xero connect and import only. Excluded: Zoho Books, SenseHR, and every other workflow are unchanged.

- 2026-11-25 — Books → Accounts and People → Bring in from SenseHR show Who keeps what and a live connect, on the website and the phone. Owners and admins change the holder and connect or disconnect; the Xero token and the SenseHR key are never shown. Bringing records in calls the same import as a file. Xero sends the browser back to Books (`/finance/reports?section=accounts`). Reaches customer invoices, supplier bills, staff records and holiday brought in from a live link. Excluded: field job steps, purchase requests, school fees, counter sales, collection plans, payouts and the Zoho Books connection are unchanged. Until the Xero app credentials are on the server, Connect Xero says so and the file import still works.

- 2026-11-26 — Connect, operate, take over. When an owner turns sending on, a money event is also queued as `connected.push` beside `ledger.post` (`BusinessTransactionService.queueLedger`, `ConnectedSendingRules`). It sends only when Xero holds that job and the record is on or after the start date: a field job, counter sale, school fee or collection-plan receivable becomes a Xero invoice; a supplier bill (`ap_invoice`) becomes a Xero bill; a payment taken here becomes a Xero payment when a bank account code is set; a cancel becomes a void. The outbox dedupe key is the Xero `Idempotency-Key`. `connected.pull` reads payments and voids back through `allocateSettlement` (settlement type `xero_payment`, so they are not sent again) and `setObligationStatus('cancelled')`, from the signed webhook (`XERO_WEBHOOK_KEY`), a 15-minute changes-since read and a nightly reconcile that only logs differences. Migration 174. Reaches field-job bills, counter sales, school fees, collection plans and purchase payables, and only for an organisation that connected Xero, turned sending on and set Xero as the holder. Excluded: payroll, payouts, expense claims, advances and bank matching stay where they are; an organisation on "Kept here" or a file import takes today's branch unchanged; Zoho Books and QuickBooks are not writers yet. Both apps show sent, waiting and not sent, Try again, and "In Xero as … · Paid" on Money in, Money out and a job's related work.
- 2026-11-26 — One event record, work counts and a plain process report. `work_events` (migration 175, `WorkEventService.record`) is written when a card is routed (`routeWorkflowStageInbox`, `step.waiting`), when a staff card finishes a step (`StageProofService.verifyStageProof`, `step.finished`), and when money is posted (`BusinessTransactionService.queueLedger`, `money.posted`). Those three happen with no Xero or SenseHR connection. A file brought in (`ConnectedCapabilityService.recordRun`, `books.brought_in`), a successful send (`ConnectedPushService`, `books.sent`) and a payment or void read back (`ConnectedPullService.apply`, `books.read_back`) add a row only when that work runs. A replay of the same step keeps the first row, and a failure to write never blocks the step. Who keeps what, on both apps, adds "N started here" for customer invoices, supplier bills and pay runs made here, and "N brought in" when a file said how many records came in. The jobs report on both apps adds how long a step typically waits (median, from handed out to a later finish on the same case), how many cases have a step older than the 48-hour stuck threshold with no finish, and how many posted amounts are not on a field job. Reaches every flow that posts money or routes a card: field jobs, purchases, school fees, counter sales, collection plans, payroll, and staff-card checks on those steps. An organisation that never connects is included, not excluded. No AI.

- 2026-11-27 — Integrations is its own page on both apps (`/integrations`): a health count, then one card per system (Xero, SenseHR, the Microsoft 365 mailbox). Each card has one status word, one line and its own actions, and does not open another section. One Who keeps what list sits under the cards. Books keeps Reports, Bank and Accounts only. People keeps the SenseHR file import and points at Integrations for the live link. Xero's browser return is `/integrations`. An old return to Books (`section=connections`, or `xero` on the reports page) is sent on to Integrations. Reaches the Xero connection, Xero sending, the SenseHR connection, the mailbox status and who-keeps-what. Excluded: field job steps, purchase approval, school fees, counter sales, collection plans and payroll are unchanged. Organisation setup → Connect payment stays the customer payment screen.

- 2026-11-27 — The office can add a photo, a purchase order or a receipt to one step of a field job when the person on that step could not. `POST /workflows/runs/{runId}/attachments` (`FieldJobSheetService.addStageAttachments`) is for an owner, an admin, a supervisor or whoever books jobs (since 2026-12-04 also the worker on the job, for their own photo and receipt steps, until sign-off). The files are kept on the run (`stageAttachments`) and show on that step of the timeline, and under Photos or Receipts, with who added them. When the job is waiting at the before-photo, receipt or after-photo step, the same upload can finish that step through `resumeWorkflow`, and the photos become that step's own evidence. Reaches field jobs on the website job card and the phone job sheet. Excluded: purchase requests, payables, collections, school fees, counter sales and payroll keep their own receipt steps.

- 2026-11-29 — Jobs mailbox sign-in. The five application permissions cannot be consented: no person in the SGK directory holds Global Administrator. `sgkemailsyncapp` now requests delegated `User.Read`, `Mail.Read`, `Mail.Send`, `Calendars.ReadWrite`, `BookingsAppointment.ReadWrite.All`, `Bookings.ReadWrite.All`, plus `offline_access`, and that consent is granted for the organisation. The jobs mailbox signs in once (`GET /api/platform/job-intake/mail/microsoft/start`, callback `/mail/microsoft/callback`). On 2026-11-29 `info@sgkconstruction.co.uk` signed in. The refresh token stays in `mail_intake_state` (migration 176) and the reader then calls Graph as that mailbox (`/me`). The first full read brought in 47 emails, kept 33 replies on the job they belong to, skipped 427 drafts and automated messages, and saved its place. A large attachment used to overflow the stack inside `JobIntakeRepository.decodeAttachment` and stop the read; the file is now checked in a loop, so one attachment cannot block the mailbox. That check is the same one every job-intake attachment uses (email and a job typed in by hand). App-only sign-in remains when no mailbox has signed in, so an organisation that already has application `Mail.Read` is unchanged. Reaches the jobs mailbox only. Excluded: purchase requests, payables, collections, school fees, counter sales, payroll, and every other Microsoft tenant.

- 2026-11-27 — Jobs mailbox for SGK. The Microsoft app registration, the receiving organisation and `info@sgkconstruction.co.uk` are set on the server. The first read was refused by Graph (403): the token has no application permissions, so `Mail.Read` admin consent is still to come (`docs/SGK_FEPT_GAP_MAP.md`). An emailed job (`MicrosoftGraphMailIntakeService`) now takes the PO or work order number from the email as its reference, like the job number of an MMW upload, and `jobEmailParser` only reads a number that contains a digit. Reaches field-job intake from the mailbox only. Excluded: MMW and file imports, purchase requests, payables, collections, school fees, counter sales and payroll are unchanged.

- 2026-11-27 — Request materials is on the Receipts step of the job Progress list, on the website and the phone. It starts the same Buy materials purchase as before. Quote for extra work stays under More for this job. Client billing and the price stay on their own cards. Reaches field jobs only. Excluded: purchase approval, payables, school fees, counter sales, collection plans and payroll are unchanged.

- 2026-11-26 — Scope update and direction. The 2026-10-12 design rule listed timesheets, pay runs, a general ledger and tax as out of scope. The 2026-11-25 stage-1 work overtook that on the SGK edition: a ledger with month locks, bank matching, statements and a VAT summary, timesheets, and pay runs on the website (filing with HMRC stays outside). The rest of that rule still holds: work, money owed and proof stay three records, and no credential is issued per internal hand-off. The direction for understanding, configuring and improving an organisation (one event record, a process report, a versioned workflow builder, permission per AI use, then an owner-only setup assistant) is in `docs/CREDO_FLYWHEEL.md`. No workflow changed in this entry.

- 2026-11-29 — No default field worker. Who goes out, the site check, the safety check, arrival, starting the job and the photos are chosen on the job (`per_job` in `resolveActor`). The first person with the field worker role is no longer filled in, and the owner is not filled in either. A person saved for that step, or named on the job, is still used. A job with nobody named waits on the Jobs list as unassigned (`await_assignment`, as for a booked job) instead of failing. Settings → Organisation → Who does what → Jobs lists those steps as "Chosen on each job". The same words are on the phone settings. Work review and the other steps keep their role order. Reaches field jobs on both apps. Excluded: purchase approval, payables, school fees, counter sales, collection plans and payroll keep their own people.

- 2026-11-29 — Jobs list Received and Source, both views, both apps. The website table has Received (date and time) and Source columns, and each card says "Received: …" with the source badge. On the phone the one row feeds Cards and Table: the date reads "Received …" and the note starts with the source. An emailed job is dated when its first email arrived (`JobIntakeOpeningService.keepOriginalDate`), not when the mailbox was read. Jobs already brought in are corrected on every mailbox read (`keepEmailDates`). The Jobs mailbox block and the Integrations mailbox card show "Last sync" with the time. Reaches field jobs from email only for the date. Excluded: typed-in, booked and imported jobs keep their own dates. Purchase requests, payables, school fees, counter sales, collection plans and payroll are unchanged.

- 2026-11-29 — Job source, email files and a purchase order from the office. A field job now says where it came from (From email with sender and subject, Added by the office, Booking, or Imported) on the first step of Progress and in the job heading, using the same words as the Jobs list (`jobSourceWords`, both `jobAuditTrail.ts` copies). Files that came with an email show on the Job created step; each opens through `GET` of the stored intake file on tap, and the job's run carries only a reference (`sourceAttachments`, plus `sourceAttachmentsSkipped` for files that could not be kept). When an email brought no purchase order, the step says so and the job has Add PO or work order (`StageAttachSheet` with `purpose: 'po'`, the existing `POST /workflows/runs/{runId}/attachments`, shown on the Job created step). Only pdf, jpeg, png and webp (plus text for email, heic for upload) are kept, so a Word or Excel PO is counted as not kept and the office adds it by hand. Section guides: a first-visit tip for Home, People, Books, Integrations, My requests and My documents, and a Where to find things list on Help (`credo-ui/shared/whereToFind.ts`), same on both apps. The Integrations mailbox card has Sign in for an owner, admin, dispatcher or manager (`mailSignIn`), with the return note. Reaches field jobs (email, office, booking, import), every section's first-visit tip and the jobs mailbox card. Excluded: purchase requests, payables, collections, school fees, counter sales and payroll show no source line and no PO button.

- 2026-11-29 — Job emails and the bookings calendar, both apps. An emailed job is titled by its email subject without RE:/FW: (`jobHeading` in both `jobAuditTrail.ts` copies, `emailSubjectLine` in `src/config/fieldJobSource.ts`; the register rows carry `emailSubject`). The job's Details tab shows the original email in full, and History shows every email in the conversation above the timeline (`credo-ui/shared/operations/JobEmails.tsx`, replacing the folded list in the On-site sheet). Owners, admins, dispatchers and managers reply from the jobs mailbox in the same Outlook conversation: `POST /api/platform/job-intake/{intakeId}/thread/reply` body `{ text, replyAll? }` uses Graph `createReply`/`createReplyAll` then `send`, and keeps the answer on the thread under the draft's message id, so the Sent Items read does not add it twice. The calendar opens on today, has Today, lists the day's jobs by start time, and a sheet books, moves or takes a job off the calendar; open jobs with no day are listed under it. A job's day and start time are saved through the existing `PUT /api/platform/operations/jobs/{jobId}/links` (new `scheduledDate`, `scheduledTime`), which also edits them on the job page (`JobLinksEditor`, both apps); the worker on a booked job gets an inbox card when the day changes. Reaches field jobs and jobs waiting in intake only. Excluded: purchases, payables, school fees, counter sales, collection plans, payroll and staff cards are unchanged; failed-visit re-booking keeps its own path.
- 2026-11-29 — Guided tours on both apps. Five short tours point at the real controls (`data-tour` in `credo-ui/shared/tours.ts`, run by Mantine Tour in `credo-ui/shared/GuidedTour.tsx`): around the app, Jobs, Money, a field worker's jobs, and personal requests. Each follows the person's role. A tour is offered once after the welcome screen, from a section tip's Show me, and from Help (Show me around, Tour this page). Skip or Escape saves it as dismissed and Done saves it as finished, on the same guide progress as the tips (`tour_orientation`, `tour_jobs`, `tour_money`, `tour_field`, `tour_requests`). Show tips and the tour again brings them back. A step whose control is not on screen is left out. On the phone the words sit above the bottom bar, Back closes the tour first, and the buttons are 48dp. No workflow changes.
- 2026-12-01 — A picture that came with a job email shows on the Job created step of the progress timeline, on the website and the phone, and on the Photos tab. A purchase order on that step stays a file. The picture is loaded when the job is opened (`IntakePhoto`, `intakeFilePreview`). Reaches field jobs opened from email. Other workflows have no emailed photos.
- 2026-12-01 — A Lidl purchase order's description stops at the fault. The standard terms that begin "Lidl hereby order your services" are not copied onto the job. The line before that, such as "Criminal Damage & Vandalism", stays. A job that already picked up those terms is read again on the next mailbox pass. Reaches jobs mailbox intake only.
- 2026-12-01 — An ETA line is not the job's description. "Description: fix the lobby door" is kept, and a line that only says when someone will arrive ("ETA 1: tomorrow 09:00") is left out (`emailWorkDescription`). A purchase order that can be read still supplies the description. Reaches jobs mailbox intake only.
- 2026-12-01 — A supplier statement and an overages notice are not jobs. A subject that starts with "Statement", mail from an accounts address, and a subject about overages are left out, the same way a remittance and HSS hire notice already were (`isAutomatedMessage`). One already opened that nobody has been given is closed on the next mailbox read. A subject that starts with the store, such as "1456 - additional PPM visit", still gives store 1456. Reaches jobs mailbox intake only.
- 2026-12-01 — The Jobs list keeps the job number, the store and the special instructions as separate fields, on the table and the cards, on both apps. The job number is the order number (or the job's own reference when there is no order), never the email subject. Special instructions is the next column. Store is its own column. The same split is on the phone jobs list and on Calendar & report. Reaches the Jobs list only.
- 2026-12-01 — A purchase order or an HSS invoice attached to a job email is read, and what it says fills the job. A Lidl PO gives the description as Type, Model, Problem Type and the order number, then the PO's own words about the fault, plus the store (from Warehouse No, so GB2007 is store 2007), the delivery address and the site contact. An HSS invoice is not copied onto the job: from 2026-12-02 it is a materials purchase for the job at that store (see the 2026-12-02 HSS section). `poDocumentReader` still reads the customer order, the customer, the account, the site and the goods. A scan, a quote or any other layout is kept as a file and is not guessed. The job sheet on both apps says which file the details were read from. A job already saved is filled from the PDF it already holds, a few per mailbox read, and a purchase order the office adds by hand is read the same way (`fillFromStoredDocuments`, `FieldJobSheetService.addStageAttachments`). A job the office has corrected by hand is left as they corrected it. PDFs and pictures open in a new browser tab (`openBase64File`); other file types are still saved. Reaches jobs mailbox intake, the job sheet and the Jobs list only. Excluded: purchases, payables, school fees, counter sales, collection plans, payroll and staff cards.
- 2026-12-01 — Jobs from before 1 December 2026 can be removed for one organisation, once. `purgeJobsBefore` deletes that organisation's workflow runs, their steps, the mailbox intakes, mail and files, the imported job history and the field-job money records created before the day. People, stores, vans, settings and the mailbox sign-in stay, and so does every other organisation. It counts first and removes nothing until asked; the database file is copied before it removes anything; a marker stops the same day running twice. The API does it on startup only when `PURGE_JOBS_BEFORE` is set, and `MICROSOFT_GRAPH_NOT_BEFORE` stops the mailbox bringing those emails back in. Reaches field jobs and jobs-mailbox intake for the named organisation only.
- 2026-12-01 — Phone and website sheets fit a phone, and pinch zoom works while one is open. Mantine's scroll lock padded the page by a phantom scrollbar (119px in the test) which widened the page and clipped the job sheet; the theme now turns that padding off (`removeScrollBar: false`, with `scrollbar-gutter: stable` so desktop pages do not jump) and allows pinch zoom (`allowPinchZoom`) on every Drawer and Modal, in both apps' `credentis-theme.ts`. The website no longer scrolls sideways below 62em (rows that should scroll, such as tab rows and tables, keep their own scroll). The Jobs mailbox card (`IncomingJobs`, both apps) and the job sheet title wrap instead of overflowing, so the status word is no longer cut off. Layout only; no workflow changes.
- 2026-12-01 — Arrival names the site and checks the phone against it (field jobs only). On the phone's arrival step the worker picks the site (the job's own address first, then the stores with an address) and taps "Check my location": the server places the address with the same lookup the jobs map uses (UK postcode first, then OpenStreetMap, remembered per address; `POST /api/platform/operations/map/site-check`, `JobDashboardSettingsService.checkSite`) and says how far the phone is. Within 250 m, or the phone's own error plus 150 m, counts as at the site; a site known only to its postcode district is never called a match. Confirming arrival saves the chosen site and the measured distance with the arrival (`FieldExecutionActions.measureArrival`, `site` on `checkpoints.arrival.data`); it is a record, never a gate, and a slow map service does not stop arrival. The History step on both apps reads it (`siteCheckWords`, mirrored in `jobAuditTrail.ts` and `lib/jobAuditTrail.ts`). Reaches field-job arrival (`validateArrival`) only. Excluded: purchases, payables, school fees, counter sales, collection plans, payroll and staff cards, which do not use the arrival step.
- 2026-12-01 — One email is downloaded once. Graph's folder filter and its search return different ids for the same email; the jobs mailbox counts the email by its own message id, so the PO PDF is not fetched again for each id (`keepJobMail`). A file already on the job's email is still fetched when a search page leaves it out. A PO over 3 MB is read as the file itself (`/$value`) when Graph omits it from the JSON, and a listed file that cannot be read leaves that job unchecked. Existing jobs are not read again (`EMAIL_FILES_READING` stays 5). Reaches jobs mailbox intake and the job's Photos and Documents only. Excluded: purchases, payables, school fees, counter sales, collection plans, payroll and staff cards.
- 2026-12-01 — A reply or a forward about an order that is already a job is kept on that job's email trail (History on both apps, headed "Email trail") and is not opened as another job, including when the reply is a new Outlook conversation (`findJobForIncomingMail`). The same purchase-order email arriving again is kept on the job too. An owner, admin, dispatcher or manager can correct the customer, phone, PO, store, address, special instructions and booked day afterwards: "Edit details" on the job, on both apps, and by clicking those columns in the portal jobs table (`PUT /api/platform/operations/jobs/{jobId}/details`). Once corrected, the mailbox read stops rewriting them (`detailsEdited`). A finished job keeps the details it was done with. Reaches jobs mailbox intake, the job sheet and the Jobs list only. Excluded: purchases, payables, school fees, counter sales, collection plans, payroll and staff cards.
- 2026-12-01 — An emailed job takes in every email about it from any mailbox folder, with the files on each: its Outlook conversation, and any email whose subject carries its order number. The office's Outlook rule files Lidl PO emails in "Purchase Orders" and answers from Sent Items, so a job opened from a store's reply in the Inbox used to miss the PO PDF and the photos MyMobileWorkers holds (compared on six jobs: orders 624962772 and 624937655 were missing them; now they match). Machine mail (attendance reports, no-reply) is left out even when it names the order. Existing jobs are checked once more on the next mailbox reads (`EMAIL_FILES_READING` 5, `keepJobMail`). A PO email with no words in it keeps its subject as the description, and a later reply does not replace it. The store comes from the PO file name ("624822417_GB1250.pdf" is store 1250; the file is not opened) when the email gives none, and "Store 1743-" is store 1743. Reaches jobs mailbox intake and the job's Photos and Documents & records on both apps only. Excluded: purchases, payables, school fees, counter sales, collection plans, payroll and staff cards. Not changed: new jobs are still opened from the Inbox only. The "Purchase Orders" folder (about 100 Lidl POs in two weeks, nearly none opened as jobs here) is read only for jobs that already exist.
- 2026-12-01 — A Lidl purchase-order email is read the way the office already names the job. "Store: GB1032" is store 1032 and "Order No. - 624960234" is the PO (`parseJobEmail`). A subject that starts with the store, such as "2153 Ashby" or "1173 - External Decoration", gives the store too. Special instructions stay empty when the email is only a signature and the attached PO cannot be read, and the subject stays the job's title. The address and phone in the sender's signature are not the site, and a phone already saved from that signature is taken off the job. The first email that says what the work is keeps the description; a later "I can confirm" or "did this get sorted?" does not replace it. Payment advice, invoice queries, paperwork notices and annual-leave replies are not opened as jobs, and one already opened that nobody has been given is closed on the next mailbox read (`closeMailThatIsNotAJob`). The same special-instructions line is on the portal Jobs list and job sheet and on the phone (`jobSpecialInstructions`). Reaches jobs mailbox intake and the Jobs list only. Excluded: purchases, payables, school fees, counter sales, collection plans, payroll and staff cards.
- 2026-11-30 — A job’s Photos tab has a map of where the job was, on the portal and the phone, using the same OpenStreetMap tiles as Today’s sites. Pins are the arrival and each photo that recorded a phone location. The written address is shown as the site. After the same map consent, `POST /api/platform/operations/map/places` names a UK point from postcodes.io and any other point from OpenStreetMap, so the line is the street and place as well as the coordinates. With no phone location, a UK postcode on the address places the site. Other lists and workflows are unchanged.
- 2026-11-30 — The Jobs list uses the names staff already know from MyMobileWorkers, and keeps the columns that list does not have. Priority, Job number, Status, Customer, Special instructions, Address, Assigned to, Branch and Time slot match the jobs list they have open there. Received (UK) is the email time on the UK clock (`formatUkTime` in `mailClock.ts`), including a stamp stored as UTC with no zone; Source and Action stay. The phone jobs table uses the same Received (UK) heading and Special instructions. The same words are on the job sheet and the new-job form. Other lists keep the viewer's clock and the Date heading. Reaches the Jobs list, the job sheet and new-job form only.
- 2026-11-30 — An emailed job keeps the email's own description and its files. The description on the Jobs list, the job card and the job sheet heading is the email's own words about the work, from the first real sentence to the sign-off ("please see location of the issue below"), not a greeting, a name or a signature. A purchase order that can be read replaces that with what the document says (see the 2026-12-01 purchase-order line). When the sender wrote nothing, the subject stays the job's title and Special instructions stay empty. The subject without RE:/FW: stays the job's title underneath. The PO and every other file stay attached and open under Documents; photos a browser can show are under Photos, on the portal and the phone. A file's type is read from its bytes, so a PDF, photo, Word document, spreadsheet or video is kept whatever type the mail program named, and a program is never kept. A photo pasted into the email is kept; a tiny signature logo is not. An email attached to the email is kept as a file. Files on a reply land on the same job. HSS ProService, Microsoft and promotion mail is not opened as a job. Reaches jobs mailbox intake, the Jobs list and the job card only.
- 2026-11-30 — A person's own details stay on the staff card their organisation issued. In personal context they ask to change the name or email (`hr.details`, "Change my details") the same way they ask for leave. Approving that request updates the employee row and queues a replacement staff card (`applyApprovedDetails`, `staffCardDetailsChanged`). The staff number stays with the organisation. Stores, vans and equipment stay office records. Who holds the card stays on Activity ("Who has your data"). Reaches member requests and the employee contact record only. Excluded: purchases, payables, school fees, counter sales, collection plans, payroll amounts and field jobs.
- 2026-11-30 — A machine address no longer becomes a job. The skip used to require the address to start with noreply@, so `mssecurity-noreply@microsoft.com` ("New recommendation available") was opened as an unassigned job. The word noreply, no-reply, postmaster or mailer-daemon anywhere in the name is now skipped (`isAutomatedMessage`). The three security notices already on the Jobs list are closed. A store writing about a job still becomes a job. Remittances and invoice notices do not. Reaches jobs mailbox intake only.

- 2026-11-29 — Jobs mailbox times keep their zone, both apps. "Last sync" is the mailbox's own clock: a `.co.uk` mailbox reads as UK time (19:51 UK, not 21:51 on a UTC+2 computer). An email whose Date header carries a zone is stored and shown with that zone (`originalMailStamp`), for example "29 Nov 2026, 16:29 (UTC-8)". Outlook's mailbox setting itself is not readable with the current sign-in. The portal image copies `mailClock.ts` beside `src/config`, because that is the only server code the image contains. The line under Last sync that said there was nothing to check is gone: an empty intake queue is not the Jobs list, and unassigned jobs stay on that list. Reaches the jobs mailbox card, the email thread and Last sync only. Excluded: typed-in, booked and imported job dates, and every other list's times.

- 2026-11-29 — Guided tours mark the control clearly, both apps: the page behind dims more, the control is scrolled to the middle and gets a ring in the theme colour that grows in and pulses, and the ring follows it as the page moves. Each step names its tour above the title ("Jobs tour"). When a tour has to open another page first, a note says "Opening Jobs for the tour…". With reduced motion the ring stays still and nothing scrolls smoothly. `GuidedTour.tsx` + `GuidedTour.module.css` only; no workflow changes.

- 2026-12-03 — A new field job arrives, checks the site, does the safety check and takes the before photos, and only then is the job started. Jobs already underway keep the order they started with. A store order (a reference of six digits or more) waits for the contractor attendance report, and its PDF, before the client is billed and the job closes (since 2026-12-04 the job is signed off first, then waits for the report; it used to wait before sign-off). The report email is kept (it used to be left out as machine mail) and the PDF stays with the job's other files. A phone that the map places clearly away from the site cannot confirm arrival unless the office accepts it with a reason; a map that does not answer does not block the worker. The store file lists that store's jobs and its contractor attendance reports. Reaches new field jobs only. Excluded: purchases, payables, school fees, counter sales, collection plans, payroll and jobs already in progress.
- 2026-12-04 — Field job close is two steps. The assigned worker, or an owner or admin, closes the job after the after photos (`POST /workflows/runs/{runId}/close`, `FieldExecutionActions.closeByWorker`). That close is the sign-off (`workerClose` on `field.acknowledge`, recorded as the person who closed it, no wallet proof). A completion review does not hold the job unless this job turned `requireCompletionReview` on (`requiredByDefault: false`, and `isCheckpointRequired` treats a missing flag as off). Jobs already running, including ones paused at `await_completion_review` or `await_acknowledgement`, take the same Close job. A store order then waits for the contractor attendance report (`await_attendance_report`, `field.record_attendance_report`), then the client is billed (`workflow.start`), the payout is released and the job closes. A job with no store order is not held: the report is marked not needed. Saved templates with the report before sign-off are upgraded when they load (`isLegacyFept`); jobs already running keep the order they started with. When nobody is named to sign off and Workflow Actors has no sign-off person, the worker on the job signs it off from their phone (`StageProofService.namedPersonOnRun`); a named person or a configured person still signs. Inbox card: "The job is signed off. The store sends the contractor attendance report by email…". Add photo is only on Before photos and After photos (`PHOTO_FILE_STEPS`, stage keys `BEFORE_EVIDENCE` and `EVIDENCE_CAPTURED`), on the phone and the website, for the worker and the office, including after that step is done. The + is a 48dp "Add photo" tile in the thumbnail row (`StageActorTimeline`, both copies) and opens `StageAttachSheet` locked to that step. The general "Add another photo" list is the same two steps. The worker can add those photos until sign-off (`workerMayAddFiles`) and cannot add a PO or finish a step for someone else. Every other timeline step has Edit (`StageEditSheet`): what changed and the reason are both required, the job does not move, and the line is a `job.step_edited` work event titled with the step name under History → Changes. The website's Finance job drawer uses the same two photo steps and the same Edit. The phone arrival step has "Scan site code" (the phone scanner in a bottom sheet fills the site code box); the website keeps the typed box only, because it has no scanner. PDFs open inside both apps: a shared viewer (`FileViewerHost`, `credo-ui/shared/pdfPages.ts`, pdf.js with eval off) draws the pages, and the job's PDFs show their first page as a thumbnail. Nothing is handed to another app or a new tab. The QR code printed on the job's purchase order (the store's attendance form) is shown under the job's photos, large enough to scan, with "Scan this code for the contractor attendance report." and "Open the form here"; the worker on the job sees the same tabs as the office (Details, Photos, Receipts, Documents, History; since 2026-12-04 evening, before that Details only), so the code is under the photos on the Photos tab for them too. Someone who is neither the office nor the worker on the job still sees Details only, with the email's photos and the code under the Progress timeline. On History the worker does not see the email trail (the job's email conversation, `JobEmails` `view="thread"`, and history rows of kind `email`, both left out unless `seesJobOffice`). The assigned worker can read the rest of `GET /api/platform/operations/jobs/{jobId}/history`, including Changes. Notes stay with the office. Photos, Receipts and Documents are the same as the office sees. While the order is read the block says "Looking for the code on the purchase order…"; a PDF with no code says "No QR code was found on the purchase order." and one that cannot be read says so; a job with no purchase order PDF shows nothing. The reader looks at the whole first page, then closer at each top corner (where store orders print it small), then the bottom corners. The viewer sits above every sheet and dialog (it used to open behind a job sheet or a timeline preview, so Open seemed to spin and nothing showed); a file that does not arrive in 45 seconds, or a PDF with no page drawn in 30 seconds, stops the spinner with a plain sentence and Try again. A guide ring whose control is not on screen is dropped quietly (it used to show "That control is not on this screen." when a job opened). Reaches field jobs on the website job card and the phone job sheet; the in-app viewer also reaches every file that opened in a tab before (emailed job files, purchase files, staff documents, My documents). Excluded: purchases, payables, school fees, counter sales, collection plans and payroll keep their own steps and defaults.

- 2026-11-29 — SGK edition: Integrations is the only page for outside systems. Connected systems (sign-in partners, records sent from the organisation's own software, Zoho Books and fiscal receipts) is off (`editionHasPartnerSystems()`), and its addresses (`/organization/sign-in-partners`, `/connected-systems`, `/books-fiscal`) open `/integrations`. Settings on both apps lists Integrations instead. Zoho Books is no longer a holder in Who keeps what (`editionAllowsProvider`); a saved Zoho choice reads as Kept here. The multi-organisation platform keeps Connected systems and Zoho unchanged. No workflow changes.


- 2026-12-07 — The code printed on a purchase order is read on the server once, when the PDF arrives by email or the office adds it to a step (`qrText` and `qrChecked` on the file; migration 180 for emailed files). Orders already received are read once at start. The job list leaves out a large file body but keeps `qrText`, so the office and the assigned worker see the code image under Photos on both apps without opening the PDF. Same path for every field job and purchase order; fee, sale and collection plans carry no purchase order and are unchanged. The phone needs the next publish to show it.

- 2026-12-07 — The worker closes a field job, and the on-site check is one step. **Close:** only the worker assigned to the job closes it, with their staff card, before the store's completion email (the attendance report). The sign-off row reads "Closed by the worker" and names the assigned worker, or "Not assigned" when there is none; it never says Owner or Admin. `OrgWorkflowActorService.resolveActor` returns `unassigned` for the field-job close (`review_completion`, `acknowledge_execution`), `mayAct` refuses a role, owner or admin stand-in on every worker step of a field job, `RunAccessPolicy` answers 403 to an owner or admin on those steps, the on-site check included (the standalone `field.inspection` request type still routes to `inspect_site` as before), and `StageProofService.namedPersonOnRun` names the assignee. A job already waiting on an owner or admin sign-off moves to its worker at server start (`FieldExecutionActions.moveCloseStepsToWorker`). Reached: field jobs (`field_execution_fept`) only. Excluded, and unchanged: purchase requests, school fees, payables, payroll and the collection plan (they keep their owner and admin fallback), and the office steps of a field job (payout release, safety hold, booking). **One on-site check:** the site check, the safety check and the before photos are one step on the website and the phone (`BEFORE_EVIDENCE`, "On-site check"). The template still has its three pauses; one resume passes through them (`onSiteCheckPayload`). Runs already in flight keep working: old `SITE_INSPECTION` / `RISK_ASSESSMENT` files and photos show on the on-site check (`onSiteCheckStage`). The separate work review is gone from the list (it shows only on a job that really had one). **Attendance report tick:** on the close step both apps show the purchase order's code as the image (the same one Photos shows), "Open the form here" when the code is a web address (otherwise the text with Copy, to open in the other app), and a tick the worker sets: "I have completed the contractor attendance report." (`POST /workflows/runs/{runId}/attendance-report`, kept as `output.attendanceReportTick` with who and when, shown on the job history). The staff-card close is refused (409) until it is ticked. A purchase order with no saved code says so and needs no tick. Photos keeps the image and its wording. Same component (`AttendanceReportStep`) and words on both apps.
- 2026-12-07 (later) — The attendance report body sits on the close step itself, on both apps. The purchase order code as an image, "Open the form here" and the worker's tick are the body of the "Closed by the worker (staff card)" row of the Progress timeline (stage key `ACKNOWLEDGED`, through the timeline's `stageExtra`), shown while the job waits at the close (`await_acknowledgement`, or the old `await_completion_review`) and nowhere else, so a future step shows no placeholder and the code is not shown twice. The Close job with your staff card button stays under Next step and is disabled until the tick is set. Reached: field jobs only (`field_execution_fept`). Excluded and unchanged: purchase requests, school fees, payables, payroll, the collection plan and client billing. Test: `tests/job_close_step_body.test.ts`.
- 2026-12-07 (evening) — "Email the invoice" is now a visible button in the job's **Client billing** section (`JobBillingSection`, the one the "Edit client billing" button lives in), on the website job page and the phone job page, same label and words (`JOB_EMAIL_INVOICE_LABEL`, `jobInvoiceEmailReadiness` in `src/config/jobClientInvoice.ts`). Before, it was only inside the Client invoice step body and only when the invoice PDF was attached, so a job on the website showed nothing to email. It is shown to the office whatever the job's stage (not after sign-off only). With no invoice PDF and no External invoice ref the button is on screen but off, with "No invoice on this job yet. Add the invoice PDF or its External invoice ref under Edit client billing, then email it."; once either is recorded it opens the existing `InvoiceEmailSheet`, which builds the files with `invoiceEmailFiles` and sends through `POST /workflows/runs/{runId}/invoice-email` (`JobInvoiceEmailService`). No second mailer, no new endpoint. Reaches: field jobs (the only flow with a Client billing section). Excludes: purchases, sales, school fees, collection plans and payroll (no Client billing section, no change to their pay links or Money in/out rows); worker sign-off, stage order and Who lines are untouched. Tests: `tests/job_invoice_email_button.test.ts` (button present in both apps, send still through the existing sheet, API and service) and `tests/job_invoice_email.test.ts`. `tests/request_family_chain.test.ts` "a disabled template is still gated by prerequisites…" fails on origin/sgk-jobs before this change and is left as it was.
- 2026-12-08 — **Add client invoice** is a visible "+" on every field job, new or unassigned, on the website and the phone: on the Client billing section (`JobBillingSection`, "Add client invoice" while the job has no invoice, "Edit client invoice" once it has one) and on the Client invoice step of the Progress timeline (`stageEditLabel` on both `StageActorTimeline` copies, an "Add …" label shows a "+"). It opens the same billing sheet (`OutsideInvoiceSheet`), which now starts from the accounts software the organisation set under Who keeps what → Customer invoices (`useConfiguredInvoiceProvider`, Xero for now; the person can still change it), then takes the External invoice ref and the invoice PDF. **New job** (website `NewJobModal`, phone New job) gets an optional "Client invoice (optional)" block (`NewJobInvoiceFields`) that saves the same record on the job just made; if saving fails the job is kept and the screen says to use Add client invoice on the job. The invoice, job photos, purchase order and completion record still go out together through the existing "Email the invoice" sheet and `POST /workflows/runs/{runId}/invoice-email`. Reaches: field jobs only (the only flow with a Client billing section). Excludes: purchases, sales, school fees, collection plans and payroll, worker sign-off, stage order and pay links. Picked up from the Copilot branch `client-billing-rollout` (8b6f680, built on a stale base): only its UI pieces were taken; its server and swagger changes were not, because `origin/sgk-jobs` already has them. Test: `tests/job_invoice_email_button.test.ts`.
- 2026-12-08 (later) — A status chip on Jobs (Assigned, In progress, …) counts every job, but the list holds only the newest 50 until "Show more jobs" is pressed, so a chip could show 5 and the list say "No jobs match these filters. Clear them to see more jobs." Now, when older jobs are not loaded, the empty state says "None of the newest N jobs match these filters. The counts cover every job: choose Show more jobs to look further back, or clear the filters." Same words on the website (`JobCardsBoard.tsx`) and the phone (`finance.tsx`); with every job loaded the old words stay. Words only: no query, count or stage logic changed. Reaches: the field-jobs list. Excludes: purchases, sales, school fees, collection plans, payroll. Test: `tests/job_list_large_files.test.ts`.
- 2026-12-08 (office tick) — The contractor attendance report can be ticked by the office when the worker cannot: an owner, admin or supervisor (`managesWork`) ticks it on the close step, on the website and the phone (`canTick`), and the tick is saved with `office: true` and `forWorker` (the worker's user id), so the step and the audit line read "ticked by the office for the worker". The worker's own tick is unchanged; the staff-card close still waits for a tick. Flows reached: field job close step only (`FieldExecutionActions.tickAttendanceReport`, `POST /workflows/runs/{runId}/attendance-report`, `attendanceReportOf`, `AttendanceReportStep`, both `jobAuditTrail` copies). Not reached: purchase requests, payables, collections, school fees. Tests: `tests/fept_chain.test.ts` (office tick case), `tests/job_close_step_body.test.ts`. Open: a worker who opens a job from the inbox is sent to org settings when the org context reset after the switch (see the phone note in this file's next entry when fixed).
- 2026-12-08 (worker open, found not fixed) — A field worker's "Open job" calls `POST /api/organizations/{orgId}/task-access`, which can take 9 to 20 seconds on the live API (the phone gives up at 20 seconds, status 0). When it succeeds the org task context is set and then reset to personal within the same second on the phone, so `/finance` bounces to `/settings/org?contextRequired=org`. The cause is not yet isolated: the reset happens after the switch, not from `org_task_scope` or `org_context_revoked` responses. Flows reached: every inbox "Open job" for a field worker and the Home "My open jobs" rows (the same `ensureOrgContextForApproval` path also serves approvals, requests and payables).
- 2026-12-08 (worker view) — A worker now sees the job's tabs (details, photos, documents, history) on the website and the phone, but not the email the job came from (`JobEmails view="original"`) and not the office's notes list (`JobActivityLog`): both are shown only to the office (`seesJobOffice`). The job's own history (`JobAuditTrailPanel`) stays visible. Reaches: field jobs, worker on the job. Not reached: other flows. Test: `tests/worker_job_view.test.ts`.
- 2026-12-08 (close step) — The worker's close step now holds everything on one card, on the website and the phone (`AttendanceReportStep`): the code printed on the purchase order, the purchase order PDF thumbnail beside it (`poSource`), the tick, and the staff-card close button (`closeAction`, one copy; the button that sat apart from the step is removed). The worker closes it. An owner or admin may close it with their own staff card when the worker cannot, so no job stays stuck: `mayAct` allows owner and admin on the close stage (`why: 'admin'`), `closeByWorker(runId, userId, { officeClose })` lets them through, the close button reads "Close job for the worker with your staff card", and the signer recorded is the person who presented the card (`receiverId`). Nobody is named for the close by default, no role or owner stands in, and a supervisor or any other role sees "Waiting for <worker name> to close the job with their staff card." This reverses the 2026-12-07 rule that no owner or admin may close. Flows reached: field job close only. Not reached: purchases, payables, collections, school fees, payroll. Tests: `tests/job_close_step_body.test.ts`, `tests/fept_chain.test.ts`, `tests/org_membership_inbox.test.ts`.
- 2026-12-08 (inbox cards) — A field job's inbox card says what the job is before it is opened: the title names the store and PO (`Store 2034 · PO 624976159`), and the body opens with the work, where and when (`PPM · Plumbing · … / Brierley Hill Road · Booked 9 Dec · Urgent`). `fieldJobInboxCopy` and `fieldJobCardBody` (`src/config/fieldJobInboxCopy.ts`) feed the assignment, reassignment, stage, needs-assignee and assignment-record cards (`FieldExecutionActions`, `WorkflowVcOfferDispatcher`). Open cards from before this change are worded again once at startup (`FieldJobCardRefresh.refreshOpenFieldJobCards`), keeping their action and metadata. The phone shows the two lines (`inbox.tsx`, `jobAbout` · `jobWhere`); the website shows the same body. Not reached: purchase requests, payables, collections, school fees (their cards keep their own copy). Tests: `tests/field_job_card_copy.test.ts`, `tests/job_assignment_record.test.ts`, `tests/job_workflow_alignment.test.ts`.
- 2026-12-08 (speed, server) — Job lists are lighter: migration 181 adds `workflow_runs (tenant_id, created_at DESC)` and `(tenant_id, workflow_id, created_at DESC)`; `GET /workflows/runs` drops every inline photo, signature and large file from each row (`withoutListFiles`, marked in `omittedFiles` and `fileOmitted`; the open job reads itself once and keeps what it read, `keepLoadedStageFiles`), reads the caller's membership once per request (`createRunAccessCache`) and works out billing only for the rows the caller can see; `OperationsRegisterService.listJobs` strips the same photo paths in SQL. Opening a job from the inbox (`task-access`) no longer runs the readiness check of every workflow for a task pass (`getOrganizationTaskContext`) and logs "Task access opened" with its timing. Reaches: field jobs lists and every list on `GET /workflows/runs`. Tests: `tests/job_list_large_files.test.ts`.

- 2026-12-09 (job inbox names the job): every job message names the store and PO, or the store and job reference, or the client and job reference (`fieldJobName` in `src/config/fieldJobInboxCopy.ts`; the phone and portal mirror `credo-ui/*/lib/fieldJobCopy.ts`). Used by job run titles, the set-price card, safety holds, failed visits, booking changes and the card fallback on the phone. Payment exceptions from reconciliation now read "Payment <ref> <amount> · <status>" with the reason; they do not name a job, because the record has no job field. Excluded: purchase requests, school fees, counter sales and payroll cards keep their own wording.

- 2026-12-08 (job inbox wording): every job item names the job the way the card does. Store and PO first ("Store 1473 · PO …"); with neither, the client and job number ("Test Client Ltd · Job FR-…"). Applies to field job cards (assign, reassign, next step, needs a worker, safety hold, failed visit, re-booked, set the price, attendance report, release payment) through `fieldJobName` / `fieldJobInboxCopy` on the server, and to the phone field items built from runs through `lib/fieldJobCopy.ts` (identical copy in `credo-ui/portal/lib/fieldJobCopy.ts`). Unmatched payments name their job (`jobLabel` on `/api/reconciliation/exceptions`). Not changed: mailbox intake cards keep the sender line and "Job EM-…" when the email has no store or PO.

- 2026-12-09 (field worker is not bounced to organisation settings): a person who cannot open any organisation (memberships known, none `canOpenOrgContext`) who lands on an organisation-only page (`/finance`, `/workflows`, `/field-jobs`, `/intake`, `/registers`, `/credential-operations`, `/connected-systems`, `/integrations`, `/requests`) goes to their inbox, not `/settings/org?contextRequired=org` (`pages/_app.tsx` route guard). Owners and admins keep the settings route. The inbox's "Open job" refuses to open a job card that has no organisation (`handleOpenFieldRun`) and always passes `orgTenantId`. Flows reached: field job cards opened by workers (`Open job`), any worker link into a field job page. Excluded: owner and admin context switching (unchanged), purchase and school-fee routes (they use their own task passes). Not changed: `JobAssignmentVC` record offers still have no `orgTenantId` in their metadata (the phone does not open them as jobs, so the guard covers them). Verified on the phone as a field worker: routing to `/finance?tab=field&runId=…` lands on `/inbox`; "Open job" → consent → the job opens for SGK Construction.

- 2026-12-09 (client billing is for the office, not the field worker): on both apps a field worker (no office role: `seesJobOffice` false) no longer sees the Client payment block (Owed / Received, Xero lines, Open client billing) in the job's related work, nor the Open client billing details button. `JobHandoffsPanel` takes `showClientPayment` (default on for other screens; the job screens pass the office flag on phone and portal). The Client billing card, Email the invoice and Edit client invoice were already office-only and are unchanged. Shared with office roles: all of it, unchanged. Excluded: the Client invoice step's status line in the timeline (the step and its word, no amounts or references). Checked: finance.tsx and JobCardDetail.tsx only; RequestWorkspace and finance/index keep the panel unchanged.

- 2026-12-09 (close step at the top and on the sign-off row): the close card is one element shown in two places on the website (`JobCardDetail`: `closeStepCard`) and the phone (`JobEvidenceTabs`: `closeNode`, from `closeStep`): at the top of the job, under Next step where the job opens, and as the body of the sign-off row of the timeline ("Closed by the worker (staff card)", stage key `ACKNOWLEDGED`, passed as `stageExtra`). It holds the QR code from the purchase order, the order thumbnail, "Open the form here" for a web address, the code as text with Copy (for every code, not only one that is not a web address), the worker's tick and the staff-card close. Ticking saves the tick and then opens the staff card at once for whoever closes (`closeOnTick`; `handleAttendanceTick(done, closeAfter)` on the website, `handleAttendanceTick(runId, done, closeWith)` on the phone, both ending in `handleCloseJob` / `handleCloseFieldRun`); un-ticking does not. The close button stays as the way back in if the staff card is cancelled, and stays disabled until the tick. Shown only while the job waits at the close (`await_completion_review` or `await_acknowledgement`). Flows reached: field jobs only. Not reached: purchases, fees, sales, collection plans (they never render `AttendanceReportStep`). Checked on the website with a job waiting at the close: the card is under Next step, the tick saves and "Close this job: Share your staff card" opens on its own. Phone: same component and wiring, type-checked and covered by the test; not opened on screen in this pass. Test: `tests/job_close_step_body.test.ts`.

- 2026-12-09 (forms and the close card are behind a button): this changes the entry above: the close card on both apps is now one call to action ("Close job with your staff card", or "Review the attendance report" for someone who cannot close) at the top under Next step and on the sign-off row. The QR code, the order, Open the form here, the code with Copy, the tick and the close button open in one dialog (`ViewerFrame`, a bottom sheet on the phone); ticking still opens the staff card at once. Client billing (`JobBillingSection`) shows a line and one button; the rows, Edit and Email the invoice are in a dialog, and the New job invoice fields (`NewJobInvoiceFields`) are in a dialog too. Who does this job (`JobAssignSection`) shows the worker and "Choose a worker" / "Change worker"; the picker, its help and errors, and Give them the job / Move job / Take them off are in a dialog that closes itself after a move that worked. Resolving a safety issue is a button on the alert; the note is typed in a dialog (`JobCardDetail`, phone `finance.tsx`). Flows reached: field jobs (the job sheet and its shared components). Not reached: purchases, fees, sales, collection plans. Test: `tests/share_with_and_job_dialogs.test.ts`, `tests/job_close_step_body.test.ts`, `tests/job_invoice_email_button.test.ts`.
- 2026-12-09 (every sharing step says who receives the details and what for): the staff-card share screen opens with "Who receives this" (the organisation's name) and "What it is for" (for example "Close this job with your staff card · Job …"), above the list of what is shared. `WalletController` adds `sharedWith` (organisation name, never an id) to every match, for the DCQL and the Presentation Exchange request; `shareWithLines` and `sharePurposeLine` (identical in `financeStages.ts` and `uxCopy.ts`) make the words, now also for request steps (`request-staff-card`) and named workflow steps (`workflow-step`). Shown on the website wallet review (`/wallet`, mode approval) and the phone share screen (`present.tsx`), so it reaches every step that uses them: close a job, release the payout, approve and release a purchase request, a supplier bill, a collection consent, a request step, and any named workflow step. The launcher dialog on both apps ("Close this job", "Release worker payout") also names the organisation ("You are sharing your staff card with …"). Not changed: what is shared and how it is checked (`StageProofService`), the proof request, and the share rows.
- 2026-12-09 (Money in shows the job and its invoice PDF; no greyed Close; the PO sits beside its QR): (1) Money in rows made from a job carry the job reference, the outside invoice ref and one line, "Invoice PDF on the job" or "No invoice PDF on the job yet" (`moneyInJobPdfLine` in `src/config/jobClientInvoice.ts`), and an Open job button (portal `/finance/job-cards?runId=`, phone `/finance?tab=field&runId=`). Both apps ask for 200 payment links and 200 job runs, not 50. Rows keep their own click. Reaches field-job invoices; school fees, sales, purchases and collection plans have no job run, so they show no button and no PDF line. Invoices read from an Xero or ERP file import carry the job ref and the invoice number only: the import never stores a PDF, only a manual upload on the job does. (2) In the close dialog there is no greyed Close button: until the worker's tick starts the staff card, the dialog shows the tick only (`tickStartsClose` in `AttendanceReportBody`). (3) The close dialog shows the QR code ("QR code from the PO") beside a preview of the PO PDF ("The purchase order (PDF)", `PoQrWithPreview` in `credo-ui/shared/FileViewer.tsx`), both apps. Excludes: purchase approvals and school-fee pay links (no change to `PaymentLinkController`).

- 2026-12-09 (job loading speed and job files in Firebase Storage): reaches every workflow that runs through `workflow_runs` (field jobs, purchase requests, school fees, counter sales, collection plans, payroll), because the change sits in the shared run read, the shared list and the run tables. (1) `GET /workflows/runs/{id}` reads the run once (the access check's copy). Step before/after snapshots are read only with `includeStepState=true`, and `view=summary` returns before any step or billing lookup. (2) The job list (`GET /workflows/runs`) keeps, in each row, only the people that job names and only the template steps that carry a transaction type (`isSchoolFeeRun` on both apps). A 50-job list went from 684 KB to about 90 KB. Each billed row reads its payment child run through `findBillingChildRun` (status, error, parent and bill only, not the child's whole output); the bill shown is unchanged. Excluded: the Money in and Money out rows, which keep their own reads. (3) Inline files over 16 KB move to the file store (`src/services/storage/*`, migration 182, `RunFileOffloader`) and leave `stored:<type>,<key>`. Readers that need the bytes resolve the reference: the open job, `runs/{id}/files/{key}`, the public job status page, the payment audit timeline (`evidenceImages`) and the stored PO code scan. The job list and `withoutListFiles` treat a reference as a file left out. The audit evidence reference never shows it. (4) Opening an organisation returns the token before the opener's contact is refreshed from their wallet. The members, actors and onboarding lists try a member without a wallet name at most every 10 minutes, in parallel, and wait at most 1.5 s. (5) Phone: a timed-out read is retried once, not twice. One job gets 45 s. A load that times out says "This took too long to load…" instead of "Your entries are kept" (shared `friendlyRequestError` `reading`, on both apps' `feedback.fromError`). The website's open-by-id read also gets 45 s. Excluded: the older file tables (intake attachments, mail, staff documents, request files, logos) and platform request receipts stay in SQLite.
- 2026-12-09 (owner or admin may close a field job when the worker cannot): `FieldExecutionActions.acknowledge` accepted a stand-in close only when the stand-in was the worker, so the owner's close (screens already offered it, the controller's `mayAct` already allowed it) failed at the proof step. Now an owner or admin standing in closes with their own staff card (the same people `OrgWorkflowActorService.mayAct` lets through on the close); the job still names the worker, and the acknowledgement records `closedBy`. A field member, supervisor or dispatcher standing in is still refused. This is the 2026-12-08 rule that was drafted in the `integrate` worktree and never reached `sgk-jobs`. Flows reached: field jobs (`acknowledge_execution`). Excluded: payout release (its own person and check), purchase approve/release, school fees, counter sales, collection plans. Test: `tests/acknowledge_stand_in.test.ts`; existing `sgk_fept_two_player` and `fept_chain` pass.
- 2026-12-09 (close-job proof query matches the worker's saved credential format): before creating a stage proof request, the server checks the acting holder's tenant wallet for an accepted SD-JWT card. It requests that card with DCQL; if the holder only has an accepted whole VC, it uses Presentation Exchange instead. This avoids asking a whole VC to answer a selective-disclosure query. The server still checks the job, step and authorized actor before completing the close. Applies to field-job acknowledgement; other proof flows are unchanged.
- 2026-12-10 (speed: job reads open no wallet session; PO and email files move to the file store): reaches field jobs, purchase requests, school fees, counter sales, collection plans and payroll on the job read routes, and the job team, actor and activity reads. (1) `src/utils/walletlessReads.ts` lists the GET routes whose controllers never read `request.agent` (`/workflows/runs*`, `/api/organizations/{id}/members`, `/api/organizations/{id}/workflows/actors`, `/api/audit/activity|logs*`). `authentication.ts` skips the per-request wallet session for them only after the role and task-pass checks, so access rules are unchanged. Measured locally: a job read went from about 18 to 3–6 ms. Writes, proofs and every other route still open the wallet. Excluded: the proof request route (`POST runs/{id}/proof/request`), which needs the wallet. (2) Migration 184 adds `job_intake_attachments.storage_key`. Once a PO's QR code has been read (`qr_checked = 1`), `drainIntakeFiles` in `RunFileOffloader` moves the PDF or email file to the file store, checks its SHA-256 first, and leaves `content` empty. `intakeFileBytes` (`JobIntakeRepository`) reads the bytes from either place; the attachment route and the mailbox PO fill use it. Files stay in the row when no store is configured. Excluded: mail and staff documents, request files and logos stay in SQLite; no purge path deletes stored intake files yet (purge removes only the rows). Tests: `tests/run_file_offload.test.ts`, `tests/auth_walletless_reads.test.ts`, `src/controllers/platform/__tests__/JobIntakeController.spec.ts`.
- 2026-12-10 (the job starts by itself after the on-site check; no "Start job" click): reaches field jobs only (`field_execution_fept` runs). `FieldExecutionActions.pause` passes `await_worker_start` straight on once arrival, the site check and the safety check are complete (`unfinishedBeforeStart`); a run still missing one of them holds at that pause, so a failed or unsafe check never starts the job. Before photos are already required by the step before the start. The job moves to In progress and the next pause is receipts (`await_evidence_receipt`). Runs already parked at the start pause are started by `FieldExecutionActions.startJobsPastChecks`, run at server start beside `moveCloseStepsToWorker`. Both apps: the portal worker step and the phone Jobs card and job screen no longer show "Start job" (the portal shows "Starting the job…" for the moment before the start runs); the pre-arrival label on the phone inbox and field jobs list is "Open job". Excluded: the Start the job label in `financeStages.ts` / `uxCopy.ts` (`stepRequiredLabel`) stays for runs that still wait there, and other flows (purchases, payables, school fees, collections, counter sales) have no such pause and are unchanged. Tests: `tests/fept_chain.test.ts`, `tests/sgk_fept_two_player.test.ts` (no start resume; the job reaches In progress after the before photos).
- 2026-12-10 (closed jobs stay in the user's context: Done on the portal inbox, Completed on Home): reaches every card that reaches a person's wallet inbox, so purchases, payables, school fees, collections, staff documents and records are included in the Done list. (1) The portal inbox had no mapper for `workflow_update` (the closed-job and stuck-job update) and dropped every resolved card; it now maps both (`mapJobUpdateToRow`, `mapFinishedCardToRow` in `RequestWorkspace.tsx`), with the same words as the phone's `mapJobUpdate` / `mapFinishedOffer`. Finished rows are `completed`, so they list under Done and never count as waiting. (2) `GET /api/wallet/credentials/pending-offers?status=done` returns only the finished items in the Done window (`WalletCredentialsController.getPendingOffers`); the open list and counts are unchanged. (3) Home (phone and portal) shows a Completed list of up to three finished items under Recent activity, with View all to the inbox Done view. (4) Both inboxes open on Done from `?attention=done`. Excluded: the Home recent activity feed itself (wallet activity log) is unchanged; receipts and archived items stay on the phone's own tabs.
- 2026-12-10 (Android permissions are explained first, then asked through the system dialog; phone only): camera (QR scan, job photos via `captureLivePhotoDataUrl`), location (before, concealed and after photos) and notifications (push, asked once per phone) go through `ensureAppPermission` in `credo-ui/mobile/lib/nativePermissions.ts`. The person first sees one bottom sheet (`PermissionExplainHost`, mounted in `_app.tsx`) that says why; "Allow" leads to the phone's own dialog, "Not now" changes nothing. A permanent refusal ("don't ask again", Android reports `denied`) shows a settings sheet with the path to switch it on, and the step says so in words. Notifications: a "Not now" is remembered on the phone, so the sheet does not return at every start. Not included: a direct link to the app's Android Settings page (needs a settings plugin that is not installed; the sheet gives the path). The portal and the browser are unchanged (the browser asks by itself). Tests: `credo-ui/mobile/lib/nativePermissions.test.ts`.
- 2026-12-10 (Android permissions finish; the job's start is recorded for hand-offs): phone only, Android build. (1) `AndroidManifest.xml` now declares `android.permission.CAMERA`, the ML Kit `barcode_ui` meta-data and an optional camera feature. Without the declaration Android never shows the camera dialog, so the QR scan and the photo steps were refused. This needs a new Android build; the web update cannot change the manifest. (2) Location is asked through one helper, `ensureLocationPermission` (`nativePermissions.ts`), in the photo place stamp (`evidenceHash.ts`), the evidence capture and the job's arrival and site readings (`finance.tsx`). Before this, the last two read the location with no explanation first. A refused location leaves the place off the photo or the reading; the step goes on. (3) `FieldExecutionActions.pause` records the `await_worker_start` pass in `completedStages`, the same way the on-site check does. Without it the hand-offs that wait for "Worker started" were never offered after the automatic start. Flows reached: field jobs and their hand-offs (buy materials, quote extra work). Excluded: purchase requests, payables, school fees, counter sales, collection plans, payroll. Tests: `tests/workflow_handoff.test.ts` (the start click is gone from its helpers; the automatic-purchase test sets its rule before the job starts), `credo-ui/mobile/lib/nativePermissions.test.ts`.
- 2026-12-10 (the contractor attendance report is a document of its own; every document says what it is): reaches field jobs that came in by email, and Documents on the same job card for every emailed file (portal `JobCardDetail`, phone `finance.tsx`, one shared `EmailJobFiles` and `jobDocumentKinds.ts`). Excluded: purchases, payables, school fees, counter sales, collections and payroll keep their files as before; a purchase's supplier-invoice files show "Email attachment" and nothing else changes. (1) The mailbox read that files the store's completion email now finds the saved PDF by its contents (`JobIntakeRepository.attachmentIdBySha`) and `noteAttendanceReport` keeps `attachmentId` and `intakeId` on `attendanceReport`; a report received before this change gets its file linked on the next read, nothing else about it changes. (2) `AuditAddedFile.purpose` has `attendance_report`; both `jobAuditTrail` copies file that PDF on the "Completion email (attendance report)" step (stage `ATTENDANCE_REPORT`) instead of "Job created", and the audit table row opens it. (3) Documents tags every row: "Attendance report", "Email attachment", and "Issued record" for the records the job issued, with the word always shown. (4) The evidence pack names it "Contractor attendance report"; it is not attached to the invoice email (the store already has it). (5) `attendanceReportOf` no longer reads the report PDF as the order's code. Chain tests run: school fee, FEPT, request family (one test was failing before this change), BusinessTransactionService, WorkflowCapabilitiesUi, JobIntakeController, closed-job Done list, workflow hand-offs; new `tests/attendance_report_document.test.ts`.

- 2026-12-11 (a purchase order added on a job sits under Documents, on both apps): a PDF added by the office, including the client's purchase order, was drawn inside Receipts. It now sits under Documents, tagged Purchase order, Client invoice or Added by the office. Receipts keeps receipt photos and supplier receipts. Reaches every field job on the portal and the phone. Purchases, payables, school fees, counter sales, collections and payroll are unchanged.

- 2026-12-11 (a step photo no longer fails with "Timeout expired" when location is allowed; both apps): the before, concealed and after photos, and the arrival check, asked for a brand-new high-accuracy position (`maximumAge: 0`, one try), which times out indoors and on laptops even with permission granted. One shared reader, `credo-ui/shared/location.ts`, now tries a precise fix (10 s, a position up to 30 s old is fine), then a network fix (15 s, up to 10 minutes old). A refusal says "turn location on for this app" and is not retried; no fix says to turn on location and try again, never the raw "Timeout expired". The photo is taken when the button is pressed, then the place is found ("Finding your location…") and stamped. Used by portal `LiveJobPhoto` / `readJobLocation` (worker arrival and photos), phone `EvidenceCapture` and phone `finance.tsx` arrival. Saving photos shows "Sending N photos to the job · X KB. Keep this screen open." with a progress bar on both apps (`sendingPhotosWords`). Receipts (`phase: receipt`, no location needed), purchase requests, fees, sales, collection plans and payroll do not use these steps and are unchanged. Covered by `tests/location_fix.test.ts`.

- 2026-12-11 (`tests/request_family_chain.test.ts` brought in line with the 2026-12-07 worker-step rule): the site access → inspection → maintenance request chain only moves past the inspection request when the office has named who decides `inspect_site` (Who does what). No admin, role or owner stands in for that step any more, so with nobody named the inspection request says "waiting for its assigned stage actor". The test now names an admin for it. Readiness does not yet ask for that person; a field-job email job (the on-site check by the worker on the job) is unaffected.

- 2026-12-11 (a staff-card step on the website is done inside the step's dialog, as on the phone; "We could not confirm the sign-off" fixed): the website sent only the first proof request and finished the step with that request's id, so when the server had to check the second (fallback) request the step was refused. One shared path, `credo-ui/portal/lib/stepProofShare.ts` (`matchStepCards`, `shareAndFinishStep`), now sends the fallback request and finishes with the request the server checked, resumes "already shared", and keeps the wallet page's idempotency keys. `StageProofModal` with `onFinished` shows who receives it, the card and what it shares (`StepShareCards`), the consent line, "Share and sign off" / "Share and continue", progress ("Sharing your staff card…", "Checking your staff card…", "Saving this step on the job…"), then "Your job sign-off is saved" until Done, which reloads the step; a failure says why with Start again. QR code, open in a wallet and Copy link stay under "Other ways". The consent line is `credo-ui/shared/stepConsent.ts`, read by the phone `present.tsx` and the website, so a step reads the same on both. Reached: job sign-off and worker payout (`JobCardDetail`), inbox workflow steps and the platform request staff card (`RequestWorkspace`), purchase request approve and release (`pages/finance/requisitions/[id].tsx`), and the website wallet review page, which uses the same path. The phone keeps its own full-screen consent page (`/present`) by design; only its consent line moved to the shared file. Locally (unsigned `http://localhost` requests) the link is too long for a QR code and the fallback request is refused as "not from the same verifier"; on Render the requests are signed by one verifier DID, so both work there. Covered by `tests/portal_step_proof_dialog.test.ts`.

- 2026-12-11 (job sign-off success stays 15 seconds, then goes where the person belongs; both apps): the "sign-off saved" screen is one shared piece, `credo-ui/shared/SignOffSuccess.tsx`, on a tonal disc so the animation reads in light and dark, with a countdown bar and an explicit Close. `JOB_SIGNOFF_REDIRECT_DELAY_MS` is 15 s (was 6 s); the general overlay milestones ("Approved", "Saved to records") stay 10 s (`MILESTONE_DURATION_MS`, was 2.6 s) and still have a Close. After Close or the countdown: an owner, admin or other person with the organisation open (`signOffStaysOnJob`) goes back to the job ("Back to the job in N…"); a worker holding only a pass for that one job goes to their own activity with this job's summary open ("Opening your job summary in N…"), where the exact steps are kept for their audit. The website's task guard used to send every worker to the inbox when the one-job session ended, and the org-only Jobs page did the same; `leaveTaskTo` (`credo-ui/portal/lib/portalContext.ts`) now names the destination for both. Reached: job sign-off and worker payout in the step dialog (`StageProofModal`), inbox workflow steps, and the website wallet review page; the phone `present.tsx` uses the same component. Purchase request approve/release and platform requests keep a plain Done (no countdown) and their own return. Unchanged: how a step is proved and finished.
- 2026-12-11 (archive jobs single + bulk, and client billing never skipped for the office; both apps): `POST /workflows/runs/archive` archives or restores one or more field jobs (`output.archivedAt` / `archivedBy`, never deleting records; office roles only). Both the portal Jobs board (`JobCardsBoard.tsx`, table + cards) and the phone Jobs list (`finance.tsx`) add bulk select + Archive/Restore selected and an Archived filter, plus single-job Archive/Restore in job detail. Client billing (`clientInvoiceOutcome`, `outsideInvoiceOnTrail`, both `jobAuditTrail.ts` copies, `JobBillingSection.tsx`) is never marked skipped unless explicitly `noCharge`; manual invoicing stays open at any stage (open or closed) even when no billing details were entered initially, with distinct badges (`Not billed yet`, `Invoice attached`, `Billed · Under Money in`, `Paid & reconciled`). Workers never see `CLIENT_INVOICE` or `JobBillingSection` on either app. Reaches: field jobs on portal and phone. Excludes: purchase, school fee, collection plan and request workflows.
- 2026-12-11 (a refused arrival says how far the phone is, and the website shows that reason; the phone Home opens with answers saved by older screens): `FieldExecutionActions.refuseOffSiteArrival` names the distance and the other ways to arrive (site code, office accepts with a reason). The website's `JobCardDetail.resumeWithOrgToken` throws the server's words instead of the request status, so the step dialog says why ("Request failed with status code 400" before). Reaches: the field job's arrival step, both apps. Excludes: purchase, school fee, collection plan and request steps (their resume path is unchanged). Phone `pages/index.tsx` Home reads any field missing from a saved answer as empty, and `QUERY_CACHE_BUSTER` is `credentis-query-v2`, so answers saved before `completedItems` (the Completed section) no longer crash Home on open.
- 2026-12-11 (the hint on an open job names the step, and does not repeat the inbox glow; both apps): the job drawer used to say "This step · Tap the step to do it" on every job, even at the close step and for a job waiting on someone else. `jobStepHighlight` (`credo-ui/shared/tours.ts`) now words it for the step that is the viewer's to do (start, arrive, on-site check, before photos, receipts, after photos, close the job; practice jobs add "Nothing is billed or paid"), once per job step, only for the assigned worker, and not when the new-job message on the inbox was pointed at in the last 90 seconds (`pointedAtJobJustNow`). A hint is dropped when the control it points at leaves, so it no longer follows the person to the next page. Offers and steps in the inbox are not changed here. Covered by `tests/portal_step_proof_dialog.test.ts`.
- 2026-12-11 (before photos are never repeated after the job starts; both apps): (1) `WorkflowTemplateRepository` (`isLegacyFept`) now upgrades any saved `field_execution_fept` template where `await_evidence_before` still sat after `await_worker_start` / `IN_PROGRESS` so before photos always run inside the pre-start on-site check. (2) `FieldExecutionActions.pause` skips `await_evidence_before` if `evidenceBefore` is already recorded on the run. (3) Portal `WorkerJobSteps.tsx` resets `photos`, `notes`, and step inputs whenever `pauseReason` changes and after saving a step, so before photos taken in the on-site check never carry over into the Receipts or After photos modal. Additional photos can still be added directly from any timeline stage via `StageAttachSheet`. Reaches: field jobs on API, portal, and phone. Excludes: purchase, school fee, collection plan, and request workflows. Covered by `tests/fept_chain.test.ts` and `tests/portal_step_proof_dialog.test.ts`.
- 2026-12-11 (portal inbox `workflow_update`, `?item=` race, and job-alert tour glow scoping; both apps): (1) Portal `mapJobUpdateToRow` (`RequestWorkspace.tsx`) now sets `__source: 'workflow_request'`, excludes read-only completion notices from "Needs your action" / `WAITING`, renders a simple update summary ("Got it" + optional "Open job" for warnings) instead of the org platform-request `Approve`/`Decline`/`STEP 2 OF 5` drawer, and marks `workflow_update` seen via `DELETE /api/wallet/credentials/offers/:id` on open (matching mobile `inbox.tsx`). (2) Portal `/inbox?item=` waits for `hasLoadedOnce` before resolving missing links and replaces stale `omc-*` / already-handled links with a dismissible info notice instead of a red `Load error`. (3) Both apps now use `isActionableJobAlertRow` (`credo-ui/shared/tours.ts`) so the `job-alert` glow only targets unread actionable job steps (never `Job assignment record` credential offers or read-only `workflow_update` notices), suppress the glow while a detail sheet is open, and call `dismissHighlight()` (`GuidedTour.tsx`) when opening an inbox item. Reaches: personal and org inbox on portal and phone. Excludes: purchase, school fee, collection plan, and payroll approval flows (their detail drawers and actions are unchanged). Covered by `tests/portal_step_proof_dialog.test.ts` and `tests/guided_tours.test.ts`.

- 2026-12-11 (arrival location and device permissions never hang the UI; both apps): (1) `credo-ui/shared/location.ts` fast-fails when browser geolocation permission is already denied (`navigator.permissions.query`) or device Location Services are off (`LOCATION_SERVICES_OFF`), tightens attempt timeouts (8 s precise / 10 s network), removes photo-only wording from shared location errors, and exports `readOptionalLocation` with a hard JS timeout guard (used by `TimePanels.tsx` clock-in/out and `evidenceHash.ts` photo stamping so neither can hang when location is off). (2) `credo-ui/mobile/lib/nativePermissions.ts` guards plugin `read`/`ask` calls with timeouts, returns `false` immediately if `PermissionExplainHost` is not mounted, raises `PermissionExplainHost` to `zIndex={2600}` so it never hides behind an open arrival/job `BottomSheet`, and exports `readDeviceLocation` (Capacitor `Geolocation` on native, browser geolocation on web). (3) Both arrival screens (`WorkerJobSteps.tsx` on portal, `finance.tsx` on phone) show live inline locating status (`locationAttemptWords`) and clear inline permission/location-off errors instead of silently spinning or swallowing errors. (4) `LiveJobPhoto.tsx` guards `getUserMedia` with a 15 s timeout and plain camera-permission errors; `QrScanner.tsx` runs `ensureAppPermission("camera")` before `BarcodeScanner.scan()`. Reaches: field job arrival, on-site check, evidence photos, QR scan, and staff time clock on portal and phone. Excludes: purchase, school fee, collection plan, and payroll approval flows. Covered by `tests/location_fix.test.ts` and `credo-ui/mobile/lib/nativePermissions.test.ts`.

- 2026-12-11 (Inbox pinned Running Jobs strip with stage stepper + focused tabs; both apps): replaces the mixed "All kinds" catch-all tab in Inbox on both phone (`credo-ui/mobile/pages/inbox.tsx`) and portal (`credo-ui/portal/components/requests/RequestWorkspace.tsx`, `mode === 'inbox'`) with mutually distinct focused tabs (`Jobs`, `Requests`, `Cards & receipts`, `Updates`, plus `Archived` only when archived items exist; legacy `?filter=` params map cleanly via `focusedInboxTabFromParam`, and `defaultInboxTab` opens on `Jobs` when running jobs or job items exist). Mounts the shared `RunningJobsStrip` (`credo-ui/shared/inbox/RunningJobsStrip.tsx`) above the tabs whenever active running field jobs exist, built via `buildRunningJobCards` (`credo-ui/shared/inbox/runningJobs.ts`) + `feptStages` and enriched on both apps with `GET /workflows/runs/summaries` so every stage (done, current, upcoming) is visible at a glance with one-tap resume. Non-warning `workflow_update` notices file under `Updates` (`Done`) so completion notices never mix with active jobs or requests. Reaches: field jobs, requests, cards/receipts, and updates in Inbox on both apps. Excludes: the full org Requests ledger (`mode !== 'inbox'`, which keeps its category tabs and table/cards view unchanged). Covered by `tests/inbox_running_jobs.test.ts`.
- 2026-12-11 (combined on-site check persists before photos eagerly and never re-prompts after job start): (1) `FieldExecutionActions.checkpoint` (`site_inspection` / `risk_assessment`) now eagerly persists submitted `phase: 'before'` photos into `state.evidenceBefore` in the same step so before photos cannot be lost if a legacy `actionsSnapshot` pauses or retries before `field.capture_evidence`. (2) `FieldExecutionActions.captureEvidence` checks whether the phase's evidence is already recorded before throwing `WORKFLOW_PAUSE`, making re-entry idempotent. (3) `FieldExecutionActions.closeOnSiteCheckCards` closes any open `await_site_inspection`, `await_risk_assessment`, and `await_evidence_before` inbox cards once `evidenceBefore` is saved. (4) `ensureExecutableWorkflow` (`src/services/workflow/materialize.ts`) refreshes stale materialized FEPT rows in `workflows` even when no `workflow_templates` row shares the exact `id`. Reaches: field jobs (`field_execution_fept`) on API, portal, and phone. Excludes: purchase requests, payables, school fees, counter sales, collection plans, and payroll. Covered by `tests/fept_chain.test.ts`.
- 2026-12-11 (the step button and the Running jobs strip no longer go back to "before photos" or "After photos" once the job is past them; both apps): (1) `credo-ui/shared/fieldEvidence.ts` `beforePhotosTaken(output)` is true from the before photo, any later photo, or a job made with the checks first that has started; the phone `inferNextEvidencePhase` (`finance.tsx`) and the phone step page (`activity.tsx`) use it, so a job whose before photo is left out of a lighter job view no longer shows "Take before photos". (2) A concealed-work photo wait (`await_evidence_concealed`) is now part of "Job started" in `credo-ui/shared/inbox/runningJobs.ts` and in both `feptStages` copies (`financeStages.ts` ↔ `uxCopy.ts`): "Job started" stays the current step and receipts and after photos stay waiting, instead of jumping to "After photos". (3) Both `feptStages` copies give the steps outside the engine order (arrival, on-site check, receipts, work review, completion email, client invoice) a place in it, so the stepper no longer shows "Job created" as current for them. Field jobs only. Purchases, payables, school fees, counter sales, collections and payroll do not use these steps and are unchanged. Covered by `tests/inbox_running_jobs.test.ts`. `tests/job_workflow_alignment.test.ts` still has 6 billing-stage failures that were failing before this change.
- 2026-12-11 (the hidden-work photo is no longer worded like the before photos; both apps and the server): the optional extra photo for work that will be covered up (wiring, pipework) was called "Photo work before it is covered" and its checkbox "Require a photo before work is covered", so a job made with it ticked looked as if the before photos were asked for a second time. The before photos are only ever taken in the on-site check. The step is now "Photo the hidden work" everywhere (inbox card title `FieldExecutionActions`, `fieldJobCategory`, the worker button and dialog on the portal and the phone, `EvidenceCapture`, the job tour, the progress line "Hidden-work photo" in both `jobAuditTrail` copies, `stepRequiredLabel` in `financeStages.ts` ↔ `uxCopy.ts`, the waiting-for lines), and the checkbox on new jobs (portal `NewJobModal`, phone `finance.tsx` and `intake.tsx`) is "Also photograph hidden work" with the line "It is not the before photos: those are always part of the on-site check." Behaviour is unchanged: the step still appears only when `requireConcealedWorkPhoto` is on, which is off by default. Cards already sent keep the title they were sent with. Field jobs only; purchases, payables, school fees, counter sales, collections and payroll have no such step.
- 2026-12-11 (a local full-job walk found two more step mix-ups; both apps): (1) `stepRequiredLabel` answered "Confirm arrival" for a job still at the assigned stage even when it was waiting at the on-site check; a known worker pause now names the step (`financeStages.ts` ↔ `uxCopy.ts`). (2) In the Running jobs strip, the step the job is waiting on counted as done (after photos at the after-photos wait, "Closed by the worker" at the close wait); both `feptStages` copies now keep the waiting step current. New walk test in `tests/fept_chain.test.ts` drives one job with the hidden-work photo on through arrival, on-site check, receipts, hidden-work photo, after photos and the close, and checks the top action and the current step on the portal and the phone at every pause, and that the before photos are named once. Field jobs only. Not deployed yet at the time of writing.

- 2026-12-11 (who is close and free, the Brief tab, redone jobs, the Friday site report and Directions; both apps): (1) **Who is close and free.** `AssignmentSuggestionService` (`GET /api/platform/operations/assignment-suggestions`, managers only) ranks the team for a store site: free, busy (more than two other jobs that day) or away (leave, off sick, clocked out). Distance is measured from where the worker clocked in today (`attendance_entries.in_lat/in_lng`, one point, no live tracking), else from the nearest job they already have that day, else "Location unknown". The list sits inside `JobAssignSection` (new job form, reassign) on the website and the phone. A worker who clocks in without sharing a location can share it later from the clock (`TimeClock`); the first point stays. (2) **Brief tab** ("Job instructions and requirements"). The purchase order reader keeps Type, Model, problem, instructions and the materials the order asks for (`readLidlPurchaseOrder`, `materialsFromText`); `PUT /operations/jobs/{jobId}/brief` lets the office correct the list and tick "All materials provided". The tick never blocks giving the job out; the worker asks for more with Buy materials. `PoDocument.lines`, the HSS invoice flow and every other workflow are untouched. (3) **Redone jobs.** A repeat that the office confirms is booked as `<number>_2`, `_3` (`nextRedoReference` in `src/config/failedVisit.ts`, the old system's notation, which the Jobs list already marks as a repeat visit). `earlierVisits` (re-exported by both `jobAuditTrail` copies) lists the failed visits on the job and the earlier bookings at the same store; they show as "Earlier visits" under the Brief. `jobNumberOf` shows `1199_2` instead of the bare order number. (4) **Friday site report.** `WeeklySiteReportService`, hourly from `server.ts`: from Friday 14:00 local time (mailbox clock; UK time with no mailbox; catch-up on the weekend) each organisation gets one report per week, an email from the jobs mailbox to owners and admins (when the mailbox is signed in) and an inbox card (`job_attention_log`, scope week, kind `site_report` / `site_report_email`). Per site: completed, open, percent done, failed visits (`byStore.completedPercent` / `failed` in `JobRegisterService.report`, shown on the dashboard and the report). (5) **Directions.** `directionsUrl`, `geoUri`, `directionsHref` in `credo-ui/shared/location.ts`; the Directions button (`SiteDirections`) is on the running-job card, the job's Details tab on both apps and the arrival step on the phone. Flows reached: field jobs only (job intake, `OperationsRegisterController`, `JobRegisterService`, the Running jobs strip). Excluded: purchase requests, school fees, counter sales, collection plans and payroll (no site, no PO, no job number). Chain tests run: school fee, FEPT, request family, BusinessTransactionService, WorkflowCapabilitiesUi; `tests/job_workflow_alignment.test.ts` still has its 6 earlier client-invoice failures.

- 2026-12-11 (closing a job on the phone, the card steps in Running jobs, the Home map and site names; both apps): (1) **Close goes to the summary.** `signOffStaysOnJob` (`credo-ui/shared/jobActivity.ts`) now also reads the person's role from the organisation session (`orgRoleOfToken`). An owner, admin, manager, dispatcher, accountant or finance user stays on the job; the worker who did it (or anyone with a one-job pass) is taken to their activity summary (`/activity?lens=personal&ref=`). The phone `present.tsx` now does this for `field-signoff` (the job close), and for `field-payout` and `workflow-step` when the person does not stay; before, only the portal did. (2) **Two card steps in Running jobs.** "Job assignment card accepted" follows Assigned and "Job completion card accepted" follows Acknowledged; "waiting to be accepted" is shown on hold and never becomes the current step. They come from `GET /api/platform/operations/jobs/record-states` (`JobRecordStateService`, reads the offers; managers see every job, others only their own), joined in `buildRunningJobCards`, so the mirrored `feptStages` are unchanged. Inbox strip on both apps. (3) **Home map.** `TodayJobsMap` is back near the top of the Jobs overview for owners, admins, managers and dispatchers, titled "Where the work is", with "All open jobs" (default) and "Booked for today" (`GET /map/today?scope=open|today`, `POST /map/today/geocode` body `scope`). Pins carry the day and the stage; the map frames the main group of sites, so one test job abroad does not shrink them. Address sharing still needs the manager's consent. (4) **Site names are right.** Store cards and the store name on a job were taking the email sender (a person or an address, e.g. "pav.tanday@lidl.co.uk") as the site. `siteNameOf` (`JobRegisterService`) now uses the town from the job's own address; an imported record keeps its own site name unless it is an address. Flows reached: field jobs (Home, Running jobs, phone close), plus every staff-card step that uses `workflow-step` or `field-payout` for who stays on the page. Excluded and unchanged: purchase requests, school fees, counter sales, collection plans and payroll cards (they do not use the job strip, the map or the job close). Covered by `tests/job_activity.test.ts`, `tests/inbox_running_jobs.test.ts`, `JobRegister.spec.ts`. `tests/job_activity.test.ts` now expects the 15 s sign-off delay (changed in f9ecb5fe; the old test still said 6 s).
- 2026-12-11 (proximity clock-in and assignee dropdown; both apps): (1) **Clock-in uses the same location path as arrival.** `readClockLocation` in `credo-ui/shared/location.ts` asks through Capacitor Geolocation on the phone and the browser precise-then-network stack on the website (same attempts as job photos). `TimePanels` clock-in/out uses it; the separate "Share my location" button is gone. If the first clock-in had no point, Home silently retries once and fills `attendance_entries.in_lat/in_lng` via the existing `POST clock-in`. Clock-in still never blocks when location is refused. (2) **Who goes out is one proximity dropdown.** `AssigneePicker` replaces the generic Select + "Who is close and free" sidecar on New Job (portal `NewJobModal`, phone `finance.tsx`), reassign (`JobAssignSection`), intake booking (`IncomingJobs`, including manual PO / mailbox jobs), and failed-visit rebook (`FailedVisitPanel`). Options are ordered free → busy → away then nearer first from `GET …/assignment-suggestions`; without a store or address the alpha team list stays and a line asks for the address. Flows reached: field jobs and staff time clock on portal and phone. Excluded and unchanged: purchase requests, school fees, counter sales, collection plans and payroll. Covered by `tests/location_fix.test.ts` and `tests/assignee_picker.test.ts`.
- 2026-12-11 (clock-in needs location; assign is the styled proximity list; both apps): (1) **Phone clock-in requires a location.** `AttendanceService.clockIn` with `source: 'phone'` refuses without lat/lng ("Allow location to clock in."). `TimePanels` calls `readClockLocation` first and does not POST until there is a fix; old open entries without a point show **Allow location to finish clock-in**. Job arrival and manager entries stay as they were; clock-out stays optional. (2) **Who goes out is the styled proximity list**, not a plain Select. `AssigneePicker` opens a sheet (phone) or dialog (portal) with Free / Busy / Away badges and distance lines; inside job reassign it is `inline`. Wired on New Job, reassign, intake book and failed-visit rebook. Flows reached: staff time clock and field-job assignment on portal and phone. Excluded: purchase, school fee, sales, collection, payroll. Covered by `Attendance.spec.ts`, `tests/location_fix.test.ts`, `tests/assignee_picker.test.ts`.
- 2026-12-11 (New job helpers and placeholders cleaned up; both apps): shared `NEW_JOB_COPY` (`credo-ui/shared/operations/newJobFormCopy.ts`) drives website `NewJobModal`, phone New job (`finance.tsx`), store/van on `JobScheduleFields`, payment plan labels, files/invoice helpers, and the hidden-work checkbox on intake. Duplicates removed (PPM explained twice; staff-card line in subtitle and footer; assignee help repeating the proximity list; long billing copy on phone and amount). Placeholders are examples only; helpers say one fact each. Flows reached: typed-in field jobs on portal and phone. Excluded: emailed/booked jobs, purchases, school fees, sales, collections, payroll.
- 2026-12-11 (Who goes out groups Free nearest first; worker Home Today Directions; both apps): (1) **Free / Busy / Away groups.** `AssigneePicker` keeps API order (`free → busy → away`, then nearer first from today's clock-in) and shows section headers so Free and close to the site lead; Busy never jumps Free. Reassign mounts the inline picker only while the Who-does-this-job sheet is open so distances are not frozen from an earlier load. (2) **Harare proximity.** A worker clocked in near Harare ranks first Free on a Harare job address (`AssignmentSuggestionService` + live check). Distance always uses **today's** clock-in even when Booked for is another day (New job often defaults to the next local morning while UTC is still yesterday); leave and jobs-that-day still use the job date; clocked-out counts as Away only on the job's day when that day is today. (3) **Today on worker Home.** `MyJobs` adds a Today block with `SiteDirections` (maps from the phone to the site) for booked-today jobs, or open assigned/active with a site when none are booked. Manager `TodayJobsMap` unchanged. Flows reached: field-job assign and worker Home on portal and phone. Excluded: purchases, school fees, sales, collections, payroll. Covered by `AssignmentSuggestionService.spec.ts` and `tests/assignee_picker.test.ts`.

- 2026-12-12 (soft clock-in and worker Going-there distance; both apps): (1) **Phone clock-in asks natively then proceeds.** `readClockLocation` still uses Capacitor’s system dialog (no explain sheet). `TimePanels` posts clock-in even when the fix is missing and shows an info line plus **Allow location to finish clock-in**; `AttendanceService.clockIn` no longer 400s without lat/lng for `source: 'phone'`. (2) **Going-there strip.** Shared `SiteGoingThere` + `siteDistanceFromDevice` (`siteCheck` + “Under 1 km away” / “N km away”) sits on worker Home **Today** (`NamedJobRow` with Directions), the phone open-job Details / arrival block, and the portal job Details tab—status stays on the row; no second section. Soft device read once per view; refused location still shows Directions. Flows reached: staff time clock and field-job Home / open job on portal and phone. Excluded: purchases, school fees, sales, collections, payroll; arrival “Check my location” confirm unchanged. Covered by `Attendance.spec.ts`, `tests/location_fix.test.ts`, `tests/assignee_picker.test.ts`.

- 2026-12-12 (store completion email after worker sign-off; field jobs): Worker staff-card close acknowledges the job (`ACKNOWLEDGED`). A store order (6+ digit PO/ref) then pauses at `await_attendance_report` for the Lidl **Contractor Attendance Report** email; that email is not a new job. Late noreply reports were previously dropped by `emailIsNotAJob` before matching; `importMessage` now files them via `fileAttendanceReport` (match by conversation or subject order digits) and `keepOnExisting` calls `noteAttendanceReport` so a paused run resumes. Sync also re-searches intakes linked to runs paused for the report (`catchUpAttendanceReports`). Non-store jobs waive the report. Flows reached: emailed field jobs. Excluded: purchases, school fees, sales, collections, payroll; manual New-job store POs are matched by PO digits via `findPausedStoreOrderByPo` / `applyCompletionEmail`. Owners/admins clear a stuck wait with `POST /workflows/runs/{runId}/completion-email` and `CompletionEmailPanel` on both apps (mark received or waive with a reason). Covered by `OperationsRegisterService.spec.ts` (late noreply), `tests/fept_chain.test.ts` (office mark/waive), `tests/assignee_picker.test.ts` (panel wiring).

- 2026-12-13 (proximity-first Who goes out, same-store boost, earlier-failure trail, reports polish; field jobs; both apps): (1) **Proximity ranks first.** `AssignmentSuggestionService` sorts by distance (unknown last), then already-at-this-store, then name. Free/Busy/Away stay on the row for decisions and do not set order, so a Busy worker already at the store can take another PO there. `AssigneePicker` is a flat “Who is close” list (no Free/Busy/Away section headers). (2) Soft materials warn on reassign, intake book and failed-visit rebook; HSS invoice goods feed Brief `requiredMaterials`. (3) Sibling `_N` jobs carry `lastFailedVisit` into Earlier visits; Details shows `LastFailedVisitHint`. (4) Home busiest stores include sites with completions (Done %). Flows reached: field-job assign, Brief, Earlier visits, Jobs Home report. Excluded: purchases, school fees, sales, collections, payroll. Covered by `AssignmentSuggestionService.spec.ts`, `RedoReference.spec.ts`, `tests/assignee_picker.test.ts`.

- 2026-12-17 (phone clock-in shows Android’s system location dialog; soft clock-in kept): Capgo WEB_ONLY builds were missing Capacitor Geolocation on the clock path (`new Function` dynamic import), so clock-in fell through to browser geolocation and never showed Android’s Allow dialog. The phone app now registers `setNativeClockLocationReader` from `_app` via `credo-ui/mobile/lib/clockLocation.ts` — real `import('@capacitor/geolocation')`, `requestPermissions` (system dialog only, no in-app explain sheet), then `getCurrentPosition`. Soft clock-in still posts without a point; **Allow location to finish clock-in** and the first miss use `lastClockLocationError` (permission vs GPS off) when known. Soft proximity reads that call `readClockLocation` get the same Cap path. Arrival / photos keep `ensureLocationPermission` + explain sheet. Flows reached: staff time clock and soft proximity on the phone; portal browser path unchanged. Excluded: purchases, school fees, sales, collections, payroll. Covered by `tests/location_fix.test.ts`.

- 2026-12-17 (clock-in Allow dialog: use Cap `getCurrentPosition` only): Cap 7 `checkPermissions` / `requestPermissions` throw `LOCATION_DISABLED` when the device Location switch is off, so Android never showed the runtime Allow dialog and soft clock-in only showed “Turn on location when you can…”. Clock path now calls `getCurrentPosition` only (Cap requests FINE+COARSE via `requestPermissionForAlias` first, per Android runtime location docs / WhatsApp-style). Cap plain `{ code, message }` rejects map through `locationErrorWords`. Soft clock-in kept. Flows reached: staff time clock and soft proximity on the phone. Excluded: arrival/photos explain sheet, purchases, school fees, sales, collections, payroll. Covered by `tests/location_fix.test.ts`.

- 2026-12-17 (**Credentis Guard** proprietary card + device MFA): Org policy G1/G2/G3 (`org_guard_policies`, Settings → Records on portal and phone). PIN login steps up when Device Guard / Card Guard is required or a login phone is enrolled; OTP only when `allowOtp` (lost-phone recovery or G2 bootstrap with no enrolled device — never G3). Lost-phone recovery with OTP off refuses at PIN and points to dual-admin wipe. OTP recovery issues a `guardReenrol` session scoped to Security / device enrol (`guard_reenrol_required`); Device Guard enrol clears it. Login device enrol seals other login keys + `session_version`. Card Guard phone path uses `pin_second_factor_card` (accepted in device-login start). Dual-admin recovery UI on the Guard settings card (both apps). Partner verification returns `assurance`. Flows reached: personal PIN sign-in, device enrol, Sign in with Credentis, org setup. Excluded: passkeys/WebAuthn/TOTP; EUDI non-custodial wallets; money step-up still uses existing device/card policies (same primitives, not yet renamed to Guard SKUs). Covered by `CredentisGuardService.spec.ts`, `SSIAuthService.loginSecondFactor.spec.ts`, `PersonalSessionPolicy.guardReenrol.spec.ts`.
- 2026-12-18 (Device Guard enroll 503 fix): Set `ANDROID_APP_CERT_SHA256` on Render API `srv-dc1nijec6qcc73bb6pe0` (colon-separated SHA-256 of the release keystore, matching both `AndroidKeyAttestation` and `/.well-known/assetlinks.json`), added a startup warning in `src/server.ts` when missing, and updated `credo-ui/shared/requestError.ts` so plain actionable 503 notices are shown on portal and phone instead of "The server is not reachable right now." Opaque 5xx internals remain hidden. Flows reached: all API requests using `friendlyRequestError` on portal and phone (enroll, login, jobs, finance). Excluded: none. Covered by `credo-ui/mobile/lib/requestError.test.ts`.
- 2026-12-18 (website sign-in with the wallet on the same phone): the portal login (`credo-ui/portal/pages/auth/login.tsx`) kept polling only until the first failed request; a phone browser freezes the tab while the wallet app approves, so the poll died and the approved sign-in was never collected. Polling now keeps going through dropped connections and 5xx (stops only on a real 4xx refusal or the 5-minute lifetime) and checks at once when the tab is visible or focused again. The wallet's `device-login` screen now returns to the browser by itself after approval (`App.minimizeApp`) and has a **Back to the website** button. Flows reached: portal PIN + Device Guard / Card Guard step-up and Sign in with wallet (QR or same-phone link). Phone-only screen by design: `device-login` (the wallet side of a website sign-in). Excluded: partner/OIDC sign-in pages (they have their own poll).
- 2026-12-18 (Device Guard only when turned on; per-device website sign-in; one spinner per action): An enrolled phone no longer forces a second step at every PIN sign-in. `CredentisGuardService.challengeAfterPin` steps up only for an organisation's G2/G3 or the person's own **Require my phone at every sign-in** (migration 186, `ssi_users.require_device_signin`, `PUT /api/wallet/auth/device-guard`, off by default, cleared by `DeviceTrustService.revoke` when the last sign-in phone goes). Wallet-card sign-in (`SSIAuthService.requireEnrolledDevice`) follows the same rule (`deviceGuardRequiredForWallet`). OTP is still not a bypass when a phone is enrolled. Sign-in and security has the same order on both apps: title, How you sign in, one PIN card (the phone's "Forgot it? Set a new one with this phone" sits inside it, no second reset card), the phone section with the new switch (locked on when the organisation requires it), then Your phones (Mantine list, `Modal` confirm). The website shows the phone protections read-only plus the switch. Security steps left the getting-started path on the phone; Home's "Secure your account" card is the one place, worded as optional. Portal login: a computer sees only the QR code; a phone browser sees **Open the app** first with **Show QR code instead**; the poll is `silentProgress`. Busy state: `useBusyAction` / `busyGate` (`credo-ui/shared/state/actionRules.ts`) gives each button its own spinner; the header bar counts reads only (`countsForProgress`, `useIsMutating` dropped on both apps). Applied to both login pages, the portal worker steps and the phone job receipts step (Add receipts / Use the purchase receipts / No materials bought), `EvidenceCapture`, `JobBoard` (Book / Take off the calendar), Guard recovery (Start / Confirm), van day check, completion email, and both `RequestSheet` twins. Flows reached: personal PIN sign-in, wallet-card sign-in, website phone sign-in, field-job evidence and receipts, job booking, requests. Excluded: org Guard levels and dual-admin recovery (unchanged); money step-up (`ProofVcPolicyService` device trust, unchanged); `FailedVisitPanel` (its two buttons never show together). Laptop biometrics (passkeys/WebAuthn) are the next Guard step, not built. Covered by `CredentisGuardService.spec.ts`, `SSIAuthService.loginSecondFactor.spec.ts`, `credo-ui/shared/state/actionRules.test.ts`, `tests/member_invite.test.ts`.
