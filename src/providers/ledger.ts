import type LedgerApp from '@aioha/ledger-app-hive'
import { AiohaProviderBase } from './provider.js'
import type { LegacyOperation, LegacyTransaction } from '@aioha/types/dist/hive/legacy.js'
import {
  LoginOptions,
  LoginResult,
  OperationResult,
  SignOperationResult,
  KeyTypes,
  Providers,
  OperationError,
  PersistentLoginLedger,
  PersistentLogin,
  AccountDiscStream,
  SignOperationResultObj,
  DiscoverOptions,
  DiscoverAccResult,
  DiscoverKeysOptions,
  DiscoverKeyResult,
  KeyDiscStream,
  DiscUsers,
  DiscUserAuth,
  SignOperationResultObjHF26
} from '../types.js'
import { type AiohaClient, broadcastTx, broadcastTxHF26, getKeyRefs } from '../rpc.js'
import { constructTxHeader } from '../opbuilder.js'
import { sha256 } from '../lib/sha256-browser.js'
import { SimpleEventEmitter } from '../lib/event-emitter.js'
import { error, loginError, UNK_BC_ERROR, UNK_SBC_ERROR } from '../lib/errors.js'
import { HF26Operation, HF26Transaction } from '@aioha/types'

const CONN_ERROR = 'Failed to establish connection to the device'
const MEMO_ERROR = 'Memo cryptography is not supported in Ledger provider'

enum SlipRole {
  owner = 0,
  active = 1,
  memo = 3,
  posting = 4
}

const SlipRoleToStr = ['owner', 'active', '', 'memo', 'posting']

interface DiscoveredAccs {
  username: string
  path: string
  pubkey: string
}

interface DiscSession {
  stopped: boolean
  stream?: AccountDiscStream
}

const traverseConfig = {
  maxAccountGap: 2,
  maxKeyGap: 2,
  maxKeySearch: 1024
}

const makePath = (role: SlipRole, accountIdx: number, keyIdx: number) => {
  return `m/48'/13'/${role}'/${accountIdx}'/${keyIdx}'`
}

// list of error codes: https://gitlab.com/engrave/ledger/app-hive/-/blob/master/doc/COMMANDS.md#status-words
const errorCodes: {
  [code: number]: {
    code: number
    msg: string
  }
} = {
  0x6985: {
    code: 4001,
    msg: 'Request has been rejected'
  },
  0xb006: {
    code: 5904,
    msg: 'Hash signing is not enabled'
  }
}

// https://gitlab.com/engrave/ledger/hiveledger/-/blob/main/src/modules/hive/accountDiscovery/discoverAccounts/discoverAccounts.ts
const searchAccounts = async (
  role: SlipRole,
  app: LedgerApp,
  targetUser?: string,
  api?: string,
  stream?: DiscSession,
  accountIndex?: number
) => {
  const foundAccounts: DiscoveredAccs[] = []
  const lastAccountIndex = accountIndex ?? Infinity
  outerLoop: for (
    let accountIdx = accountIndex ?? 0, accountGap = 0;
    accountIdx <= lastAccountIndex && accountGap < traverseConfig.maxAccountGap;
    accountIdx++
  ) {
    for (let keyIndex = 0, keyGap = 0; keyGap < traverseConfig.maxKeyGap; keyIndex += 1) {
      if (stream && stream.stopped) return foundAccounts
      const path = makePath(role, accountIdx, keyIndex)
      const pubkey = await app.getPublicKey(path, false)
      if (stream && stream.stopped) return foundAccounts
      const accounts = await getKeyRefs([pubkey], api)
      let accountExists = false
      if (!accounts.error && accounts.result && Array.isArray(accounts.result.accounts))
        for (let i in accounts.result.accounts)
          if (Array.isArray(accounts.result.accounts[i]))
            for (let j in accounts.result.accounts[i]) {
              accountExists = true
              const found = {
                username: accounts.result.accounts[i][j],
                path,
                pubkey
              }
              foundAccounts.push(found)
              if (stream && typeof stream.stream === 'function')
                stream.stream({ ...found, role: SlipRoleToStr[role] }, () => (stream.stopped = true))
              if (targetUser === accounts.result.accounts[i][j]) break outerLoop
            }
      if (accountExists) {
        accountGap = 0
        keyGap = 0
      } else {
        keyGap++
        if (keyGap === traverseConfig.maxKeyGap && keyIndex === traverseConfig.maxKeyGap - 1) {
          accountGap += 1
        }
      }
    }
  }
  return foundAccounts
}

