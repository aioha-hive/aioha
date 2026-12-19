import type { LegacySignedTransaction } from '@aioha/types/dist/hive/legacy.js'
import type { MessageType as HaMsgType } from './lib/hiveauth-wrapper.js'
import type { HF26SignedTransaction } from '@aioha/types/dist/hive/hf26.js'

export enum Providers {
  Keychain = 'keychain',
  HiveSigner = 'hivesigner',
  HiveAuth = 'hiveauth',
  Ledger = 'ledger',
  PeakVault = 'peakvault',
  MetaMaskSnap = 'metamasksnap',
  ViewOnly = 'viewonly',
  Custom = 'custom'
}

/**
 * Provider identifier accepted by login/registration APIs. Accepts any built-in
 * `Providers` enum value, or any string used as the name of a registered custom provider.
 * The `(string & {})` form preserves enum-value autocomplete in TypeScript while still
 * allowing arbitrary strings.
 */
export type LoginProvider = Providers | (string & {})

export enum KeyTypes {
  Posting = 'posting',
  Active = 'active',
  Owner = 'owner',
  Memo = 'memo'
}

export interface LoginOptions {
  msg?: string
  keyType?: KeyTypes
  loginTitle?: string
  paths?: string[]
  hivesigner?: {
    state?: string
  }
  hiveauth?: {
    /**
     * @deprecated Use [`hiveauth_login_request` event](https://aioha.dev/docs/core/jsonrpc#hiveauth-login-request) instead
     */
    cbWait?: (payload: string, evt: HaMsgType, cancel: () => void) => any
  }
  metamask?: {
    accountIdx?: number
    validateUser?: boolean
  }
}

export interface LoginOptionsNI {
  keyType?: KeyTypes
  ignorePersistence?: boolean
  hivesigner?: {
    accessToken: string
    expiry: number
  }
}

interface BaseResult {
  success: boolean
}

export interface LoginResultSuccess extends BaseResult {
  success: true
  provider: LoginProvider
  result: string
  username: string
  publicKey?: string
}

export interface LoginResultError extends BaseResult {
  success: false
  provider?: LoginProvider
  error: string
  errorCode: number
}

export type LoginResult = LoginResultSuccess | LoginResultError

export interface DiscoverOptions {
  accountIndex?: number
  roles?: KeyTypes[]
}

export interface DiscoverKeysOptions extends DiscoverOptions {
  /**
   * Key index of the derivation path for Ledger provider
   */
  keyIndex?: number
  /**
   * Ask the provider to confirm the key on the device before returning it.
   * Supported by Ledger when discovering a single key.
   */
  confirm?: boolean
}

export interface DiscUserAuth {
  pubkey: string
  path?: string
  role: string
}

export interface DiscUsers {
  [user: string]: DiscUserAuth[]
}

export interface AccountDiscStreamObj extends DiscUserAuth {
  username: string
  index?: number
}
type DiscStream<T> = (discovered: T, stop: () => void) => any
export type AccountDiscStream = DiscStream<AccountDiscStreamObj>
export type KeyDiscStream = DiscStream<DiscUserAuth>

export interface OperationError extends BaseResult {
  success: false
  error: string
  errorCode: number
}

export interface OperationSuccess extends BaseResult {
  success: true
  result: string
  publicKey?: string
}

export interface OperationSuccessObj extends BaseResult {
  success: true
  result: object
  publicKey?: string
}

export interface DiscoverAccSuccess extends BaseResult {
  success: true
  result: DiscUsers
}

export interface DiscoverKeySuccess extends BaseResult {
  success: true
  result: DiscUserAuth[]
}

export type OperationResult = OperationSuccess | OperationError
export type OperationResultObj = OperationSuccessObj | OperationError
export type DiscoverAccResult = DiscoverAccSuccess | OperationError
export type DiscoverKeyResult = DiscoverKeySuccess | OperationError

interface SignOperationSuccess<T = string> extends BaseResult {
  success: true
  result: T
}

export type SignOperationResult = SignOperationSuccess | OperationError
export type SignOperationResultObj = SignOperationSuccess<LegacySignedTransaction> | OperationError
export type SignOperationResultObjHF26 = SignOperationSuccess<HF26SignedTransaction> | OperationError

export interface VoteParams {
  author: string
  permlink: string
  weight: number
}

export enum Asset {
  HIVE = 'HIVE',
  HBD = 'HBD'
}

export type Events =
  | 'connect'
  | 'disconnect'
  | 'account_changed'
  | 'hiveauth_login_request'
  | 'hiveauth_challenge_request'
  | 'hiveauth_sign_request'
  | 'login_request'
  | 'memo_request'
  | 'sign_msg_request'
  | 'sign_tx_request'

export interface PersistentLoginBase {
  provider: LoginProvider
  pubKey?: string
  exp?: number
}

export interface PersistentLoginLedger extends PersistentLoginBase {
  provider: Providers.Ledger
  path: string
}

export interface PersistentLoginHiveAuth extends PersistentLoginBase {
  provider: Providers.HiveAuth
  token?: string
  key: string
  exp: number
}

export interface PersistentLoginHiveSigner extends PersistentLoginBase {
  provider: Providers.HiveSigner
  token: string
  exp: number
}

export interface PersistentLoginMetamaskSnap extends PersistentLoginBase {
  provider: Providers.MetaMaskSnap
  accIdx: number
}

export type PersistentLogin =
  | PersistentLoginBase
  | PersistentLoginLedger
  | PersistentLoginHiveAuth
  | PersistentLoginHiveSigner
  | PersistentLoginMetamaskSnap
export type PersistentLogins = { [username: string]: PersistentLogin }
export type PersistentLoginProvs = { [username: string]: LoginProvider }

export type VscFer = 'transfer' | 'withdraw' | 'consensus_stake' | 'consensus_unstake' | 'stake_hbd' | 'unstake_hbd'
export enum VscStakeType {
  Consensus,
  HBD
}
export interface VscTxIntent {
  args: any
  type: string
}

interface AccountAuth {
  key_auths: [string, string][]
  account_auths: [string, string][]
  weight_threshold: number
}

export interface AccountAuths {
  owner: AccountAuth
  active: AccountAuth
  posting: AccountAuth
  memo: string
  witness_signing: string
}

export enum AuthAction {
  Add = 'add',
  Remove = 'remove'
}

export enum AuthType {
  Account = 'account',
  Key = 'key'
}
