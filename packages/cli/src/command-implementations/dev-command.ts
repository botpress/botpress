import type * as client from '@botpress/client'
import * as sdk from '@botpress/sdk'
import { TunnelRequest, TunnelResponse } from '@bpinternal/tunnel'
import axios, { AxiosRequestConfig, AxiosResponse } from 'axios'
import chalk from 'chalk'
import { isEqual } from 'lodash'
import * as pathlib from 'path'
import * as uuid from 'uuid'
import * as apiUtils from '../api'
import { secretEnvVariableName, stripSecretEnvVariablePrefix } from '../code-generation/secret-module'
import type commandDefinitions from '../command-definitions'
import * as errors from '../errors'
import * as tables from '../tables'
import * as utils from '../utils'
import { Worker } from '../worker'
import { BuildCommand } from './build-command'
import { ProjectCommand, ProjectDefinition } from './project-command'

const DEFAULT_BOT_PORT = 8075
const DEFAULT_INTEGRATION_PORT = 8076
const TUNNEL_HELLO_INTERVAL = 5000
const FILEWATCHER_DEBOUNCE_MS = 500

export type DevCommandDefinition = typeof commandDefinitions.dev
export class DevCommand extends ProjectCommand<DevCommandDefinition> {
  private _initialDef: ProjectDefinition | undefined = undefined
  private _deployedIntegrationName: string | undefined = undefined
  private _cacheDevRequestBody: apiUtils.UpdateBotRequestBody | apiUtils.UpdateIntegrationRequestBody | undefined
  private _buildContext: utils.esbuild.BuildCodeContext

  public constructor(...args: ConstructorParameters<typeof ProjectCommand<DevCommandDefinition>>) {
    super(...args)
    this._buildContext = new utils.esbuild.BuildCodeContext()
  }

