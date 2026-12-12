import type { PasskeyListResponse } from '~~/shared/types/passkeys'
import { listPasskeys } from '~~/server/services/passkey-repository'

export default defineEventHandler((): PasskeyListResponse => ({
  items: listPasskeys(),
}))
