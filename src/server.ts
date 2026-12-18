// eslint-disable-next-line import/order
import { otelSDK } from './tracer'
import 'reflect-metadata'
import './types/express'
import type { RestAgentModules, RestMultiTenantAgentModules } from './cliAgent'
import type { ApiError } from './errors'
import type { ServerConfig } from './utils/ServerConfig'
import type { Response as ExResponse, Request as ExRequest, NextFunction, ErrorRequestHandler } from 'express'

import { Agent, utils } from '@credo-ts/core'
import { TenantAgent } from '@credo-ts/tenants'
import bodyParser from 'body-parser'
import cors from 'cors'
import dotenv from 'dotenv'
import express from 'express'
import { rateLimit } from 'express-rate-limit'
import * as fs from 'fs'
import path from 'path'
import { generateHTML, serve } from 'swagger-ui-express'
import { ValidateError } from 'tsoa'
import { container } from 'tsyringe'

import { setDynamicApiKey } from './authentication'
import { ErrorMessages } from './enums'
import { BaseError } from './errors/errors'
import { StatusException } from './errors/StatusException'
import { basicMessageEvents } from './events/BasicMessageEvents'
import { connectionEvents } from './events/ConnectionEvents'
import { credentialEvents } from './events/CredentialEvents'
import { proofEvents } from './events/ProofEvents'
import { questionAnswerEvents } from './events/QuestionAnswerEvents'
import { reuseConnectionEvents } from './events/ReuseConnectionEvents'
import { auditMiddleware } from './middleware/auditMiddleware'
import { DatabaseManager } from './persistence/DatabaseManager'
import { initTenantStore } from './persistence/TenantRepository'
import { initWalletUserStore } from './persistence/UserRepository'
import { RegisterRoutes } from './routes/routes'
import { SecurityMiddleware } from './securityMiddleware'
import { notifyMobileRelease } from './services/AndroidPushService'
import {
  mobileReleaseService,
  ReleaseUploadError,
  releaseTokenMatches,
} from './services/MobileReleaseService'
import { orgBrandService } from './services/OrgBrandService'
import { ShortlinkService } from './services/ShortlinkService'
import { triggerService } from './services/TriggerService'
import { assertPersonalDataSecretsConfigured } from './utils/deploymentSecret'
import { startNgrokTunnel, getNgrokUrl } from './utils/ngrokTunnel'
import { redactPath } from './utils/logger'
import { rootLogger } from './utils/pinoLogger'
import { registerPrivacyPolicy } from './utils/privacyPolicy'
import { runWithContext } from './utils/requestContext'

const mobileAppUrl = () => (process.env.MOBILE_APP_URL || 'http://localhost:3001').replace(/\/+$/, '')

function presentedReleaseToken(req: ExRequest): string {
  const header = String(req.header('authorization') || '')
  if (/^Bearer\s+/i.test(header)) return header.replace(/^Bearer\s+/i, '').trim()
  return String(req.header('x-release-token') || '').trim()
}

function guardReleaseUpload(req: ExRequest, res: ExResponse): boolean {
  const expected = process.env.MOBILE_RELEASE_TOKEN?.trim()
  if (!expected) {
    res.status(503).json({ error: 'App updates are not configured on this server' })
    return false
  }
  if (!releaseTokenMatches(expected, presentedReleaseToken(req))) {
    res.status(401).json({ error: 'The release token was not accepted' })
    return false
  }
  return true
}

function sendReleaseFile(res: ExResponse, kind: 'web' | 'apk', missing: string): void {
  const file = mobileReleaseService.file(kind)
  const stream = file ? mobileReleaseService.open(kind) : null
  if (!file || !stream) {
    res.status(404).json({ error: missing })
    return
  }
  res.setHeader('Content-Type', file.type)
  res.setHeader('Content-Length', String(file.bytes))
  res.setHeader('X-Checksum-Sha256', file.sha256)
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  if (kind === 'apk') res.setHeader('Content-Disposition', `attachment; filename="${file.name}"`)
  stream.on('error', () => {
    if (!res.headersSent) res.status(404).json({ error: missing })
    else res.destroy()
  })
  stream.pipe(res)
}