  public async run(): Promise<void> {
    this.logger.warn('This command is experimental and subject to breaking changes without notice.')

    const watchEnabled = this.argv.watch !== false
    let api = await this.ensureLoginAndCreateClient(this.argv)

    const { projectType, resolveProjectDefinition } = this.readProjectDefinitionFromFS()
    if (projectType === 'interface') {
      throw new errors.BotpressCLIError('This feature is not available for interfaces.')
    }
    const projectDef = await resolveProjectDefinition()
    this._initialDef = projectDef

    if (projectDef.type === 'integration') {
      const handleResult = await this.manageWorkspaceHandle(api, projectDef)
      if (!handleResult) return
      if (handleResult.workspaceId) {
        api = api.switchWorkspace(handleResult.workspaceId)
      }
      this._deployedIntegrationName = handleResult.definition.name
    }

    let env: Record<string, string> = {
      ...process.env,
      BP_API_URL: api.url,
      BP_TOKEN: api.token,
    }

    const defaultPort = this._initialDef.type === 'integration' ? DEFAULT_INTEGRATION_PORT : DEFAULT_BOT_PORT
    if (this._initialDef.type === 'integration' || this._initialDef.type === 'bot') {
      const knownSecrets = await this._readKnownSecretsFromCache()
      let secretEnvVariables = await this.promptSecrets(this._initialDef.definition, this.argv, {
        knownSecrets: Object.keys(knownSecrets),
        formatEnv: true,
      })
      secretEnvVariables = { ...this._applyPrefixToSecrets(knownSecrets), ...secretEnvVariables }
      const nonNullSecretEnvVariables = utils.records.filterValues(secretEnvVariables, utils.guards.is.notNull)

      if (!this.argv.noSecretCaching) {
        await this._writeKnownSecretsToCache(secretEnvVariables)
      }

      env = { ...env, ...nonNullSecretEnvVariables }
    }

    const port = this.argv.port ?? defaultPort

    const urlParseResult = utils.url.parse(this.argv.tunnelUrl)
    if (urlParseResult.status === 'error') {
      throw new errors.BotpressCLIError(`Invalid tunnel URL: ${urlParseResult.error}`)
    }

    const cachedTunnelId = await this.projectCache.get('tunnelId')

    let tunnelId: string
    if (this.argv.tunnelId) {
      tunnelId = this.argv.tunnelId
    } else if (cachedTunnelId) {
      tunnelId = cachedTunnelId
    } else {
      tunnelId = uuid.v4()
    }

    if (cachedTunnelId !== tunnelId) {
      await this.projectCache.set('tunnelId', tunnelId)
    }

    const { url: parsedTunnelUrl } = urlParseResult
    const isSecured = parsedTunnelUrl.protocol === 'https' || parsedTunnelUrl.protocol === 'wss'

    const wsTunnelUrl: string = utils.url.format({ ...parsedTunnelUrl, protocol: isSecured ? 'wss' : 'ws' })
    const httpTunnelUrl: string = utils.url.format({
      ...parsedTunnelUrl,
      protocol: isSecured ? 'https' : 'http',
      path: `/${tunnelId}`,
    })

    let worker: Worker | undefined = undefined

    const supervisor = new utils.tunnel.TunnelSupervisor(wsTunnelUrl, tunnelId, this.logger)
    supervisor.events.on('connected', ({ tunnel }) => {
      // prevents the tunnel from closing due to inactivity
      const timer = setInterval(() => {
        if (tunnel.closed) {
          return handleClose()
        }
        tunnel.hello()
      }, TUNNEL_HELLO_INTERVAL)
      const handleClose = (): void => clearInterval(timer)
      tunnel.events.on('close', handleClose)

      tunnel.events.on('request', (req) => {
        if (!worker) {
          this.logger.debug('Worker not ready yet, ignoring request')
          tunnel.send({ requestId: req.id, status: 503, body: 'Worker not ready yet' })
          return
        }

        void this._forwardTunnelRequest(`http://localhost:${port}`, req)
          .then((res) => {
            tunnel.send(res)
          })
          .catch((thrown) => {
            const err = errors.BotpressCLIError.wrap(
              thrown,
              `An error occurred while handling request ${req.method} ${req.path}`
            )
            this.logger.error(err.message)
            this.logger.debug(errors.BotpressCLIError.fullStack(err))
            tunnel.send({
              requestId: req.id,
              status: 500,
              body: 'Internal error while handling request',
            })
          })
      })
    })

    supervisor.events.on('manuallyClosed', () => {
      this.logger.debug('Tunnel manually closed')
    })

    await supervisor.start()

    await this._runBuild(watchEnabled)

    const signingSecret = await this._issueSigningSecret({ api, externalUrl: httpTunnelUrl })
    worker = await this._spawnWorker({ ...env, BP_SIGNING_SECRETS: signingSecret }, port)

    try {
      await this._deploy(api, httpTunnelUrl)
    } catch (thrown) {
      if (worker.running) {
        await worker.kill()
      }
      throw errors.BotpressCLIError.wrap(thrown, 'An error occurred while deploying the dev server')
    }

    try {
      let watcher: Awaited<ReturnType<typeof utils.filewatcher.FileWatcher.watch>> | undefined
      if (!watchEnabled) {
        await this._disposeBuildResources({ stopEsbuild: true })
        await Promise.race([worker.wait(), supervisor.wait()])
      } else {
        watcher = await utils.filewatcher.FileWatcher.watch(
          this.argv.workDir,
          async (events) => {
            if (!worker) {
              this.logger.debug('Worker not ready yet, ignoring file change event')
              return
            }

            const typescriptEvents = events
              .filter((e) => !e.path.startsWith(this.projectPaths.abs.outDir))
              .filter((e) => pathlib.extname(e.path) === '.ts')

            const packageJsonEvents = events
              .filter((e) => !e.path.startsWith(this.projectPaths.abs.outDir))
              .filter((e) => pathlib.basename(e.path) === 'package.json')

            const distEvents = events.filter((e) => e.path.startsWith(this.projectPaths.abs.distDir))

            if (typescriptEvents.length > 0 || packageJsonEvents.length > 0) {
              this.logger.log('Changes detected, rebuilding')
              await this._restart(api, worker, httpTunnelUrl)
            } else if (distEvents.length > 0) {
              this.logger.log('Changes detected in output directory, reloading worker')
              await worker.reload()
            }
          },
          {
            debounceMs: FILEWATCHER_DEBOUNCE_MS,
          }
        )

        await Promise.race([worker.wait(), watcher.wait(), supervisor.wait()])
      }

      if (worker.running) {
        await worker.kill()
      }
      await watcher?.close()
      supervisor.close()
    } catch (thrown) {
      throw errors.BotpressCLIError.wrap(thrown, 'An error occurred while running the dev server')
    } finally {
      if (worker.running) {
        await worker.kill()
      }
      await this._disposeBuildResources()
    }
  }

