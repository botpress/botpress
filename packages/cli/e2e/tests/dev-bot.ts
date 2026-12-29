import { Client, isApiError } from '@botpress/client'
import axios from 'axios'
import findProcess from 'find-process'
import fslib from 'fs'
import pathlib from 'path'
import * as uuid from 'uuid'
import impl from '../../src'
import defaults from '../defaults'
import * as retry from '../retry'
import { Test } from '../typings'
import * as utils from '../utils'

const handleExitCode = ({ exitCode }: { exitCode: number }) => {
  if (exitCode !== 0) {
    throw new Error(`Command exited with code ${exitCode}`)
  }
}

const fetchDevBotById = async (client: Client, id: string) => {
  const { bot } = await client.getBot({ id }).catch((err) => {
    if (isApiError(err) && err.type === 'ResourceNotFound') {
      return { bot: undefined }
    }
    throw err
  })
  return bot
}

const readBotCache = async (
  botDir: string
): Promise<{
  botId?: string
  tunnelId?: string
  devId?: string
}> => {
  const botCache = pathlib.join(botDir, '.botpress', 'project.cache.json')
  if (!fslib.existsSync(botCache)) {
    return {}
  }
  const cacheContent: string = await fslib.promises.readFile(botCache, 'utf-8')
  try {
    return JSON.parse(cacheContent)
  } catch {
    return {}
  }
}

const PORT = 8075
const BOT_START_TIMEOUT_MS = 60_000
const DEPLOYMENT_WAIT_MS = 5000

const buildSourceOfBotSavingItsSigningSecrets = ({ signingSecretsPath }: { signingSecretsPath: string }) => `
import { writeFileSync } from 'fs'
import * as bp from '.botpress'

const bot = new bp.Bot({ actions: {} })

export default {
  start: async (port: number) => {
    const server = await bot.start(port)
    writeFileSync(${JSON.stringify(signingSecretsPath)}, process.env.BP_SIGNING_SECRETS ?? '')
    return server
  },
}
`

const waitForSigningSecrets = async (signingSecretsPath: string): Promise<string> => {
  const deadline = Date.now() + BOT_START_TIMEOUT_MS

  while (!fslib.existsSync(signingSecretsPath)) {
    if (Date.now() > deadline) {
      throw new Error(`Expected the bot to start within ${BOT_START_TIMEOUT_MS}ms`)
    }

    await utils.sleep(200)
  }

  return await fslib.promises.readFile(signingSecretsPath, 'utf-8')
}

const findBotProcess = async () => {
  const allProcess = await findProcess('port', PORT)
  const [botProcess] = allProcess

  if (!botProcess || allProcess.length > 1) {
    throw new Error(`Expected to find exactly one process listening on port ${PORT}, found ${allProcess.length}`)
  }

  return botProcess
}

export const devBot: Test = {
  name: 'cli should allow creating and running a bot locally',
  handler: async ({ tmpDir, tunnelUrl, dependencies, ...creds }) => {
    const botpressHomeDir = pathlib.join(tmpDir, '.botpresshome')
    const baseDir = pathlib.join(tmpDir, 'bots')
    const botName = uuid.v4()
    const botDir = pathlib.join(baseDir, botName)

    const argv = {
      ...defaults,
      botpressHome: botpressHomeDir,
      confirm: true,
      ...creds,
    }

    const client = new Client({
      apiUrl: creds.apiUrl,
      token: creds.token,
      workspaceId: creds.workspaceId,
      retry: retry.config,
    })

    await impl.init({ ...argv, workDir: baseDir, name: botName, type: 'bot', template: 'empty' }).then(handleExitCode)
    await utils.fixBotpressDependencies({ workDir: botDir, target: dependencies })
    await utils.npmInstall({ workDir: botDir }).then(handleExitCode)
    await impl.login({ ...argv }).then(handleExitCode)

    const signingSecretsPath = pathlib.join(tmpDir, 'signing-secrets.txt')

    await fslib.promises.writeFile(
      pathlib.join(botDir, 'src', 'index.ts'),
      buildSourceOfBotSavingItsSigningSecrets({ signingSecretsPath })
    )

    // The tunnel server can still be closing the previous tunnel at a restart, so each start needs its own id:
    const startDevCommand = () =>
      impl
        .dev({ ...argv, workDir: botDir, port: PORT, tunnelUrl, tunnelId: uuid.v4(), noSecretCaching: true })
        .then(handleExitCode)

    const cmdPromise = startDevCommand()
    const firstSigningSecret = await waitForSigningSecrets(signingSecretsPath)
    const botProcess = await findBotProcess()

    // The dev command never exits when the bot dies before it is deployed:
    await utils.sleep(DEPLOYMENT_WAIT_MS)

    const botCache = await readBotCache(botDir)
    const { devId: botId } = botCache
    if (!botId) {
      throw new Error('Expected devId to be set in project cache')
    }

    const resp = await axios.get(`http://localhost:${PORT}/health`)
    if (resp.status !== 200) {
      throw new Error(`Expected health endpoint to return 200, got ${resp.status}`)
    }

    process.kill(botProcess.pid)
    await cmdPromise
    await fslib.promises.rm(signingSecretsPath)

    const restartedCmdPromise = startDevCommand()
    const secondSigningSecret = await waitForSigningSecrets(signingSecretsPath)
    const restartedBotProcess = await findBotProcess()

    await utils.sleep(DEPLOYMENT_WAIT_MS)
    process.kill(restartedBotProcess.pid)
    await restartedCmdPromise

    if (firstSigningSecret === '' || secondSigningSecret === '') {
      throw new Error('Expected the bot to have a signing secret each time it starts')
    }

    if (firstSigningSecret === secondSigningSecret) {
      throw new Error('Expected the bot to have a new signing secret after a restart')
    }

    const { devId: restartedBotId } = await readBotCache(botDir)

    if (restartedBotId !== botId) {
      throw new Error(`Expected the restarted dev command to reuse bot ${botId}, got ${restartedBotId}`)
    }

    const apiBot = await fetchDevBotById(client, botId)
    if (!apiBot) {
      throw new Error(`Dev Bot ${botId} should have been created in the backend`)
    }

    await impl.bots.delete({ ...argv, botRef: apiBot.id }).then(utils.handleExitCode)

    if (await fetchDevBotById(client, botId)) {
      throw new Error(`Dev bot ${botId} should have been deleted`)
    }
  },
}
