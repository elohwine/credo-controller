SGK construction company is a maintenance company. So what happens is we get jobs from the client and how the client send the jobs is either by email or by purchase orders, yeah? Right, so when we get the purchase order, the system, we have got to go into the system, generate a job card using that purchase order. Right? And these pictures, what does it tell? They come with pictures, you know, the description one is doing. So that job card, when it's created, we schedule our teams to say, okay, if I, you know, there's a PO, we allocate that to Farai or burn or add more to do certain jobs. Okay? Then from there, when they do the job, when they tend to go to the shop or to the house or wherever, where they need to do the job, they take pictures before, after. When they buy materials, they will attach the receipts. When they complete the job, they will close it and that job will go straight to the office. if we can have emails integrated into this and have a section for job cards and then you can attach the email and the documents, then you always have the chain of that as well, along with obviously having the statuses and the upload at the end.

I'll help you build a comprehensive job management system for SGK construction company. This will track the entire lifecycle from purchase order to job completion, with team assignments, photo uploads, receipts, and email integration.

Let me start by setting up the Supabase integration which will be essential for storing jobs, documents, team data, and file uploads.

I'll help you build this job management system for SGK construction company.

For a system like this that needs to track jobs, store documents, manage team assignments, and handle file uploads (photos, receipts, emails), you'll need database storage and file management capabilities.

Would you like to connect to Supabase? This will enable:

Persistent storage for purchase orders, job cards, and team assignments
File storage for photos (before/after), receipts, and email attachments
Real-time status updates as teams work on jobs
Secure data management for your job tracking workflow
Note: Make is designed for prototyping and development. It's not intended for collecting PII (personally identifiable information) or securing highly sensitive business data in production.

Let me present the connection modal:


Once you've connected your Supabase project, I'll build the complete job management system with all the features you described - from purchase order intake to job completion and documentation.


No problem! I'll build a fully functional job management system with mock data so you can see how it works. You can connect Supabase later if you want to persist the data.

Let me create the complete system with:

Purchase order intake and job card generation
Team assignment (Farai, Burn, and others)
Status tracking workflow
Before/after photo uploads
Receipt attachments
Email integration simulation
Job completion and documentation
I've built a complete job management system for SGK Construction with all the features you requested. Here's what the system includes:

Full Job Lifecycle:

Create Job Cards from purchase orders with email/document attachments
Assign jobs to team members (Farai, Burn, Admore, John, Sarah) with scheduled dates
Status workflow: Pending → Assigned → In Progress → Completed
Photo management: Upload before/after photos at the job site
Receipt tracking: Attach material purchase receipts
Job completion: Automatically closes and sends to office when marked complete
Three main sections:

Job Cards - View all jobs with filtering by status, assign to team, view details
Create Job - Generate new job cards from purchase orders with document attachments
Team Management - See workload distribution and active jobs per team member
The system uses localStorage to persist data between sessions. When you're ready to add database storage, file uploads, and multi-user access, you can connect Supabase.

2026-12-04 — How a job closes now: the worker (or the person named to sign off) signs the job off on the phone. A store purchase order then waits for the contractor attendance report: the worker scans the QR code printed on the PO (shown under the job's photos in the app), fills in the store's form, and the store emails the report. When it is filed on the job, the client is billed and the job closes. Jobs without a store order close after sign-off. See `docs/WORKFLOW_ALIGNMENT.md`.

2026-12-07 — The worker closes the job, with their staff card, before the completion email. The sign-off names the assigned worker (or says "Not assigned"); an owner or admin cannot close it for them. Before the close the worker completes the contractor attendance report: the close step shows the purchase order's QR code as a picture, "Open the form here" for a web address, and a tick, "I have completed the contractor attendance report." The close stays disabled until it is ticked. Site inspection, safety check and before photos are one step, "On-site check". The list is now: Job created, Assigned, Arrived on site, On-site check, Job started, Receipts for materials, After photos, Closed by the worker (staff card), Completion email (attendance report), Client invoice, Worker payout, Payout receipt issued, Job closed. See `docs/WORKFLOW_ALIGNMENT.md`. The code image, Open the form here and the tick are the body of that close step in the Progress list (current step only), the same on the website and the phone.

2026-12-09 — The close card (the QR code from the purchase order, the order, Open the form here, the code to copy, the tick and the staff-card close) shows at the top of the job under Next step and again as the body of the sign-off row, "Closed by the worker (staff card)", on the website and the phone. It shows only while the job waits at the close. Ticking opens the staff card at once, so the worker never scrolls to tick and back up to close. See `docs/WORKFLOW_ALIGNMENT.md`.

2026-12-09 — The close card, Client billing, the New job invoice, Who does this job and resolving a safety issue open from one button, in a dialog, on the website and the phone. Every staff-card share screen now starts with who receives the details (the organisation's name) and what it is for. See `docs/WORKFLOW_ALIGNMENT.md`.

2026-12-09 — In the close dialog the QR code sits beside a preview of the purchase order PDF, captioned "QR code from the PO", and there is no greyed Close button: the dialog shows the tick, and ticking opens the staff card at once. Money in shows each job's invoice with the job reference, the outside invoice number, whether the invoice PDF is on the job, and an Open job button.

2026-12-10 — The store's contractor attendance report is filed on the job as a document of its own. It shows on the "Completion email (attendance report)" step, under Documents tagged "Attendance report" (other emailed files say "Email attachment", issued records say "Issued record"), and in the evidence pack as "Contractor attendance report". It is not sent back to the store with the invoice.
2026-12-12 — Owner or admin may close with their own staff card when the worker cannot (see 2026-12-08/09). After close, a store order waits for the Lidl contractor attendance report email; late noreply reports are filed on the order. Owners/admins can mark that email received or not needed so the job does not stay stuck. See `docs/WORKFLOW_ALIGNMENT.md`.
