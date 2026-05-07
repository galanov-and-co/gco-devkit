package config_test

import (
	"os"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/galanov-and-co/new-project-template/backend/api/pkg/config"
)

func TestLoad_Defaults(t *testing.T) {
	// Set required env vars, let defaults fill the rest.
	t.Setenv("DB_REPLICA_URL", "postgres://localhost:5432/test")
	t.Setenv("DB_PRIMARY_URL", "postgres://localhost:5432/test")
	t.Setenv("AUTH_ISSUER_URL", "https://auth.example.com")
	t.Setenv("AUTH_AUDIENCE", "my-api")

	cfg, err := config.Load()
	require.NoError(t, err)

	assert.Equal(t, 8080, cfg.Server.Port)
	assert.Equal(t, int32(3), cfg.Database.MaxConns)
	assert.Equal(t, int32(0), cfg.Database.MinConns)
	assert.Equal(t, "info", cfg.Log.Level)
	assert.Equal(t, "json", cfg.Log.Format)
	assert.True(t, cfg.Observe.MetricsEnabled)
	assert.True(t, cfg.Observe.TracesEnabled)
	assert.Equal(t, "http://localhost:4318", cfg.Observe.OTLPEndpoint)
}

func TestLoad_RequiredVarsMissing(t *testing.T) {
	// caarlos0/env treats empty string as a valid value for required fields.
	// We must unset the env vars entirely to trigger the required validation error.
	// Using t.Setenv first ensures the var is present, then os.Unsetenv removes it;
	// t.Setenv's cleanup will restore the original value after the test.
	for _, key := range []string{"DB_REPLICA_URL", "DB_PRIMARY_URL", "AUTH_ISSUER_URL", "AUTH_AUDIENCE"} {
		t.Setenv(key, "")
		require.NoError(t, os.Unsetenv(key))
	}

	_, err := config.Load()
	assert.Error(t, err)
}

func TestLoad_CustomValues(t *testing.T) {
	t.Setenv("PORT", "9090")
	t.Setenv("DB_REPLICA_URL", "postgres://replica:5432/db")
	t.Setenv("DB_PRIMARY_URL", "postgres://primary:5432/db")
	t.Setenv("DB_MAX_CONNS", "10")
	t.Setenv("AUTH_ISSUER_URL", "https://auth.example.com")
	t.Setenv("AUTH_AUDIENCE", "my-api")
	t.Setenv("LOG_LEVEL", "debug")
	t.Setenv("LOG_FORMAT", "text")

	cfg, err := config.Load()
	require.NoError(t, err)

	assert.Equal(t, 9090, cfg.Server.Port)
	assert.Equal(t, "postgres://replica:5432/db", cfg.Database.ReplicaURL)
	assert.Equal(t, "postgres://primary:5432/db", cfg.Database.PrimaryURL)
	assert.Equal(t, int32(10), cfg.Database.MaxConns)
	assert.Equal(t, "debug", cfg.Log.Level)
	assert.Equal(t, "text", cfg.Log.Format)
}

func TestServerConfig_Addr(t *testing.T) {
	cfg := config.ServerConfig{Port: 3000}
	assert.Equal(t, ":3000", cfg.Addr())
}
