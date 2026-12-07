// Generated from openapi.yaml. Do not edit.
export const document = {
  "openapi": "3.1.0",
  "info": {
    "title": "Zoiko Pay Sandbox API",
    "version": "0.2.0",
    "description": "Fictional local sandbox only: simulated payments, refunds, provider and merchant webhooks, draft accounting, reconciliation and CoreX stub. No real money or live mode."
  },
  "paths": {
    "/healthz": {
      "get": {
        "operationId": "health",
        "responses": {
          "200": {
            "description": "Successful operation",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": false,
                  "required": [
                    "status",
                    "mode",
                    "stage"
                  ],
                  "properties": {
                    "status": {
                      "const": "ok"
                    },
                    "mode": {
                      "const": "sandbox"
                    },
                    "stage": {
                      "const": 2
                    }
                  }
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": []
      }
    },
    "/v1/me": {
      "get": {
        "operationId": "identity",
        "responses": {
          "200": {
            "description": "Successful operation",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": false,
                  "required": [
                    "subject",
                    "tenant_id",
                    "role",
                    "credential"
                  ],
                  "properties": {
                    "subject": {
                      "type": "string"
                    },
                    "tenant_id": {
                      "type": "string"
                    },
                    "role": {
                      "enum": [
                        "merchant_admin",
                        "merchant_viewer",
                        "merchant_developer",
                        "payops_analyst",
                        "payops_approver",
                        "finance",
                        "finance_approver",
                        "compliance_reviewer",
                        "compliance_approver",
                        "merchant_finance"
                      ]
                    },
                    "credential": {
                      "enum": [
                        "oidc",
                        "api-key"
                      ]
                    }
                  }
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ]
      }
    },
    "/v1/merchants/{id}": {
      "get": {
        "operationId": "merchant",
        "responses": {
          "200": {
            "description": "Successful operation",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": false,
                  "required": [
                    "id",
                    "tenant_id",
                    "legal_cell_id",
                    "status"
                  ],
                  "properties": {
                    "id": {
                      "type": "string"
                    },
                    "tenant_id": {
                      "type": "string"
                    },
                    "legal_cell_id": {
                      "type": "string"
                    },
                    "status": {
                      "type": "string"
                    }
                  }
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ],
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/v1/payment_intents/{id}": {
      "get": {
        "operationId": "payment",
        "responses": {
          "200": {
            "description": "Sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "object": {
                      "const": "payment_intent"
                    },
                    "livemode": {
                      "const": false
                    },
                    "id": {
                      "type": "string"
                    },
                    "merchant_id": {
                      "type": "string"
                    },
                    "legal_cell_id": {
                      "type": "string"
                    },
                    "external_reference": {
                      "type": "string"
                    },
                    "amount_minor": {
                      "type": "string",
                      "pattern": "^[0-9]+$"
                    },
                    "amount_captured_minor": {
                      "type": "string",
                      "pattern": "^[0-9]+$"
                    },
                    "amount_refunded_minor": {
                      "type": "string",
                      "pattern": "^[0-9]+$"
                    },
                    "currency": {
                      "const": "USD"
                    },
                    "status": {
                      "enum": [
                        "REQUIRES_PAYMENT_METHOD",
                        "REQUIRES_CONFIRMATION",
                        "PROCESSING",
                        "REQUIRES_CUSTOMER_ACTION",
                        "SUCCEEDED",
                        "FAILED",
                        "CANCELED"
                      ]
                    },
                    "under_review": {
                      "type": "boolean"
                    },
                    "channel": {
                      "type": "string",
                      "enum": [
                        "API",
                        "WEB_CHECKOUT"
                      ]
                    },
                    "customer_reference": {
                      "type": "string"
                    },
                    "description": {
                      "type": "string"
                    },
                    "payment_method": {
                      "type": "string"
                    },
                    "created_at": {
                      "type": "string"
                    },
                    "updated_at": {
                      "type": "string"
                    },
                    "metadata": {
                      "type": "object",
                      "additionalProperties": {
                        "type": "string"
                      }
                    }
                  },
                  "required": [
                    "object",
                    "livemode",
                    "id",
                    "merchant_id",
                    "legal_cell_id",
                    "external_reference",
                    "amount_minor",
                    "amount_captured_minor",
                    "amount_refunded_minor",
                    "currency",
                    "status",
                    "under_review"
                  ],
                  "additionalProperties": false
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ],
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/v1/api_keys": {
      "post": {
        "operationId": "createKey",
        "responses": {
          "201": {
            "description": "Successful operation",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": false,
                  "required": [
                    "id",
                    "key",
                    "label",
                    "mode",
                    "secret_key",
                    "publishable_key",
                    "livemode"
                  ],
                  "properties": {
                    "id": {
                      "type": "string"
                    },
                    "key": {
                      "type": "string"
                    },
                    "label": {
                      "type": "string"
                    },
                    "mode": {
                      "const": "sandbox"
                    },
                    "secret_key": {
                      "type": "string"
                    },
                    "publishable_key": {
                      "type": "string"
                    },
                    "livemode": {
                      "const": false
                    }
                  }
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "additionalProperties": false,
                "required": [
                  "label"
                ],
                "properties": {
                  "label": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 100
                  },
                  "mode": {
                    "type": "string"
                  }
                }
              }
            }
          }
        }
      },
      "get": {
        "operationId": "listKeys",
        "responses": {
          "200": {
            "description": "Sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object"
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ]
      }
    },
    "/v1/api_keys/{id}": {
      "delete": {
        "operationId": "revokeKey",
        "responses": {
          "200": {
            "description": "Successful operation",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": false,
                  "required": [
                    "revoked"
                  ],
                  "properties": {
                    "revoked": {
                      "const": true
                    }
                  }
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ],
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/internal/can_execute": {
      "post": {
        "operationId": "canExecute",
        "responses": {
          "200": {
            "description": "Successful operation",
            "content": {
              "application/json": {
                "schema": {
                  "oneOf": [
                    {
                      "type": "object",
                      "additionalProperties": false,
                      "required": [
                        "decision",
                        "reason",
                        "legal_cell_id"
                      ],
                      "properties": {
                        "decision": {
                          "const": "ALLOW"
                        },
                        "reason": {
                          "type": "string"
                        },
                        "legal_cell_id": {
                          "type": "string"
                        }
                      }
                    },
                    {
                      "type": "object",
                      "additionalProperties": false,
                      "required": [
                        "decision",
                        "reason"
                      ],
                      "properties": {
                        "decision": {
                          "const": "DENY"
                        },
                        "reason": {
                          "type": "string"
                        }
                      }
                    }
                  ]
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "additionalProperties": false,
                "required": [
                  "merchant_id",
                  "amount_minor",
                  "currency",
                  "method",
                  "processor",
                  "territory"
                ],
                "properties": {
                  "merchant_id": {
                    "type": "string"
                  },
                  "amount_minor": {
                    "type": "string"
                  },
                  "currency": {
                    "type": "string"
                  },
                  "method": {
                    "type": "string"
                  },
                  "processor": {
                    "type": "string"
                  },
                  "territory": {
                    "type": "string"
                  },
                  "channel": {
                    "type": "string",
                    "enum": [
                      "API",
                      "WEB_CHECKOUT"
                    ]
                  }
                }
              }
            }
          }
        }
      }
    },
    "/internal/audit": {
      "get": {
        "operationId": "audit",
        "responses": {
          "200": {
            "description": "Successful operation",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": false,
                  "required": [
                    "items"
                  ],
                  "properties": {
                    "items": {
                      "type": "array",
                      "items": {
                        "type": "object",
                        "additionalProperties": false,
                        "required": [
                          "id",
                          "actor",
                          "action",
                          "resource",
                          "outcome",
                          "trace_id",
                          "at",
                          "code"
                        ],
                        "properties": {
                          "id": {
                            "type": "string"
                          },
                          "actor": {
                            "type": "string"
                          },
                          "action": {
                            "type": "string"
                          },
                          "resource": {
                            "type": "string"
                          },
                          "outcome": {
                            "type": "string"
                          },
                          "trace_id": {
                            "type": "string"
                          },
                          "at": {
                            "type": "string"
                          },
                          "code": {
                            "type": [
                              "string",
                              "null"
                            ]
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ]
      }
    },
    "/v1/payment_intents": {
      "post": {
        "operationId": "createPayment",
        "responses": {
          "201": {
            "description": "Sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "object": {
                      "const": "payment_intent"
                    },
                    "livemode": {
                      "const": false
                    },
                    "id": {
                      "type": "string"
                    },
                    "merchant_id": {
                      "type": "string"
                    },
                    "legal_cell_id": {
                      "type": "string"
                    },
                    "external_reference": {
                      "type": "string"
                    },
                    "amount_minor": {
                      "type": "string",
                      "pattern": "^[0-9]+$"
                    },
                    "amount_captured_minor": {
                      "type": "string",
                      "pattern": "^[0-9]+$"
                    },
                    "amount_refunded_minor": {
                      "type": "string",
                      "pattern": "^[0-9]+$"
                    },
                    "currency": {
                      "const": "USD"
                    },
                    "status": {
                      "enum": [
                        "REQUIRES_PAYMENT_METHOD",
                        "REQUIRES_CONFIRMATION",
                        "PROCESSING",
                        "REQUIRES_CUSTOMER_ACTION",
                        "SUCCEEDED",
                        "FAILED",
                        "CANCELED"
                      ]
                    },
                    "under_review": {
                      "type": "boolean"
                    },
                    "channel": {
                      "type": "string",
                      "enum": [
                        "API",
                        "WEB_CHECKOUT"
                      ]
                    },
                    "customer_reference": {
                      "type": "string"
                    },
                    "description": {
                      "type": "string"
                    },
                    "payment_method": {
                      "type": "string"
                    },
                    "created_at": {
                      "type": "string"
                    },
                    "updated_at": {
                      "type": "string"
                    },
                    "metadata": {
                      "type": "object",
                      "additionalProperties": {
                        "type": "string"
                      }
                    }
                  },
                  "required": [
                    "object",
                    "livemode",
                    "id",
                    "merchant_id",
                    "legal_cell_id",
                    "external_reference",
                    "amount_minor",
                    "amount_captured_minor",
                    "amount_refunded_minor",
                    "currency",
                    "status",
                    "under_review"
                  ],
                  "additionalProperties": false
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ],
        "parameters": [
          {
            "name": "Idempotency-Key",
            "in": "header",
            "required": true,
            "schema": {
              "type": "string",
              "minLength": 8,
              "maxLength": 128
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "additionalProperties": false,
                "required": [
                  "merchant_id",
                  "amount_minor",
                  "currency",
                  "external_reference",
                  "payment_method_token"
                ],
                "properties": {
                  "merchant_id": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120
                  },
                  "amount_minor": {
                    "type": "string",
                    "pattern": "^[0-9]{1,15}$"
                  },
                  "currency": {
                    "type": "string",
                    "maxLength": 3
                  },
                  "external_reference": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120
                  },
                  "payment_method_token": {
                    "enum": [
                      "tok_sim_success",
                      "tok_sim_decline",
                      "tok_sim_timeout_success",
                      "tok_sim_timeout_declined",
                      "tok_sim_requires_action",
                      "tok_sim_conflict",
                      "tok_sim_pending",
                      "tok_sim_provider_unavailable",
                      "tok_sim_network_interruption",
                      "tok_sim_duplicate_webhook",
                      "tok_sim_delayed_webhook",
                      "tok_sim_out_of_order_webhook",
                      "tok_sim_invalid_signature",
                      "tok_sim_insufficient_funds"
                    ]
                  },
                  "channel": {
                    "type": "string",
                    "enum": [
                      "API",
                      "WEB_CHECKOUT"
                    ]
                  },
                  "customer_reference": {
                    "type": "string",
                    "maxLength": 200
                  },
                  "description": {
                    "type": "string",
                    "maxLength": 500
                  },
                  "metadata": {
                    "type": "object",
                    "maxProperties": 10,
                    "additionalProperties": {
                      "type": "string",
                      "maxLength": 200
                    }
                  }
                }
              }
            }
          }
        }
      },
      "get": {
        "operationId": "listPayments",
        "responses": {
          "200": {
            "description": "Sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "items": {
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "object": {
                            "const": "payment_intent"
                          },
                          "livemode": {
                            "const": false
                          },
                          "id": {
                            "type": "string"
                          },
                          "merchant_id": {
                            "type": "string"
                          },
                          "legal_cell_id": {
                            "type": "string"
                          },
                          "external_reference": {
                            "type": "string"
                          },
                          "amount_minor": {
                            "type": "string",
                            "pattern": "^[0-9]+$"
                          },
                          "amount_captured_minor": {
                            "type": "string",
                            "pattern": "^[0-9]+$"
                          },
                          "amount_refunded_minor": {
                            "type": "string",
                            "pattern": "^[0-9]+$"
                          },
                          "currency": {
                            "const": "USD"
                          },
                          "status": {
                            "enum": [
                              "REQUIRES_PAYMENT_METHOD",
                              "REQUIRES_CONFIRMATION",
                              "PROCESSING",
                              "REQUIRES_CUSTOMER_ACTION",
                              "SUCCEEDED",
                              "FAILED",
                              "CANCELED"
                            ]
                          },
                          "under_review": {
                            "type": "boolean"
                          },
                          "channel": {
                            "type": "string",
                            "enum": [
                              "API",
                              "WEB_CHECKOUT"
                            ]
                          },
                          "customer_reference": {
                            "type": "string"
                          },
                          "description": {
                            "type": "string"
                          },
                          "payment_method": {
                            "type": "string"
                          },
                          "created_at": {
                            "type": "string"
                          },
                          "updated_at": {
                            "type": "string"
                          },
                          "metadata": {
                            "type": "object",
                            "additionalProperties": {
                              "type": "string"
                            }
                          }
                        },
                        "required": [
                          "object",
                          "livemode",
                          "id",
                          "merchant_id",
                          "legal_cell_id",
                          "external_reference",
                          "amount_minor",
                          "amount_captured_minor",
                          "amount_refunded_minor",
                          "currency",
                          "status",
                          "under_review"
                        ],
                        "additionalProperties": false
                      }
                    }
                  },
                  "required": [
                    "items"
                  ],
                  "additionalProperties": false
                }
              }
            }
          },
          "400": {
            "description": "Invalid, unsupported, duplicated or empty filter value."
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ],
        "parameters": [
          {
            "name": "q",
            "in": "query",
            "required": false,
            "description": "Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected.",
            "schema": {
              "type": "string",
              "maxLength": 200
            }
          },
          {
            "name": "merchant",
            "in": "query",
            "required": false,
            "description": "Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected.",
            "schema": {
              "type": "string",
              "maxLength": 200
            }
          },
          {
            "name": "currency",
            "in": "query",
            "required": false,
            "description": "Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected.",
            "schema": {
              "type": "string",
              "enum": [
                "USD"
              ]
            }
          },
          {
            "name": "status",
            "in": "query",
            "required": false,
            "description": "Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected.",
            "schema": {
              "type": "string",
              "enum": [
                "REQUIRES_PAYMENT_METHOD",
                "REQUIRES_CONFIRMATION",
                "PROCESSING",
                "REQUIRES_CUSTOMER_ACTION",
                "SUCCEEDED",
                "FAILED",
                "CANCELED"
              ]
            }
          },
          {
            "name": "from",
            "in": "query",
            "required": false,
            "description": "Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected.",
            "schema": {
              "type": "string",
              "pattern": "^\\d{4}-\\d{2}-\\d{2}$"
            }
          },
          {
            "name": "to",
            "in": "query",
            "required": false,
            "description": "Inclusive UTC calendar day; summaries cover all matching records, independent of page cursor.",
            "schema": {
              "type": "string",
              "pattern": "^\\d{4}-\\d{2}-\\d{2}$"
            }
          },
          {
            "name": "sort",
            "in": "query",
            "required": false,
            "description": "Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected.",
            "schema": {
              "type": "string",
              "enum": [
                "created_at",
                "updated_at",
                "amount_minor"
              ]
            }
          },
          {
            "name": "direction",
            "in": "query",
            "required": false,
            "description": "Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected.",
            "schema": {
              "type": "string",
              "enum": [
                "asc",
                "desc"
              ]
            }
          },
          {
            "name": "limit",
            "in": "query",
            "required": false,
            "description": "Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected.",
            "schema": {
              "type": "string",
              "pattern": "^[1-9][0-9]{0,2}$",
              "description": "Integer page size 1–100."
            }
          },
          {
            "name": "cursor",
            "in": "query",
            "required": false,
            "description": "Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected.",
            "schema": {
              "type": "string",
              "minLength": 1,
              "maxLength": 1024
            }
          },
          {
            "name": "attention",
            "in": "query",
            "required": false,
            "description": "Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected.",
            "schema": {
              "type": "string",
              "enum": [
                "true",
                "false"
              ]
            }
          },
          {
            "name": "unknown",
            "in": "query",
            "required": false,
            "description": "Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected.",
            "schema": {
              "type": "string",
              "enum": [
                "true",
                "false"
              ]
            }
          }
        ],
        "description": "Tenant-scoped payment projection. Rejects unsupported query names and malformed filters with HTTP 400 invalid_filter or invalid_cursor. Monetary totals and counts cover full filtered history, independent of pagination."
      }
    },
    "/v1/payment_intents/{id}/confirm": {
      "post": {
        "operationId": "confirmPayment",
        "responses": {
          "202": {
            "description": "Sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "object": {
                      "const": "payment_intent"
                    },
                    "livemode": {
                      "const": false
                    },
                    "id": {
                      "type": "string"
                    },
                    "merchant_id": {
                      "type": "string"
                    },
                    "legal_cell_id": {
                      "type": "string"
                    },
                    "external_reference": {
                      "type": "string"
                    },
                    "amount_minor": {
                      "type": "string",
                      "pattern": "^[0-9]+$"
                    },
                    "amount_captured_minor": {
                      "type": "string",
                      "pattern": "^[0-9]+$"
                    },
                    "amount_refunded_minor": {
                      "type": "string",
                      "pattern": "^[0-9]+$"
                    },
                    "currency": {
                      "const": "USD"
                    },
                    "status": {
                      "enum": [
                        "REQUIRES_PAYMENT_METHOD",
                        "REQUIRES_CONFIRMATION",
                        "PROCESSING",
                        "REQUIRES_CUSTOMER_ACTION",
                        "SUCCEEDED",
                        "FAILED",
                        "CANCELED"
                      ]
                    },
                    "under_review": {
                      "type": "boolean"
                    },
                    "operation_id": {
                      "type": "string"
                    },
                    "channel": {
                      "type": "string",
                      "enum": [
                        "API",
                        "WEB_CHECKOUT"
                      ]
                    },
                    "customer_reference": {
                      "type": "string"
                    },
                    "description": {
                      "type": "string"
                    },
                    "payment_method": {
                      "type": "string"
                    },
                    "created_at": {
                      "type": "string"
                    },
                    "updated_at": {
                      "type": "string"
                    },
                    "metadata": {
                      "type": "object",
                      "additionalProperties": {
                        "type": "string"
                      }
                    }
                  },
                  "required": [
                    "object",
                    "livemode",
                    "id",
                    "merchant_id",
                    "legal_cell_id",
                    "external_reference",
                    "amount_minor",
                    "amount_captured_minor",
                    "amount_refunded_minor",
                    "currency",
                    "status",
                    "under_review",
                    "operation_id"
                  ],
                  "additionalProperties": false
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ],
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "Idempotency-Key",
            "in": "header",
            "required": true,
            "schema": {
              "type": "string",
              "minLength": 8,
              "maxLength": 128
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "additionalProperties": false,
                "required": [],
                "properties": {}
              }
            }
          }
        }
      }
    },
    "/v1/payment_intents/{id}/cancel": {
      "post": {
        "operationId": "cancelPayment",
        "responses": {
          "200": {
            "description": "Sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "object": {
                      "const": "payment_intent"
                    },
                    "livemode": {
                      "const": false
                    },
                    "id": {
                      "type": "string"
                    },
                    "merchant_id": {
                      "type": "string"
                    },
                    "legal_cell_id": {
                      "type": "string"
                    },
                    "external_reference": {
                      "type": "string"
                    },
                    "amount_minor": {
                      "type": "string",
                      "pattern": "^[0-9]+$"
                    },
                    "amount_captured_minor": {
                      "type": "string",
                      "pattern": "^[0-9]+$"
                    },
                    "amount_refunded_minor": {
                      "type": "string",
                      "pattern": "^[0-9]+$"
                    },
                    "currency": {
                      "const": "USD"
                    },
                    "status": {
                      "enum": [
                        "REQUIRES_PAYMENT_METHOD",
                        "REQUIRES_CONFIRMATION",
                        "PROCESSING",
                        "REQUIRES_CUSTOMER_ACTION",
                        "SUCCEEDED",
                        "FAILED",
                        "CANCELED"
                      ]
                    },
                    "under_review": {
                      "type": "boolean"
                    },
                    "channel": {
                      "type": "string",
                      "enum": [
                        "API",
                        "WEB_CHECKOUT"
                      ]
                    },
                    "customer_reference": {
                      "type": "string"
                    },
                    "description": {
                      "type": "string"
                    },
                    "payment_method": {
                      "type": "string"
                    },
                    "created_at": {
                      "type": "string"
                    },
                    "updated_at": {
                      "type": "string"
                    },
                    "metadata": {
                      "type": "object",
                      "additionalProperties": {
                        "type": "string"
                      }
                    }
                  },
                  "required": [
                    "object",
                    "livemode",
                    "id",
                    "merchant_id",
                    "legal_cell_id",
                    "external_reference",
                    "amount_minor",
                    "amount_captured_minor",
                    "amount_refunded_minor",
                    "currency",
                    "status",
                    "under_review"
                  ],
                  "additionalProperties": false
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ],
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "Idempotency-Key",
            "in": "header",
            "required": true,
            "schema": {
              "type": "string",
              "minLength": 8,
              "maxLength": 128
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "additionalProperties": false,
                "required": [],
                "properties": {}
              }
            }
          }
        }
      }
    },
    "/v1/payment_intents/{id}/timeline": {
      "get": {
        "operationId": "paymentTimeline",
        "responses": {
          "200": {
            "description": "Sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "items": {
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "type": "string"
                          },
                          "detail": {
                            "type": "object"
                          },
                          "operation_id": {
                            "type": [
                              "string",
                              "null"
                            ]
                          },
                          "trace_id": {
                            "type": "string"
                          },
                          "at": {
                            "type": "string"
                          }
                        },
                        "required": [
                          "kind",
                          "detail",
                          "operation_id",
                          "trace_id",
                          "at"
                        ],
                        "additionalProperties": false
                      }
                    }
                  },
                  "required": [
                    "items"
                  ],
                  "additionalProperties": false
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ],
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/v1/refunds": {
      "post": {
        "operationId": "createRefund",
        "responses": {
          "202": {
            "description": "Sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "anyOf": [
                    {
                      "type": "object",
                      "properties": {
                        "id": {
                          "type": "string"
                        },
                        "object": {
                          "const": "refund"
                        },
                        "payment_intent": {
                          "type": "string"
                        },
                        "operation_id": {
                          "type": "string"
                        },
                        "amount_minor": {
                          "type": "string",
                          "pattern": "^[0-9]+$"
                        },
                        "currency": {
                          "const": "USD"
                        },
                        "status": {
                          "enum": [
                            "PENDING",
                            "UNKNOWN",
                            "SUCCEEDED",
                            "FAILED"
                          ]
                        },
                        "livemode": {
                          "const": false
                        }
                      },
                      "required": [
                        "id",
                        "object",
                        "payment_intent",
                        "operation_id",
                        "amount_minor",
                        "currency",
                        "status",
                        "livemode"
                      ],
                      "additionalProperties": false
                    },
                    {
                      "type": "object",
                      "properties": {
                        "id": {
                          "type": "string",
                          "maxLength": 200
                        },
                        "object": {
                          "const": "refund_request"
                        },
                        "payment_intent": {
                          "type": "string",
                          "maxLength": 200
                        },
                        "amount_minor": {
                          "type": "string",
                          "maxLength": 200
                        },
                        "currency": {
                          "const": "USD"
                        },
                        "status": {
                          "const": "PENDING_APPROVAL"
                        },
                        "version": {
                          "type": "integer"
                        },
                        "livemode": {
                          "const": false
                        }
                      },
                      "required": [
                        "id",
                        "object",
                        "payment_intent",
                        "amount_minor",
                        "currency",
                        "status",
                        "version",
                        "livemode"
                      ],
                      "additionalProperties": false
                    }
                  ]
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ],
        "parameters": [
          {
            "name": "Idempotency-Key",
            "in": "header",
            "required": true,
            "schema": {
              "type": "string",
              "minLength": 8,
              "maxLength": 128
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "additionalProperties": false,
                "required": [
                  "payment_intent",
                  "amount_minor",
                  "reason"
                ],
                "properties": {
                  "payment_intent": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120
                  },
                  "amount_minor": {
                    "type": "string",
                    "pattern": "^[0-9]{1,15}$"
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 120
                  },
                  "simulation": {
                    "enum": [
                      "success",
                      "decline",
                      "timeout_success",
                      "timeout_declined",
                      "pending",
                      "provider_unavailable",
                      "network_interruption"
                    ]
                  },
                  "internal_reference": {
                    "type": "string",
                    "maxLength": 200
                  }
                }
              }
            }
          }
        }
      },
      "get": {
        "operationId": "refunds",
        "responses": {
          "200": {
            "description": "Persisted tenant-scoped sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object"
                }
              }
            }
          }
        }
      }
    },
    "/v1/refunds/{id}": {
      "get": {
        "operationId": "getRefund",
        "responses": {
          "200": {
            "description": "Sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "id": {
                      "type": "string"
                    },
                    "object": {
                      "const": "refund"
                    },
                    "payment_intent": {
                      "type": "string"
                    },
                    "operation_id": {
                      "type": "string"
                    },
                    "amount_minor": {
                      "type": "string",
                      "pattern": "^[0-9]+$"
                    },
                    "currency": {
                      "const": "USD"
                    },
                    "status": {
                      "enum": [
                        "PENDING",
                        "UNKNOWN",
                        "SUCCEEDED",
                        "FAILED"
                      ]
                    },
                    "livemode": {
                      "const": false
                    }
                  },
                  "required": [
                    "id",
                    "object",
                    "payment_intent",
                    "operation_id",
                    "amount_minor",
                    "currency",
                    "status",
                    "livemode"
                  ],
                  "additionalProperties": false
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ],
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/v1/events": {
      "get": {
        "operationId": "listEvents",
        "responses": {
          "200": {
            "description": "Sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object"
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ]
      }
    },
    "/v1/payment_methods": {
      "post": {
        "operationId": "testPaymentMethod",
        "responses": {
          "201": {
            "description": "Sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "id": {
                      "type": "string"
                    },
                    "object": {
                      "const": "payment_method"
                    },
                    "livemode": {
                      "const": false
                    }
                  },
                  "required": [
                    "id",
                    "object",
                    "livemode"
                  ],
                  "additionalProperties": false
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "additionalProperties": false,
                "required": [
                  "scenario"
                ],
                "properties": {
                  "scenario": {
                    "enum": [
                      "success",
                      "decline",
                      "timeout_success",
                      "timeout_declined",
                      "requires_action",
                      "conflict",
                      "pending",
                      "provider_unavailable",
                      "network_interruption",
                      "duplicate_webhook",
                      "delayed_webhook",
                      "out_of_order_webhook",
                      "invalid_signature"
                    ]
                  }
                }
              }
            }
          }
        }
      }
    },
    "/webhooks/providers/sim": {
      "post": {
        "operationId": "providerWebhook",
        "responses": {
          "202": {
            "description": "Sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "accepted": {
                      "const": true
                    },
                    "conflict": {
                      "type": "boolean",
                      "description": "Conflicting reuse of a signed event ID was retained and placed on financial hold."
                    }
                  },
                  "required": [
                    "accepted"
                  ],
                  "additionalProperties": false
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": []
      }
    },
    "/v1/finance/imports": {
      "post": {
        "operationId": "financeImport",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": [
                  "kind",
                  "lines"
                ],
                "additionalProperties": false,
                "properties": {
                  "kind": {
                    "enum": [
                      "PSP_SETTLEMENT",
                      "BANK_STATEMENT"
                    ]
                  },
                  "lines": {
                    "type": "array",
                    "maxItems": 100,
                    "items": {
                      "type": "object"
                    }
                  }
                }
              }
            }
          }
        },
        "responses": {
          "201": {
            "description": "Sandbox result"
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ]
      }
    },
    "/v1/cases/{id}/resolve": {
      "post": {
        "operationId": "resolveCase",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": [
                  "resolution"
                ],
                "additionalProperties": false,
                "properties": {
                  "resolution": {
                    "type": "string",
                    "minLength": 3,
                    "maxLength": 500
                  }
                }
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "Sandbox result"
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ],
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ]
      }
    },
    "/v1/sandbox": {
      "get": {
        "operationId": "sandbox",
        "responses": {
          "200": {
            "description": "Sandbox result"
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ]
      }
    },
    "/v1/finance/journals": {
      "get": {
        "operationId": "journals",
        "responses": {
          "200": {
            "description": "Sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "livemode": {
                      "const": false
                    },
                    "oracle_status": {
                      "const": "DRAFT_SANDBOX"
                    },
                    "items": {
                      "type": "array",
                      "items": {
                        "type": "object",
                        "properties": {
                          "id": {
                            "type": "string"
                          },
                          "effect_key": {
                            "type": "string"
                          },
                          "source_type": {
                            "type": "string"
                          },
                          "source_id": {
                            "type": "string"
                          },
                          "trace_id": {
                            "type": "string"
                          },
                          "posted_at": {
                            "type": "string"
                          },
                          "approval_status": {
                            "const": "DRAFT_SANDBOX"
                          },
                          "entries": {
                            "type": "array",
                            "minItems": 2,
                            "items": {
                              "type": "object",
                              "properties": {
                                "account": {
                                  "type": "string"
                                },
                                "direction": {
                                  "enum": [
                                    "DEBIT",
                                    "CREDIT"
                                  ]
                                },
                                "amount_minor": {
                                  "type": "string",
                                  "pattern": "^[0-9]+$"
                                },
                                "currency": {
                                  "const": "USD"
                                }
                              },
                              "required": [
                                "account",
                                "direction",
                                "amount_minor",
                                "currency"
                              ],
                              "additionalProperties": false
                            }
                          }
                        },
                        "required": [
                          "id",
                          "effect_key",
                          "source_type",
                          "source_id",
                          "trace_id",
                          "posted_at",
                          "approval_status",
                          "entries"
                        ],
                        "additionalProperties": false
                      }
                    }
                  },
                  "required": [
                    "livemode",
                    "oracle_status",
                    "items"
                  ],
                  "additionalProperties": false
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ]
      }
    },
    "/v1/finance/balances": {
      "get": {
        "operationId": "balances",
        "responses": {
          "200": {
            "description": "Sandbox result"
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ]
      }
    },
    "/v1/finance/exceptions": {
      "get": {
        "operationId": "reconExceptions",
        "responses": {
          "200": {
            "description": "Sandbox result"
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ]
      }
    },
    "/v1/finance/corex_batches": {
      "post": {
        "operationId": "createCorexBatch",
        "responses": {
          "201": {
            "description": "Sandbox result"
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "additionalProperties": false,
                "required": [
                  "business_date"
                ],
                "properties": {
                  "business_date": {
                    "type": "string",
                    "pattern": "^\\d{4}-\\d{2}-\\d{2}$"
                  }
                }
              }
            }
          }
        }
      }
    },
    "/v1/finance/corex_batches/{id}/approve": {
      "post": {
        "operationId": "approveCorexBatch",
        "responses": {
          "200": {
            "description": "Sandbox result"
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ],
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {},
                "required": [],
                "additionalProperties": false
              }
            }
          }
        }
      }
    },
    "/v1/finance/corex_batches/{id}/send": {
      "post": {
        "operationId": "sendCorexBatch",
        "responses": {
          "200": {
            "description": "Sandbox result"
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ],
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {},
                "required": [],
                "additionalProperties": false
              }
            }
          }
        }
      }
    },
    "/v1/cases": {
      "get": {
        "operationId": "cases",
        "responses": {
          "200": {
            "description": "Sandbox result"
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ]
      }
    },
    "/v1/payment_intents/{id}/settlement": {
      "get": {
        "operationId": "settlement",
        "responses": {
          "200": {
            "description": "Sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "status": {
                      "enum": [
                        "UNSETTLED",
                        "PSP_SETTLED",
                        "BANK_RECEIVED"
                      ]
                    },
                    "livemode": {
                      "const": false
                    },
                    "evidence": {
                      "const": "SYNTHETIC_SANDBOX"
                    }
                  },
                  "required": [
                    "status",
                    "livemode"
                  ],
                  "additionalProperties": false
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ],
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ]
      }
    },
    "/v1/webhook_endpoints": {
      "post": {
        "operationId": "createWebhook",
        "responses": {
          "201": {
            "description": "Sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "id": {
                      "type": "string"
                    },
                    "url": {
                      "type": "string"
                    },
                    "signing_secret": {
                      "type": "string"
                    },
                    "livemode": {
                      "const": false
                    }
                  },
                  "required": [
                    "id",
                    "url",
                    "signing_secret",
                    "livemode"
                  ],
                  "additionalProperties": false
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": [
                  "url"
                ],
                "additionalProperties": false,
                "properties": {
                  "url": {
                    "type": "string",
                    "minLength": 10,
                    "maxLength": 300
                  }
                }
              }
            }
          }
        }
      }
    },
    "/v1/payment_intents/{id}/complete_authentication": {
      "post": {
        "operationId": "completeAuthentication",
        "responses": {
          "200": {
            "description": "Sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "object": {
                      "const": "payment_intent"
                    },
                    "livemode": {
                      "const": false
                    },
                    "id": {
                      "type": "string"
                    },
                    "merchant_id": {
                      "type": "string"
                    },
                    "legal_cell_id": {
                      "type": "string"
                    },
                    "external_reference": {
                      "type": "string"
                    },
                    "amount_minor": {
                      "type": "string",
                      "pattern": "^[0-9]+$"
                    },
                    "amount_captured_minor": {
                      "type": "string",
                      "pattern": "^[0-9]+$"
                    },
                    "amount_refunded_minor": {
                      "type": "string",
                      "pattern": "^[0-9]+$"
                    },
                    "currency": {
                      "const": "USD"
                    },
                    "status": {
                      "enum": [
                        "REQUIRES_PAYMENT_METHOD",
                        "REQUIRES_CONFIRMATION",
                        "PROCESSING",
                        "REQUIRES_CUSTOMER_ACTION",
                        "SUCCEEDED",
                        "FAILED",
                        "CANCELED"
                      ]
                    },
                    "under_review": {
                      "type": "boolean"
                    },
                    "channel": {
                      "type": "string",
                      "enum": [
                        "API",
                        "WEB_CHECKOUT"
                      ]
                    },
                    "customer_reference": {
                      "type": "string"
                    },
                    "description": {
                      "type": "string"
                    },
                    "payment_method": {
                      "type": "string"
                    },
                    "created_at": {
                      "type": "string"
                    },
                    "updated_at": {
                      "type": "string"
                    },
                    "metadata": {
                      "type": "object",
                      "additionalProperties": {
                        "type": "string"
                      }
                    }
                  },
                  "required": [
                    "object",
                    "livemode",
                    "id",
                    "merchant_id",
                    "legal_cell_id",
                    "external_reference",
                    "amount_minor",
                    "amount_captured_minor",
                    "amount_refunded_minor",
                    "currency",
                    "status",
                    "under_review"
                  ],
                  "additionalProperties": false
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": [],
                "additionalProperties": false,
                "properties": {}
              }
            }
          }
        },
        "parameters": [
          {
            "in": "path",
            "name": "id",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/v1/operations/{id}": {
      "get": {
        "operationId": "operation",
        "responses": {
          "200": {
            "description": "Sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "id": {
                      "type": "string"
                    },
                    "intent_id": {
                      "type": "string"
                    },
                    "effect_key": {
                      "type": "string"
                    },
                    "requested_by": {
                      "type": "string"
                    },
                    "trace_id": {
                      "type": "string"
                    },
                    "provider_attempt_ref": {
                      "type": "string"
                    },
                    "kind": {
                      "enum": [
                        "CHARGE",
                        "REFUND"
                      ]
                    },
                    "amount_minor": {
                      "type": "string",
                      "pattern": "^[0-9]+$"
                    },
                    "currency": {
                      "const": "USD"
                    },
                    "outcome": {
                      "enum": [
                        "PENDING",
                        "UNKNOWN",
                        "SUCCEEDED",
                        "FAILED"
                      ]
                    },
                    "sent_at": {
                      "type": [
                        "string",
                        "null"
                      ]
                    },
                    "livemode": {
                      "const": false
                    }
                  },
                  "required": [
                    "id",
                    "intent_id",
                    "effect_key",
                    "requested_by",
                    "trace_id",
                    "provider_attempt_ref",
                    "kind",
                    "amount_minor",
                    "currency",
                    "outcome",
                    "sent_at",
                    "livemode"
                  ],
                  "additionalProperties": false
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ],
        "parameters": [
          {
            "in": "path",
            "name": "id",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/v1/webhook_deliveries": {
      "get": {
        "operationId": "webhookDeliveries",
        "responses": {
          "200": {
            "description": "Sandbox result"
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ]
      }
    },
    "/v1/finance/corrections": {
      "post": {
        "operationId": "proposeCorrection",
        "responses": {
          "201": {
            "description": "Sandbox review result"
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": [
                  "journal_id",
                  "reason"
                ],
                "additionalProperties": false,
                "properties": {
                  "journal_id": {
                    "type": "string",
                    "maxLength": 100
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 3,
                    "maxLength": 300
                  }
                }
              }
            }
          }
        }
      },
      "get": {
        "operationId": "listCorrections",
        "responses": {
          "200": {
            "description": "Tenant-scoped immutable-journal correction requests",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object"
                }
              }
            }
          }
        }
      }
    },
    "/v1/finance/corrections/{id}/approve": {
      "post": {
        "operationId": "approveCorrection",
        "responses": {
          "200": {
            "description": "Sandbox review result"
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          }
        ],
        "parameters": [
          {
            "in": "path",
            "name": "id",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {},
                "required": [],
                "additionalProperties": false
              }
            }
          }
        }
      }
    },
    "/v1/finance/exceptions/{id}/resolve": {
      "post": {
        "operationId": "resolveException",
        "responses": {
          "200": {
            "description": "Sandbox review result"
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "security": [
          {
            "oidc": []
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": [
                  "resolution"
                ],
                "additionalProperties": false,
                "properties": {
                  "resolution": {
                    "type": "string",
                    "minLength": 3,
                    "maxLength": 300
                  }
                }
              }
            }
          }
        },
        "parameters": [
          {
            "in": "path",
            "name": "id",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/v1/finance/sandbox_files": {
      "get": {
        "operationId": "syntheticFiles",
        "security": [
          {
            "oidc": []
          }
        ],
        "responses": {
          "200": {
            "description": "Synthetic sandbox PSP settlement and bank files"
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        }
      }
    },
    "/v1/finance/reconcile": {
      "post": {
        "operationId": "reconcile",
        "security": [
          {
            "oidc": []
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {},
                "required": [],
                "additionalProperties": false
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "Stored synthetic evidence reconciled"
          }
        }
      }
    },
    "/v1/finance/exceptions/{id}/claim": {
      "post": {
        "operationId": "claimException",
        "security": [
          {
            "oidc": []
          }
        ],
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "additionalProperties": false
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "Exception claimed by current Finance user"
          }
        }
      }
    },
    "/v1/providers/health": {
      "get": {
        "operationId": "providerHealth",
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ],
        "responses": {
          "200": {
            "description": "Verified local provider health"
          }
        }
      }
    },
    "/v1/readiness": {
      "get": {
        "operationId": "readiness",
        "security": [
          {
            "oidc": []
          },
          {
            "apiKey": []
          }
        ],
        "responses": {
          "200": {
            "description": "Environment capability report; live processing remains NO_GO"
          }
        }
      }
    },
    "/v1/sandbox/execution_control": {
      "get": {
        "operationId": "chargeControl",
        "security": [
          {
            "oidc": []
          }
        ],
        "responses": {
          "200": {
            "description": "Tenant-scoped sandbox charge control"
          }
        }
      },
      "post": {
        "operationId": "setChargeControl",
        "security": [
          {
            "oidc": []
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "additionalProperties": false,
                "required": [
                  "enabled",
                  "reason"
                ],
                "properties": {
                  "enabled": {
                    "type": "boolean"
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 10,
                    "maxLength": 300
                  }
                }
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "Charge control updated; new charges only, never live activation"
          }
        }
      }
    },
    "/internal/v1/metrics": {
      "get": {
        "operationId": "operatorMetrics",
        "security": [
          {
            "oidc": []
          }
        ],
        "responses": {
          "200": {
            "description": "Tenant-scoped database metrics for operators and Finance"
          }
        }
      }
    },
    "/v1/merchant_applications": {
      "get": {
        "operationId": "listMerchantApplications",
        "description": "Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key.",
        "responses": {
          "200": {
            "description": "Persisted sandbox KYC result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": true
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": []
      },
      "post": {
        "operationId": "createMerchantApplication",
        "description": "Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key.",
        "responses": {
          "201": {
            "description": "Persisted sandbox KYC result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": true
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "Idempotency-Key",
            "in": "header",
            "required": true,
            "schema": {
              "type": "string",
              "pattern": "^[a-zA-Z0-9_-]{8,128}$"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "profile": {
                    "type": "object",
                    "properties": {
                      "legal_name": {
                        "type": "string",
                        "maxLength": 160
                      },
                      "entity_type": {
                        "enum": [
                          "INDIVIDUAL",
                          "SOLE_PROPRIETOR",
                          "PARTNERSHIP",
                          "LLP",
                          "COMPANY",
                          "TRUST"
                        ]
                      },
                      "address": {
                        "type": "string",
                        "maxLength": 500
                      },
                      "country": {
                        "const": "IN"
                      },
                      "activity": {
                        "type": "string",
                        "maxLength": 500
                      },
                      "tax_pan": {
                        "type": "string",
                        "maxLength": 60
                      },
                      "gst_applicable": {
                        "type": "boolean"
                      },
                      "gstin": {
                        "type": "string",
                        "maxLength": 60
                      },
                      "registration_id": {
                        "type": "string",
                        "maxLength": 80
                      },
                      "persons": {
                        "type": "array",
                        "minItems": 0,
                        "maxItems": 30,
                        "items": {
                          "type": "object",
                          "properties": {
                            "id": {
                              "type": "string",
                              "maxLength": 50
                            },
                            "name": {
                              "type": "string",
                              "maxLength": 160
                            },
                            "role": {
                              "enum": [
                                "OWNER",
                                "DIRECTOR",
                                "SIGNATORY"
                              ]
                            },
                            "ownership_percent": {
                              "type": "number",
                              "minimum": 0,
                              "maximum": 100
                            },
                            "identity_reference": {
                              "type": "string",
                              "maxLength": 60,
                              "minLength": 0
                            },
                            "tax_pan": {
                              "type": "string",
                              "maxLength": 60
                            },
                            "address": {
                              "type": "string",
                              "maxLength": 500
                            },
                            "identity_type": {
                              "type": "string",
                              "enum": [
                                "OTHER",
                                "VOTER_ID",
                                "DRIVING_LICENSE",
                                "PASSPORT"
                              ]
                            },
                            "date_of_birth": {
                              "type": "string",
                              "pattern": "^\\d{4}-\\d{2}-\\d{2}$"
                            },
                            "passport_file_number": {
                              "type": "string",
                              "pattern": "^[A-Z0-9]{6,25}$"
                            },
                            "control_person": {
                              "type": "boolean"
                            },
                            "senior_managing_official": {
                              "type": "boolean"
                            },
                            "relationship": {
                              "type": "string",
                              "enum": [
                                "OTHER",
                                "PROPRIETOR",
                                "PARTNER",
                                "DIRECTOR",
                                "TRUSTEE",
                                "SETTLOR",
                                "BENEFICIARY",
                                "PROTECTOR"
                              ]
                            }
                          },
                          "required": [
                            "id",
                            "name",
                            "role",
                            "ownership_percent",
                            "identity_reference"
                          ],
                          "additionalProperties": false
                        }
                      },
                      "bank": {
                        "type": "object",
                        "properties": {
                          "holder": {
                            "type": "string",
                            "maxLength": 160
                          },
                          "account": {
                            "type": "string",
                            "maxLength": 60
                          },
                          "ifsc": {
                            "type": "string",
                            "maxLength": 50
                          }
                        },
                        "required": [
                          "holder",
                          "account",
                          "ifsc"
                        ],
                        "additionalProperties": false
                      },
                      "consent": {
                        "const": true
                      },
                      "contact": {
                        "type": "object",
                        "additionalProperties": false,
                        "required": [
                          "email",
                          "phone",
                          "website"
                        ],
                        "properties": {
                          "email": {
                            "type": "string",
                            "maxLength": 254
                          },
                          "phone": {
                            "type": "string",
                            "maxLength": 24
                          },
                          "website": {
                            "type": "string",
                            "maxLength": 500
                          }
                        }
                      },
                      "due_diligence": {
                        "type": "object",
                        "additionalProperties": false,
                        "required": [
                          "capabilities",
                          "category",
                          "annual_turnover_minor",
                          "complex_ownership",
                          "politically_exposed",
                          "source_of_funds",
                          "business_model"
                        ],
                        "properties": {
                          "capabilities": {
                            "type": "array",
                            "minItems": 1,
                            "maxItems": 3,
                            "uniqueItems": true,
                            "items": {
                              "enum": [
                                "CARD_PAYMENTS",
                                "WEB_CHECKOUT",
                                "CROSS_BORDER"
                              ]
                            }
                          },
                          "category": {
                            "enum": [
                              "RETAIL",
                              "SERVICES",
                              "DIGITAL",
                              "REGULATED"
                            ]
                          },
                          "annual_turnover_minor": {
                            "type": "string",
                            "pattern": "^[0-9]{1,16}$"
                          },
                          "complex_ownership": {
                            "type": "boolean"
                          },
                          "politically_exposed": {
                            "type": "boolean"
                          },
                          "source_of_funds": {
                            "type": "string",
                            "maxLength": 2000
                          },
                          "business_model": {
                            "type": "string",
                            "maxLength": 2000
                          },
                          "annual_export_turnover_minor": {
                            "type": "string",
                            "pattern": "^[0-9]{1,16}$"
                          }
                        }
                      },
                      "verification_channel": {
                        "type": "string",
                        "enum": [
                          "HOSTED",
                          "DIRECT"
                        ]
                      },
                      "registration_type": {
                        "type": "string",
                        "enum": [
                          "CIN",
                          "UDYAM",
                          "OTHER"
                        ]
                      }
                    },
                    "required": [
                      "legal_name",
                      "entity_type",
                      "country",
                      "consent"
                    ],
                    "additionalProperties": false
                  }
                },
                "required": [
                  "profile"
                ],
                "additionalProperties": false
              }
            }
          }
        }
      }
    },
    "/v1/merchant_applications/{application_id}": {
      "get": {
        "operationId": "getMerchantApplication",
        "description": "Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key.",
        "responses": {
          "200": {
            "description": "Persisted sandbox KYC result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": true
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "application_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/v1/merchant_applications/{application_id}/update": {
      "post": {
        "operationId": "kycUpdate",
        "description": "Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key.",
        "responses": {
          "200": {
            "description": "Persisted sandbox KYC result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": true
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "application_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "Idempotency-Key",
            "in": "header",
            "required": true,
            "schema": {
              "type": "string",
              "pattern": "^[a-zA-Z0-9_-]{8,128}$"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "profile": {
                    "type": "object",
                    "properties": {
                      "legal_name": {
                        "type": "string",
                        "maxLength": 160
                      },
                      "entity_type": {
                        "enum": [
                          "INDIVIDUAL",
                          "SOLE_PROPRIETOR",
                          "PARTNERSHIP",
                          "LLP",
                          "COMPANY",
                          "TRUST"
                        ]
                      },
                      "address": {
                        "type": "string",
                        "maxLength": 500
                      },
                      "country": {
                        "const": "IN"
                      },
                      "activity": {
                        "type": "string",
                        "maxLength": 500
                      },
                      "tax_pan": {
                        "type": "string",
                        "maxLength": 60
                      },
                      "gst_applicable": {
                        "type": "boolean"
                      },
                      "gstin": {
                        "type": "string",
                        "maxLength": 60
                      },
                      "registration_id": {
                        "type": "string",
                        "maxLength": 80
                      },
                      "persons": {
                        "type": "array",
                        "minItems": 0,
                        "maxItems": 30,
                        "items": {
                          "type": "object",
                          "properties": {
                            "id": {
                              "type": "string",
                              "maxLength": 50
                            },
                            "name": {
                              "type": "string",
                              "maxLength": 160
                            },
                            "role": {
                              "enum": [
                                "OWNER",
                                "DIRECTOR",
                                "SIGNATORY"
                              ]
                            },
                            "ownership_percent": {
                              "type": "number",
                              "minimum": 0,
                              "maximum": 100
                            },
                            "identity_reference": {
                              "type": "string",
                              "maxLength": 60,
                              "minLength": 0
                            },
                            "tax_pan": {
                              "type": "string",
                              "maxLength": 60
                            },
                            "address": {
                              "type": "string",
                              "maxLength": 500
                            },
                            "identity_type": {
                              "type": "string",
                              "enum": [
                                "OTHER",
                                "VOTER_ID",
                                "DRIVING_LICENSE",
                                "PASSPORT"
                              ]
                            },
                            "date_of_birth": {
                              "type": "string",
                              "pattern": "^\\d{4}-\\d{2}-\\d{2}$"
                            },
                            "passport_file_number": {
                              "type": "string",
                              "pattern": "^[A-Z0-9]{6,25}$"
                            },
                            "control_person": {
                              "type": "boolean"
                            },
                            "senior_managing_official": {
                              "type": "boolean"
                            },
                            "relationship": {
                              "type": "string",
                              "enum": [
                                "OTHER",
                                "PROPRIETOR",
                                "PARTNER",
                                "DIRECTOR",
                                "TRUSTEE",
                                "SETTLOR",
                                "BENEFICIARY",
                                "PROTECTOR"
                              ]
                            }
                          },
                          "required": [
                            "id",
                            "name",
                            "role",
                            "ownership_percent",
                            "identity_reference"
                          ],
                          "additionalProperties": false
                        }
                      },
                      "bank": {
                        "type": "object",
                        "properties": {
                          "holder": {
                            "type": "string",
                            "maxLength": 160
                          },
                          "account": {
                            "type": "string",
                            "maxLength": 60
                          },
                          "ifsc": {
                            "type": "string",
                            "maxLength": 50
                          }
                        },
                        "required": [
                          "holder",
                          "account",
                          "ifsc"
                        ],
                        "additionalProperties": false
                      },
                      "consent": {
                        "const": true
                      },
                      "contact": {
                        "type": "object",
                        "additionalProperties": false,
                        "required": [
                          "email",
                          "phone",
                          "website"
                        ],
                        "properties": {
                          "email": {
                            "type": "string",
                            "maxLength": 254
                          },
                          "phone": {
                            "type": "string",
                            "maxLength": 24
                          },
                          "website": {
                            "type": "string",
                            "maxLength": 500
                          }
                        }
                      },
                      "due_diligence": {
                        "type": "object",
                        "additionalProperties": false,
                        "required": [
                          "capabilities",
                          "category",
                          "annual_turnover_minor",
                          "complex_ownership",
                          "politically_exposed",
                          "source_of_funds",
                          "business_model"
                        ],
                        "properties": {
                          "capabilities": {
                            "type": "array",
                            "minItems": 1,
                            "maxItems": 3,
                            "uniqueItems": true,
                            "items": {
                              "enum": [
                                "CARD_PAYMENTS",
                                "WEB_CHECKOUT",
                                "CROSS_BORDER"
                              ]
                            }
                          },
                          "category": {
                            "enum": [
                              "RETAIL",
                              "SERVICES",
                              "DIGITAL",
                              "REGULATED"
                            ]
                          },
                          "annual_turnover_minor": {
                            "type": "string",
                            "pattern": "^[0-9]{1,16}$"
                          },
                          "complex_ownership": {
                            "type": "boolean"
                          },
                          "politically_exposed": {
                            "type": "boolean"
                          },
                          "source_of_funds": {
                            "type": "string",
                            "maxLength": 2000
                          },
                          "business_model": {
                            "type": "string",
                            "maxLength": 2000
                          },
                          "annual_export_turnover_minor": {
                            "type": "string",
                            "pattern": "^[0-9]{1,16}$"
                          }
                        }
                      },
                      "verification_channel": {
                        "type": "string",
                        "enum": [
                          "HOSTED",
                          "DIRECT"
                        ]
                      },
                      "registration_type": {
                        "type": "string",
                        "enum": [
                          "CIN",
                          "UDYAM",
                          "OTHER"
                        ]
                      }
                    },
                    "required": [
                      "legal_name",
                      "entity_type",
                      "country",
                      "consent"
                    ],
                    "additionalProperties": false
                  },
                  "version": {
                    "type": "integer",
                    "minimum": 1
                  }
                },
                "required": [
                  "profile",
                  "version"
                ],
                "additionalProperties": false
              }
            }
          }
        }
      }
    },
    "/v1/merchant_applications/{application_id}/submit": {
      "post": {
        "operationId": "kycSubmit",
        "description": "Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key.",
        "responses": {
          "202": {
            "description": "Persisted sandbox KYC result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": true
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "application_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "Idempotency-Key",
            "in": "header",
            "required": true,
            "schema": {
              "type": "string",
              "pattern": "^[a-zA-Z0-9_-]{8,128}$"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "version": {
                    "type": "integer",
                    "minimum": 1
                  }
                },
                "required": [
                  "version"
                ],
                "additionalProperties": false
              }
            }
          }
        }
      }
    },
    "/v1/merchant_applications/{application_id}/review": {
      "post": {
        "operationId": "kycReview",
        "description": "Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key.",
        "responses": {
          "200": {
            "description": "Persisted sandbox KYC result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": true
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "application_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "Idempotency-Key",
            "in": "header",
            "required": true,
            "schema": {
              "type": "string",
              "pattern": "^[a-zA-Z0-9_-]{8,128}$"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "version": {
                    "type": "integer",
                    "minimum": 1
                  },
                  "action": {
                    "enum": [
                      "note",
                      "request_information",
                      "under_review",
                      "approve",
                      "reject",
                      "suspend",
                      "claim",
                      "assign",
                      "escalate"
                    ]
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 5,
                    "maxLength": 2000
                  },
                  "assignee": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 150
                  },
                  "correction_document_ids": {
                    "type": "array",
                    "maxItems": 100,
                    "uniqueItems": true,
                    "items": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 150
                    }
                  }
                },
                "required": [
                  "version",
                  "action",
                  "reason"
                ],
                "additionalProperties": false
              }
            }
          }
        }
      }
    },
    "/v1/merchant_applications/{application_id}/documents": {
      "post": {
        "operationId": "kycDocuments",
        "description": "Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key.",
        "responses": {
          "201": {
            "description": "Persisted sandbox KYC result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": true
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "application_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "Idempotency-Key",
            "in": "header",
            "required": true,
            "schema": {
              "type": "string",
              "pattern": "^[a-zA-Z0-9_-]{8,128}$"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "version": {
                    "type": "integer",
                    "minimum": 1
                  },
                  "kind": {
                    "enum": [
                      "PAN",
                      "IDENTITY",
                      "BUSINESS",
                      "GST",
                      "OWNERSHIP",
                      "BANK",
                      "AUTHORITY",
                      "ADDRESS",
                      "EDD",
                      "SELFIE",
                      "BUSINESS_SECOND",
                      "CONSTITUTION"
                    ]
                  },
                  "subject_id": {
                    "type": "string",
                    "maxLength": 50
                  },
                  "filename": {
                    "type": "string",
                    "maxLength": 100
                  },
                  "mime": {
                    "enum": [
                      "application/pdf",
                      "image/png",
                      "image/jpeg",
                      "application/vnd.zoiko.synthetic-document+json"
                    ]
                  },
                  "content_base64": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 2800000
                  },
                  "expires_on": {
                    "type": "string",
                    "pattern": "^\\d{4}-\\d{2}-\\d{2}$"
                  },
                  "issued_on": {
                    "type": "string",
                    "pattern": "^\\d{4}-\\d{2}-\\d{2}$"
                  },
                  "document_expires_on": {
                    "type": "string",
                    "pattern": "^\\d{4}-\\d{2}-\\d{2}$"
                  },
                  "document_type": {
                    "type": "string",
                    "enum": [
                      "PAN_CARD",
                      "UTILITY_BILL",
                      "BANK_STATEMENT",
                      "GOVERNMENT_ADDRESS",
                      "CANCELLED_CHEQUE",
                      "REGISTRATION",
                      "GST_CERTIFICATE",
                      "IDENTITY_DOCUMENT",
                      "OWNERSHIP_DECLARATION",
                      "AUTHORIZATION",
                      "EDD_EVIDENCE",
                      "SELFIE_CAPTURE",
                      "UDYAM",
                      "SHOP_LICENSE",
                      "TAX_RETURN",
                      "IEC_LICENSE",
                      "CONSTITUTION"
                    ]
                  }
                },
                "required": [
                  "version",
                  "kind",
                  "subject_id",
                  "filename",
                  "mime",
                  "content_base64"
                ],
                "additionalProperties": false
              }
            }
          }
        }
      }
    },
    "/v1/merchant_applications/{application_id}/documents/{document_id}/preview": {
      "get": {
        "operationId": "previewKycDocument",
        "description": "Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key.",
        "responses": {
          "200": {
            "description": "Persisted sandbox KYC result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": true
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "application_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "document_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/v1/merchant_applications/{application_id}/documents/{document_id}/field_reviews": {
      "post": {
        "operationId": "attestKycDocumentFields",
        "description": "Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key.",
        "responses": {
          "200": {
            "description": "Persisted sandbox KYC result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": true
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "application_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "document_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "Idempotency-Key",
            "in": "header",
            "required": true,
            "schema": {
              "type": "string",
              "pattern": "^[a-zA-Z0-9_-]{8,128}$"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "version": {
                    "type": "integer",
                    "minimum": 1
                  },
                  "fields": {
                    "type": "object",
                    "maxProperties": 10,
                    "additionalProperties": {
                      "type": "string",
                      "maxLength": 3000
                    }
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 5,
                    "maxLength": 2000
                  }
                },
                "required": [
                  "version",
                  "fields",
                  "reason"
                ],
                "additionalProperties": false
              }
            }
          }
        }
      }
    },
    "/webhooks/verification/mock": {
      "post": {
        "operationId": "receiveMockKycCallback",
        "description": "Signed synthetic verification callback only; never document scanning or compliance approval. Requires configured signing secret, timestamped signature, matching stable request ID and active submission. Event ID deduplicates replay.",
        "parameters": [
          {
            "name": "X-Zoiko-Signature",
            "in": "header",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": [
                  "event_id",
                  "tenant_id",
                  "job_id",
                  "request_id",
                  "result"
                ],
                "properties": {
                  "event_id": {
                    "type": "string"
                  },
                  "tenant_id": {
                    "type": "string"
                  },
                  "job_id": {
                    "type": "string"
                  },
                  "request_id": {
                    "type": "string"
                  },
                  "result": {
                    "type": "object",
                    "required": [
                      "provider",
                      "simulated",
                      "outcome"
                    ],
                    "properties": {
                      "provider": {
                        "const": "ZOIKO_MOCK"
                      },
                      "simulated": {
                        "const": true
                      },
                      "outcome": {
                        "enum": [
                          "PASSED",
                          "FAILED",
                          "INCONCLUSIVE"
                        ]
                      }
                    }
                  }
                }
              }
            }
          }
        },
        "responses": {
          "202": {
            "description": "Callback receipt persisted"
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        }
      }
    },
    "/v1/merchant_applications/{application_id}/retry": {
      "post": {
        "operationId": "retryKycChecks",
        "description": "Sandbox only. Retry terminal ERROR checks with current version and reason; failed/inconclusive evidence is never promoted. Stable request IDs and immutable attempt history are retained. Maximum three manual retry rounds.",
        "responses": {
          "200": {
            "description": "Persisted sandbox KYC result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": true
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "application_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "Idempotency-Key",
            "in": "header",
            "required": true,
            "schema": {
              "type": "string",
              "pattern": "^[a-zA-Z0-9_-]{8,128}$"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "version": {
                    "type": "integer",
                    "minimum": 1
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 5,
                    "maxLength": 2000
                  }
                },
                "required": [
                  "version",
                  "reason"
                ],
                "additionalProperties": false
              }
            }
          }
        }
      }
    },
    "/v1/merchant_applications/{application_id}/remediate": {
      "post": {
        "operationId": "requestKycRemediation",
        "description": "Sandbox only. Merchant requests correction of an approved, pending or under-review application. Withdraws payment eligibility immediately. Suspended/rejected applications require compliance to reopen. Requires version, reason and stable Idempotency-Key.",
        "responses": {
          "200": {
            "description": "Persisted sandbox KYC result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": true
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "application_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "Idempotency-Key",
            "in": "header",
            "required": true,
            "schema": {
              "type": "string",
              "pattern": "^[a-zA-Z0-9_-]{8,128}$"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "version": {
                    "type": "integer",
                    "minimum": 1
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 5,
                    "maxLength": 2000
                  }
                },
                "required": [
                  "version",
                  "reason"
                ],
                "additionalProperties": false
              }
            }
          }
        }
      }
    },
    "/v1/disputes": {
      "get": {
        "operationId": "listSandboxDisputes",
        "responses": {
          "200": {
            "description": "Sandbox response"
          }
        }
      },
      "post": {
        "operationId": "openSandboxDispute",
        "responses": {
          "201": {
            "description": "Sandbox response"
          }
        },
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                  "payment_id": {
                    "type": "string",
                    "pattern": "^pi_[a-f0-9]{32}$"
                  },
                  "reason": {
                    "enum": [
                      "FRAUDULENT",
                      "PRODUCT_NOT_RECEIVED",
                      "DUPLICATE",
                      "CREDIT_NOT_PROCESSED"
                    ]
                  },
                  "simulated": {
                    "const": true
                  }
                },
                "required": [
                  "payment_id",
                  "reason",
                  "simulated"
                ]
              }
            }
          }
        }
      }
    },
    "/v1/disputes/{dispute_id}": {
      "get": {
        "operationId": "getSandboxDispute",
        "responses": {
          "200": {
            "description": "Sandbox response"
          }
        },
        "parameters": [
          {
            "in": "path",
            "name": "dispute_id",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/v1/disputes/{dispute_id}/actions": {
      "post": {
        "operationId": "actOnSandboxDispute",
        "responses": {
          "200": {
            "description": "Sandbox response"
          }
        },
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                  "version": {
                    "type": "integer",
                    "minimum": 1
                  },
                  "action": {
                    "enum": [
                      "respond",
                      "accept",
                      "win",
                      "lose"
                    ]
                  },
                  "simulated": {
                    "const": true
                  },
                  "response_reference": {
                    "type": "string",
                    "pattern": "^TESTEVIDENCE_[A-Z0-9_]{2,60}$"
                  }
                },
                "required": [
                  "version",
                  "action",
                  "simulated"
                ]
              }
            }
          }
        },
        "parameters": [
          {
            "in": "path",
            "name": "dispute_id",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/v1/merchant_applications/{application_id}/external_consent": {
      "post": {
        "operationId": "kycExternalConsent",
        "description": "Grant or revoke version-bound consent for authorized Cashfree sandbox test fixtures only. No live verification or payment activation.",
        "responses": {
          "200": {
            "description": "Persisted sandbox KYC result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": true
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "application_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "Idempotency-Key",
            "in": "header",
            "required": true,
            "schema": {
              "type": "string",
              "pattern": "^[a-zA-Z0-9_-]{8,128}$"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "version": {
                    "type": "integer",
                    "minimum": 1
                  },
                  "action": {
                    "type": "string",
                    "enum": [
                      "grant",
                      "revoke"
                    ]
                  },
                  "policy_version": {
                    "type": "string",
                    "enum": [
                      "EXTERNAL_SANDBOX_1",
                      "EXTERNAL_SANDBOX_2"
                    ]
                  },
                  "test_data_only": {
                    "type": "boolean"
                  },
                  "provider": {
                    "type": "string",
                    "enum": [
                      "CASHFREE_SANDBOX",
                      "SUMSUB_SANDBOX"
                    ]
                  },
                  "scopes": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 20,
                    "uniqueItems": true,
                    "items": {
                      "type": "string",
                      "enum": [
                        "PAN",
                        "GST",
                        "BANK",
                        "IDENTITY",
                        "LIVENESS",
                        "FACE_MATCH",
                        "DOCUMENT_AUTHENTICITY",
                        "SANCTIONS",
                        "OWNERSHIP",
                        "BUSINESS",
                        "ADDRESS",
                        "AUTHORITY",
                        "DIRECTOR",
                        "EDD",
                        "WEBSITE"
                      ]
                    }
                  }
                },
                "required": [
                  "version",
                  "action"
                ],
                "additionalProperties": false
              }
            }
          }
        }
      }
    },
    "/v1/merchant_applications/{application_id}/provider_sessions": {
      "post": {
        "operationId": "kycProviderSessionStart",
        "description": "Start version-bound authorized hosted sandbox capture; no real identity approval or live payment activation.",
        "responses": {
          "200": {
            "description": "Persisted sandbox KYC result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": true
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "application_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "Idempotency-Key",
            "in": "header",
            "required": true,
            "schema": {
              "type": "string",
              "pattern": "^[a-zA-Z0-9_-]{8,128}$"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "version": {
                    "type": "integer",
                    "minimum": 1
                  },
                  "subject_id": {
                    "type": "string",
                    "pattern": "^(business|person_[a-z0-9_]{1,40})$"
                  }
                },
                "required": [
                  "version",
                  "subject_id"
                ],
                "additionalProperties": false
              }
            }
          }
        }
      }
    },
    "/v1/merchant_applications/{application_id}/provider_sessions/{session_id}/launch": {
      "get": {
        "operationId": "kycProviderCaptureLink",
        "description": "Merchant-only, consent-checked, audited read of an encrypted short-lived provider capture URL.",
        "responses": {
          "200": {
            "description": "Persisted sandbox KYC result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": true
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "application_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "session_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/v1/merchant_applications/{application_id}/reuse_document": {
      "post": {
        "operationId": "reuseMerchantEvidence",
        "description": "Grant or revoke version-bound consent for authorized Cashfree sandbox test fixtures only. No live verification or payment activation.",
        "responses": {
          "200": {
            "description": "Persisted sandbox KYC result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": true
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "application_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "Idempotency-Key",
            "in": "header",
            "required": true,
            "schema": {
              "type": "string",
              "pattern": "^[a-zA-Z0-9_-]{8,128}$"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "additionalProperties": false,
                "required": [
                  "version",
                  "kind",
                  "subject_id",
                  "source_document_id"
                ],
                "properties": {
                  "version": {
                    "type": "integer",
                    "minimum": 1
                  },
                  "kind": {
                    "type": "string",
                    "enum": [
                      "PAN",
                      "ADDRESS"
                    ]
                  },
                  "subject_id": {
                    "type": "string"
                  },
                  "source_document_id": {
                    "type": "string",
                    "pattern": "^kd_[a-f0-9]{32}$"
                  }
                }
              }
            }
          }
        }
      }
    },
    "/v1/merchant_applications/{application_id}/ckycr_consent": {
      "post": {
        "operationId": "recordCkycrConsent",
        "description": "Grant or revoke version-bound consent for authorized Cashfree sandbox test fixtures only. No live verification or payment activation.",
        "responses": {
          "200": {
            "description": "Persisted sandbox KYC result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": true
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "application_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "Idempotency-Key",
            "in": "header",
            "required": true,
            "schema": {
              "type": "string",
              "pattern": "^[a-zA-Z0-9_-]{8,128}$"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "additionalProperties": false,
                "required": [
                  "version",
                  "action",
                  "subject_id",
                  "policy_version",
                  "purpose"
                ],
                "properties": {
                  "version": {
                    "type": "integer",
                    "minimum": 1
                  },
                  "action": {
                    "type": "string",
                    "enum": [
                      "grant",
                      "revoke"
                    ]
                  },
                  "subject_id": {
                    "type": "string",
                    "maxLength": 80
                  },
                  "policy_version": {
                    "type": "string",
                    "enum": [
                      "CKYCR_CONSENT_1"
                    ]
                  },
                  "purpose": {
                    "type": "string",
                    "enum": [
                      "MERCHANT_CDD"
                    ]
                  }
                }
              }
            }
          }
        },
        "summary": "Record or withdraw subject-specific CKYCR consent; never grants registry authorization"
      }
    },
    "/v1/merchant_applications/{application_id}/history": {
      "get": {
        "operationId": "merchantApplicationHistory",
        "summary": "Read tenant-scoped redacted KYC history with keyset pagination",
        "parameters": [
          {
            "name": "application_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string",
              "pattern": "^ka_[a-f0-9]{32}$"
            }
          },
          {
            "name": "category",
            "in": "query",
            "schema": {
              "type": "string",
              "maxLength": 20
            }
          },
          {
            "name": "q",
            "in": "query",
            "schema": {
              "type": "string",
              "maxLength": 80
            }
          },
          {
            "name": "cursor",
            "in": "query",
            "schema": {
              "type": "string",
              "maxLength": 350
            }
          }
        ],
        "responses": {
          "200": {
            "description": "History page with next_cursor; no mutation of original records"
          }
        }
      }
    },
    "/v1/merchant_applications/{application_id}/capabilities": {
      "post": {
        "operationId": "decideMerchantPaymentCapability",
        "description": "Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key.",
        "responses": {
          "200": {
            "description": "Persisted sandbox KYC result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": true
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "application_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "Idempotency-Key",
            "in": "header",
            "required": true,
            "schema": {
              "type": "string",
              "pattern": "^[a-zA-Z0-9_-]{8,128}$"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "version": {
                    "type": "integer",
                    "minimum": 1
                  },
                  "capability": {
                    "type": "string",
                    "enum": [
                      "CARD_PAYMENTS",
                      "WEB_CHECKOUT",
                      "CROSS_BORDER"
                    ]
                  },
                  "status": {
                    "type": "string",
                    "enum": [
                      "UNDER_REVIEW",
                      "APPROVED",
                      "RESTRICTED",
                      "REJECTED"
                    ]
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 5,
                    "maxLength": 2000
                  }
                },
                "required": [
                  "version",
                  "capability",
                  "status",
                  "reason"
                ],
                "additionalProperties": false
              }
            }
          }
        }
      }
    },
    "/v1/merchant_applications/{application_id}/investigations": {
      "get": {
        "operationId": "listKycInvestigations",
        "description": "Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key.",
        "responses": {
          "200": {
            "description": "Versioned investigation result; existing payment holds remain enforced",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": true
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "application_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "in": "query",
            "name": "cursor",
            "required": false,
            "schema": {
              "type": "string",
              "pattern": "^[A-Za-z0-9_-]{1,1024}$"
            }
          }
        ],
        "summary": "Review confidential KYC investigations and append-only case history"
      },
      "post": {
        "operationId": "reviewKycInvestigation",
        "description": "Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key.",
        "responses": {
          "200": {
            "description": "Versioned investigation result; existing payment holds remain enforced",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": true
                }
              }
            }
          },
          "default": {
            "description": "Request refused or service unavailable",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        },
        "parameters": [
          {
            "name": "application_id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "Idempotency-Key",
            "in": "header",
            "required": true,
            "schema": {
              "type": "string",
              "pattern": "^[a-zA-Z0-9_-]{8,128}$"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "additionalProperties": false,
                "required": [
                  "action",
                  "reason"
                ],
                "properties": {
                  "action": {
                    "type": "string",
                    "enum": [
                      "open",
                      "claim",
                      "note",
                      "propose",
                      "confirm",
                      "escalate",
                      "request_information"
                    ]
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 5,
                    "maxLength": 2000
                  },
                  "version": {
                    "type": "integer",
                    "minimum": 1
                  },
                  "disposition": {
                    "type": "string",
                    "enum": [
                      "CONFIRMED_DUPLICATE",
                      "FALSE_POSITIVE",
                      "RELATED_LEGITIMATE_IDENTITY",
                      "ADDITIONAL_INFORMATION_REQUIRED",
                      "ESCALATED"
                    ]
                  }
                }
              }
            }
          }
        },
        "summary": "Record a version-bound independent KYC investigation; never releases payment holds"
      }
    },
    "/v1/routing_policies": {
      "post": {
        "operationId": "createRoutingPolicy",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "name": {
                    "type": "string",
                    "maxLength": 120
                  },
                  "config": {
                    "type": "object",
                    "properties": {
                      "merchant_id": {
                        "type": "string",
                        "maxLength": 100
                      },
                      "method": {
                        "const": "card"
                      },
                      "currency": {
                        "const": "USD"
                      },
                      "country": {
                        "const": "DEMO"
                      },
                      "minimum_minor": {
                        "type": "string",
                        "pattern": "^[0-9]{1,15}$"
                      },
                      "maximum_minor": {
                        "type": "string",
                        "pattern": "^[0-9]{1,15}$"
                      },
                      "priority": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 1000
                      },
                      "providers": {
                        "type": "array",
                        "prefixItems": [
                          {
                            "const": "SIM"
                          }
                        ],
                        "minItems": 1,
                        "maxItems": 1
                      },
                      "fallback_providers": {
                        "type": "array",
                        "maxItems": 0
                      },
                      "effective_from": {
                        "type": "string",
                        "maxLength": 40
                      },
                      "effective_until": {
                        "type": "string",
                        "maxLength": 40
                      },
                      "block": {
                        "type": "boolean"
                      },
                      "risk_restrictions": {
                        "const": "CONTROL_ELIGIBILITY_REQUIRED"
                      }
                    },
                    "required": [
                      "merchant_id",
                      "method",
                      "currency",
                      "country",
                      "minimum_minor",
                      "maximum_minor",
                      "priority",
                      "providers",
                      "fallback_providers",
                      "effective_from",
                      "effective_until",
                      "block",
                      "risk_restrictions"
                    ],
                    "additionalProperties": false
                  }
                },
                "required": [
                  "name",
                  "config"
                ],
                "additionalProperties": false
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "Persisted sandbox command result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object"
                }
              }
            }
          },
          "default": {
            "description": "Refused",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        }
      },
      "get": {
        "operationId": "routingPolicies",
        "responses": {
          "200": {
            "description": "Persisted tenant-scoped sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object"
                }
              }
            }
          }
        }
      }
    },
    "/v1/routing_policies/{id}/actions": {
      "post": {
        "operationId": "routingPolicyAction",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "action": {
                    "enum": [
                      "update",
                      "approve",
                      "activate",
                      "retire"
                    ]
                  },
                  "version": {
                    "type": "integer",
                    "minimum": 1
                  },
                  "reason": {
                    "type": "string",
                    "maxLength": 1000
                  },
                  "name": {
                    "type": "string",
                    "maxLength": 120
                  },
                  "config": {
                    "type": "object",
                    "properties": {
                      "merchant_id": {
                        "type": "string",
                        "maxLength": 100
                      },
                      "method": {
                        "const": "card"
                      },
                      "currency": {
                        "const": "USD"
                      },
                      "country": {
                        "const": "DEMO"
                      },
                      "minimum_minor": {
                        "type": "string",
                        "pattern": "^[0-9]{1,15}$"
                      },
                      "maximum_minor": {
                        "type": "string",
                        "pattern": "^[0-9]{1,15}$"
                      },
                      "priority": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 1000
                      },
                      "providers": {
                        "type": "array",
                        "prefixItems": [
                          {
                            "const": "SIM"
                          }
                        ],
                        "minItems": 1,
                        "maxItems": 1
                      },
                      "fallback_providers": {
                        "type": "array",
                        "maxItems": 0
                      },
                      "effective_from": {
                        "type": "string",
                        "maxLength": 40
                      },
                      "effective_until": {
                        "type": "string",
                        "maxLength": 40
                      },
                      "block": {
                        "type": "boolean"
                      },
                      "risk_restrictions": {
                        "const": "CONTROL_ELIGIBILITY_REQUIRED"
                      }
                    },
                    "required": [
                      "merchant_id",
                      "method",
                      "currency",
                      "country",
                      "minimum_minor",
                      "maximum_minor",
                      "priority",
                      "providers",
                      "fallback_providers",
                      "effective_from",
                      "effective_until",
                      "block",
                      "risk_restrictions"
                    ],
                    "additionalProperties": false
                  }
                },
                "required": [
                  "action",
                  "version",
                  "reason"
                ],
                "additionalProperties": false
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "Persisted sandbox command result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object"
                }
              }
            }
          },
          "default": {
            "description": "Refused",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        }
      }
    },
    "/v1/routing_policies/test": {
      "post": {
        "operationId": "testRoutingPolicy",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "merchant_id": {
                    "type": "string",
                    "maxLength": 100
                  },
                  "amount_minor": {
                    "type": "string",
                    "pattern": "^[0-9]{1,15}$"
                  },
                  "currency": {
                    "const": "USD"
                  }
                },
                "required": [
                  "merchant_id",
                  "amount_minor",
                  "currency"
                ],
                "additionalProperties": false
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "Persisted sandbox command result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object"
                }
              }
            }
          },
          "default": {
            "description": "Refused",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        }
      }
    },
    "/v1/refund_requests/{id}/actions": {
      "post": {
        "operationId": "refundRequestAction",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "action": {
                    "enum": [
                      "approve",
                      "reject",
                      "cancel"
                    ]
                  },
                  "version": {
                    "type": "integer",
                    "minimum": 1
                  },
                  "reason": {
                    "type": "string",
                    "maxLength": 1000
                  }
                },
                "required": [
                  "action",
                  "version",
                  "reason"
                ],
                "additionalProperties": false
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "Persisted sandbox command result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object"
                }
              }
            }
          },
          "default": {
            "description": "Refused",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        }
      }
    },
    "/v1/payment_links": {
      "post": {
        "operationId": "createPaymentLink",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "merchant_id": {
                    "type": "string",
                    "maxLength": 100
                  },
                  "amount_minor": {
                    "type": "string",
                    "pattern": "^[0-9]{1,15}$"
                  },
                  "currency": {
                    "const": "USD"
                  },
                  "description": {
                    "type": "string",
                    "maxLength": 500
                  },
                  "customer_reference": {
                    "type": "string",
                    "maxLength": 200
                  },
                  "external_reference": {
                    "type": "string",
                    "maxLength": 200
                  },
                  "expires_at": {
                    "type": "string",
                    "maxLength": 40
                  },
                  "max_payments": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 100
                  },
                  "return_path": {
                    "type": "string",
                    "maxLength": 200
                  },
                  "method": {
                    "const": "card"
                  },
                  "scenario": {
                    "enum": [
                      "success",
                      "decline",
                      "requires_action",
                      "timeout_success",
                      "timeout_declined",
                      "pending",
                      "provider_unavailable",
                      "network_interruption",
                      "duplicate_webhook",
                      "delayed_webhook",
                      "out_of_order_webhook",
                      "invalid_signature",
                      "conflict",
                      "insufficient_funds"
                    ]
                  }
                },
                "required": [
                  "merchant_id",
                  "amount_minor",
                  "currency",
                  "description",
                  "external_reference",
                  "expires_at",
                  "max_payments",
                  "method"
                ],
                "additionalProperties": false
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "Persisted sandbox command result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object"
                }
              }
            }
          },
          "default": {
            "description": "Refused",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        }
      },
      "get": {
        "operationId": "paymentLinks",
        "responses": {
          "200": {
            "description": "Persisted tenant-scoped sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object"
                }
              }
            }
          }
        }
      }
    },
    "/v1/payment_links/{id}/actions": {
      "post": {
        "operationId": "paymentLinkAction",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "action": {
                    "enum": [
                      "activate",
                      "cancel",
                      "disable"
                    ]
                  },
                  "version": {
                    "type": "integer",
                    "minimum": 1
                  },
                  "reason": {
                    "type": "string",
                    "maxLength": 1000
                  }
                },
                "required": [
                  "action",
                  "version",
                  "reason"
                ],
                "additionalProperties": false
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "Persisted sandbox command result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object"
                }
              }
            }
          },
          "default": {
            "description": "Refused",
            "content": {
              "application/json": {
                "schema": {
                  "$ref": "#/components/schemas/Problem"
                }
              }
            }
          }
        }
      }
    },
    "/v1/payment_summary": {
      "get": {
        "operationId": "paymentSummary",
        "responses": {
          "200": {
            "description": "Persisted tenant-scoped sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object"
                }
              }
            }
          },
          "400": {
            "description": "Invalid, unsupported, duplicated or empty filter value."
          }
        },
        "parameters": [
          {
            "name": "q",
            "in": "query",
            "required": false,
            "description": "Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected.",
            "schema": {
              "type": "string",
              "maxLength": 200
            }
          },
          {
            "name": "merchant",
            "in": "query",
            "required": false,
            "description": "Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected.",
            "schema": {
              "type": "string",
              "maxLength": 200
            }
          },
          {
            "name": "currency",
            "in": "query",
            "required": false,
            "description": "Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected.",
            "schema": {
              "type": "string",
              "enum": [
                "USD"
              ]
            }
          },
          {
            "name": "status",
            "in": "query",
            "required": false,
            "description": "Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected.",
            "schema": {
              "type": "string",
              "enum": [
                "REQUIRES_PAYMENT_METHOD",
                "REQUIRES_CONFIRMATION",
                "PROCESSING",
                "REQUIRES_CUSTOMER_ACTION",
                "SUCCEEDED",
                "FAILED",
                "CANCELED"
              ]
            }
          },
          {
            "name": "from",
            "in": "query",
            "required": false,
            "description": "Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected.",
            "schema": {
              "type": "string",
              "pattern": "^\\d{4}-\\d{2}-\\d{2}$"
            }
          },
          {
            "name": "to",
            "in": "query",
            "required": false,
            "description": "Inclusive UTC calendar day; summaries cover all matching records, independent of page cursor.",
            "schema": {
              "type": "string",
              "pattern": "^\\d{4}-\\d{2}-\\d{2}$"
            }
          },
          {
            "name": "sort",
            "in": "query",
            "required": false,
            "description": "Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected.",
            "schema": {
              "type": "string",
              "enum": [
                "created_at",
                "updated_at",
                "amount_minor"
              ]
            }
          },
          {
            "name": "direction",
            "in": "query",
            "required": false,
            "description": "Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected.",
            "schema": {
              "type": "string",
              "enum": [
                "asc",
                "desc"
              ]
            }
          },
          {
            "name": "limit",
            "in": "query",
            "required": false,
            "description": "Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected.",
            "schema": {
              "type": "string",
              "pattern": "^[1-9][0-9]{0,2}$",
              "description": "Integer page size 1–100."
            }
          },
          {
            "name": "cursor",
            "in": "query",
            "required": false,
            "description": "Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected.",
            "schema": {
              "type": "string",
              "minLength": 1,
              "maxLength": 1024
            }
          },
          {
            "name": "attention",
            "in": "query",
            "required": false,
            "description": "Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected.",
            "schema": {
              "type": "string",
              "enum": [
                "true",
                "false"
              ]
            }
          },
          {
            "name": "unknown",
            "in": "query",
            "required": false,
            "description": "Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected.",
            "schema": {
              "type": "string",
              "enum": [
                "true",
                "false"
              ]
            }
          }
        ],
        "description": "Tenant-scoped payment projection. Rejects unsupported query names and malformed filters with HTTP 400 invalid_filter or invalid_cursor. Monetary totals and counts cover full filtered history, independent of pagination."
      }
    },
    "/v1/payment_merchants": {
      "get": {
        "operationId": "paymentMerchants",
        "responses": {
          "200": {
            "description": "Persisted tenant-scoped sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object"
                }
              }
            }
          }
        }
      }
    },
    "/v1/payment_intents/{id}/inspection": {
      "get": {
        "operationId": "inspectPayment",
        "responses": {
          "200": {
            "description": "Persisted tenant-scoped sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object"
                }
              }
            }
          }
        }
      }
    },
    "/v1/payment_links/{id}": {
      "get": {
        "operationId": "paymentLink",
        "responses": {
          "200": {
            "description": "Persisted tenant-scoped sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object"
                }
              }
            }
          }
        }
      }
    },
    "/v1/operations/{id}/recover": {
      "post": {
        "operationId": "recoverOperation",
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "properties": {
                  "reason": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 1000
                  }
                },
                "required": [
                  "reason"
                ],
                "additionalProperties": false
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "Authoritative inquiry outcome; no new instruction",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object"
                }
              }
            }
          }
        }
      }
    },
    "/v1/payment_intents/{id}/technical": {
      "get": {
        "operationId": "getPaymentTechnical",
        "responses": {
          "200": {
            "description": "Persisted tenant-scoped sandbox result",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object"
                }
              }
            }
          }
        },
        "summary": "Read redacted technical inspection with separate payments.technical.read permission",
        "description": "Available only to the stored merchant_developer role. Payment-read permission alone is insufficient. Sandbox only; secrets are omitted."
      }
    },
    "/v1/operations/{id}/recovery_resolution": {
      "get": {
        "operationId": "recoveryResolutionHistory",
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string",
              "pattern": "^op_[a-f0-9]{32}$"
            }
          }
        ],
        "responses": {
          "200": {
            "description": "Human approver sandbox recovery history and current effective status",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": true
                }
              }
            }
          }
        }
      },
      "post": {
        "operationId": "reviewRecoveryResolution",
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string",
              "pattern": "^op_[a-f0-9]{32}$"
            }
          }
        ],
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "additionalProperties": false,
                "required": [
                  "action",
                  "reason"
                ],
                "properties": {
                  "action": {
                    "type": "string",
                    "enum": [
                      "propose",
                      "approve"
                    ]
                  },
                  "proposal_id": {
                    "type": "string",
                    "pattern": "^rrv_[a-f0-9]{32}$"
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 1000
                  }
                }
              }
            }
          }
        },
        "responses": {
          "200": {
            "description": "Immutable decision receipt plus revalidated sandbox hold status; no payment or journal mutation",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "additionalProperties": true
                }
              }
            }
          }
        }
      }
    }
  },
  "components": {
    "securitySchemes": {
      "oidc": {
        "type": "http",
        "scheme": "bearer",
        "bearerFormat": "JWT"
      },
      "apiKey": {
        "type": "apiKey",
        "in": "header",
        "name": "X-Api-Key"
      }
    },
    "schemas": {
      "PaymentIntent": {
        "type": "object",
        "properties": {
          "object": {
            "const": "payment_intent"
          },
          "livemode": {
            "const": false
          },
          "id": {
            "type": "string"
          },
          "merchant_id": {
            "type": "string"
          },
          "legal_cell_id": {
            "type": "string"
          },
          "external_reference": {
            "type": "string"
          },
          "amount_minor": {
            "type": "string",
            "pattern": "^[0-9]+$"
          },
          "amount_captured_minor": {
            "type": "string",
            "pattern": "^[0-9]+$"
          },
          "amount_refunded_minor": {
            "type": "string",
            "pattern": "^[0-9]+$"
          },
          "currency": {
            "const": "USD"
          },
          "status": {
            "enum": [
              "REQUIRES_PAYMENT_METHOD",
              "REQUIRES_CONFIRMATION",
              "PROCESSING",
              "REQUIRES_CUSTOMER_ACTION",
              "SUCCEEDED",
              "FAILED",
              "CANCELED"
            ]
          },
          "under_review": {
            "type": "boolean"
          },
          "channel": {
            "type": "string",
            "enum": [
              "API",
              "WEB_CHECKOUT"
            ]
          },
          "customer_reference": {
            "type": "string"
          },
          "description": {
            "type": "string"
          },
          "payment_method": {
            "type": "string"
          },
          "created_at": {
            "type": "string"
          },
          "updated_at": {
            "type": "string"
          },
          "metadata": {
            "type": "object",
            "additionalProperties": {
              "type": "string"
            }
          }
        },
        "required": [
          "object",
          "livemode",
          "id",
          "merchant_id",
          "legal_cell_id",
          "external_reference",
          "amount_minor",
          "amount_captured_minor",
          "amount_refunded_minor",
          "currency",
          "status",
          "under_review"
        ],
        "additionalProperties": false
      },
      "Refund": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string"
          },
          "object": {
            "const": "refund"
          },
          "payment_intent": {
            "type": "string"
          },
          "operation_id": {
            "type": "string"
          },
          "amount_minor": {
            "type": "string",
            "pattern": "^[0-9]+$"
          },
          "currency": {
            "const": "USD"
          },
          "status": {
            "enum": [
              "PENDING",
              "UNKNOWN",
              "SUCCEEDED",
              "FAILED"
            ]
          },
          "livemode": {
            "const": false
          }
        },
        "required": [
          "id",
          "object",
          "payment_intent",
          "operation_id",
          "amount_minor",
          "currency",
          "status",
          "livemode"
        ],
        "additionalProperties": false
      },
      "Operation": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string"
          },
          "intent_id": {
            "type": "string"
          },
          "effect_key": {
            "type": "string"
          },
          "requested_by": {
            "type": "string"
          },
          "trace_id": {
            "type": "string"
          },
          "provider_attempt_ref": {
            "type": "string"
          },
          "kind": {
            "enum": [
              "CHARGE",
              "REFUND"
            ]
          },
          "amount_minor": {
            "type": "string",
            "pattern": "^[0-9]+$"
          },
          "currency": {
            "const": "USD"
          },
          "outcome": {
            "enum": [
              "PENDING",
              "UNKNOWN",
              "SUCCEEDED",
              "FAILED"
            ]
          },
          "sent_at": {
            "type": [
              "string",
              "null"
            ]
          },
          "livemode": {
            "const": false
          }
        },
        "required": [
          "id",
          "intent_id",
          "effect_key",
          "requested_by",
          "trace_id",
          "provider_attempt_ref",
          "kind",
          "amount_minor",
          "currency",
          "outcome",
          "sent_at",
          "livemode"
        ],
        "additionalProperties": false
      },
      "Journal": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string"
          },
          "effect_key": {
            "type": "string"
          },
          "source_type": {
            "type": "string"
          },
          "source_id": {
            "type": "string"
          },
          "trace_id": {
            "type": "string"
          },
          "posted_at": {
            "type": "string"
          },
          "approval_status": {
            "const": "DRAFT_SANDBOX"
          },
          "entries": {
            "type": "array",
            "minItems": 2,
            "items": {
              "type": "object",
              "properties": {
                "account": {
                  "type": "string"
                },
                "direction": {
                  "enum": [
                    "DEBIT",
                    "CREDIT"
                  ]
                },
                "amount_minor": {
                  "type": "string",
                  "pattern": "^[0-9]+$"
                },
                "currency": {
                  "const": "USD"
                }
              },
              "required": [
                "account",
                "direction",
                "amount_minor",
                "currency"
              ],
              "additionalProperties": false
            }
          }
        },
        "required": [
          "id",
          "effect_key",
          "source_type",
          "source_id",
          "trace_id",
          "posted_at",
          "approval_status",
          "entries"
        ],
        "additionalProperties": false
      },
      "JournalEntry": {
        "type": "object",
        "properties": {
          "account": {
            "type": "string"
          },
          "direction": {
            "enum": [
              "DEBIT",
              "CREDIT"
            ]
          },
          "amount_minor": {
            "type": "string",
            "pattern": "^[0-9]+$"
          },
          "currency": {
            "const": "USD"
          }
        },
        "required": [
          "account",
          "direction",
          "amount_minor",
          "currency"
        ],
        "additionalProperties": false
      },
      "Problem": {
        "type": "object",
        "properties": {
          "type": {
            "type": "string"
          },
          "title": {
            "type": "string"
          },
          "status": {
            "type": "integer"
          },
          "trace_id": {
            "type": "string"
          }
        },
        "required": [
          "type",
          "title",
          "status",
          "trace_id"
        ],
        "additionalProperties": false
      }
    }
  }
} as const;
