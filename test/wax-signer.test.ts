import { describe, it, expect } from 'vitest'
import { createWaxFoundation } from '@hiveio/wax'
import { sha256 } from '@noble/hashes/sha2.js'
import { Aioha } from '../src/index.js'
import { PlaintextKeyProvider } from '../src/providers/custom/plaintext.js'
import { WaxAiohaSigner } from '../src/lib/wax-signer.js'
import { KeyTypes } from '../src/types.js'

const TEST_WIF = '5JkFnXrLM2ap9t3AmAxBJvQHF7xSKtnTrCTginQCkhzU5S7ecPT'
const TAPOS_BLOCK_ID = '0000000000000000000000000000000000000000'
const EXPIRATION = new Date(Date.now() + 30 * 60 * 1000)

const createAioha = async () => {
  const provider = new PlaintextKeyProvider(TEST_WIF, undefined, sha256)
  const aioha = new Aioha()
  aioha.registerCustomProvider('plaintext', provider)
  const login = await aioha.login('plaintext', 'techcoderx', { keyType: KeyTypes.Posting })
  expect(login.success).toBe(true)
  return { aioha, publicKey: provider.getPublicKey(TEST_WIF) }
}

describe('WaxAiohaSigner', () => {
  it('signs a wax transaction', async () => {
    const { aioha, publicKey } = await createAioha()
    const wax = await createWaxFoundation()
    const tx = wax.createTransactionWithTaPoS(TAPOS_BLOCK_ID, EXPIRATION)
    tx.pushOperation({
      vote_operation: {
        voter: 'techcoderx',
        author: 'someone',
        permlink: 'test-post',
        weight: 10000
      }
    })

    await WaxAiohaSigner.for(aioha, 'posting').signTransaction(tx)

    expect(tx.isSigned()).toBe(true)
    expect(tx.signatureKeys).toEqual([publicKey])
  })

  it('encrypts operations before signing', async () => {
    const { aioha, publicKey } = await createAioha()
    const wax = await createWaxFoundation()
    const tx = wax.createTransactionWithTaPoS(TAPOS_BLOCK_ID, EXPIRATION)
    tx.startEncrypt(publicKey, publicKey)
      .pushOperation({
        comment_operation: {
          parent_author: '',
          parent_permlink: 'test',
          author: 'techcoderx',
          permlink: 'test-post',
          title: '',
          body: 'secret body',
          json_metadata: ''
        }
      })
      .stopEncrypt()

    await WaxAiohaSigner.for(aioha, 'posting').signTransaction(tx)

    expect(tx.isSigned()).toBe(true)
    const operation = JSON.parse(tx.toApi()).operations[0]
    expect(operation.value.body).toMatch(/^#/)
  })
})