const searchAccountsAllRolesForUser = async (
  app: LedgerApp,
  targetUser: string,
  api?: string
): Promise<DiscoveredAccs | null> => {
  const roles = [SlipRole.owner, SlipRole.active, SlipRole.posting]
  for (let r in roles) {
    const discoveredAccounts = await searchAccounts(roles[r], app, targetUser, api)
    const found = discoveredAccounts.find((a) => a.username === targetUser)
    if (found) return found
  }
  return null
}

const searchAccountsByPathsForUser = async (
  app: LedgerApp,
  targetUser: string,
  paths: string[],
  api?: string
): Promise<DiscoveredAccs | null> => {
  // verify that the public key for path actually corresponds to the targetUser
  if (paths.length === 0 || typeof paths[0] !== 'string') return null
  // TODO: iterate over each path after HF28 to lookup and return for all roles provided
  const pubkey = await app.getPublicKey(paths[0], false)
  const accounts = await getKeyRefs([pubkey], api)
  if (
    accounts.result &&
    accounts.result.accounts &&
    Array.isArray(accounts.result.accounts[0]) &&
    accounts.result.accounts[0].includes(targetUser)
  )
    return {
      username: targetUser,
      path: paths[0],
      pubkey: pubkey
    }
  else return null
}

const connectionFailedError = error(5900, CONN_ERROR)

export class Ledger extends AiohaProviderBase {
  private path?: string
  private username?: string
  private provider?: LedgerApp
  sha256 = sha256

  constructor(rpc: AiohaClient, emitter: SimpleEventEmitter) {
    super(rpc, emitter)
  }

  private async getLib(): Promise<typeof LedgerApp> {
    let app = (await import(/* webpackChunkName: 'ledger' */ '@aioha/ledger-app-hive')).default
    //@ts-ignore
    if (typeof app.default !== 'undefined' && app.__esModule) app = app.default
    return app
  }

  /**
   * Establish connection with the device. To be called every time before any other interaction.
   * @returns Whether the connection has been established successfully or not.
   */
  private async checkConnection(): Promise<boolean> {
    try {
      if (!this.provider) {
        const TransportWebUSB = (await import(/* webpackChunkName: 'ledger' */ '@aioha/ledger-app-hive/lib/transport/web-usb.js'))
          .default
        const app = await this.getLib()
        const t = await TransportWebUSB.create()
        this.provider = new app(t)
        t.on('disconnect', () => delete this.provider)
      }
      return true
    } catch {
      return false
    }
  }

  private async closeConnection() {
    if (this.provider) {
      await this.provider.transport.close()
      delete this.provider
    }
  }

