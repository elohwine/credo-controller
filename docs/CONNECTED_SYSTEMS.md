# Connected systems

> **LDK iFacilities (SGK edition), 2026-11-29:** this edition has no Connected systems page. SGK keeps
> its books in Xero and its staff in SenseHR, and reads the jobs mailbox, all on **Integrations**
> (`/integrations`, both apps). Sign-in partners, records sent from the organisation's own software and
> Zoho Books with fiscal receipts are switched off here (`EDITION_HAS_PARTNER_SYSTEMS = false`,
> `EDITION_CONNECTED_PROVIDERS = ['native', 'xero', 'sensehr']` in `src/config/productEdition.ts`); the old
> addresses open Integrations. The multi-organisation platform keeps everything below unchanged.

Organisations keep their own software: accounting, HR, school management, a learning system or a
shop. Credentis does not replace it. A **connected system** is that software holding a Credentis
client ID and secret, so it can:

- **sign people in** with their Credentis wallet (see the partner verification API), and/or
- **send records** the organisation defines into people's wallets, where they hold them as
  verifiable credentials.

An organisation that runs everything in its own software can be "integration only": it needs no
internal work areas in Credentis, just its identity, record types and a way to send records.

There are three ways to send records, all checked against the same record types and recipients:

1. **API**: a connected system calls `POST /api/partner/v1/records` (below).
2. **File**: an owner or admin uploads a CSV or JSON export from any software (see
   [Upload a file](#upload-a-file)). No integration work needed.
3. **By hand**: a single offer from the portal's credential operations.

## Set up (owner or admin)

Portal → **Connected systems**.

1. **Add record type.** Name it (e.g. _Training certificate_) and list its fields. Each field has a
   label people see, the key your system sends, a type (`text`, `number`, `date` as `YYYY-MM-DD`,
   `yes_no`) and whether it is required. The name becomes the `credentialType`
   (`TrainingCertificateRecord`).
   - Names that describe what Credentis issues itself (identity, authority, payments, receipts,
     invoices, tax) are refused.
   - **Change** publishes a new version. Records already sent keep their version.
   - **Retire** stops new sends. Records already in wallets stay valid. Adding the same name again
     continues its version numbers.
2. **Add system** → tick _Sends our records to people's wallets_ and choose who it may send to:

   - _Only members of this organisation_ (default), or
   - _Anyone with a Credentis wallet_ (customers, students, patients).

   Return addresses are only needed when the system also signs people in. What a system does is
   fixed once added; add another system for a different job.

3. Copy the client ID and secret. The secret is shown once; **New secret** replaces it.

Record types also appear in **Manage records**, so staff can send one by hand.

API equivalents (organisation token, owner/admin):

| Method | Path                                                                                       |
| ------ | ------------------------------------------------------------------------------------------ |
| GET    | `/api/organizations/connected-systems/record-types?includeRetired=true`                    |
| POST   | `/api/organizations/connected-systems/record-types`                                        |
| PUT    | `/api/organizations/connected-systems/record-types/{credentialType}`                       |
| POST   | `/api/organizations/connected-systems/record-types/{credentialType}/retire`                |
| GET    | `/api/organizations/connected-systems/records?limit=50`                                    |
| POST   | `/api/organizations/partner-clients` with `operations: ["send_records"]`, `recipientScope` |

## Send a record (your system)

Authenticate with HTTP Basic (`client_id:client_secret`).

```bash
curl -u "$CLIENT_ID:$CLIENT_SECRET" https://api.example.com/api/partner/v1/records/types
```

```bash
curl -u "$CLIENT_ID:$CLIENT_SECRET" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: lms-cert-2025-000123' \
  -d '{
        "credentialType": "TrainingCertificateRecord",
        "recipient": { "phone": "0771234567" },
        "claims": { "course": "First aid", "completedOn": "2025-04-02", "score": 91 },
        "externalReference": "CERT-000123",
        "title": "First aid certificate",
        "message": "Your certificate from Skills Academy"
      }' \
  https://api.example.com/api/partner/v1/records
```

Response (`201` new, `200` repeat of the same key):

```json
{
  "id": "6f0c…",
  "status": "pending",
  "credentialType": "TrainingCertificateRecord",
  "recordTypeVersion": 1,
  "externalReference": "CERT-000123",
  "createdAt": "2025-04-02T09:00:00.000Z",
  "updatedAt": "2025-04-02T09:00:00.000Z",
  "acceptedAt": null,
  "expiresAt": "2025-05-02T09:00:00.000Z",
  "error": null
}
```

Check it later: `GET /api/partner/v1/records/{id}`.

| Status                               | Meaning                                            |
| ------------------------------------ | -------------------------------------------------- |
| `processing`                         | Being sent.                                        |
| `failed`                             | Not sent. Retry with the **same** Idempotency-Key. |
| `pending`                            | Waiting in the person's wallet.                    |
| `accepted`                           | The person holds the record.                       |
| `expired` / `withdrawn` / `resolved` | The offer ended without being accepted.            |

Responses never include the person's wallet or identifiers; keep your own `externalReference`.

### Idempotency

- `Idempotency-Key` is required: 8–128 of `A-Z a-z 0-9 . _ : -`. Use one key per logical record
  (e.g. your certificate number).
- The same key and the same body return the same record and never send twice (key order in
  JSON does not matter).
- The same key with a different body returns `409`.
- A `failed` send, or one interrupted for more than two minutes, is resumed by repeating the key.
  If the offer had already reached the wallet it is reused, not duplicated.
- Keys are scoped to the client.

### Errors

| Code | Cause                                                                                                                                                                |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400  | Missing key, unknown or retired `credentialType`, or claims that do not match the fields (missing required field, wrong type, unknown field, date not `YYYY-MM-DD`). |
| 401  | Wrong client ID or secret, or the system was turned off (`WWW-Authenticate: Basic`).                                                                                 |
| 403  | The system is not allowed to send records, or the organisation is not active.                                                                                        |
| 404  | Record not found for this system.                                                                                                                                    |
| 409  | Idempotency-Key reused for a different record.                                                                                                                       |
| 422  | The phone number has no Credentis wallet, or (members-only systems) is not an active member.                                                                         |

## Upload a file

For software with no API, or a spreadsheet. Portal → **Connected systems** → a record type →
**Upload a file**. **Download template** gives a CSV with the right columns.

- **Format**: CSV (comma or semicolon, quotes allowed, UTF-8 with or without BOM) or a JSON array
  of objects. Up to 500 rows and 1 MB per file.
- **Columns** are matched to fields by key or label, ignoring case, spaces and punctuation
  (`Course name`, `course_name` and `courseName` all match). Phone accepts `Phone`, `Mobile`,
  `Cell` or `MSISDN`; reference accepts `Reference`, `Ref`, `ID` or `Number`. Other columns are
  ignored and listed in the preview.
- **Values**: numbers may have thousands separators; yes/no accepts `yes/no/true/false/1/0`;
  dates may be `YYYY-MM-DD` or `DD/MM/YYYY`.
- **Preview first**: every row is checked (fields, phone, recipient) and nothing is sent until
  you press **Send**. Rows with problems are skipped and reported by row number.
- **Re-uploading is safe**: each row's key comes from its reference (or its contents when there is
  no reference), so the same row is never sent twice. A reference re-used with different details
  is refused.
- **Who can receive**: members of the organisation (default) or anyone with Credentis.
- Rows show as **File upload** in Recently sent, are signed by the organisation and audited as
  `connected_records_file_imported`.

API: `POST /api/organizations/connected-systems/record-types/{credentialType}/import/preview` and
`.../import`, body `{ content, format?: 'csv' | 'json', recipientScope? }`, owner or admin token.

## How it fits

- Clients are the existing `partner_clients` rows with `policy.operations`
  (`sign_in`, `send_records`, `discover`) and `policy.recipientScope`. Clients created earlier keep `sign_in`.
  Only sign-in clients are registered with Hydra, and send-only clients cannot use
  `/api/partner/v1/verifications`. A client with `discover` can call
  `POST /api/partner/v1/discovery/search` and gets the same public match as Discover,
  without a phone, an email or a tenant id. Sign-in is not required for that search,
  and a sign-in client does not receive `discover` unless it was registered with it.
- Record types live in `org_record_types` (migration 126). Each version has its own JSON schema,
  scoped to the organisation, and is registered with the organisation's issuer.
- A send is a row in `integration_record_requests` (unique per organisation, client and key) that
  goes through the same direct-offer path as Manage records: a `wallet_pending_offers` row
  (`source_type = connected_system_record`) and a `wallet.vc.offered` outbox event. Status is
  read from that wallet offer.
- Records are signed by the organisation's own DID, not the platform's. The offer goes through the
  organisation's own OpenID4VC issuer (`/oidc/issuer/<org issuer id>`), so the credential is signed
  inside the organisation's wallet. If that wallet cannot sign (no issuer, or the type's
  `issuerDid` is not in it), the send falls back to the platform issuer and logs a warning.
  The offer metadata records which one signed it: `signedBy: 'organisation' | 'platform'`.
  Manage records direct sends use the same path.
