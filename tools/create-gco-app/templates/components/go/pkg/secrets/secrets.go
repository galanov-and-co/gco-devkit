// Package secrets reads the service's secrets from files, one file per secret.
//
// The hub mounts each secret at /run/secrets/<FIELD>, where FIELD is the
// secret's short name (PRIMARY_DB_URL, DOOR_CLIENT_ID). Code reads FIELD alone,
// so one build runs in every environment. Local development points SECRETS_DIR
// at the directory its Compose stack mounts instead.
package secrets

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// DefaultDir is where the hub mounts a service's secrets.
const DefaultDir = "/run/secrets"

// DirEnv names the environment variable that overrides DefaultDir.
const DirEnv = "SECRETS_DIR"

// ErrMissing reports a secret whose file does not exist.
var ErrMissing = errors.New("secret file missing")

// Reader reads secrets from one directory.
type Reader struct {
	dir string
}

// NewReader returns a Reader on SECRETS_DIR, or on DefaultDir when it is unset.
func NewReader() Reader {
	if dir := os.Getenv(DirEnv); dir != "" {
		return Reader{dir: dir}
	}

	return Reader{dir: DefaultDir}
}

// NewReaderAt returns a Reader on the given directory.
func NewReaderAt(dir string) Reader {
	return Reader{dir: dir}
}

// Dir returns the directory the Reader reads.
func (r Reader) Dir() string {
	return r.dir
}

// Path returns the file a secret is read from.
func (r Reader) Path(field string) string {
	return filepath.Join(r.dir, field)
}

// Read returns a secret's value with its trailing newline removed. A missing
// file returns an error wrapping ErrMissing; an empty file counts as missing.
func (r Reader) Read(field string) (string, error) {
	raw, err := os.ReadFile(r.Path(field))
	if errors.Is(err, fs.ErrNotExist) {
		return "", fmt.Errorf("%s: %w", field, ErrMissing)
	}

	if err != nil {
		return "", fmt.Errorf("read secret %s: %w", field, err)
	}

	value := strings.TrimRight(string(raw), "\r\n")
	if value == "" {
		return "", fmt.Errorf("%s: %w (empty file)", field, ErrMissing)
	}

	return value, nil
}

// Optional returns a secret's value, or "" when its file does not exist.
func (r Reader) Optional(field string) (string, error) {
	value, err := r.Read(field)
	if errors.Is(err, ErrMissing) {
		return "", nil
	}

	return value, err
}
