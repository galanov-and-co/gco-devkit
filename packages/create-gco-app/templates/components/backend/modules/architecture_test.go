package modules_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// modulesDir returns the absolute path to the modules/ directory,
// derived from this test file's location so it is CWD-independent.
func modulesDir(t *testing.T) string {
	t.Helper()

	_, file, _, ok := runtime.Caller(0)
	require.True(t, ok, "runtime.Caller failed")

	return filepath.Dir(file)
}

const moduleBase = "github.com/galanov-and-co/new-project-template/backend/api/modules"

// TestModuleStructure verifies that every module directory contains the required
// files: facade.go, types.go, and an internal/ subdirectory.
func TestModuleStructure(t *testing.T) {
	base := modulesDir(t)
	modules := discoverModules(t, base)
	require.NotEmpty(t, modules, "no modules found")

	for _, mod := range modules {
		t.Run(mod, func(t *testing.T) {
			modDir := filepath.Join(base, mod)

			assert.FileExists(t, filepath.Join(modDir, "facade.go"),
				"module %s must have facade.go", mod)

			assert.FileExists(t, filepath.Join(modDir, "types.go"),
				"module %s must have types.go", mod)

			internalDir := filepath.Join(modDir, "internal")
			info, err := os.Stat(internalDir)
			require.NoError(t, err, "module %s must have internal/ directory", mod)
			assert.True(t, info.IsDir(), "internal must be a directory in module %s", mod)
		})
	}
}

// TestPkgDoesNotImportModules verifies that shared infrastructure packages (pkg/)
// do not import from modules/. Dependency direction must be: modules -> pkg, never pkg -> modules.
func TestPkgDoesNotImportModules(t *testing.T) {
	base := modulesDir(t)
	pkgDir := filepath.Join(base, "..", "pkg")

	fset := token.NewFileSet()

	err := filepath.Walk(pkgDir, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}

		if info.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}

		f, parseErr := parser.ParseFile(fset, path, nil, parser.ImportsOnly)
		if parseErr != nil {
			t.Errorf("parse %s: %v", path, parseErr)
			return nil
		}

		for _, imp := range f.Imports {
			importPath := strings.Trim(imp.Path.Value, `"`)
			if strings.HasPrefix(importPath, moduleBase) {
				t.Errorf("%s imports %s: pkg/ must not import from modules/",
					path, importPath)
			}
		}

		return nil
	})

	require.NoError(t, err)
}

// TestFacadeNoInternalTypeLeakage verifies that facade.go files do not expose
// internal types in their exported function signatures (parameters or return types).
// This ensures the module's public API is self-contained.
func TestFacadeNoInternalTypeLeakage(t *testing.T) {
	base := modulesDir(t)
	modules := discoverModules(t, base)

	for _, mod := range modules {
		t.Run(mod, func(t *testing.T) {
			facadePath := filepath.Join(base, mod, "facade.go")
			if _, err := os.Stat(facadePath); os.IsNotExist(err) {
				t.Skip("no facade.go")
			}

			fset := token.NewFileSet()

			f, err := parser.ParseFile(fset, facadePath, nil, parser.AllErrors)
			require.NoError(t, err)

			// Collect internal import aliases.
			internalAliases := collectInternalAliases(f, mod)

			// Check exported function/method signatures for internal type references.
			ast.Inspect(f, func(n ast.Node) bool {
				fn, ok := n.(*ast.FuncDecl)
				if !ok || !fn.Name.IsExported() {
					return true
				}

				checkFuncSignature(t, fn, internalAliases, mod, fset)

				return true
			})
		})
	}
}

// discoverModules returns a list of module directory names found in baseDir.
func discoverModules(t *testing.T, baseDir string) []string {
	t.Helper()

	entries, err := os.ReadDir(baseDir)
	require.NoError(t, err)

	var modules []string

	for _, entry := range entries {
		if !entry.IsDir() || strings.HasPrefix(entry.Name(), ".") {
			continue
		}

		// A directory is a module if it contains Go files.
		goFiles, globErr := filepath.Glob(filepath.Join(baseDir, entry.Name(), "*.go"))
		if globErr != nil {
			continue
		}

		if len(goFiles) > 0 {
			modules = append(modules, entry.Name())
		}
	}

	return modules
}

// collectInternalAliases returns the set of import aliases (or package names)
// used to import internal packages.
func collectInternalAliases(f *ast.File, mod string) map[string]bool {
	aliases := make(map[string]bool)
	internalPrefix := moduleBase + "/" + mod + "/internal"

	for _, imp := range f.Imports {
		importPath := strings.Trim(imp.Path.Value, `"`)
		if !strings.HasPrefix(importPath, internalPrefix) {
			continue
		}

		if imp.Name != nil {
			aliases[imp.Name.Name] = true
		} else {
			// Default alias is the last path segment.
			parts := strings.Split(importPath, "/")
			aliases[parts[len(parts)-1]] = true
		}
	}

	return aliases
}

// checkFuncSignature checks that an exported function does not use internal types
// in its parameters or return values.
func checkFuncSignature(t *testing.T, fn *ast.FuncDecl, internalAliases map[string]bool, mod string, fset *token.FileSet) {
	t.Helper()

	// Check parameters.
	if fn.Type.Params != nil {
		for _, param := range fn.Type.Params.List {
			if usesInternalType(param.Type, internalAliases) {
				t.Errorf("%s: exported function %s has parameter with internal type at %s",
					mod, fn.Name.Name, fset.Position(param.Pos()))
			}
		}
	}

	// Check return values.
	if fn.Type.Results != nil {
		for _, result := range fn.Type.Results.List {
			if usesInternalType(result.Type, internalAliases) {
				t.Errorf("%s: exported function %s has return value with internal type at %s",
					mod, fn.Name.Name, fset.Position(result.Pos()))
			}
		}
	}
}

// usesInternalType checks if a type expression references an internal package.
func usesInternalType(expr ast.Expr, internalAliases map[string]bool) bool {
	switch v := expr.(type) {
	case *ast.SelectorExpr:
		if ident, ok := v.X.(*ast.Ident); ok {
			return internalAliases[ident.Name]
		}
	case *ast.StarExpr:
		return usesInternalType(v.X, internalAliases)
	case *ast.ArrayType:
		return usesInternalType(v.Elt, internalAliases)
	case *ast.MapType:
		return usesInternalType(v.Key, internalAliases) || usesInternalType(v.Value, internalAliases)
	}

	return false
}