- Every type change and send is audited (`org_record_type_*`, `connected_record_sent`).

Tests: `tests/connected_systems.test.ts`.

## SGK edition: books and HR beside Xero and SenseHR (2026-11-25)

On the `sgk-jobs` branch Credentis keeps its own small ledger, matches bank statement lines, and
holds the HR basics SGK uses SenseHR for. Xero and SenseHR stay running during stage 1. Opening
balances come in as a trial-balance CSV from Xero; the VAT summary, journal, trial balance and
payroll inputs go out as CSV for the accountant or the payroll provider. Nothing is filed with HMRC
from Credentis yet.

### Who keeps what: connect before replacing (2026-11-25)

An organisation keeps Xero, SenseHR or Zoho Books and moves one job at a time to Credentis. Each job
(a "capability") has one holder:

| Area | Jobs | Holders |
| --- | --- | --- |
| Money | Customer invoices, Supplier bills, Bank matching, Statements and VAT | Kept here, Xero (Zoho Books for customer invoices, not on the SGK edition) |
| People | Staff records, Holiday and absence, Hours worked, Payroll | Kept here, SenseHR (Xero for payroll) |

- **The holder** is the owner's choice when they made one. Otherwise the first import from a system
  names it, a connected Zoho Books holds customer invoices, and anything else is "Kept here". An import
  never overwrites a choice the owner made. Payroll kept here carries the note "Pay runs here do not
  file with HMRC. Keep a recognised payroll product for that."
