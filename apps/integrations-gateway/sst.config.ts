// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/// <reference path="./.sst/platform/config.d.ts" />

// integrations.carbon.ms on AWS Lambda, mirroring apps/assembler/sst.config.ts:
// one container image (Go binary + Lambda Web Adapter, built by
// build-images.yml as carbon/integrations-gateway:<sha>) behind an API Gateway
// HTTP API. Deployed once per region; Cloudflare Load Balancing steers
// integrations.carbon.ms to the nearest healthy region. Run from this directory
// with the repo's sst (pnpm exec sst …):
//
//   AWS_REGION=us-east-1     IMAGE_TAG=<sha> pnpm exec sst deploy --stage prod-us
//   AWS_REGION=eu-central-1  IMAGE_TAG=<sha> pnpm exec sst deploy --stage prod-eu
//   AWS_REGION=us-east-1     IMAGE_TAG=<sha> pnpm exec sst deploy --stage staging
//
// Not deployed yet; typecheck against the generated platform types and validate
// on a throwaway stage first. Not part of deploy.yml: see docs/deploy.md.

export default $config({
  app(input) {
    return {
      name: "carbon-integrations-gateway",
      home: "aws",
      region: process.env.AWS_REGION,
      removal: input?.stage?.startsWith("prod") ? "retain" : "remove"
    };
  },
  async run() {
    const account = process.env.AWS_ACCOUNT_ID;
    const region = process.env.AWS_REGION;
    const imageTag = process.env.IMAGE_TAG ?? "latest";
    const image = `${account}.dkr.ecr.${region}.amazonaws.com/carbon/integrations-gateway:${imageTag}`;

    // Extra frame ancestors exist for a local stand-in for Onshape: each one
    // may frame the gateway and is trusted as Onshape's `server`, so its
    // messages reach the real panel. A value left in the deploying shell must
    // never widen production.
    if (
      $app.stage.startsWith("prod") &&
      process.env.GATEWAY_EXTRA_FRAME_ANCESTORS
    ) {
      throw new Error(
        "GATEWAY_EXTRA_FRAME_ANCESTORS is set; a prod stage must not widen frame-ancestors"
      );
    }

    // One lookup secret per instance; see `go run ./cmd/instances`.
    const environment: Record<string, string> = {
      GATEWAY_LOOKUP_SECRET_US: process.env.GATEWAY_LOOKUP_SECRET_US ?? "",
      GATEWAY_LOOKUP_SECRET_EU: process.env.GATEWAY_LOOKUP_SECRET_EU ?? "",
      ...(process.env.GATEWAY_EXTRA_FRAME_ANCESTORS
        ? {
            GATEWAY_EXTRA_FRAME_ANCESTORS:
              process.env.GATEWAY_EXTRA_FRAME_ANCESTORS
          }
        : {}),
      ...(process.env.GATEWAY_LOOKUP_TIMEOUT
        ? { GATEWAY_LOOKUP_TIMEOUT: process.env.GATEWAY_LOOKUP_TIMEOUT }
        : {}),
      TZ: "UTC"
    };

    const role = new aws.iam.Role("GatewayLambdaRole", {
      assumeRolePolicy: JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: { Service: "lambda.amazonaws.com" },
            Action: "sts:AssumeRole"
          }
        ]
      })
    });
    const partition = aws.getPartitionOutput().partition;
    new aws.iam.RolePolicyAttachment("GatewayLambdaLogs", {
      role: role.name,
      policyArn: $interpolate`arn:${partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole`
    });

    const fn = new aws.lambda.Function("Gateway", {
      packageType: "Image",
      imageUri: image,
      role: role.arn,
      // The gateway renders a page and makes two short HTTP calls; small is fine.
      memorySize: Number(process.env.GATEWAY_LAMBDA_MEMORY_MB ?? "512"),
      timeout: 15,
      architectures: [process.env.GATEWAY_LAMBDA_ARCH ?? "x86_64"],
      environment: { variables: environment }
    });

    const api = new aws.apigatewayv2.Api("GatewayApi", {
      protocolType: "HTTP"
    });
    const integration = new aws.apigatewayv2.Integration("GatewayIntegration", {
      apiId: api.id,
      integrationType: "AWS_PROXY",
      integrationUri: fn.invokeArn,
      payloadFormatVersion: "2.0"
    });
    for (const [name, routeKey] of [
      ["GatewayRouteRoot", "GET /"],
      ["GatewayRouteAny", "GET /{proxy+}"]
    ] as const) {
      new aws.apigatewayv2.Route(name, {
        apiId: api.id,
        routeKey,
        target: integration.id.apply((id) => `integrations/${id}`)
      });
    }
    new aws.apigatewayv2.Stage("GatewayStage", {
      apiId: api.id,
      name: "$default",
      autoDeploy: true
    });
    new aws.lambda.Permission("GatewayApiInvoke", {
      function: fn.name,
      action: "lambda:InvokeFunction",
      principal: "apigateway.amazonaws.com",
      sourceArn: api.executionArn.apply((arn) => `${arn}/*/*`)
    });

    // Per-region custom domain (ACM cert in the same region, managed out of
    // band). Cloudflare Load Balancing points integrations.carbon.ms at each
    // region's `apiDomainTarget` as an origin; the hostname itself is proxied
    // by Cloudflare, so these are origin hostnames such as
    // us.integrations.carbon.ms and eu.integrations.carbon.ms.
    const domainName = process.env.GATEWAY_ORIGIN_DOMAIN;
    const certArn = process.env.GATEWAY_CERT_ARN;
    let apiDomainTarget: $util.Output<string> | undefined;
    if (domainName && certArn) {
      const domain = new aws.apigatewayv2.DomainName("GatewayDomain", {
        domainName,
        domainNameConfiguration: {
          certificateArn: certArn,
          endpointType: "REGIONAL",
          securityPolicy: "TLS_1_2"
        }
      });
      new aws.apigatewayv2.ApiMapping("GatewayDomainMapping", {
        apiId: api.id,
        domainName: domain.id,
        stage: "$default"
      });
      apiDomainTarget = domain.domainNameConfiguration.targetDomainName;
    }

    return { apiUrl: api.apiEndpoint, apiDomainTarget };
  }
});
