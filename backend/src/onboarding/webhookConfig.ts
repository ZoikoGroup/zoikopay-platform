import { z } from 'zod';
import { privateCredential } from './providerSecurity.js';

export type WebhookProvider = 'SUMSUB' | 'TRULIOO' | 'CASHFREE_SECUREID';

export interface ProviderWebhookSettings {
  provider: WebhookProvider;
  environment: 'sandbox' | 'production';
  enabled: boolean;
  configured: boolean;
  webhookSecret?: string;
  callbackUrl?: string;
  reason: string;
}

export interface WebhookRuntimeConfig {
  environment: 'sandbox' | 'production';
  liveAuthorized: boolean;
  providers: Record<WebhookProvider, ProviderWebhookSettings>;
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  ONBOARDING_WEBHOOK_ENV: z.enum(['sandbox', 'production']).optional(),
  ONBOARDING_LIVE_VERIFICATION_AUTHORIZED: z.enum(['true', 'false']).default('false'),
  ONBOARDING_MOCK_VERIFICATION_MODE: z.enum(['true', 'false']).default('false'),

  ONBOARDING_SUMSUB_WEBHOOK_SECRET_FILE: z.string().min(1).optional(),
  ONBOARDING_SUMSUB_WEBHOOK_SECRET: z.string().min(16).optional(),
  ONBOARDING_SUMSUB_PROD_WEBHOOK_SECRET_FILE: z.string().min(1).optional(),

  ONBOARDING_TRULIOO_WEBHOOK_SECRET_FILE: z.string().min(1).optional(),
  ONBOARDING_TRULIOO_WEBHOOK_SECRET: z.string().min(16).optional(),
  ONBOARDING_TRULIOO_CALLBACK_URL: z.url().startsWith('https://').optional(),
  ONBOARDING_TRULIOO_PROD_WEBHOOK_SECRET_FILE: z.string().min(1).optional(),

  ONBOARDING_CASHFREE_WEBHOOK_SECRET_FILE: z.string().min(1).optional(),
  ONBOARDING_CASHFREE_WEBHOOK_SECRET: z.string().min(16).optional(),
  ONBOARDING_CASHFREE_PROD_WEBHOOK_SECRET_FILE: z.string().min(1).optional(),
});

async function resolveSecret(filePath?: string, inline?: string): Promise<string | undefined> {
  if (filePath) return privateCredential(filePath);
  if (inline && inline.length >= 16 && !/[\r\n]/.test(inline)) return inline;
  return undefined;
}

/**
 * Environment-based webhook configuration with strict separation of sandbox and production.
 * No secrets are hardcoded; production remains fail-closed / BLOCKED unless explicitly authorized.
 */
export async function loadWebhookConfig(env: NodeJS.ProcessEnv = process.env): Promise<WebhookRuntimeConfig> {
  const parsed = envSchema.parse(env);
  const isProd = parsed.NODE_ENV === 'production' || parsed.ONBOARDING_WEBHOOK_ENV === 'production';
  const liveAuthorized = isProd && parsed.ONBOARDING_LIVE_VERIFICATION_AUTHORIZED === 'true';

  if (isProd) {
    // Production webhooks remain blocked unless explicit live verification authorization + private 0600 files exist.
    const buildProd = async (provider: WebhookProvider, file?: string): Promise<ProviderWebhookSettings> => {
      if (!liveAuthorized || !file) {
        return {
          provider,
          environment: 'production',
          enabled: false,
          configured: false,
          reason: liveAuthorized ? 'Production webhook secret file missing (BLOCKED).' : 'Live verification is not authorized (BLOCKED).',
        };
      }
      try {
        const webhookSecret = await privateCredential(file);
        return { provider, environment: 'production', enabled: true, configured: true, webhookSecret, reason: 'Production webhook secret loaded.' };
      } catch {
        return { provider, environment: 'production', enabled: false, configured: false, reason: 'Production webhook secret file invalid (BLOCKED).' };
      }
    };
    return {
      environment: 'production',
      liveAuthorized,
      providers: {
        SUMSUB: await buildProd('SUMSUB', parsed.ONBOARDING_SUMSUB_PROD_WEBHOOK_SECRET_FILE),
        TRULIOO: await buildProd('TRULIOO', parsed.ONBOARDING_TRULIOO_PROD_WEBHOOK_SECRET_FILE),
        CASHFREE_SECUREID: await buildProd('CASHFREE_SECUREID', parsed.ONBOARDING_CASHFREE_PROD_WEBHOOK_SECRET_FILE),
      },
    };
  }

  const mockMode = !isProd && !liveAuthorized && parsed.ONBOARDING_MOCK_VERIFICATION_MODE === 'true';
  const mockDefaults: Record<WebhookProvider, string> = {
    SUMSUB: 'mock-sim-only-sumsub-webhook-secret-0123456789',
    TRULIOO: 'mock-sim-only-trulioo-webhook-secret-0123456789',
    CASHFREE_SECUREID: 'mock-sim-only-cashfree-webhook-secret-0123456789',
  };

  const buildSandbox = async (
    provider: WebhookProvider,
    file?: string,
    inline?: string,
    callbackUrl?: string,
  ): Promise<ProviderWebhookSettings> => {
    try {
      const configuredSecret = await resolveSecret(file, inline);
      const webhookSecret = configuredSecret ?? (mockMode ? mockDefaults[provider] : undefined);
      if (!webhookSecret) {
        return {
          provider,
          environment: 'sandbox',
          enabled: false,
          configured: false,
          ...(callbackUrl ? { callbackUrl } : {}),
          reason: 'Sandbox webhook secret not configured.',
        };
      }
      return {
        provider,
        environment: 'sandbox',
        enabled: true,
        configured: true,
        webhookSecret,
        ...(callbackUrl ? { callbackUrl } : {}),
        reason: configuredSecret ? 'Sandbox webhook secret configured.' : 'Mock simulation webhook secret active (DEMO / NOT GOVERNMENT VERIFIED).',
      };
    } catch {
      return {
        provider,
        environment: 'sandbox',
        enabled: false,
        configured: false,
        reason: 'Sandbox webhook secret file failed private-file security check.',
      };
    }
  };

  return {
    environment: 'sandbox',
    liveAuthorized: false,
    providers: {
      SUMSUB: await buildSandbox('SUMSUB', parsed.ONBOARDING_SUMSUB_WEBHOOK_SECRET_FILE, parsed.ONBOARDING_SUMSUB_WEBHOOK_SECRET),
      TRULIOO: await buildSandbox('TRULIOO', parsed.ONBOARDING_TRULIOO_WEBHOOK_SECRET_FILE, parsed.ONBOARDING_TRULIOO_WEBHOOK_SECRET, parsed.ONBOARDING_TRULIOO_CALLBACK_URL),
      CASHFREE_SECUREID: await buildSandbox('CASHFREE_SECUREID', parsed.ONBOARDING_CASHFREE_WEBHOOK_SECRET_FILE, parsed.ONBOARDING_CASHFREE_WEBHOOK_SECRET),
    },
  };
}
