// Protocol Installer Module — Domain Errors (PURE, ZERO I/O)

export class ProtocolInstallDomainError extends Error {
  constructor(message, { status = 400, code = 'PROTOCOL_INSTALL_ERROR', details = null } = {}) {
    super(String(message || 'Protocol installation error.'));
    this.name = 'ProtocolInstallDomainError';
    this.status = status;
    this.code = code;
    if (details !== null && details !== undefined) {
      this.details = details;
    }
  }
}

export class ProtocolValidationError extends ProtocolInstallDomainError {
  constructor(message, options = {}) {
    const opts = typeof options === 'string' ? { code: options } : (options || {});
    super(message, {
      status: opts.status ?? 400,
      code: opts.code ?? 'PROTOCOL_VALIDATION_ERROR',
      details: opts.details ?? null,
    });
    this.name = 'ProtocolValidationError';
  }
}

export class ProtocolConflictError extends ProtocolInstallDomainError {
  constructor(message, options = {}) {
    const opts = typeof options === 'string' ? { code: options } : (options || {});
    super(message, {
      status: opts.status ?? 409,
      code: opts.code ?? 'PROTOCOL_CONFLICT',
      details: opts.details ?? null,
    });
    this.name = 'ProtocolConflictError';
  }
}

export class ProtocolVerificationError extends ProtocolInstallDomainError {
  constructor(message, options = {}) {
    const opts = typeof options === 'string' ? { code: options } : (options || {});
    super(message, {
      status: opts.status ?? 400,
      code: opts.code ?? 'PROTOCOL_VERIFICATION_FAILED',
      details: opts.details ?? null,
    });
    this.name = 'ProtocolVerificationError';
  }
}
