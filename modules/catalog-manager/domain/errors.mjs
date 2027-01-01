// Pure domain error hierarchy for Catalog Manager.
// STRICTLY PURE: zero Node built-in, database, filesystem, or HTTP imports.

export class CatalogDomainError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, code?: string, details?: unknown }} [options]
   */
  constructor(message, { status = 400, code = 'CATALOG_ERROR', details = null } = {}) {
    super(String(message || 'Catalog domain error.'));
    this.name = 'CatalogDomainError';
    this.status = Number.isInteger(status) ? status : 400;
    this.code = String(code || 'CATALOG_ERROR');
    if (details !== null && details !== undefined) {
      this.details = details;
    }
  }
}

export class CatalogValidationError extends CatalogDomainError {
  /**
   * @param {string} message
   * @param {{ code?: string, details?: unknown }} [options]
   */
  constructor(message, { code = 'CATALOG_VALIDATION_ERROR', details = null } = {}) {
    super(message, { status: 400, code, details });
    this.name = 'CatalogValidationError';
  }
}

export class CatalogConflictError extends CatalogDomainError {
  /**
   * @param {string} message
   * @param {{ code?: string, details?: unknown }} [options]
   */
  constructor(message, { code = 'CATALOG_CONFLICT', details = null } = {}) {
    super(message, { status: 409, code, details });
    this.name = 'CatalogConflictError';
  }
}

export class CatalogNotFoundError extends CatalogDomainError {
  /**
   * @param {string} message
   * @param {{ code?: string, details?: unknown }} [options]
   */
  constructor(message, { code = 'CATALOG_NOT_FOUND', details = null } = {}) {
    super(message, { status: 404, code, details });
    this.name = 'CatalogNotFoundError';
  }
}
