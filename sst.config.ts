// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/// <reference path="./.sst/platform/config.d.ts" />


export default $config({
  app(input) {
    return {
      name: "carbon",
      home: "aws",
      region: process.env.AWS_REGION,
      removal: input?.stage === "prod" ? "retain" : "remove",
    };
  },
  async run() {
    // Where build-images.yml publishes; unset, the account's own private ECR.
    const imageRegistry =
      process.env.IMAGE_REGISTRY ||
      `${process.env.AWS_ACCOUNT_ID}.dkr.ecr.${process.env.AWS_REGION}.amazonaws.com`;
    const vpc = new sst.aws.Vpc("CarbonVpc2");
    const cluster = new sst.aws.Cluster("CarbonCluster", {
      vpc,
      forceUpgrade: "v2",
    });
    const erp = cluster.addService("CarbonERPService", {
      cpu: "2 vCPU",
      memory: "4 GB",
      image: `${imageRegistry}/carbon/erp:${process.env.IMAGE_TAG}`,
      loadBalancer: {
        domain: {
          name: process.env.URL_ERP ?? "itar.carbon.ms",
          dns: false,
          cert: process.env.CERT_ARN_ERP,
        },
        health: {
          "3000/http": {
            path: "/health",
          },
        },
        ports: [
          { listen: "80/http", forward: "3000/http" },
          { listen: "443/https", forward: "3000/http" },
        ],
      },
      port: 3000,
      scaling: {
        min: 1,
        max: 10,
        // Scale on sustained request volume too — CPU/mem stay low under an
        // I/O-bound request pile-up, so those triggers alone never fire.
        // Safe alongside the WAF: floods are blocked before they reach targets.
        requestCount: 500,
        cpuUtilization: 70,
        memoryUtilization: 80,
      },
      environment: {
        ASSEMBLER_SERVICE_API_KEY: process.env.ASSEMBLER_SERVICE_API_KEY,
        ASSEMBLER_SERVICE_URL: process.env.ASSEMBLER_SERVICE_URL,
        AUTH_PROVIDERS: process.env.AUTH_PROVIDERS,
        BOT_PROTECTION: process.env.BOT_PROTECTION,
        CARBON_EDITION: process.env.CARBON_EDITION,
        CLOUDFLARE_TURNSTILE_SECRET_KEY:
          process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY,
        CLOUDFLARE_TURNSTILE_SITE_KEY:
          process.env.CLOUDFLARE_TURNSTILE_SITE_KEY,
        CONTROLLED_ENVIRONMENT: process.env.CONTROLLED_ENVIRONMENT,
        DOMAIN: process.env.DOMAIN ?? "carbon.ms",
        MAINTENANCE_MODE: process.env.MAINTENANCE_MODE,
        SYSTEM_STATUS_URL: process.env.SYSTEM_STATUS_URL,
        CARBON_FLAGS_ENDPOINT: process.env.CARBON_FLAGS_ENDPOINT,
        CARBON_COMMIT_SHA: process.env.IMAGE_TAG,
        ERP_URL: process.env.URL_ERP ? `https://${process.env.URL_ERP}` : "https://itar.carbon.ms",
        EXCHANGE_RATES_API_KEY: process.env.EXCHANGE_RATES_API_KEY,
        GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
        GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
        GOOGLE_OAUTH_REDIRECT_URL: process.env.GOOGLE_OAUTH_REDIRECT_URL,
        GOOGLE_PLACES_API_KEY: process.env.GOOGLE_PLACES_API_KEY,
        INNGEST_BASE_URL: process.env.INNGEST_BASE_URL,
        INNGEST_EVENT_KEY: process.env.INNGEST_EVENT_KEY,
        INNGEST_SIGNING_KEY: process.env.INNGEST_SIGNING_KEY,
        JIRA_CLIENT_ID: process.env.JIRA_CLIENT_ID,
        JIRA_CLIENT_SECRET: process.env.JIRA_CLIENT_SECRET,
        JIRA_OAUTH_REDIRECT_URL: process.env.JIRA_OAUTH_REDIRECT_URL,
        JIRA_STATE_SECRET: process.env.JIRA_STATE_SECRET,
        MES_URL: process.env.URL_MES ? `https://${process.env.URL_MES}` : "https://mes.itar.carbon.ms",
        NODE_ENV: "production",
        TZ: "UTC",
        OPENAI_API_KEY: process.env.OPENAI_API_KEY,
        ONSHAPE_CLIENT_ID: process.env.ONSHAPE_CLIENT_ID,
        ONSHAPE_CLIENT_SECRET: process.env.ONSHAPE_CLIENT_SECRET,
        ONSHAPE_OAUTH_REDIRECT_URL: process.env.ONSHAPE_OAUTH_REDIRECT_URL,
        ONSHAPE_V2_CLIENT_ID: process.env.ONSHAPE_V2_CLIENT_ID,
        ONSHAPE_V2_CLIENT_SECRET: process.env.ONSHAPE_V2_CLIENT_SECRET,
        ONSHAPE_V2_OAUTH_REDIRECT_URL: process.env.ONSHAPE_V2_OAUTH_REDIRECT_URL,
        POSTHOG_API_HOST: process.env.POSTHOG_API_HOST,
        POSTHOG_PROJECT_PUBLIC_KEY: process.env.POSTHOG_PROJECT_PUBLIC_KEY,
        QUICKBOOKS_CLIENT_ID: process.env.QUICKBOOKS_CLIENT_ID,
        QUICKBOOKS_CLIENT_SECRET: process.env.QUICKBOOKS_CLIENT_SECRET,
        QUICKBOOKS_WEBHOOK_SECRET: process.env.QUICKBOOKS_WEBHOOK_SECRET,
        RAMP_CLIENT_ID: process.env.RAMP_CLIENT_ID,
        RAMP_CLIENT_SECRET: process.env.RAMP_CLIENT_SECRET,
        RESEND_API_KEY: process.env.RESEND_API_KEY,
        REDIS_URL: process.env.REDIS_URL,
        SMTP_FROM: process.env.SMTP_FROM,
        SMTP_HOST: process.env.SMTP_HOST,
        SMTP_PASSWORD: process.env.SMTP_PASSWORD,
        SMTP_PORT: process.env.SMTP_PORT,
        SMTP_USER: process.env.SMTP_USER,
        SESSION_SECRET: process.env.SESSION_SECRET,
        SLACK_BOT_TOKEN: process.env.SLACK_BOT_TOKEN,
        SLACK_CLIENT_ID: process.env.SLACK_CLIENT_ID,
        SLACK_CLIENT_SECRET: process.env.SLACK_CLIENT_SECRET,
        SLACK_OAUTH_REDIRECT_URL: process.env.SLACK_OAUTH_REDIRECT_URL,
        SLACK_SIGNING_SECRET: process.env.SLACK_SIGNING_SECRET,
        STRIPE_BYPASS_COMPANY_IDS: process.env.STRIPE_BYPASS_COMPANY_IDS,
        STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
        STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
        STRIPE_CONNECT_WEBHOOK_SECRET:
          process.env.STRIPE_CONNECT_WEBHOOK_SECRET,
        SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
        SUPABASE_DB_URL: process.env.SUPABASE_DB_URL,
        SUPABASE_JWT_SECRET: process.env.SUPABASE_JWT_SECRET,
        SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
        SUPABASE_URL: process.env.SUPABASE_URL,
        VERCEL_ENV: "production",
        VERCEL_URL: process.env.URL_ERP ?? "itar.carbon.ms",
        XERO_CLIENT_ID: process.env.XERO_CLIENT_ID,
        XERO_CLIENT_SECRET: process.env.XERO_CLIENT_SECRET,
        XERO_WEBHOOK_SECRET: process.env.XERO_WEBHOOK_SECRET,
      },
      transform: {
        loadBalancer: {
          idleTimeout: 600,
        },
        // Add this to fix the health check path
        target: (args) => {
          args.healthCheck = {
            enabled: true,
            path: "/health",
            protocol: "HTTP",
          };
        },
      },
    });

    const mes = cluster.addService("CarbonMESService", {
      cpu: "2 vCPU",
      memory: "4 GB",
      image: `${imageRegistry}/carbon/mes:${process.env.IMAGE_TAG}`,
      loadBalancer: {
        domain: {
          name: process.env.URL_MES ?? "mes.itar.carbon.ms",
          dns: false,
          cert: process.env.CERT_ARN_MES,
        },
        health: {
          "3000/http": {
            path: "/health",
          },
        },
        ports: [
          { listen: "80/http", forward: "3000/http" },
          { listen: "443/https", forward: "3000/http" },
        ],
      },

      port: 3000,
      scaling: {
        min: 1,
        max: 10,
        // Scale on sustained request volume too — CPU/mem stay low under an
        // I/O-bound request pile-up, so those triggers alone never fire.
        // Safe alongside the WAF: floods are blocked before they reach targets.
        requestCount: 500,
        cpuUtilization: 70,
        memoryUtilization: 80,
      },
      environment: {
        ASSEMBLER_SERVICE_API_KEY: process.env.ASSEMBLER_SERVICE_API_KEY,
        ASSEMBLER_SERVICE_URL: process.env.ASSEMBLER_SERVICE_URL,
        AUTH_PROVIDERS: process.env.AUTH_PROVIDERS,
        BOT_PROTECTION: process.env.BOT_PROTECTION,
        CARBON_EDITION: process.env.CARBON_EDITION,
        CLOUDFLARE_TURNSTILE_SECRET_KEY:
          process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY,
        CLOUDFLARE_TURNSTILE_SITE_KEY:
          process.env.CLOUDFLARE_TURNSTILE_SITE_KEY,
        CONTROLLED_ENVIRONMENT: process.env.CONTROLLED_ENVIRONMENT,
        DOMAIN: process.env.DOMAIN ?? "carbon.ms",
        MAINTENANCE_MODE: process.env.MAINTENANCE_MODE,
        SYSTEM_STATUS_URL: process.env.SYSTEM_STATUS_URL,
        CARBON_FLAGS_ENDPOINT: process.env.CARBON_FLAGS_ENDPOINT,
        CARBON_COMMIT_SHA: process.env.IMAGE_TAG,
        ERP_URL: process.env.URL_ERP ? `https://${process.env.URL_ERP}` : "https://itar.carbon.ms",
        EXCHANGE_RATES_API_KEY: process.env.EXCHANGE_RATES_API_KEY,
        INNGEST_BASE_URL: process.env.INNGEST_BASE_URL,
        INNGEST_EVENT_KEY: process.env.INNGEST_EVENT_KEY,
        INNGEST_SIGNING_KEY: process.env.INNGEST_SIGNING_KEY,
        MES_URL: process.env.URL_MES ? `https://${process.env.URL_MES}` : "https://mes.itar.carbon.ms",
        NODE_ENV: "production",
        TZ: "UTC",
        ONSHAPE_CLIENT_ID: process.env.ONSHAPE_CLIENT_ID,
        ONSHAPE_CLIENT_SECRET: process.env.ONSHAPE_CLIENT_SECRET,
        ONSHAPE_OAUTH_REDIRECT_URL: process.env.ONSHAPE_OAUTH_REDIRECT_URL,
        ONSHAPE_V2_OAUTH_REDIRECT_URL: process.env.ONSHAPE_V2_OAUTH_REDIRECT_URL,
        OPENAI_API_KEY: process.env.OPENAI_API_KEY,
        POSTHOG_API_HOST: process.env.POSTHOG_API_HOST,
        POSTHOG_PROJECT_PUBLIC_KEY: process.env.POSTHOG_PROJECT_PUBLIC_KEY,
        REDIS_URL: process.env.REDIS_URL,
        RESEND_API_KEY: process.env.RESEND_API_KEY,
        SMTP_FROM: process.env.SMTP_FROM,
        SMTP_HOST: process.env.SMTP_HOST,
        SMTP_PASSWORD: process.env.SMTP_PASSWORD,
        SMTP_PORT: process.env.SMTP_PORT,
        SMTP_USER: process.env.SMTP_USER,
        SESSION_SECRET: process.env.SESSION_SECRET,
        SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
        SUPABASE_DB_URL: process.env.SUPABASE_DB_URL,
        SUPABASE_JWT_SECRET: process.env.SUPABASE_JWT_SECRET,
        SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
        SUPABASE_URL: process.env.SUPABASE_URL,
        VERCEL_ENV: "production",
        VERCEL_URL: process.env.URL_MES ?? "mes.itar.carbon.ms",
      },
      transform: {
        loadBalancer: {
          idleTimeout: 600,
        },
        // Add this to fix the health check path
        target: (args) => {
          args.healthCheck = {
            enabled: true,
            path: "/health",
            protocol: "HTTP",
          };
        },
      },
    });

    const rateLimitRule = {
      name: "RateLimitRule",
      statement: {
        rateBasedStatement: {
          limit: 1000,
          aggregateKeyType: "IP",
        },
      },
      priority: 1,
      action: { block: {} },
      visibilityConfig: {
        cloudwatchMetricsEnabled: true,
        sampledRequestsEnabled: true,
        metricName: "CarbonRateLimitRule",
      },
    };

    const awsManagedRules = {
      name: "AWSManagedRules",
      statement: {
        managedRuleGroupStatement: {
          name: "AWSManagedRulesCommonRuleSet",
          vendorName: "AWS",
          // SizeRestrictions_BODY blocks any request body over 8 KB with a 403
          // at the WAF, before it reaches the app (so it never shows in app
          // logs). Carbon legitimately posts larger bodies: bulk account-mapping
          // saves ship the whole chart of accounts in one POST, and some
          // /api/inngest steps and /api/webhook/stripe exceed 8 KB too. Count
          // instead of Block so these are still inspected/counted but not rejected.
          ruleActionOverrides: [
            {
              name: "SizeRestrictions_BODY",
              actionToUse: {
                count: {},
              },
            },
          ],
          // The Inngest callback (/api/inngest) carries the rendered HTML of
          // every transactional email in its POST body. That trips
          // CrossSiteScripting_BODY and is 403'd at the WAF before reaching the
          // app, so the send-email function never runs and no mail goes out
          // (invites included) with nothing in the app logs. Skip the managed
          // group for this path only — it is authenticated by the Inngest
          // signing key (unsigned calls get a 401 from the app), and the
          // rate-limit rule above still applies.
          scopeDownStatement: {
            notStatement: {
              statements: [
                {
                  regexMatchStatement: {
                    regexString: "^/api/inngest",
                    fieldToMatch: { uriPath: {} },
                    textTransformations: [{ priority: 0, type: "NONE" }],
                  },
                },
              ],
            },
          },
        },
      },
      priority: 2,
      overrideAction: {
        none: {},
      },
      visibilityConfig: {
        cloudwatchMetricsEnabled: true,
        sampledRequestsEnabled: true,
        metricName: "MyAppAWSManagedRules",
      },
    };

    // WAF web ACL: rate-limit (1000 req/IP/5min) + AWS managed common rule set.
    const webAcl = new aws.wafv2.WebAcl("AppAlbWebAcl", {
      defaultAction: { allow: {} },
      scope: "REGIONAL",
      visibilityConfig: {
        cloudwatchMetricsEnabled: true,
        sampledRequestsEnabled: true,
        metricName: "AppAlbWebAcl",
      },
      rules: [rateLimitRule, awsManagedRules],
    });

    // Associate the web ACL with each service's ALB so the rules actually run.
    // Without this the ACL exists but inspects no traffic (the prior state).
    new aws.wafv2.WebAclAssociation("ErpAlbWebAclAssociation", {
      resourceArn: erp.nodes.loadBalancer.arn,
      webAclArn: webAcl.arn,
    });
    new aws.wafv2.WebAclAssociation("MesAlbWebAclAssociation", {
      resourceArn: mes.nodes.loadBalancer.arn,
      webAclArn: webAcl.arn,
    });

    return {};
  },
});