  private _restart = async (api: apiUtils.ApiClient, worker: Worker, tunnelUrl: string) => {
    try {
      await this._runBuild()
    } catch (thrown) {
      const error = errors.BotpressCLIError.wrap(thrown, 'Build failed')
      this.logger.error(error.message)
      this.logger.debug(errors.BotpressCLIError.fullStack(error))
      return
    }

    await worker.reload()
    await this._deploy(api, tunnelUrl)
  }

  private _deploy = async (api: apiUtils.ApiClient, tunnelUrl: string) => {
    const { projectType, resolveProjectDefinition } = this.readProjectDefinitionFromFS()

    if (projectType === 'interface') {
      throw new errors.BotpressCLIError('This feature is not available for interfaces.')
    }
    if (projectType === 'integration' && this._initialDef?.type === 'integration') {
      const projectDef = await resolveProjectDefinition()
      this._checkSecrets(projectDef.definition)
      if (projectDef.definition.name !== this._initialDef.definition.name) {
        throw new errors.BotpressCLIError(
          `Integration name changed from "${this._initialDef.definition.name}" to "${projectDef.definition.name}". Renaming integrations during bp dev is not supported. Please restart bp dev.`
        )
      }
      const integrationDef = new sdk.IntegrationDefinition({
        ...projectDef.definition,
        name: this._deployedIntegrationName ?? this._initialDef.definition.name,
      })
      return await this._deployDevIntegration(api, tunnelUrl, integrationDef)
    }
    if (projectType === 'bot') {
      const projectDef = await resolveProjectDefinition()
      this._checkSecrets(projectDef.definition)
      return await this._deployDevBot(api, tunnelUrl, projectDef.definition)
    }
    throw new errors.UnsupportedProjectType()
  }

  private async _writeKnownSecretsToCache(secretEnvVariables: Record<string, string | null>) {
    const knownSecrets: Record<string, string | null> = {}
    for (const [prefixedSecretName, secretValue] of Object.entries(secretEnvVariables)) {
      const secretName = stripSecretEnvVariablePrefix(prefixedSecretName)
      knownSecrets[secretName] = secretValue
    }

    const nonNullKnownSecrets = utils.records.filterValues(knownSecrets, utils.guards.is.notNull)
    if (Object.keys(nonNullKnownSecrets).length === 0) {
      await this.projectCache.rm('secrets')
      return
    }
    await this.projectCache.set('secrets', nonNullKnownSecrets)
  }

  private async _readKnownSecretsFromCache() {
    return (await this.projectCache.get('secrets')) ?? {}
  }

  private _applyPrefixToSecrets(secrets: Record<string, string>): Record<string, string> {
    const prefixedSecretEntries = Object.entries(secrets).map(([secretName, secretValue]) => [
      secretEnvVariableName(secretName),
      secretValue,
    ])
    return Object.fromEntries(prefixedSecretEntries)
  }

  private _checkSecrets(projectDef: sdk.IntegrationDefinition | sdk.BotDefinition) {
    if (this._initialDef?.type !== 'integration' && this._initialDef?.type !== 'bot') {
      return
    }
    const initialSecrets = this._initialDef?.definition.secrets ?? {}
    const currentSecrets = projectDef.secrets ?? {}
    const newSecrets = Object.keys(currentSecrets).filter((s) => !initialSecrets[s])
    if (newSecrets.length > 0) {
      throw new errors.BotpressCLIError('Secrets were added while the server was running. A restart is required.')
    }
  }

  private _spawnWorker = async (env: Record<string, string>, port: number) => {
    const outfile = this.projectPaths.abs.outFileCJS
    const importPath = utils.path.toUnix(outfile)
    const code = `require('${importPath}').default.start(${port})`
    const worker = await Worker.spawn(
      {
        type: 'code',
        code,
        env,
      },
      this.logger
    ).catch((thrown) => {
      throw errors.BotpressCLIError.wrap(thrown, `Could not start dev worker on port ${port}`)
    })

    return worker
  }

  private _runBuild(watchEnabled = true) {
    return new BuildCommand(this.api, this.prompt, this.logger, this.argv)
      .setProjectContext(this.projectContext)
      .run(watchEnabled ? this._buildContext : undefined)
  }

