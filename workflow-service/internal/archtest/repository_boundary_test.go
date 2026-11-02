package archtest

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// SQL lives only in internal/repository (the single package allowed to import
// the database driver). Intentional exceptions: none. Do not add any; move the
// query into the repository and call it through a small interface instead.
const repositoryDir = "internal/repository"

var forbiddenDriverImports = []string{
	"database/sql",
	"github.com/lib/pq",
	"github.com/jackc/pgx",
	"github.com/jmoiron/sqlx",
	"gorm.io/",
}

// Statement-shaped SQL. SELECT needs a column list that looks like SQL (star,
// number, function call, "col,") or a "col FROM table WHERE/JOIN/..." tail, so
// English prose such as "select an answer from the list" is not flagged.
var sqlLiteral = regexp.MustCompile(`(?is)\b(` +
	`select\s+(?:distinct\s+)?(?:(?:\*|\d+|[\w."]+\s*\(|[\w."]+\s*,)[\s\S]*?\bfrom\b|` +
	`[\w."]+\s+from\s+[\w."]+(?:\s+(?:where|join|order|limit|group)\b|\s*$))` +
	`|insert\s+into\b|update\s+[\w."]+\s+set\b|delete\s+from\b)`)

func isForbiddenDriverImport(path string) bool {
	for _, f := range forbiddenDriverImports {
		if path == f || strings.HasPrefix(path, f+"/") || (strings.HasSuffix(f, "/") && strings.HasPrefix(path, f)) {
			return true
		}
	}
	return false
}

// checkNoPersistenceInSource reports driver imports and SQL string literals of one source file.
func checkNoPersistenceInSource(name string, src interface{}) ([]string, error) {
	f, err := parser.ParseFile(token.NewFileSet(), name, src, 0)
	if err != nil {
		return nil, err
	}
	var out []string
	for _, imp := range f.Imports {
		p, _ := strconv.Unquote(imp.Path.Value)
		if isForbiddenDriverImport(p) {
			out = append(out, name+": imports "+strconv.Quote(p))
		}
	}
	ast.Inspect(f, func(n ast.Node) bool {
		lit, ok := n.(*ast.BasicLit)
		if !ok || lit.Kind != token.STRING {
			return true
		}
		if s, err := strconv.Unquote(lit.Value); err == nil && sqlLiteral.MatchString(s) {
			out = append(out, name+": contains an SQL literal")
		}
		return true
	})
	return out, nil
}

// productionGoFiles lists non-test .go files under root, skipping skipDir (relative, slash-separated).
func productionGoFiles(t *testing.T, root string, skipDirs ...string) []string {
	t.Helper()
	var files []string
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(serviceRoot(t), path)
		rel = filepath.ToSlash(rel)
		if d.IsDir() {
			for _, s := range skipDirs {
				if rel == s {
					return filepath.SkipDir
				}
			}
			return nil
		}
		if strings.HasSuffix(path, ".go") && !strings.HasSuffix(path, "_test.go") {
			files = append(files, path)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return files
}

// Outside internal/repository: no database/sql, no postgres driver, no SQL literal.
func TestNoSQLOutsideRepository(t *testing.T) {
	root := serviceRoot(t)
	var files []string
	for _, dir := range []string{"internal", "cmd"} {
		files = append(files, productionGoFiles(t, filepath.Join(root, dir), repositoryDir, "internal/archtest")...)
	}
	if len(files) == 0 {
		t.Fatal("no production files scanned; guardrail is broken")
	}
	for _, path := range files {
		rel, _ := filepath.Rel(root, path)
		violations, err := checkNoPersistenceInSource(path, nil)
		if err != nil {
			t.Fatalf("parse %s: %v", rel, err)
		}
		for _, v := range violations {
			t.Errorf("%s (SQL and database drivers belong in %s only)", strings.Replace(v, path, filepath.ToSlash(rel), 1), repositoryDir)
		}
	}
}

// The guardrail itself must FAIL on a violation: feed it offending sources.
func TestRepositoryBoundaryDetectsViolations(t *testing.T) {
	cases := map[string]string{
		"sql import":  "package x\nimport \"database/sql\"\nvar _ sql.DB\n",
		"pq import":   "package x\nimport _ \"github.com/lib/pq\"\n",
		"pgx import":  "package x\nimport _ \"github.com/jackc/pgx/v5\"\n",
		"select":      "package x\nvar q = `SELECT id\n FROM interview_qa WHERE id = $1`\n",
		"insert":      "package x\nvar q = \"INSERT INTO audit_logs (a) VALUES ($1)\"\n",
		"update":      "package x\nvar q = \"update interview_qa set answer_text = $1\"\n",
		"delete":      "package x\nvar q = \"DELETE FROM interview_qa\"\n",
		"split const": "package x\nconst q = `\n\tSELECT 1\n\tFROM t`\n",
	}
	for name, src := range cases {
		got, err := checkNoPersistenceInSource(name+".go", src)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if len(got) == 0 {
			t.Errorf("%s: violation not detected", name)
		}
	}
	clean := "package x\nimport \"fmt\"\nvar msg = \"please select an answer from the list\"\nvar _ = fmt.Sprint\n"
	got, err := checkNoPersistenceInSource("clean.go", clean)
	if err != nil || len(got) != 0 {
		t.Errorf("clean source flagged: %v %v", got, err)
	}
}

// The repository package must stay free of workflow/transport dependencies so it cannot grow business logic.
func TestRepositoryDoesNotDependOnUpperLayers(t *testing.T) {
	dir := filepath.Join(serviceRoot(t), filepath.FromSlash(repositoryDir))
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".go") {
			continue
		}
		for _, imp := range importsOf(t, filepath.Join(dir, e.Name())) {
			if strings.Contains(imp, "/internal/workflow") || strings.Contains(imp, "/internal/grpc") ||
				strings.Contains(imp, "/internal/kafka") || strings.Contains(imp, "/internal/analytics") ||
				strings.HasPrefix(imp, "go.temporal.io") || strings.HasPrefix(imp, "google.golang.org/grpc") {
				t.Errorf("%s imports %q: repository must not depend on upper layers", e.Name(), imp)
			}
		}
	}
}