  async login(username: string, options: LoginOptions): Promise<LoginResult> {
    if (!(await this.checkConnection())) return loginError(5900, CONN_ERROR, Providers.Ledger)
    try {
      // username check
      try {
        const pathSpecified = Array.isArray(options.paths) && options.paths.length > 0
        const userFound = pathSpecified
          ? await searchAccountsByPathsForUser(this.provider!, username, options.paths!, this.rpc.api)
          : await searchAccountsAllRolesForUser(this.provider!, username, this.rpc.api)
        if (!userFound) {
          await this.closeConnection()
          return loginError(
            5901,
            'Username is not associated with the device' + (pathSpecified ? ' for the specified path' : ''),
            Providers.Ledger
          )
        }
        try {
          // obtain signature
          // message signing is supported as of v1.2.0 however it isn't on ledger live yet :\
          // const signature = await app.signMessage(options.msg ?? 'Aioha app login', userFound.path)
          this.emitLoginReq()
          const signature = await this.provider!.signHash(await this.sha256(options.msg ?? 'Aioha app login'), userFound.path)
          this.username = username
          this.path = userFound.path
          localStorage.setItem('ledgerPath', this.path)
          return {
            provider: Providers.Ledger,
            success: true,
            result: signature,
            publicKey: userFound.pubkey,
            username
          }
        } catch (e: any) {
          await this.closeConnection()
          const statusCode: number = e.statusCode
          return loginError(
            errorCodes[statusCode] ? errorCodes[statusCode].code : 5903,
            errorCodes[statusCode] ? errorCodes[statusCode].msg : (e.message ?? e.toString()),
            Providers.Ledger
          )
        }
      } catch (e) {
        await this.closeConnection()
        return loginError(5902, 'Failed to search accounts', Providers.Ledger)
      }
    } catch (e) {
      return loginError(5000, (e as any).message ?? 'Failed to login', Providers.Ledger)
    }
  }

  async loginAndDecryptMemo(username: string, options: LoginOptions): Promise<LoginResult> {
    return {
      provider: Providers.Ledger,
      ...(await this.decryptMemo())
    }
  }

  async logout(): Promise<void> {
    try {
      await this.closeConnection()
      delete this.username
      delete this.path
      this.rmItems(['ledgerPath'])
    } catch {}
  }

  async discoverAccounts(stream?: AccountDiscStream, options?: DiscoverOptions): Promise<DiscoverAccResult> {
    if (!(await this.checkConnection())) return connectionFailedError
    const roles: { [name: string]: SlipRole } = {
      owner: SlipRole.owner,
      active: SlipRole.active,
      posting: SlipRole.posting
    }
    const result: DiscUsers = {}
    const session: DiscSession = { stopped: false, stream }
    try {
      for (let r in roles)
        if (!options || !Array.isArray(options.roles) || options.roles.length === 0 || options.roles.includes(r as KeyTypes)) {
          const discoveredAccounts = await searchAccounts(
            roles[r],
            this.provider!,
            undefined,
            this.rpc.api,
            session,
            options?.accountIndex
          )
          for (let a in discoveredAccounts) {
            const auth: DiscUserAuth = {
              pubkey: discoveredAccounts[a].pubkey,
              path: discoveredAccounts[a].path,
              role: r
            }
            if (!result[discoveredAccounts[a].username]) result[discoveredAccounts[a].username] = [auth]
            else result[discoveredAccounts[a].username].push(auth)
          }
        }
      return {
        success: true,
        result
      }
    } catch {
      return error(5902, 'Failed to search accounts')
    }
  }

  async discoverPubKeys(stream?: KeyDiscStream, options?: DiscoverKeysOptions): Promise<DiscoverKeyResult> {
    if (!(await this.checkConnection())) return connectionFailedError
    const roles: { [name: string]: SlipRole } = {
      owner: SlipRole.owner,
      active: SlipRole.active,
      posting: SlipRole.posting,
      memo: SlipRole.memo
    }
    const confirm =
      !!options?.confirm &&
      typeof options.accountIndex === 'number' &&
      Array.isArray(options.roles) &&
      options.roles.length === 1 &&
      typeof options.keyIndex === 'number'
    const accountIndex = Math.max(0, Math.trunc(options?.accountIndex ?? 0))
    const keyIndex = Math.max(0, Math.trunc(options?.keyIndex ?? 0))
    const result: DiscUserAuth[] = []
    let stopped = false
    try {
      for (let r in roles) {
        if (stopped) break
        if (!options || !Array.isArray(options.roles) || options.roles.length === 0 || options.roles.includes(r as KeyTypes)) {
          const path = makePath(roles[r], accountIndex, keyIndex)
          const pubkey = await this.provider!.getPublicKey(path, confirm)
          const key: DiscUserAuth = {
            pubkey,
            path,
            role: r
          }
          result.push(key)
          try {
            if (typeof stream === 'function') stream(key, () => (stopped = true))
          } catch {}
          if (stopped) break
        }
      }
      return {
        success: true,
        result
      }
    } catch (e: any) {
      const statusCode: number = e.statusCode
      return error(
        errorCodes[statusCode] ? errorCodes[statusCode].code : 5902,
        errorCodes[statusCode] ? errorCodes[statusCode].msg : (e.message ?? e.toString())
      )
    }
  }

