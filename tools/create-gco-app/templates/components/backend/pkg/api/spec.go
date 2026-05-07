package api

import _ "embed"

//go:embed spec.gen.yaml
var OpenAPISpec []byte
