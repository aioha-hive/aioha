import type { LegacyOperation, LegacySignedTransaction, LegacyTransaction } from '@aioha/types/dist/hive/legacy.js'
import { AiohaProviderBase, type WalletKeyProvider } from '../provider.js'
import { constructTxHeader } from '../../opbuilder.js'
import { type AiohaClient, broadcastTxHF26 } from '../../rpc.js'
import { oldToHF26Operation, oldToHF26Tx } from '../../lib/hf26-adapter.js'
import type { HF26Operation, HF26SignedTransaction, HF26Transaction } from '@aioha/types/dist/hive/hf26.js'
import { SimpleEventEmitter } from '../../lib/event-emitter.js'
import { sha256Bytes } from '../../lib/sha256-browser.js'
import { deriveWalletEncryptionKey as deriveWalletEncryptionKeyFromPassword } from '../../lib/crypto.js'
import { error, UNK_BC_ERROR, UNK_SBC_ERROR } from '../../lib/errors.js'
import {
  AccountAuths,
  KeyTypes,
  LoginOptions,
  LoginResult,
  OperationResult,
  OperationResultObj,
  PersistentLogin,
  PersistentLoginBase,
  Providers,
  SignOperationResult,
  SignOperationResultObj,
  SignOperationResultObjHF26
} from '../../types.js'

export type Sha256Function = (message: Uint8Array) => Promise<Uint8Array> | Uint8Array

export interface BeekeeperWallet {
  importKey(wif: string): Promise<string>
  signDigest(publicKey: string, sigDigest: string): Promise<string>
  encryptData(content: string, key: string, anotherKey?: string, nonce?: number): Promise<string>
  decryptData(content: string, key: string, anotherKey?: string): Promise<string>
}

export interface PersistentLoginBeekeeper extends PersistentLoginBase {
  provider: Providers.Custom
  keys: Partial<Record<KeyTypes, string>>
}

export const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')

export class BeekeeperProvider extends AiohaProviderBase implements WalletKeyProvider {
  private wallet: BeekeeperWallet
  private keys: Partial<Record<KeyTypes, string>>
  private user?: string
  private sha256Fn: Sha256Function

  constructor(
    wallet: BeekeeperWallet,
    keys: Partial<Record<KeyTypes, string>>,
    rpc: AiohaClient,
    emitter: SimpleEventEmitter,
    sha256Fn?: Sha256Function
  ) {
    super(rpc, emitter)
    this.wallet = wallet
    this.keys = keys
    this.sha256Fn = sha256Fn ?? sha256Bytes
  }

  private getKey(keyType: KeyTypes): string {
    const key = this.keys[keyType]
    if (!key) throw new Error(`no ${keyType} key available`)
    return key
  }

  /**
   * Injects a private key into the beekeeper wallet and associates it with a key type.
   * @returns The public key of the injected key
   */
  async setKey(keyType: KeyTypes, wif: string): Promise<string> {
    const publicKey = await this.wallet.importKey(wif)
    this.keys[keyType] = publicKey
    return publicKey
  }

  /** Derives the public key for a WIF private key. */
  async getPublicKey(wif: string): Promise<string> {
    return await this.wallet.importKey(wif)
  }

  /** Derives the wallet encryption key WIF from a password. */
  deriveWalletEncryptionKey(password: string): string {
    return deriveWalletEncryptionKeyFromPassword(password)
  }

  /** Encrypts wallet data with a wallet encryption key WIF. */
  async encryptWalletData(content: string, encryptionKeyWif: string): Promise<string> {
    const publicKey = await this.wallet.importKey(encryptionKeyWif)
    return await this.wallet.encryptData(content, publicKey, publicKey)
  }

  /** Decrypts wallet data with a wallet encryption key WIF. */
  async decryptWalletData(encrypted: string, encryptionKeyWif: string): Promise<string> {
    const publicKey = await this.wallet.importKey(encryptionKeyWif)
    return await this.wallet.decryptData(encrypted, publicKey)
  }

  /** Forgets the key type -> public key associations held by this provider. */
  clearKeys(): void {
    this.keys = {}
  }

  setApi(api: string, fallbackApis?: string[]): void {
    this.rpc.api = api
    if (Array.isArray(fallbackApis)) this.rpc.fallbackApis = fallbackApis
  }

  async login(username: string, options: LoginOptions): Promise<LoginResult> {
    this.emitLoginReq()
    const signed = await this.signMessage(options?.msg ?? 'Login', options.keyType ?? KeyTypes.Posting)
    if (signed.success) {
      this.user = username
      return { ...signed, provider: Providers.Custom, username }
    }
    return { ...signed, provider: Providers.Custom }
  }

  async loginAndDecryptMemo(username: string, options: LoginOptions): Promise<LoginResult> {
    this.emitLoginReq()
    const r = await this.decryptMemo(options!.msg!, options!.keyType ?? KeyTypes.Posting)
    if (r.success) {
      this.user = username
      return { ...r, username, provider: Providers.Custom }
    }
    return { ...r, provider: Providers.Custom }
  }