- **Invoices made outside, attached to a job.** The office can record in a field job's Client billing (on the job, or Edit on its Client invoice step) which provider made the invoice, its number (the External invoice ref) and, optionally, the PDF, at any time before the job is cancelled (`POST /api/workflows/runs/{runId}/client-invoice`, `clientInvoice` on the job, `source: manual`). With an amount it is a client receivable under Money in, marked `importedFrom` so it is not sent back to the provider. Providers come from the client-invoicing row of Who keeps what, so any provider added there is offered without a code change on the screens.
- **Invoices read from Xero land on the job (2026-12-07).** A Xero sales invoice brought in (file, Bring in from Xero, or the 15-minute read) that matches one field job run here is written on that job as its client invoice: `source: connected`, the provider, the number, and Xero's InvoiceID when the live link has it. No PDF is fetched yet; the office's own PDF stays the one in the evidence pack. A match is the invoice number already recorded on a job, then the job's reference, PO number or job history, then a job- or PO-like word in the reference or description. Two jobs that both fit are settled by the client name and total; if they still tie, the invoice goes under no job and the import row says which jobs it fits. If the office already recorded the same number, that record is linked (`source: connected`, the Xero id) and not written twice. If the office recorded a different number, theirs is kept and History says Xero has another number. When the job already has its bill here (a job bill, or any amount owed on the job), no second amount owed or pay link is added and the Xero invoice is linked to the job; a job without a bill gets the amount owed and pay link as before. The Client invoice step says "In Xero as INV-0042 · From Xero" or "In Xero as INV-0042 · Recorded by hand" on both apps (`invoiceSourceLabel`, `clientInvoiceStepLine`).
- **Record links.** Every imported row is linked: outside id (Xero invoice number, SenseHR employee
  number or email, absence key) to the record here (customer obligation, supplier bill, job history,
  employee, leave booking, absence). Each link is `linked` or `failed` with the last error and a count.
  A re-import finds the link and adds nothing.
- **Sync log.** Each import writes one run: system, job, file or live link, added, already there,
  problems, who ran it.
