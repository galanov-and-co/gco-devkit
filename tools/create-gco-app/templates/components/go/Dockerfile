# syntax=docker/dockerfile:1

# --- Base stage: shared dependency cache ---
FROM golang:1.26-alpine AS base

RUN apk add --no-cache ca-certificates

WORKDIR /app

# Cache dependencies separately from source
COPY go.mod go.sum ./
RUN go mod download

# --- Dev stage: run with go run (manual restart on code changes) ---
FROM base AS dev

COPY . .

ENV GOCACHE=/tmp/go-build

USER nobody

CMD ["go", "run", "./cmd/main.go"]

# --- Build stage: compile the binary ---
FROM base AS build

COPY . .

RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o /api ./cmd/...

# --- Production stage: minimal runtime image ---
FROM alpine:3.23 AS production

RUN apk add --no-cache ca-certificates tzdata

COPY --from=build /api /usr/local/bin/api

# Non-root user
RUN addgroup -S app && adduser -S app -G app
USER app

EXPOSE 8080

ENTRYPOINT ["api"]