/** Uploads are the build machine. Downloads are the phones. */
function registerMobileRelease(app: ReturnType<typeof express>): void {
  app.post('/api/mobile/release/web', async (req, res) => {
    if (!guardReleaseUpload(req, res)) return
    try {
      const view = await mobileReleaseService.saveWeb({
        version: String(req.header('x-release-version') || '').trim(),
        nativeVersionCode: Number(req.header('x-native-version-code')),
        declaredBytes: Number(req.header('content-length')),
        source: req,
      })
      res.json(view)
      void notifyMobileRelease()
    } catch (error) {
      const status = error instanceof ReleaseUploadError ? error.status : 400
      if (!res.headersSent) {
        res.status(status).json({ error: error instanceof Error ? error.message : 'The update was not stored' })
      }
    }
  })
  app.post('/api/mobile/release/apk', async (req, res) => {
    if (!guardReleaseUpload(req, res)) return
    try {
      const view = await mobileReleaseService.saveApk({
        versionCode: Number(req.header('x-version-code')),
        versionName: String(req.header('x-version-name') || '').trim(),
        declaredBytes: Number(req.header('content-length')),
        source: req,
      })
      res.json(view)
      void notifyMobileRelease()
    } catch (error) {
      const status = error instanceof ReleaseUploadError ? error.status : 400
      if (!res.headersSent) {
        res.status(status).json({ error: error instanceof Error ? error.message : 'The update was not stored' })
      }
    }
  })
  app.get('/api/mobile/release/web/download', (_req, res) => {
    sendReleaseFile(res, 'web', 'No screens update has been published')
  })
  app.get('/api/mobile/release/apk/download', (_req, res) => {
    sendReleaseFile(res, 'apk', 'No install file has been published')
  })
}
import { registerFindLanding } from './utils/findLanding'
import { registerWhatsAppInboxLanding } from './utils/whatsAppInboxLanding'

dotenv.config()

