/** 业务校验错误：路由层统一转成 4xx，避免把可预期的冲突报成 500。 */
export class DomainError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly code = 'DOMAIN_ERROR',
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}