  private async _disposeBuildResources({ stopEsbuild = false } = {}) {
    // Best-effort teardown: this runs from the `finally` of `run()`, so it must never throw —
    // a failure here would mask the original error being propagated by the dev server.
    try {
      await Promise.all([this._buildContext.dispose(), this.projectContext.dispose()])
      if (stopEsbuild) {
        await utils.esbuild.stop()
      }
    } catch (thrown: unknown) {
      const err = errors.BotpressCLIError.map(thrown)
      this.logger.debug(`Failed to dispose build resources: ${err.message}`)
    }
  }

  private async _issueSigningSecret({
    api,
    externalUrl,
  }: {
    api: apiUtils.ApiClient
    externalUrl: string
  }): Promise<string> {
    if (this._initialDef?.type === 'integration') {
      const name = this._deployedIntegrationName ?? this._initialDef.definition.name
      const { version } = this._initialDef.definition

      return await this._issueIntegrationSigningSecret({ api, externalUrl, name, version })
    }

    if (this._initialDef?.type === 'bot') {
      return await this._issueBotSigningSecret({ api, externalUrl })
    }

    throw new errors.UnsupportedProjectType()
  }

  private async _issueIntegrationSigningSecret({
    api,
    externalUrl,
    name,
    version,
  }: {
    api: apiUtils.ApiClient
    externalUrl: string
    name: string
    version: string
  }): Promise<string> {
    const existingIntegration = await this._findDevIntegration(api)

    if (existingIntegration) {
      const { newSigningSecret } = await api.client
        .rotateIntegrationSigningSecrets({ id: existingIntegration.id })
        .catch((thrown: unknown) => {
          throw errors.BotpressCLIError.wrap(thrown, `Could not issue a signing secret for dev integration "${name}"`)
        })

      return newSigningSecret
    }

    const { integration } = await api.client
      .createIntegration({ dev: true, name, version, url: externalUrl })
      .catch((thrown: unknown) => {
        throw errors.BotpressCLIError.wrap(thrown, `Could not create dev integration "${name}"`)
      })

    await this.projectCache.set('devId', integration.id)

    return integration.signingSecret
  }

  private async _issueBotSigningSecret({
    api,
    externalUrl,
  }: {
    api: apiUtils.ApiClient
    externalUrl: string
  }): Promise<string> {
    const existingBot = await this._findDevBot(api)

    if (existingBot) {
      const { newSigningSecret } = await api.client
        .rotateBotSigningSecrets({ id: existingBot.id })
        .catch((thrown: unknown) => {
          throw errors.BotpressCLIError.wrap(thrown, 'Could not issue a signing secret for the dev bot')
        })

      return newSigningSecret
    }

    const line = this.logger.line()
    line.started('Creating dev bot...')

    const { bot } = await api.client.createBot({ dev: true, url: externalUrl }).catch((thrown: unknown) => {
      throw errors.BotpressCLIError.wrap(thrown, 'Could not create dev bot')
    })

    line.log('Dev Bot created')
    line.commit()

    await this.projectCache.set('devId', bot.id)

    return bot.signingSecret
  }

  private async _findDevIntegration(api: apiUtils.ApiClient): Promise<client.Integration | undefined> {
    const devId = await this.projectCache.get('devId')

    if (!devId) {
      return undefined
    }

    const { integration } = await api.client.getIntegration({ id: devId }).catch((thrown: unknown) => {
      const err = errors.BotpressCLIError.wrap(thrown, `Could not find existing dev integration with id "${devId}"`)
      this.logger.warn(err.message)
      this.logger.debug(errors.BotpressCLIError.fullStack(err))

      return { integration: undefined }
    })

    return integration?.dev ? integration : undefined
  }

  private async _findDevBot(api: apiUtils.ApiClient): Promise<client.Bot | undefined> {
    const devId = await this.projectCache.get('devId')

    if (!devId) {
      return undefined
    }

    const { bot } = await api.client.getBot({ id: devId }).catch((thrown: unknown) => {
      const err = errors.BotpressCLIError.wrap(thrown, `Could not find existing dev bot with id "${devId}"`)
      this.logger.warn(err.message)
      this.logger.debug(errors.BotpressCLIError.fullStack(err))

      return { bot: undefined }
    })

    return bot?.dev ? bot : undefined
  }