export const setupServer = async (agent: Agent, config: ServerConfig, apiKey?: string) => {
  assertPersonalDataSecretsConfigured()

  // Start ngrok tunnel for webhook support in dev (only on main server port 3000)
  const enableNgrok = process.env.ENABLE_NGROK !== 'false' && process.env.NODE_ENV !== 'production'
  if (enableNgrok && config.port === 3000 && !getNgrokUrl()) {
    try {
      const ngrokUrl = await startNgrokTunnel({ port: config.port })
      agent?.config?.logger?.info?.(`Ngrok tunnel established: ${ngrokUrl}`)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      agent?.config?.logger?.warn?.(`Ngrok failed to start: ${msg}`)
    }
  }

  // Initialize persistence layer before using any stores
  try {
    const dbPath = process.env.PERSISTENCE_DB_PATH || './data/persistence.db'
    DatabaseManager.initialize({ path: dbPath })
    agent?.config?.logger?.info?.(`Persistence initialized at ${dbPath}`)
    // One organisation's jobs from before a day, once. Set only for that clear-out, then remove it.
    const purgeBefore = String(process.env.PURGE_JOBS_BEFORE || '').trim()
    const purgeOrg = String(process.env.PURGE_ORG_TENANT_ID || process.env.MICROSOFT_GRAPH_ORG_TENANT_ID || '').trim()
    if (purgeBefore && purgeOrg) {
      try {
        const { copyFileSync, mkdirSync } = await import('fs')
        const { dirname, join } = await import('path')
        const backup = join(dirname(dbPath), 'backups', `persistence-before-jobs-purge-${purgeBefore}.db`)
        mkdirSync(dirname(backup), { recursive: true })
        copyFileSync(dbPath, backup)
        const { purgeJobsBefore } = await import('./services/JobDataPurgeService')
        const purged = purgeJobsBefore(DatabaseManager.getDatabase(), {
          orgTenantId: purgeOrg,
          before: purgeBefore,
          apply: true,
        })
        agent?.config?.logger?.info?.(
          purged.alreadyDone
            ? `Jobs before ${purgeBefore} were already removed`
            : `Removed jobs before ${purgeBefore}: ${JSON.stringify(purged.counts)}`,
        )
      } catch (purgeError) {
        const purgeMessage = purgeError instanceof Error ? purgeError.message : String(purgeError)
        agent?.config?.logger?.error?.(`Could not remove jobs before ${purgeBefore}: ${purgeMessage}`)
      }
    }
  } catch (e) {
    // If initialization fails, log and continue (server may still start for non-DB features)
    const msg = e instanceof Error ? e.message : String(e)
    agent?.config?.logger?.error?.(`Failed to initialize persistence layer: ${msg}`)
  }

  initTenantStore()
  initWalletUserStore()

  // Personal activity log: fill in cards accepted and job shares made before the log existed.
  try {
    const { holderActivityService } = await import('./services/ssi/HolderActivityService')
    holderActivityService.backfill()
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    agent?.config?.logger?.warn?.(`Personal activity backfill failed: ${msg}`)
  }

  // Only one staff card is valid per membership: withdraw cards superseded before that rule existed.
  try {
    const { credentialLifecycleService } = await import('./services/ssi/CredentialLifecycleService')
    credentialLifecycleService.withdrawSupersededStaffCards()
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    agent?.config?.logger?.warn?.(`Superseded staff card sweep failed: ${msg}`)
  }

  // People named for a decision step before approval access existed keep being able to approve.
  try {
    const { OrganizationService } = await import('./services/OrganizationService')
    const result = new OrganizationService(agent as any).backfillStageApprovalAccess()
    if (result.granted) agent?.config?.logger?.info?.(`Stage approval access given: ${result.granted}`)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    agent?.config?.logger?.warn?.(`Stage approval access backfill failed: ${msg}`)
  }

  // Migration 115 keeps old supplier bills and collection links in the same typed transaction /
  // obligation / settlement projection as new rows. Existing domain ids remain unchanged.
  try {
    const { businessTransactionService } = await import('./services/BusinessTransactionService')
    const adopted = businessTransactionService.backfillExistingFinanceRows()
    agent?.config?.logger?.info?.(`Finance transaction links ready: ${JSON.stringify(adopted)}`)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    agent?.config?.logger?.warn?.(`Finance transaction link backfill failed: ${msg}`)
  }

  // Every amount owed and payment gets its journal, including the ones from before the ledger.
  try {
    const { ledgerPostingService } = await import('./services/LedgerPostingService')
    const posted = ledgerPostingService.backfill()
    agent?.config?.logger?.info?.(`Ledger journals ready: ${JSON.stringify(posted)}`)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    agent?.config?.logger?.warn?.(`Ledger backfill failed: ${msg}`)
  }

  // Purchase orders received before their QR code was read on arrival. In the background: a large
  // mailbox must not hold up the start.
  void import('./services/FieldJobSheetService')
    .then(({ fieldJobSheetService }) => fieldJobSheetService.rememberPoCodes())
    .then((read) => agent?.config?.logger?.info?.(`Purchase order codes read: ${JSON.stringify(read)}`))
    .catch((e) => agent?.config?.logger?.warn?.(`Purchase order codes failed: ${e instanceof Error ? e.message : String(e)}`))

  // Field jobs waiting on someone else's review or sign-off become their worker's close step.
  void (async () => {
    try {
      const { FieldExecutionActions } = await import('./services/workflow/actions/FieldExecutionActions')
      const result = await FieldExecutionActions.moveCloseStepsToWorker()
      if (result.moved || result.rerouted) {
        agent?.config?.logger?.info?.(`Field job close steps given to their workers: ${JSON.stringify(result)}`)
      }
      // Jobs parked at "Worker to start" before the job started itself now start (checks permitting).
      const started = await FieldExecutionActions.startJobsPastChecks()
      if (started.started) agent?.config?.logger?.info?.(`Field jobs started after their checks: ${JSON.stringify(started)}`)
      // Open job cards already in inboxes get the store, PO and work they were sent without.
      const { refreshOpenFieldJobCards } = await import('./services/workflow/FieldJobCardRefresh')
      const cards = refreshOpenFieldJobCards()
      if (cards.refreshed) agent?.config?.logger?.info?.(`Open field job cards reworded: ${cards.refreshed}`)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      agent?.config?.logger?.warn?.(`Moving field job close steps to workers failed: ${msg}`)
    }
  })()

  // Initialize shortlink service for verification QRs
  try {
    ShortlinkService.initialize()
    agent?.config?.logger?.info?.('ShortlinkService initialized')
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    agent?.config?.logger?.warn?.(`ShortlinkService initialization failed: ${msg}`)
  }

  // Initialize trigger service for scheduled workflows
  const { outboxService } = await import('./services/OutboxService')
  outboxService.start()

  try {
    await triggerService.initialize()
    agent?.config?.logger?.info?.('TriggerService initialized')
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    agent?.config?.logger?.warn?.(`TriggerService initialization failed: ${msg}`)
  }

  try {
    const { receivableReminderService } = await import('./services/ReceivableReminderService')
    await receivableReminderService.processDue()
    const timer = setInterval(() => void receivableReminderService.processDue(), 60 * 60 * 1000)
    timer.unref()
    agent?.config?.logger?.info?.('Receivable reminders initialized')
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    agent?.config?.logger?.warn?.(`Receivable reminders failed to initialize: ${msg}`)
  }

  try {
    // Records sent to Xero: read back payments and voids every 15 minutes, reconcile once a day.
    const { connectedPullService } = await import('./services/connected/ConnectedPullService')
    const sweep = () => {
      try {
        connectedPullService.sweep()
      } catch (e) {
        agent?.config?.logger?.warn?.(`Xero read-back failed: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    sweep()
    const timer = setInterval(sweep, 15 * 60 * 1000)
    timer.unref()
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    agent?.config?.logger?.warn?.(`Xero read-back failed to start: ${msg}`)
  }

  try {
    // Stuck jobs: failed, late, nobody on them, not moving, or never booked. Hourly check; the
    // daily and weekly summaries are sent from it, once each.
    const { jobAttentionService } = await import('./services/JobAttentionService')
    const check = () => {
      try {
        jobAttentionService.sweep()
      } catch (e) {
        agent?.config?.logger?.warn?.(`Stuck job check failed: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    check()
    const timer = setInterval(check, 60 * 60 * 1000)
    timer.unref()
    agent?.config?.logger?.info?.('Stuck job alerts initialized')
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    agent?.config?.logger?.warn?.(`Stuck job alerts failed to initialize: ${msg}`)
  }

  try {
    // Friday afternoon: how much of the week's work is finished at each site. Hourly check; once per week.
    const { weeklySiteReportService } = await import('./services/WeeklySiteReportService')
    const check = () => {
      void weeklySiteReportService.sweep().catch((e) => {
        agent?.config?.logger?.warn?.(`Weekly site report failed: ${e instanceof Error ? e.message : String(e)}`)
      })
    }
    check()
    const timer = setInterval(check, 60 * 60 * 1000)
    timer.unref()
    agent?.config?.logger?.info?.('Weekly site report initialized')
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    agent?.config?.logger?.warn?.(`Weekly site report failed to initialize: ${msg}`)
  }

  try {
    const { startRunFileOffloader } = await import('./services/storage/RunFileOffloader')
    const { fileStoreName } = await import('./services/storage/FileStore')
    if (startRunFileOffloader()) agent?.config?.logger?.info?.(`Job files move to the ${fileStoreName()} file store`)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    agent?.config?.logger?.warn?.(`File store not started: ${msg}`)
  }

  try {
    const { microsoftGraphMailIntakeService, missingMailIntakeSettings } = await import(
      './services/integrations/MicrosoftGraphMailIntakeService'
    )
    if (microsoftGraphMailIntakeService.start()) agent?.config?.logger?.info?.('Jobs mailbox polling started')
    else {
      const missing = missingMailIntakeSettings()
      if (missing.length > 0) agent?.config?.logger?.info?.(`Jobs mailbox not connected; still to set: ${missing.join(', ')}`)
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    agent?.config?.logger?.warn?.(`Jobs mailbox polling failed to start: ${msg}`)
  }

  const androidCertDigest = (process.env.ANDROID_APP_CERT_SHA256 || '').replace(/:/g, '').toLowerCase()
  if (!/^[a-f0-9]{64}$/.test(androidCertDigest)) {
    agent?.config?.logger?.warn?.(
      'ANDROID_APP_CERT_SHA256 is not set (or invalid); Device Guard Android enrollment will return 503 until configured.',
    )
  }

  // await otelSDK.start()
  // agent.config.logger.info('OpenTelemetry SDK started')

  if (process.env.DEBUG_AGENT_MODULES === 'true') {
    // DEBUG: Log agent modules before and after registration
    // eslint-disable-next-line no-console
    console.log('[server.ts] Agent modules before container registration:', Object.keys((agent.modules as any) || {}))
    // eslint-disable-next-line no-console
    console.log('[server.ts] Has openid4vc issuer?', !!(agent as any)?.openid4vc?.issuer)
  }

  container.registerInstance(Agent, agent as Agent)

  if (process.env.DEBUG_AGENT_MODULES === 'true') {
    // eslint-disable-next-line no-console
    console.log('[server.ts] Agent modules after container registration:', Object.keys((agent.modules as any) || {}))
  }

  const configDir = process.env.CONFIG_DATA_DIR ?? path.resolve(process.cwd(), 'data')
  fs.mkdirSync(configDir, { recursive: true })
  fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify(config, null, 2))

  const app = config.app ?? express()
  if (config.cors) {
    const allowedOrigins = [
      'https://localhost',
      'capacitor://localhost',
      'http://localhost:3000',
      'http://localhost:3001',
      'http://localhost:3002',
      'http://localhost:3003',
      'http://localhost:3004',
      'http://localhost:3005',
      'http://localhost:3006',
      'http://localhost:4000',
      'http://localhost:4001',
      'http://localhost:5000',
      'http://localhost:6000',
      'http://localhost:6001',
      'http://localhost:7000',
      'http://localhost:7001',
      'http://127.0.0.1:3000',
      'http://127.0.0.1:3001',
      'http://127.0.0.1:3002',
      'http://127.0.0.1:3003',
      'http://127.0.0.1:3004',
      'http://127.0.0.1:3005',
      'http://127.0.0.1:3006',
      'http://127.0.0.1:4000',
      'http://127.0.0.1:4001',
      'http://127.0.0.1:5000',
      'http://127.0.0.1:6000',
      'http://127.0.0.1:6001',
      'http://127.0.0.1:7000',
      'http://127.0.0.1:7001',
      // Fly.io production URLs
      'https://credentis-portal.fly.dev',
      'https://credentis-wallet.fly.dev',
      'https://credentis-api.fly.dev',
      process.env.PUBLIC_BASE_URL,
      process.env.PORTAL_UI_URL,
      process.env.WALLET_UI_URL,
      // Docker Internal IPs
      'http://172.16.0.0:3000',
      'http://172.16.0.0:4000',
      'http://172.16.0.0:5000',
      'http://172.16.0.0:6000',
      'http://172.17.0.0:3000',
      'http://172.17.0.0:4000',
      'http://172.17.0.0:5000',
      'http://172.17.0.0:6000',
      'http://172.18.0.0:3000',
      'http://172.18.0.0:4000',
      'http://172.18.0.0:5000',
      'http://172.18.0.0:6000',
      'http://172.19.0.0:3000',
      'http://172.19.0.0:4000',
      'http://172.19.0.0:5000',
      'http://172.19.0.0:6000',
    ]

    const isDockerOrigin = (origin: string) => {
      return (
        origin.startsWith('http://172.') ||
        origin.startsWith('http://api') ||
        origin.startsWith('http://holder-api') ||
        origin.startsWith('http://portal') ||
        origin.startsWith('http://wallet')
      )
    }

    app.use(
      cors({
        origin: (origin, callback) => {
          // Allow requests with no origin (like mobile apps or curl requests)
          if (!origin) return callback(null, true)

          if (allowedOrigins.indexOf(origin) !== -1 || isDockerOrigin(origin)) {
            callback(null, true)
          } else {
            agent.config.logger.warn(`CORS blocked origin: ${origin}`)
            callback(new Error('Not allowed by CORS'))
          }
        },
        credentials: true,
        methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
        allowedHeaders: [
          'Content-Type',
          'Authorization',
          'x-correlation-id',
          'x-api-key',
          'x-login-poll-token',
          'ngrok-skip-browser-warning',
          'x-tenant-id',
          'x-idempotency-key',
          'x-context-mode',
          'x-context-tenant-id',
          'x-context-guard-version',
        ],
        exposedHeaders: ['x-correlation-id'],
      }),
    )
  }

  if (config.socketServer || config.webhookUrl) {
    questionAnswerEvents(agent, config)
    basicMessageEvents(agent, config)
    connectionEvents(agent, config)
    credentialEvents(agent, config)
    proofEvents(agent, config)
    reuseConnectionEvents(agent, config)
  }

  // Use body parser to read sent json payloads
  app.use(
    bodyParser.urlencoded({
      extended: true,
      limit: '50mb',
    }),
  )

  const effectiveApiKey = apiKey ? apiKey : ''
  agent.config.logger.info(`Setting API key: ${effectiveApiKey}`)
  setDynamicApiKey(effectiveApiKey)

  app.use(
    bodyParser.json({
      limit: '50mb',
      verify: (req, _res, buffer) => {
        const path = req.url?.split('?')[0]
        if (path === '/wa/webhook' || path === '/api/connections/xero/webhook') (req as any).rawBody = Buffer.from(buffer)
      },
    }),
  )
  // Correlation ID middleware
  app.use((req: ExRequest, res: ExResponse, next: NextFunction) => {
    const headerName = 'x-correlation-id'
    const incoming =
      (req.headers[headerName] as string | undefined) || (req.headers['x-request-id'] as string | undefined)
    const correlationId = incoming || utils.uuid()
    req.correlationId = correlationId
    res.setHeader(headerName, correlationId)
    // Attach request-scoped child logger
    req.logger = rootLogger.child({ correlationId })
    runWithContext({ correlationId }, () => next())
  })

  // Request/response logging. Bodies are never logged: they carry personal data, tokens and
  // base64 files (one workflow run reached 30 MB per poll and filled the production disk).
  const bodySize = (body: unknown): number | undefined => {
    if (body == null) return undefined
    if (typeof body === 'string') return Buffer.byteLength(body)
    if (Buffer.isBuffer(body)) return body.length
    try {
      return Buffer.byteLength(JSON.stringify(body))
    } catch {
      return undefined
    }
  }
  app.use((req: ExRequest, res: ExResponse, next: NextFunction) => {
    const start = Date.now()
    const safeHeaders = { ...req.headers }
    // avoid logging sensitive auth header value fully
    if (safeHeaders.authorization) safeHeaders.authorization = 'REDACTED'
    const path = redactPath(req.path)
    req.logger?.info(
      { method: req.method, path, headers: safeHeaders, bodyBytes: bodySize(req.body) },
      'Incoming request',
    )

    res.on('finish', () => {
      const duration = Date.now() - start
      const length = Number(res.getHeader('content-length'))
      req.logger?.info(
        {
          method: req.method,
          path,
          status: res.statusCode,
          duration,
          ...(Number.isFinite(length) ? { responseBytes: length } : {}),
        },
        'Request completed',
      )
    })

    next()
  })
  app.use('/docs/', serve, (_req: ExRequest, res: ExResponse, next: NextFunction) => {
    import('./routes/swagger.json')
      .then((swaggerJson) => {
        res.send(generateHTML(swaggerJson))
      })
      .catch(next)
  })
  const windowMs = Number(process.env.windowMs)
  const maxRateLimit = Number(process.env.maxRateLimit)
  const limiter = rateLimit({
    windowMs, // 1 second
    max: maxRateLimit, // max 800 requests per second
  })

  // apply rate limiter to all requests
  app.use(limiter)
  app.use('/api/wallet/auth/device-login', rateLimit({
    windowMs: 60 * 1000,
    limit: 20,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { message: 'Too many device sign-in attempts. Wait a moment and try again.' },
  }))
  app.use('/api/wallet/auth/device-enrollment', rateLimit({
    windowMs: 15 * 60 * 1000, limit: 10,
    standardHeaders: 'draft-7', legacyHeaders: false,
    message: { message: 'Too many enrollment attempts. Wait before trying again.' },
  }))

  // Audit middleware for compliance logging
  app.use(auditMiddleware)

  // Note: Having used it above, redirects accordingly
  app.use((req, res, next) => {
    if (req.url == '/') {
      res.redirect('/docs/')
      return
    }
    next()
  })

  // Shortlink redirect: /v/{code} -> verification page
  // Shortlink redirect: /v/:code -> verification page
  app.get('/v/:code', (req, res) => {
    const { code } = req.params
    const result = ShortlinkService.resolve(code)

    if (!result) {
      res.status(404).json({ error: 'Link expired or not found' })
      return
    }

    // Redirect to appropriate verification page based on type
    const baseUrl = process.env.PORTAL_URL || 'http://localhost:5000'
    if (result.type === 'receipt') {
      res.redirect(`${baseUrl}/verify/receipt/${result.targetId}`)
      return
    } else if (result.type === 'credential') {
      res.redirect(`${baseUrl}/verify/${result.targetId}`)
      return
    } else if (result.type === 'payment') {
      // Pay links open the app's checkout page; on Fly that is the web copy of the app under /app.
      res.redirect(`${mobileAppUrl()}/pay/${encodeURIComponent(code)}/`)
      return
    } else {
      res.redirect(`${baseUrl}/verify?id=${result.targetId}`)
      return
    }
  })

  app.use(async (req: ExRequest, res: ExResponse, next: NextFunction) => {
    // attach correlationId to locals so controllers can include it if desired
    res.locals.correlationId = req.correlationId
    const release = () => {
      endTenantSessionIfActive(req).catch(() => undefined)
    }
    res.on('finish', release)
    // A phone that gives up (timeout, app closed) never gets `finish`; its wallet session must still end.
    res.on('close', release)
    next()
  })

  const securityMiddleware = new SecurityMiddleware()
  app.use(securityMiddleware.use)
  // Note: For issuer-level well-known (/.../issuer/:issuerId/.well-known/...),
  // let Credo's native OpenID4VC issuer module serve its stored metadata.
  // This ensures the advertised credential configurations match what was
  // registered when the issuer record was created (e.g., GenericIDCredential_jwt_vc_json).
  // Only provide platform-level (non-issuer-specific) augmented metadata if needed.

  // Back-compat alias: some clients still hit /oidc/issuer/* while the TSOA
  // controller is mounted under the legacy /custom-oidc path. Rewrite only the
  // issuer-management endpoints that are intentionally provided by the app.
  app.use((req: ExRequest, res: ExResponse, next: NextFunction) => {
    const legacyCustomIssuerPaths = [
      '/oidc/issuer/credential-offers',
      '/oidc/issuer/credentials',
      '/oidc/issuer/credentials/',
    ]
    if (
      req.path === '/oidc/issuer/credential-offers' ||
      req.path === '/oidc/issuer/credentials' ||
      req.path.startsWith('/oidc/issuer/credentials/')
    ) {
      req.url = req.url.replace(/^\/oidc\/issuer/, '/custom-oidc/issuer')
    }
    next()
  })

  // Back-compat alias: keep legacy OIDC verifier app endpoints reachable even
  // though Credo's own verifier router is mounted under /oidc/verifier.
  app.use((req: ExRequest, res: ExResponse, next: NextFunction) => {
    if (
      /^\/oidc\/verifier\/(formats|presentation-requests|verify)\/?$/.test(req.path) ||
      /^\/oidc\/verifier\/(formats|presentation-requests|verify)\?/.test(req.url)
    ) {
      req.url = `/api${req.url}`
    }
    next()
  })

  // Mount TSOA routes (API controllers)
  // take precedence over the generic Credo OpenID4VC router which matches prefixes.
  registerPrivacyPolicy(app)
  registerWhatsAppInboxLanding(app)
  registerFindLanding(app)
  // Older pay links pointed at /pay/{code} on this host; send them to the app's checkout page.
  app.get('/pay/:code', (req, res) => {
    res.redirect(302, `${mobileAppUrl()}/pay/${encodeURIComponent(String(req.params.code || ''))}/`)
  })
  // Logo images are content-addressed, so they can be cached for good.
  app.get('/api/public/orgs/:orgTenantId/brand/logo/:hash', (req, res) => {
    const logo = orgBrandService.logo(String(req.params.orgTenantId || ''), String(req.params.hash || ''))
    if (!logo) {
      res.status(404).json({ error: 'Logo not found' })
      return
    }
    res.setHeader('Content-Type', logo.mime)
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.send(logo.bytes)
  })
  registerMobileRelease(app)
  RegisterRoutes(app)

  // Mount Credo OIDC4VC Routers
  // We use a safe cast or check for the module existence since Agent type is generic
  const modules = (agent as any).modules

  if ((agent as any)?.openid4vc?.issuer?.config?.router || modules?.openId4VcIssuer?.config?.router) {
    agent.config.logger.info('Mounting OpenID4VC Issuer routes at /oidc/issuer')
    // Compatibility shim: normalize wallet-specific JSON VC formats to the generic 'jwt_vc'
    // so the underlying OpenID4VC issuer module (which expects 'jwt_vc') accepts requests.
    // Add a lightweight logger around the issuer credential endpoint to capture
    // the incoming credential request and the issuer response for debugging.
    app.use('/oidc/issuer', async (req: ExRequest, res: ExResponse, next: NextFunction) => {
      const requestPath =
        typeof req.path === 'string' ? req.path : typeof req.originalUrl === 'string' ? req.originalUrl : ''
      const isCredentialEndpoint = req.method === 'POST' && requestPath.endsWith('/credential')
      if (isCredentialEndpoint) {
        try {
          req.logger?.info(
            { path: requestPath, bodyPreview: typeof req.body === 'object' ? Object.keys(req.body) : typeof req.body },
            'Issuer credential request incoming',
          )
        } catch (e) {
          // ignore logging errors
        }

        // Capture response body by wrapping res.send
        const originalSend = res.send.bind(res)
        let responseBody: any
        // @ts-ignore
        res.send = (body?: any) => {
          responseBody = body
          return originalSend(body)
        }

        res.on('finish', () => {
          try {
            const responseSize =
              typeof responseBody === 'string'
                ? responseBody.length
                : responseBody == null
                  ? 0
                  : JSON.stringify(responseBody).length

            req.logger?.warn(
              {
                status: res.statusCode,
                responseType: typeof responseBody,
                responseSize,
              },
              'Issuer credential endpoint responded',
            )
          } catch (e) {
            // ignore
          }
        })
      }

      // Do NOT rewrite credential format here. The underlying issuer
      // implementation expects the holder's original format (e.g. 'jwt_vc_json').
      // Earlier attempts to normalize formats caused the issuer to reject
      // the request with 'invalid_request'. Keep the incoming payload intact.

      next()
    })
    const issuerRouter = (agent as any)?.openid4vc?.issuer?.config?.router || modules.openId4VcIssuer?.config?.router
    app.use('/oidc/issuer', issuerRouter)
  }
  if ((agent as any)?.openid4vc?.verifier?.config?.router || modules?.openId4VcVerifier?.config?.router) {
    agent.config.logger.info('Mounting OpenID4VC Verifier routes at /oidc/verifier')
    const verifierRouter =
      (agent as any)?.openid4vc?.verifier?.config?.router || modules.openId4VcVerifier?.config?.router
    app.use('/oidc/verifier', (req: ExRequest, res: ExResponse, next: NextFunction) => {
      const normalizedPath = req.path.endsWith('/') && req.path.length > 1 ? req.path.slice(0, -1) : req.path
      // These endpoints are implemented by the application's OidcVerifierController.
      // Skip Credo's router here to avoid path collisions that surface as 404.
      if (
        normalizedPath === '/presentation-requests' ||
        normalizedPath === '/verify' ||
        normalizedPath === '/formats'
      ) {
        return next()
      }
      return verifierRouter(req, res, next)
    })
  }

  // ── Status List endpoint ─────────────────────────────────────────────────
  // Public, unauthenticated: holders and verifiers dereference this URL to
  // check credential status. The URL is embedded in credentialStatus entries
  // at issuance time. No authentication required per W3C BitstringStatusList spec.
  app.get('/status-lists/:statusListId', async (req: ExRequest, res: ExResponse) => {
    const { statusListId } = req.params
    // Basic ID format guard to prevent path traversal or injection
    if (!/^[0-9a-f-]{36}$/.test(statusListId)) {
      res.status(400).json({ error: 'Invalid status list identifier' })
      return
    }
    try {
      const { statusListCacheService } = await import('./services/ssi/StatusListCacheService')
      const { statusListPublisherService } = await import('./services/ssi/StatusListPublisherService')

      // Try cache first (synchronous check)
      const cached = statusListCacheService.getSync(statusListId)
      if (cached && !cached.isStale) {
        // Fresh in cache
        const isJwt = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(cached.vc.trim())
        res.setHeader('Content-Type', isJwt ? 'application/jwt' : 'application/json')
        res.setHeader('Cache-Control', 'public, max-age=300')
        res.status(200).send(cached.vc)
        return
      }

      // Cache miss or stale; refresh with option to serve stale if available
      // Lists are signed lazily: first read after issuance or a status change.
      if (!statusListPublisherService.getSignedVc(statusListId)) {
        await statusListPublisherService.publishWithOwningAgent(statusListId, agent as unknown as Agent<any>)
      }
      const refreshed = await statusListCacheService.get(statusListId, true)
      if (!refreshed || !refreshed.vc) {
        res.status(404).json({ error: 'Status list not found or not yet published' })
        return
      }

      // Serve as JSON or compact JWT — content-type follows whether it looks like a JWT
      const isJwt = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(refreshed.vc.trim())
      res.setHeader('Content-Type', isJwt ? 'application/jwt' : 'application/json')
      if (refreshed.isStale) {
        // Stale data served; indicate to client it should re-fetch or add validation step
        res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
        res.setHeader('X-Status-List-Stale', 'true')
      } else {
        res.setHeader('Cache-Control', 'public, max-age=300')
      }
      res.status(200).send(refreshed.vc)
    } catch (err) {
      req.logger?.error({ statusListId, err }, 'Error serving status list')
      res.status(500).json({ error: 'Failed to serve status list' })
    }
  })

  app.use((async (err: unknown, req: ExRequest, res: ExResponse, next: NextFunction): Promise<ExResponse | void> => {
    // Check if headers were already sent
    if (res.headersSent) {
      return next(err)
    }

    // End tenant session if active
    if (err instanceof ValidateError) {
      agent.config.logger.warn(`Caught Validation Error for ${req.path}:`, {
        fields: err.fields,
        correlationId: req.correlationId,
      })
      return res.status(422).json({
        message: 'Validation Failed',
        details: err?.fields,
      })
    } else if (err instanceof BaseError) {
      return res.status(err.statusCode).json({
        message: err.message,
      })
    } else if (err instanceof Error) {
      // Extend the Error type with custom properties
      const error = err as Error & { statusCode?: number; status?: number; stack?: string }
      if (error.status === 401) {
        return res.status(401).json({
          message: `Unauthorized`,
          details: err.message !== ErrorMessages.Unauthorized ? err.message : undefined,
        } satisfies ApiError)
      }
      const statusCode = error.statusCode || error.status || 500
      return res.status(statusCode).json({
        message: error.message || 'Internal Server Error',
        ...(err instanceof StatusException && err.code ? { code: err.code } : {}),
      })
    }

    // If we reach here and no error was handled, send a generic 500
    return res.status(500).json({
      message: 'Internal Server Error',
    })
  }) as ErrorRequestHandler)

  return app
}

async function endTenantSessionIfActive(request: ExRequest) {
  if ('agent' in request) {
    const agent = request?.agent
    if (agent instanceof TenantAgent) {
      // `finish` and `close` both arrive for a normal answer; a dropped request sends only `close`.
      if ((request as any).tenantSessionEnded) return
      ;(request as any).tenantSessionEnded = true
      agent.config.logger.debug(`Ending tenant session for tenant:: ${agent.context.contextCorrelationId}`)
      // TODO: we can also not wait for the ending of session
      // This can further imporve the response time
      await agent.endSession()
    }
  }
}
