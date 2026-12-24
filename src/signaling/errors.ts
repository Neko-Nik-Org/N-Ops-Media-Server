export type ErrorCode =
  | 'invalid_json'
  | 'invalid_request'
  | 'rate_limited'
  | 'unauthorized'
  | 'not_joined'
  | 'already_joined'
  | 'room_not_found'
  | 'room_full'
  | 'duplicate_user'
  | 'not_found'
  | 'not_allowed'
  | 'cannot_consume'
  | 'internal_error'

export class ClientError extends Error {
  constructor(
    readonly code: ErrorCode,
    detail?: string,
  ) {
    super(detail ?? code)
  }
}
