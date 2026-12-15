/**
 * OpenAPI 3.0 specification for the PayGuard FinOps API.
 */
export const swaggerSpec = {
  openapi: '3.0.3',
  info: {
    title: 'PayGuard FinOps API',
    version: '2.0.0',
    description:
      'B2B Vendor Payout, Statutory TDS Tax-Split (Sec 194C/194J) & Double-Entry Settlement Engine with JWT RBAC, Zod validation, pessimistic row locking, and atomic idempotency guarantees.',
  },
  servers: [
    {
      url: '/',
      description: 'Current API host',
    },
  ],
  tags: [
    { name: 'System', description: 'Health checks and observability' },
    { name: 'Auth', description: 'JWT authentication and session inspection' },
    { name: 'Ledger', description: 'Dashboard telemetry and double-entry audit' },
    { name: 'Payouts', description: 'ACID vendor payout execution and reversals (ADMIN)' },
  ],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Obtain a JWT from POST /api/auth/login and pass as Bearer token.',
      },
    },
    schemas: {
      ErrorResponse: {
        type: 'object',
        properties: {
          error: { type: 'string', example: 'Forbidden: VIEWER role cannot perform this action' },
          code: { type: 'string', example: 'FORBIDDEN' },
        },
      },
      ValidationErrorResponse: {
        type: 'object',
        properties: {
          error: { type: 'string', example: 'Validation failed' },
          code: { type: 'string', example: 'VALIDATION_ERROR' },
          fieldErrors: {
            type: 'object',
            additionalProperties: {
              type: 'array',
              items: { type: 'string' },
            },
          },
        },
      },
      AuthUser: {
        type: 'object',
        properties: {
          id: { type: 'integer', example: 1 },
          email: { type: 'string', example: 'admin@payguard.dev' },
          name: { type: 'string', example: 'FinOps Admin' },
          role: { type: 'string', enum: ['ADMIN', 'VIEWER'] },
        },
      },
      LoginRequest: {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: { type: 'string', format: 'email', example: 'admin@payguard.dev' },
          password: { type: 'string', example: 'Admin@123' },
        },
      },
      LoginResponse: {
        type: 'object',
        properties: {
          token: { type: 'string' },
          user: { $ref: '#/components/schemas/AuthUser' },
        },
      },
      CreatePayoutRequest: {
        type: 'object',
        required: ['idempotencyKey', 'billReference', 'grossAmountPaise', 'tdsRatePercent'],
        properties: {
          idempotencyKey: { type: 'string', minLength: 4, maxLength: 100, example: 'bill-2026-0001' },
          billReference: { type: 'string', minLength: 2, maxLength: 50, example: 'INV-AWS-9041' },
          reserveAccountId: { type: 'integer', default: 1, example: 1 },
          vendorAccountId: { type: 'integer', default: 2, example: 2 },
          grossAmountPaise: { type: 'integer', minimum: 1, example: 100000 },
          tdsRatePercent: { type: 'integer', enum: [2, 10], example: 2 },
        },
      },
      Account: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          name: { type: 'string' },
          account_type: {
            type: 'string',
            enum: ['OPERATING_RESERVE', 'VENDOR', 'TDS_TAX_VAULT', 'PLATFORM_FEE'],
          },
          balance_paise: { type: 'string', description: 'BIGINT string in paise' },
        },
      },
      Payout: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          idempotency_key: { type: 'string' },
          bill_reference: { type: 'string' },
          reserve_account_id: { type: 'integer' },
          vendor_account_id: { type: 'integer' },
          gross_amount_paise: { type: 'string' },
          tds_paise: { type: 'string' },
          fee_paise: { type: 'string' },
          vendor_net_paise: { type: 'string' },
          tds_rate_percent: { type: 'integer', enum: [2, 10] },
          status: { type: 'string', enum: ['SETTLED', 'REVERSED'] },
          initiated_by: { type: 'integer', nullable: true },
          reversed_by: { type: 'integer', nullable: true },
          initiated_by_name: { type: 'string', nullable: true },
          reversed_by_name: { type: 'string', nullable: true },
          created_at: { type: 'string', format: 'date-time' },
        },
      },
      LedgerEntry: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          payout_id: { type: 'integer' },
          account_id: { type: 'integer' },
          account_name: { type: 'string' },
          entry_type: { type: 'string', enum: ['DEBIT', 'CREDIT'] },
          amount_paise: { type: 'string' },
          description: { type: 'string' },
          created_at: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
  paths: {
    '/api/health': {
      get: {
        tags: ['System'],
        summary: 'Database and service health check',
        responses: {
          '200': {
            description: 'Service and PostgreSQL connection healthy',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    status: { type: 'string', example: 'ok' },
                    db: { type: 'string', example: 'connected' },
                    latencyMs: { type: 'number', example: 3.12 },
                    uptimeSec: { type: 'number', example: 42 },
                  },
                },
              },
            },
          },
          '503': {
            description: 'Database unreachable',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ErrorResponse' },
              },
            },
          },
        },
      },
    },
    '/api/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Authenticate and receive a 24h JWT',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/LoginRequest' },
            },
          },
        },
        responses: {
          '200': {
            description: 'Authenticated successfully',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/LoginResponse' },
              },
            },
          },
          '400': {
            description: 'Invalid request payload',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ValidationErrorResponse' },
              },
            },
          },
          '401': {
            description: 'Invalid credentials',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ErrorResponse' },
              },
            },
          },
        },
      },
    },
    '/api/auth/me': {
      get: {
        tags: ['Auth'],
        summary: 'Inspect current authenticated user',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': {
            description: 'Current session user',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    user: { $ref: '#/components/schemas/AuthUser' },
                  },
                },
              },
            },
          },
          '401': {
            description: 'Missing or invalid JWT',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ErrorResponse' },
              },
            },
          },
        },
      },
    },
    '/api/dashboard': {
      get: {
        tags: ['Ledger'],
        summary: 'Fetch account vaults, recent payouts with actor audit, ledger entries, and zero-sum audit',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': {
            description: 'Dashboard snapshot',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    accounts: { type: 'array', items: { $ref: '#/components/schemas/Account' } },
                    payouts: { type: 'array', items: { $ref: '#/components/schemas/Payout' } },
                    ledger_entries: { type: 'array', items: { $ref: '#/components/schemas/LedgerEntry' } },
                    audit: {
                      type: 'object',
                      properties: {
                        net_ledger_sum_paise: { type: 'string', example: '0' },
                        total_entries: { type: 'integer', example: 4 },
                        is_balanced: { type: 'boolean', example: true },
                      },
                    },
                  },
                },
              },
            },
          },
          '401': {
            description: 'Missing or invalid JWT',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ErrorResponse' },
              },
            },
          },
        },
      },
    },
    '/api/payouts': {
      post: {
        tags: ['Payouts'],
        summary: 'Execute an ACID 3-way split vendor payout (ADMIN only)',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/CreatePayoutRequest' },
            },
          },
        },
        responses: {
          '201': {
            description: 'Payout settled and 4 double-entry ledger rows committed',
          },
          '200': {
            description: 'Idempotent replay of previously committed payout',
          },
          '400': {
            description: 'Zod validation error or missing account',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ValidationErrorResponse' },
              },
            },
          },
          '401': { description: 'Unauthorized' },
          '403': { description: 'Forbidden (requires ADMIN role)' },
          '409': { description: 'Idempotency key reused with mismatched payload' },
          '422': { description: 'Insufficient funds in reserve account' },
        },
      },
    },
    '/api/payouts/{id}/reverse': {
      post: {
        tags: ['Payouts'],
        summary: 'Issue immutable compensating credit-note reversal entries (ADMIN only)',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'integer', minimum: 1 },
          },
        ],
        responses: {
          '200': { description: 'Payout reversed via 4 compensating ledger entries' },
          '400': { description: 'Invalid payout ID' },
          '401': { description: 'Unauthorized' },
          '403': { description: 'Forbidden (requires ADMIN role)' },
          '404': { description: 'Payout not found' },
          '409': { description: 'Payout already reversed' },
        },
      },
    },
    '/api/reset-demo': {
      post: {
        tags: ['Payouts'],
        summary: 'Reset payouts & ledger entries while preserving users and restoring ₹5,00,000.00 reserve (ADMIN only)',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': { description: 'Demo state reset' },
          '401': { description: 'Unauthorized' },
          '403': { description: 'Forbidden (requires ADMIN role)' },
        },
      },
    },
  },
};
