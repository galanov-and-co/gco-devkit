// Package database provides the two-pool DB struct for replica/primary Postgres connections.
package database

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5/pgxpool"
)

// DB holds separate connection pools for replica (reads) and primary (writes).
// In single-server mode, both pools point to the same Postgres instance.
type DB struct {
	Replica *pgxpool.Pool
	Primary *pgxpool.Pool
}

// ConnectConfig holds the parameters needed to establish database connections.
type ConnectConfig struct {
	ReplicaURL string
	PrimaryURL string
	MaxConns   int32
	MinConns   int32
}

// Connect establishes connection pools to both replica and primary databases.
func Connect(ctx context.Context, cfg ConnectConfig) (*DB, error) {
	replica, err := newPool(ctx, cfg.ReplicaURL, cfg.MaxConns, cfg.MinConns)
	if err != nil {
		return nil, fmt.Errorf("connect replica: %w", err)
	}

	primary, err := newPool(ctx, cfg.PrimaryURL, cfg.MaxConns, cfg.MinConns)
	if err != nil {
		replica.Close()
		return nil, fmt.Errorf("connect primary: %w", err)
	}

	return &DB{Replica: replica, Primary: primary}, nil
}

// Close closes both connection pools.
func (db *DB) Close() {
	if db.Replica != nil {
		db.Replica.Close()
	}

	if db.Primary != nil {
		db.Primary.Close()
	}
}

func newPool(ctx context.Context, url string, maxConns, minConns int32) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, fmt.Errorf("parse pool config: %w", err)
	}

	cfg.MaxConns = maxConns
	cfg.MinConns = minConns

	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("create pool: %w", err)
	}

	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("ping: %w", err)
	}

	return pool, nil
}