- **Adapters.** The importers read `AccountsAdapter` / `PeopleAdapter` (`src/integrations/connected/`).
  `xeroFile` and `senseHrFile` read today's exports. A live Xero link (`xeroApi`) and a live SenseHR
  link (`senseHrApi`) return the same shapes and go through the same rules, links and log.

Where it lives: `src/config/connectedCapabilities.ts` (jobs, holders, labels),
`ConnectedCapabilityService`, migration 172 (`org_capability_providers`, `external_record_links`,
`connected_sync_runs`).

| Method | Path | Who |
| --- | --- | --- |
| GET | `/api/finance/ledger/connected` | books roles |
| PUT | `/api/finance/ledger/connected/{capability}` body `{ provider }` | owner or admin |
| GET | `/api/hr/connected` | people roles |
| PUT | `/api/hr/connected/{capability}` body `{ provider }` | owner or admin |

Each GET returns `{ routes }`: job, holder, file or live link, linked and failed records, last import,
the holders an owner can choose, and a note.

A live link (2026-11-25), beside the file import:

| Method | Path | Who |
| --- | --- | --- |
| GET | `/api/connections/xero` | books roles. Status only: no token. |
| POST | `/api/connections/xero/start` | owner or admin. Returns the Xero sign-in address. |
| GET | `/api/connections/xero/callback` | Xero's browser redirect. No session. |
| DELETE | `/api/connections/xero` | owner or admin. |
| POST | `/api/connections/xero/import` | books roles. Body `{ kind: "xero_invoices" or "xero_bills", preview? }`. Same result as the file import. |
| GET | `/api/connections/sensehr` | people roles. Status only: no API key. |
| POST | `/api/connections/sensehr` | owner or admin. Body `{ apiKey, employeesUrl, absencesUrl }`. |
| DELETE | `/api/connections/sensehr` | owner or admin. |
| POST | `/api/connections/sensehr/import` | people roles. Body `{ kind: "sensehr_staff" or "sensehr_absence", preview? }`. |

Both apps show this on their own Integrations page (`/integrations` on the website and on the phone), not inside Books.
The page is a grid of cards, one per system, each with a health word (Healthy, Needs attention, Not connected, Not set up),
one line, and the actions for that system. Summary counts sit above the cards. The cards are Xero, SenseHR and the
Microsoft 365 mailbox. A card does not open another section. Under the cards, one "Who keeps what" list says which job
each system still holds. Books → Accounts stays the chart, the opening balances and the file import. People → Bring in
from SenseHR keeps the file import and points here for the live link. Owners and admins change the holder (a bottom sheet
on the phone) and connect or disconnect. Anyone who can open the books can bring records in once Xero is connected. The
key and the token are never shown. After Xero approves, the browser returns to Integrations on the website (`/integrations`).
The website's Organisation menu and the phone's Settings and Money menu open the page. Organisation setup → Connect
payment (`/organization/integrations`) is how a customer pays; it is a different screen.

Xero needs `XERO_CLIENT_ID`, `XERO_CLIENT_SECRET` and `XERO_REDIRECT_URI` on the server (the redirect is
`GET /api/connections/xero/callback`). Until those are set, Connect Xero says the server is not configured
and the CSV import still works. SenseHR does not use a server secret: the owner pastes the API key and the
two endpoint addresses SenseHR issued (Employee Core Data and Calendar Events, both under
`https://api.automate.sensewp.com/package/http/endpoint/`). Any other address is refused. Working events
such as overtime are left out, and sickness reasons are not stored. Tokens and keys live in
`org_external_connections` (migration 173), separate from the Zoho Books connection.

**One app for the platform, one connection per organisation (2026-11-25).** The Xero (and Zoho, QuickBooks) app is
registered once by the platform owner; its client ID and secret are server settings. Each organisation's owner
then presses Connect, signs in to their own Xero, and the token that comes back is stored against that
organisation only. Organisations do not create apps. Rules that follow from the vendors:

