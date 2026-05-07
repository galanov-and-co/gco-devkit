package httputil_test

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"

	"github.com/galanov-and-co/new-project-template/backend/api/pkg/httputil"
)

type failingSlogHandler struct {
	err error
}

func (h *failingSlogHandler) Enabled(_ context.Context, _ slog.Level) bool {
	return true
}

func (h *failingSlogHandler) Handle(_ context.Context, _ slog.Record) error {
	return h.err
}

func (h *failingSlogHandler) WithAttrs(_ []slog.Attr) slog.Handler {
	return h
}

func (h *failingSlogHandler) WithGroup(_ string) slog.Handler {
	return h
}

func TestNewTraceHandler_NoSpan(t *testing.T) {
	var buf bytes.Buffer
	inner := slog.NewTextHandler(&buf, nil)
	handler := httputil.NewTraceHandler(inner)
	logger := slog.New(handler)

	logger.InfoContext(t.Context(), "test message")

	output := buf.String()
	assert.Contains(t, output, "test message")
	assert.NotContains(t, output, "trace_id")
}

func TestNewTraceHandler_Enabled(t *testing.T) {
	inner := slog.NewTextHandler(&bytes.Buffer{}, &slog.HandlerOptions{Level: slog.LevelWarn})
	handler := httputil.NewTraceHandler(inner)

	assert.False(t, handler.Enabled(t.Context(), slog.LevelInfo))
	assert.True(t, handler.Enabled(t.Context(), slog.LevelWarn))
}

func TestNewTraceHandler_WithAttrs(t *testing.T) {
	var buf bytes.Buffer
	inner := slog.NewTextHandler(&buf, nil)
	handler := httputil.NewTraceHandler(inner)

	withAttrs := handler.WithAttrs([]slog.Attr{slog.String("key", "value")})
	logger := slog.New(withAttrs)
	logger.Info("test")

	assert.Contains(t, buf.String(), "key=value")
}

func TestNewTraceHandler_WithGroup(t *testing.T) {
	var buf bytes.Buffer
	inner := slog.NewTextHandler(&buf, nil)
	handler := httputil.NewTraceHandler(inner)

	withGroup := handler.WithGroup("mygroup")
	logger := slog.New(withGroup)
	logger.Info("test", slog.String("k", "v"))

	assert.Contains(t, buf.String(), "mygroup.k=v")
}

func TestNewTraceHandler_WithValidSpanAddsTraceFields(t *testing.T) {
	tp := sdktrace.NewTracerProvider()
	defer func() { _ = tp.Shutdown(t.Context()) }()

	tracer := tp.Tracer("test")
	ctx, span := tracer.Start(t.Context(), "span-op")
	defer span.End()

	var buf bytes.Buffer
	logger := slog.New(httputil.NewTraceHandler(slog.NewTextHandler(&buf, nil)))
	logger.InfoContext(ctx, "with span")

	out := buf.String()
	assert.Contains(t, out, "trace_id=")
	assert.Contains(t, out, "span_id=")
}

func TestNewTraceHandler_HandleWrapsInnerError(t *testing.T) {
	innerErr := errors.New("inner handle failed")
	h := httputil.NewTraceHandler(&failingSlogHandler{err: innerErr})

	rec := slog.NewRecord(time.Now(), slog.LevelInfo, "msg", 0)
	err := h.Handle(t.Context(), rec)
	require.Error(t, err)
	require.ErrorContains(t, err, "trace handler")
	require.ErrorContains(t, err, "inner handle failed")
}