  loadAuth(username: string): boolean {
    const [path] = this.getItems('ledgerPath')
    if (!path) return false
    this.username = username
    this.path = path
    return true
  }

  getUser(): string | undefined {
    return this.username
  }

  getLoginInfo(): PersistentLoginLedger | undefined {
    if (this.getUser())
      return {
        provider: Providers.Ledger,
        path: this.path!
      }
  }

  loadLogin(username: string, info: PersistentLogin): boolean {
    const path = (info as PersistentLoginLedger).path
    this.username = username
    this.path = path
    localStorage.setItem('ledgerPath', path)
    return true
  }

  encryptMemo(): Promise<OperationError> {
    return this.decryptMemo()
  }

  encryptMemoWithKeys(): Promise<OperationError> {
    return this.encryptMemo()
  }

  async decryptMemo(): Promise<OperationError> {
    return error(4200, MEMO_ERROR)
  }

  async signMessage(message: string, keyType: KeyTypes): Promise<OperationResult> {
    if (!(await this.checkConnection())) return connectionFailedError
    if (!this.path) throw new Error('no path?')
    try {
      this.emitSignMsg()
      const signature = await this.provider!.signHash(await this.sha256(message), this.path)
      return {
        success: true,
        result: signature
      }
    } catch (e: any) {
      const statusCode: number = e.statusCode
      return error(
        errorCodes[statusCode] ? errorCodes[statusCode].code : 5903,
        errorCodes[statusCode] ? errorCodes[statusCode].msg : (e.message ?? e.toString())
      )
    }
  }

  signTx = this.signFwd
  signAndBroadcastTx = this.signBcFwd

  async signTxHF26(tx: HF26Transaction, keyType: KeyTypes): Promise<SignOperationResultObjHF26> {
    if (!(await this.checkConnection())) return connectionFailedError
    if (!this.path) throw new Error('no path?')
    try {
      this.emitSignTx()
      const signedTx = await this.provider!.signTransaction(tx, this.path, this.rpc.chainId)
      return {
        success: true,
        result: signedTx
      }
    } catch (e: any) {
      const statusCode: number = e.statusCode
      return error(
        errorCodes[statusCode] ? errorCodes[statusCode].code : 5903,
        errorCodes[statusCode] ? errorCodes[statusCode].msg : (e.message ?? e.toString())
      )
    }
  }

  async signAndBroadcastTxHF26(tx: HF26Operation[], keyType: KeyTypes): Promise<SignOperationResult> {
    try {
      const unsignedTx = (await constructTxHeader(tx, this.rpc.api)) as HF26Transaction
      const signedTx = await this.signTxHF26(unsignedTx, KeyTypes.Active)
      if (!signedTx.success) return signedTx
      const app = await this.getLib()
      const txId = await app.getTxId(unsignedTx)
      const broadcasted = await broadcastTxHF26(signedTx.result, this.rpc.api)
      if (broadcasted.error) return error(broadcasted.error.code ?? -32603, broadcasted.error.message ?? UNK_BC_ERROR)
      else
        return {
          success: true,
          result: txId
        }
    } catch (e) {
      return error(5000, UNK_SBC_ERROR)
    }
  }
}