  async logout() {
    delete this.user
  }

  loadAuth(username: string): boolean {
    this.user = username
    return true
  }

  getUser(): string | undefined {
    return this.user
  }

  getLoginInfo(): PersistentLoginBeekeeper | undefined {
    if (this.getUser())
      return {
        provider: Providers.Custom,
        keys: { ...this.keys }
      }
  }

  loadLogin(username: string, info: PersistentLogin): boolean {
    this.keys = { ...(info as PersistentLoginBeekeeper).keys }
    return this.loadAuth(username)
  }

  async encryptMemo(message: string, keyType: KeyTypes, recipient: string): Promise<OperationResult> {
    this.emitMemoReq()
    try {
      const keys = await this.rpc.callRest<AccountAuths>(`/hafbe-api/accounts/${recipient}/authority`)
      if (!keys[keyType]) throw ''
      const recipientKey = keyType === KeyTypes.Memo ? keys.memo : keys[keyType].key_auths[0][0]
      const ownKey = this.getKey(keyType)
      const encoded = await this.wallet.encryptData(message, ownKey, recipientKey)
      return { success: true, result: encoded }
    } catch {
      return { success: false, errorCode: 5000, error: 'failed to encrypt memo' }
    }
  }

  async encryptMemoWithKeys(message: string, keyType: KeyTypes, recipientKeys: string[]): Promise<OperationResultObj> {
    this.emitMemoReq()
    try {
      const ownKey = this.getKey(keyType)
      const results: { [pub: string]: string } = {}
      for (const k of recipientKeys) results[k] = await this.wallet.encryptData(message, ownKey, k)
      return { success: true, result: results }
    } catch {
      return { success: false, errorCode: 5000, error: 'failed to encrypt memo' }
    }
  }

  async decryptMemo(memo: string, keyType: KeyTypes): Promise<OperationResult> {
    this.emitMemoReq()
    try {
      const key = this.getKey(keyType)
      const decoded = await this.wallet.decryptData(memo, key)
      return { success: true, result: decoded }
    } catch {
      return { success: false, errorCode: 5000, error: 'failed to decrypt memo' }
    }
  }

  async signMessage(message: string, keyType: KeyTypes): Promise<OperationResult> {
    this.emitSignMsg()
    try {
      const key = this.getKey(keyType)
      const digest = await this.sha256Fn(new TextEncoder().encode(message))
      const sig = await this.wallet.signDigest(key, toHex(digest))
      return { success: true, result: sig, publicKey: key }
    } catch {
      return { success: false, errorCode: 5000, error: 'failed to sign message' }
    }
  }

  async signTx(tx: LegacyTransaction, keyType: KeyTypes): Promise<SignOperationResultObj> {
    const signed = await this.signTxHF26(oldToHF26Tx(tx), keyType)
    if (!signed.success) return signed
    const result: LegacySignedTransaction = {
      ...structuredClone(tx),
      signatures: signed.result.signatures
    }
    return { success: true, result }
  }

  async signAndBroadcastTx(tx: LegacyOperation[], keyType: KeyTypes): Promise<SignOperationResult> {
    return await this.signAndBroadcastTxHF26(
      tx.map((t) => oldToHF26Operation(t)),
      keyType
    )
  }

  async signTxHF26(tx: HF26Transaction, keyType: KeyTypes): Promise<SignOperationResultObjHF26> {
    try {
      const key = this.getKey(keyType)
      this.emitSignTx()
      const { transactionDigest } = await import(/* webpackChunkName: 'tx-digest' */ '@aioha/tx-digest')
      const { digest } = await transactionDigest(tx, this.rpc.chainId, this.sha256Fn)
      const sig = await this.wallet.signDigest(key, toHex(digest))
      const result: HF26SignedTransaction = { ...tx, signatures: [sig] }
      return { success: true, result }
    } catch {
      return error(5000, 'failed to sign transaction')
    }
  }

  async signAndBroadcastTxHF26(tx: HF26Operation[], keyType: KeyTypes): Promise<SignOperationResult> {
    try {
      const unsignedTx = (await constructTxHeader(tx, this.rpc.api)) as HF26Transaction
      const signedTx = await this.signTxHF26(unsignedTx, keyType)
      if (!signedTx.success) return signedTx
      const { transactionDigest } = await import(/* webpackChunkName: 'tx-digest' */ '@aioha/tx-digest')
      const txId = (await transactionDigest(unsignedTx, this.rpc.chainId, this.sha256Fn)).txId
      const broadcasted = await broadcastTxHF26(signedTx.result, this.rpc.api, [...this.rpc.fallbackApis])
      if (broadcasted.error)
        return error(
          broadcasted.error.code ?? -32603,
          broadcasted.error.message ?? UNK_BC_ERROR
        )
      return { success: true, result: txId }
    } catch {
      return error(5000, UNK_SBC_ERROR)
    }
  }
}