  private async _deployDevIntegration(
    api: apiUtils.ApiClient,
    externalUrl: string,
    integrationDef: sdk.IntegrationDefinition
  ): Promise<void> {
    const integration = await this._findDevIntegration(api)

    if (!integration) {
      throw new errors.BotpressCLIError('The dev integration could not be found. Please restart bp dev.')
    }

    const line = this.logger.line()
    line.started(`Deploying dev integration ${chalk.bold(integrationDef.name)}...`)

    const createIntegrationBody = {
      ...(await this.prepareCreateIntegrationBody(integrationDef)),
      ...(await this.prepareIntegrationDependencies(integrationDef, api)),
      url: externalUrl,
    }

    const updateIntegrationBody = apiUtils.prepareUpdateIntegrationBody(
      { ...createIntegrationBody, id: integration.id },
      integration
    )

    await api.client.updateIntegration(updateIntegrationBody).catch((thrown) => {
      throw errors.BotpressCLIError.wrap(thrown, `Could not update dev integration "${integrationDef.name}"`)
    })

    line.success(`Dev Integration deployed with id "${integration.id}" at "${externalUrl}"`)
    line.commit()
  }

  private async _deployDevBot(api: apiUtils.ApiClient, externalUrl: string, botDef: sdk.BotDefinition): Promise<void> {
    const bot = await this._findDevBot(api)

    if (!bot) {
      throw new errors.BotpressCLIError('The dev bot could not be found. Please restart bp dev.')
    }

    const updateBotBody = apiUtils.prepareUpdateBotBody(
      {
        ...(await apiUtils.prepareCreateBotBody(botDef)),
        ...(await this.prepareBotDependencies(botDef, api)),
        id: bot.id,
        url: externalUrl,
      },
      bot
    )

    if (!(await this._didDefinitionChange(updateBotBody))) {
      this.logger.log('Skipping deployment step. No changes found in bot.definition.ts')
      return
    }
    const updateLine = this.logger.line()
    updateLine.started('Deploying dev bot...')

    const { bot: updatedBot } = await api.client.updateBot(updateBotBody).catch((thrown) => {
      throw errors.BotpressCLIError.wrap(thrown, 'Could not deploy dev bot')
    })

    this.validateIntegrationRegistration(updatedBot, (failedIntegrations) => {
      throw new errors.BotpressCLIError(
        `Some integrations failed to register:\n${Object.entries(failedIntegrations)
          .map(([key, int]) => `• ${key}: ${int.statusReason}`)
          .join('\n')}`
      )
    })

    updateLine.success(`Dev Bot deployed with id "${updatedBot.id}" at "${externalUrl}"`)
    updateLine.commit()

    const tablesPublisher = new tables.TablesPublisher({ api, logger: this.logger, prompt: this.prompt })
    await tablesPublisher.deployTables({ botId: updatedBot.id, botDefinition: botDef })

    await this.displayIntegrationUrls({ api, bot: updatedBot })
  }

  private async _didDefinitionChange(body: apiUtils.UpdateBotRequestBody | apiUtils.UpdateIntegrationRequestBody) {
    const didChange = !isEqual(body, this._cacheDevRequestBody)
    this._cacheDevRequestBody = { ...body }
    return didChange
  }

  private _forwardTunnelRequest = async (baseUrl: string, request: TunnelRequest): Promise<TunnelResponse> => {
    const axiosConfig = {
      method: request.method,
      url: this._formatLocalUrl(baseUrl, request),
      headers: request.headers,
      data: request.body,
      responseType: 'text',
      validateStatus: () => true,
    } satisfies AxiosRequestConfig

    this.logger.debug(`Forwarding request to ${axiosConfig.url}`)
    const response = await axios(axiosConfig)
    this.logger.debug('Sending back response up the tunnel')

    return {
      requestId: request.id,
      status: response.status,
      headers: this._getHeaders(response.headers),
      body: response.data,
    }
  }

  private _formatLocalUrl = (baseUrl: string, req: TunnelRequest): string => {
    if (req.query) {
      return `${baseUrl}${req.path}?${req.query}`
    }
    return `${baseUrl}${req.path}`
  }

  private _getHeaders = (res: AxiosResponse['headers']): TunnelResponse['headers'] => {
    const headers: TunnelResponse['headers'] = {}
    for (const key in res) {
      if (typeof res[key] === 'string' || typeof res[key] === 'number') {
        headers[key] = String(res[key])
      }
    }
    return headers
  }
}