| System | What the platform registers once | What each organisation does | Limits to plan for |
| --- | --- | --- | --- |
| Xero | One web app at developer.xero.com. Apps created from 2 March 2026 use granular scopes only. Connect asks for `accounting.invoices`, `accounting.payments` and `accounting.contacts` (read and write). A connection made before that can still bring records in; sending needs a reconnect. | Owner presses Connect and approves. | Starter tier: 5 organisations, 1,000 calls a day. Core (AUD 35 a month): 50 organisations, 5,000 calls a day. Plus (1,000) needs app certification. One organisation can connect at most 2 uncertified apps. 60 calls a minute and 5 at once, per organisation. |
| Zoho Books | One Server-based Application in the Zoho API Console, with Multi DC on for every region customers use (UK is `accounts.zoho.uk`). | Owner presses Connect and approves. | A Self Client only reaches the account that made it. Use the Server-based type. |
| QuickBooks Online | One app. Development keys reach sandbox companies only; production keys need Intuit's app assessment, even for an unlisted app. | Owner presses Connect and approves. | Production keys are a separate approval. |
| SenseHR | Nothing. There is no platform app. | The organisation's admin gets the API key and the two endpoint addresses from SenseHR (Elite or Enterprise plan) and an owner pastes them in. | The key belongs to that organisation and cannot be reused for another. |

### Connect, operate, take over (2026-11-26)

Connect before replacing. Operate before migrating. Move a job onto Credentis only when that is worth it.
This is organisation infrastructure, not an SGK-only path: any organisation that already pays for Xero,
Zoho Books, QuickBooks or SenseHR keeps it and moves one job at a time.

Connect is the first stage of the wider loop in [The Credo flywheel](./CREDO_FLYWHEEL.md). The event
record (`work_events`) already keeps a step and money posted here when nothing is connected. A file
brought in, a send and a read-back add a row when they happen. The sync log still keeps the run counts.

Four phases:

| Phase | What happens |
| --- | --- |
| Connect | The organisation links the system it already has. Records can be brought in. Nothing is sent yet. This is what is on the screen today. |
| Operate | Work runs here (the job, the purchase, the fee). The invoice or bill is sent to the holder, and payments made there come back. The holder stays the books. Built for Xero (below); Zoho and QuickBooks follow the same shape. |
| Take over | The owner moves one job to "Kept here" at a period end: open items are listed, the opening trial balance is imported, and the totals are checked before sending stops. Links stay readable. |
| Consolidate | Exports of every record and its links, so an organisation can leave. Not built yet. |

Who owns what while Xero holds the books:

| Record | Who runs it | Who keeps the record |
| --- | --- | --- |
| The job, the purchase approval, the staff | Credentis | Credentis |
| The customer invoice and the supplier bill | Started here, sent to Xero | Xero, until the owner takes that job over |
| A payment | Either side: one taken here is sent, one made in Xero comes back | The holder |
| Bank matching and payroll | The holder | The holder. Payroll kept here still goes out as CSV. |

One owner per record. Once an invoice or bill has been sent, its amount is not edited on both sides. A change is a cancel here, which voids it there, and a new record. A payment is recorded by allocating it, never by rewriting the invoice.

**What others do, and what was taken from it.**

