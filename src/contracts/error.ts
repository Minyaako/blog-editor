export class ContractValidationError extends Error {
  readonly code: string
  readonly path: string

  constructor(code: string, path: string, message: string) {
    super(message)
    this.name = 'ContractValidationError'
    this.code = code
    this.path = path
  }
}
