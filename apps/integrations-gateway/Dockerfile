# syntax=docker/dockerfile:1.7
# integrations.carbon.ms gateway: a static Go binary behind the AWS Lambda Web
# Adapter, so the same image runs on Lambda (APIGW events become HTTP) and
# anywhere else as a plain HTTP server on $PORT.
#
# Build from the REPO ROOT, as build-images.yml does (Dockerfile.dockerignore
# beside this file keeps the context to this app):
#   docker build -f apps/integrations-gateway/Dockerfile -t carbon/integrations-gateway .
#   docker run --rm -p 4000:8080 -e GATEWAY_LOOKUP_SECRET_US=x -e GATEWAY_LOOKUP_SECRET_EU=y carbon/integrations-gateway

FROM golang:1.27-alpine AS build
WORKDIR /src
COPY apps/integrations-gateway/go.mod ./
RUN go mod download
COPY apps/integrations-gateway/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/gateway ./cmd/gateway

# Lambda Web Adapter, the same pin as apps/assembler.
FROM public.ecr.aws/awsguru/aws-lambda-adapter:0.9.1 AS adapter

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=adapter /lambda-adapter /opt/extensions/lambda-adapter
COPY --from=build /out/gateway /gateway
# Both the gateway and the adapter read PORT. The adapter waits for the
# readiness path before passing traffic.
ENV PORT=8080 \
    AWS_LWA_READINESS_CHECK_PATH=/healthz \
    AWS_LWA_INVOKE_MODE=buffered
EXPOSE 8080
USER nonroot
ENTRYPOINT ["/gateway"]