- Field-service products push one way and pull payments back. [Fergus](https://fergus.com/integrations/xero) sends approved invoices and supplier bills to Xero and marks them paid when Xero is reconciled. [Jobber](https://www.getjobber.com/features/quickbooks-online-integration/) pushes clients, invoices, payments and timesheets into QuickBooks and refuses edits the other way, because two-way sync creates duplicates. Tradify and Simpro sync both ways; that is more flexible and more fragile, so it is not the first build.
- Bookkeepers treat a sync as a transfer, not a control. A monthly check is still needed: bank to books, card fees booked rather than netted, and revenue here against revenue there ([field service to QuickBooks](https://adbookkeepers.com/resources/field-service-software-to-quickbooks)).
- Unified accounting APIs (Apideck, Merge, Codat, Rutter) agree on three habits: every create carries an idempotency key, a paid invoice is settled by a payment and never by editing it, and reading runs as a first fill, then changes since the last read, then a periodic full check. A webhook only says "something changed"; the record is fetched.
- [Xero](https://developer.xero.com/documentation/guides/oauth2/scopes) accepts an `Idempotency-Key` of up to 128 characters, signs webhooks with HMAC-SHA256 (`x-xero-signature`, answer within 5 seconds or the webhook is disabled after 24 hours), and limits each organisation to 60 calls a minute, 5,000 a day (1,000 on Starter) and 5 at once.
- Modular products such as [Odoo](https://flectic.com/learn/odoo-rollout-strategy) start with the operational app, keep the ledger outside, and move the ledger only at a period end using opening balances and open items rather than years of history.

**Risks and the answer to each.**

| Risk | Answer |
| --- | --- |
| A retry creates a second invoice | The outbox dedupe key is the `Idempotency-Key`. Xero returns the first result. |
| Xero is down or busy (429) | The outbox retries. After five tries, or a refusal, the row is `failed` with the reason and can be tried again. |
| Both sides edit the same record | One owner. Amounts change by a void and a new record. |
| The two sides drift | A nightly reconcile reads every linked record still open here and logs a difference. It does not rewrite either side. |
| Vendor limits and cost | One platform app. Starter holds 5 organisations; Core holds 50. Count connections and calls before adding organisations. |
| Take-over leaves a gap | Period-end check: open items, the trial-balance import that already exists, totals that match. Not built yet. |
| Lock-in | Record links are stored, and an export of records plus links is on the roadmap. Not built yet. |

**Sending (Xero, 2026-11-26).** Nothing is sent until an owner turns it on and names the first day (`send_from`). A connection approved before the write scopes existed reports `canSend: false` and must be reconnected. Only the job's holder receives a record: customer invoices when Xero holds customer invoicing, supplier bills when Xero holds supplier bills. What is sent, by the record and not the screen: receivables of a field job, a counter sale, a school fee or a collection plan; a supplier bill (`ap_invoice`). Payroll, payouts, expense claims and advances are not sent. A record brought in from Xero is never sent back. Payments taken here are sent only when a Xero bank account code is set; payments made in Xero come back through the existing payment path, keyed on Xero's payment id, so they apply once. A Xero payment reduces what is owed here (it is allocated to the amount owed); it does not yet mark the pay link paid.

Where it lives: migration 174 (`connected_sending_settings`, `connected_link_state`, `connected_send_items`), `ConnectedSendingRules` (queued beside the journal from `BusinessTransactionService.queueLedger`), `ConnectedPushService` (`connected.push`), `ConnectedPullService` (`connected.pull`: the webhook, a changes-since read every 15 minutes with 15 minutes of overlap, and the nightly reconcile). `XERO_WEBHOOK_KEY` is the webhook signing key.

**Reading (2026-12-07).** The read runs for every organisation with a live Xero link, whether or not sending is on. Linked records get their payments and voids as above. A sales invoice not linked here yet goes through the same importer as `POST /api/connections/xero/import` (`AccountsImportService.commit`), so it lands on its job and in Money in by the same rules. Drafts and voided invoices are left out. Bills not linked here are read and left alone. The first read of an organisation that never sent covers invoices changed in the last 30 days (or since `send_from` when one is set); later reads go from the last read.

| Method | Path | Who |
| --- | --- | --- |
| GET | `/api/connections/xero` | books roles. Now also `canSend`. |
| GET | `/api/connections/xero/sending` | books roles. On or off, where records land, sent, waiting, failed with the reason. |
| PUT | `/api/connections/xero/sending` | owner or admin. Body `{ on, sendFrom, salesAccount, purchaseAccount, salesTaxType, purchaseTaxType, paymentAccount }`. |
| POST | `/api/connections/xero/sending/{itemId}/retry` | books roles. The same key, so it cannot land twice. |
| GET | `/api/connections/xero/records?obligationIds=` | books roles. Number and state (`sent`, `waiting`, `failed`, `paid`, `voided`) for the timeline line. |
| POST | `/api/connections/xero/webhook` | Xero. No session. A bad signature is 401. |

Each "Who keeps what" route also carries `sent`, `waiting` and `sendFailed` once sending has ever been turned on. Both apps show those on Integrations, in the Xero card, with a "How invoices land in Xero" sheet, Try again on a failed row, and "Connect Xero again" when the connection cannot send. A bring-in check names the first few rows that have a problem. Money in, Money out and a job's related work add "In Xero as INV-0042 · Paid" when a record was sent.

**Still to build, in this order.** Zoho Books as a reader and writer on the same layer (the connection in `BooksFiscalService` already exists). QuickBooks, from the fiscalisation project's connect and callback, once Intuit production keys exist. A daily SenseHR pull of staff and absence; leave stays approved in SenseHR while SenseHR holds it. The take-over check. The export of records and links.

Not built: HMRC VAT and CIS filing. Payroll kept here still goes out as CSV for a recognised payroll product.

## Accounts packages (2026-11-10)

Zoho Books and ZIMRA fiscalisation are capabilities of this platform. They are not a post from the neighbouring fiscalisation app, and that app is not called.

- **Zoho Books** is connected by an owner or admin under Connected systems → Books and tax receipts. The server holds `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET` and `ZOHO_REDIRECT_URI` (the redirect is `POST` start, then Zoho returns to `GET /api/organizations/books-fiscal/zoho/callback`). The client in `src/integrations/fiscal/zoho.ts` is this platform's copy of the same Books calls: issued invoices and credit notes, contacts for the phone, drafts and voids refused.
- **Fiscalisation** is a device on the organisation (`org_fiscal_devices`). A simulator device signs and accepts a receipt locally. A test or production device registers with ZIMRA FDMS and submits there (`src/integrations/fiscal/fdms`). Opening and closing the fiscal day, and fiscalising one imported document, happen on `POST /api/organizations/books-fiscal/...`.
- After a receipt is accepted, Credentis offers a **Customer bill** card (`CustomerBillRecord`) when the invoice has a phone and that record type exists, with `documentNumber`, `issuedOn`, `currency`, `total`, `fiscalReceipt` and `checkLink`. A missing phone or a missing record type does not undo the fiscal receipt.
- A file upload and `POST /api/partner/v1/records` still work for any other package. QuickBooks Online and Sage Pastel Partner are not connected yet. Pastel Partner still has no public REST API.

The card is a copy the customer can hold. The fiscal receipt is a separate record. Neither one writes the lines back into the books.

## Accounts packages (2026-11-05)

The send path above is ready for an organisation that already keeps its books elsewhere. Credentis does not log into that package and wait for another app to post a summary. The organisation connects the package here, or uploads a file. The person accepts the card into their wallet. The books stay the system of record.

What works today, with no new connector:

- A file export. Portal → Connected systems → the record type → Upload a file. CSV or JSON, preview, then send. Re-uploading the same document number does not send a second card.
- A direct call. `POST /api/partner/v1/records` with HTTP Basic, an `Idempotency-Key` equal to the document id in the books, `recipient.phone`, and `externalReference` set to the document number.
- The customer must already have a Credentis wallet on that phone. Otherwise the call returns 422. A members-only system can only send to staff.
- At most 20 fields, so the card carries the summary (number, date, currency, total, and the fiscal receipt number once there is one). The lines stay in the books.
- The record type's name must not contain the words invoice, receipt, payment, tax or fiscal. Those words are reserved so an organisation-defined card is not mistaken for one the platform issued itself (`OrgRecordTypeService`). Call the type "Customer bill". The document number still goes in a field.

What is not built, and should not be copied into this repository yet:

| Package | How an organisation connects | First step here |
| --- | --- | --- |
| Zoho Books | Connected in this platform. OAuth, then list and import issued invoices and credit notes (`src/integrations/fiscal/zoho.ts`). | Live. Connected systems → Books and tax receipts. |
| QuickBooks Online | Cloud. OAuth, webhooks for a new invoice or credit memo, or a CSV export. Intuit does not let you point a webhook at an arbitrary URL without an app, so a bridge (the same shape as the Zoho one) is required. | Second. Same summary card. Do not start it before Zoho, and do not assume a Zimbabwe company is on QuickBooks. |
| Sage 50cloud Pastel Partner | The desktop product used in South Africa and Zimbabwe. No public REST API. Sage's own community answer is the Pastel Partner SDK, a Windows library licensed per version ([SDK download](https://root.pastel.co.za/Software-Development-Kit-SDK/Download.asp), [community thread](https://communityhub.sage.com/za/sage-50-pastel/f/general-discussion/217577/sage-50-cloud-pastel-partner-rest-api)). | A CSV export through Upload a file. A live link means a program sitting next to the company file. That is a later project. |
| Sage Business Cloud Accounting | A different Sage product, with a REST API for sales invoices. Not the same as Pastel Partner. | Same shape as Zoho, only if a customer is actually on it. |

The card is a copy the customer can hold and that "Check a record" can confirm. Fiscal submission is this platform's fiscal device, not a call to another app.
