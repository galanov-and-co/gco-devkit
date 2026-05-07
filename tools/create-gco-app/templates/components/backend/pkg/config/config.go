// Package config provides application configuration loaded from environment variables.
package config

import (
	"fmt"
	"time"

	"github.com/caarlos0/env/v11"
)

// Config holds all application configuration.
type Config struct {
	Server   ServerConfig
	Database DatabaseConfig
	Auth     AuthConfig
	Log      LogConfig
	Observe  ObserveConfig
}

// ServerConfig holds HTTP server settings.
type ServerConfig struct {
	Port            int           `env:"PORT" envDefault:"8080"`
	ReadTimeout     time.Duration `env:"READ_TIMEOUT" envDefault:"30s"`
	WriteTimeout    time.Duration `env:"WRITE_TIMEOUT" envDefault:"10s"`
	ShutdownTimeout time.Duration `env:"SHUTDOWN_TIMEOUT" envDefault:"30s"`
}

// Addr returns the listen address string.
func (s ServerConfig) Addr() string {
	return fmt.Sprintf(":%d", s.Port)
}

// DatabaseConfig holds database connection settings.
type DatabaseConfig struct {
	ReplicaURL string `env:"DB_REPLICA_URL,required"`
	PrimaryURL string `env:"DB_PRIMARY_URL,required"`
	MaxConns   int32  `env:"DB_MAX_CONNS" envDefault:"3"`
	MinConns   int32  `env:"DB_MIN_CONNS" envDefault:"0"`
}

// AuthConfig holds authentication provider settings.
type AuthConfig struct {
	IssuerURL string `env:"AUTH_ISSUER_URL,required"`
	Audience  string `env:"AUTH_AUDIENCE,required"`
}

// LogConfig holds logging settings.
type LogConfig struct {
	Level  string `env:"LOG_LEVEL" envDefault:"info"`
	Format string `env:"LOG_FORMAT" envDefault:"json"`
}

// ObserveConfig holds observability settings.
type ObserveConfig struct {
	MetricsEnabled bool   `env:"METRICS_ENABLED" envDefault:"true"`
	TracesEnabled  bool   `env:"TRACES_ENABLED" envDefault:"true"`
	OTLPEndpoint   string `env:"OTLP_ENDPOINT" envDefault:"http://localhost:4318"`
}

// Load parses environment variables into a Config struct.
// Returns an error if required variables are missing or invalid.
func Load() (Config, error) {
	var cfg Config
	if err := env.Parse(&cfg); err != nil {
		return Config{}, fmt.Errorf("parse config: %w", err)
	}

	return cfg, nil
}
