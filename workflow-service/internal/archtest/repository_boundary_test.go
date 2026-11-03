package archtest

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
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

// Statement-shaped SQL (case-insensitive). SELECT needs a column list that
// looks like SQL (star, number, format verb such as %s, function call, "col,",
// or nothing at all — an empty column list only arises from assembled SQL) or a
// "col FROM table WHERE/JOIN/..." tail, so English prose such as "select an
// answer from the list" is not flagged. The other alternatives are keyword
// pairs that do not occur in prose: INSERT INTO, UPDATE x SET, DELETE FROM,
// WITH x AS (, TRUNCATE x, FROM x WHERE/JOIN/..., WHERE x = $1, ON CONFLICT,
// RETURNING x, FOR UPDATE. Every alternative is exercised by
// TestRepositoryBoundaryDetectsViolations (violations + clean corpus).
var sqlLiteral = regexp.MustCompile(`(?is)\b(?:` +
	`select\s+(?:distinct\s+)?(?:(?:\*|\d+|%\w|[\w."]+\s*\(|[\w."]+\s*,)[\s\S]*?\bfrom\b|` +
	`from\b|[\w."]+\s+from\s+[\w."]+(?:\s+(?:where|join|order|limit|group)\b|\s*$))` +
	`|insert\s+into\b` +
	`|update\s+[\w."]+\s+set\b` +
	`|delete\s+from\b` +
	`|with\s+[\w"]+\s+as\s*\(` +
	`|truncate\s+(?:table\s+)?(?:only\s+)?[\w."]+\s*(?:,|;|restart\b|cascade\b|$)` +
	`|from\s+[\w."]+\s+(?:where|join|order\s+by|group\s+by|limit)\b` +
	`|where\s+[\w."]+\s*(?:=|<>|<|>|in\b|like\b)\s*\$\d` +
	`|on\s+conflict\b` +
	`|returning\s+[\w*"]` +
	`|for\s+update\b` +
	`)`)

// Calls whose string arguments are read as one piece of text: SQL assembled
// from fragments ("SELECT %s FROM t", strings.Join(parts, " "), b.WriteString).
// Keyed by "pkg.Func"; a bare method name applies to any receiver (strings.Builder,
// bytes.Buffer, io.StringWriter...).
var assemblyCalls = map[string]bool{
	"fmt.Sprintf": true, "fmt.Sprint": true, "fmt.Sprintln": true,
	"fmt.Fprintf": true, "fmt.Fprint": true, "fmt.Fprintln": true,
	"strings.Join": true, "strings.Concat": true, "strings.Replace": true, "strings.ReplaceAll": true,
	"WriteString": true,
}

func isForbiddenDriverImport(path string) bool {
	for _, f := range forbiddenDriverImports {
		if path == f || strings.HasPrefix(path, f+"/") || (strings.HasSuffix(f, "/") && strings.HasPrefix(path, f)) {
			return true
		}
	}
	return false
}

// literalsIn collects every string literal under n, in source order, unquoted.
func literalsIn(n ast.Node) []string {
	var out []string
	ast.Inspect(n, func(n ast.Node) bool {
		if lit, ok := n.(*ast.BasicLit); ok && lit.Kind == token.STRING {
			if s, err := strconv.Unquote(lit.Value); err == nil {
				out = append(out, s)
			}
		}
		return true
	})
	return out
}

// concatLiterals collects the direct string literals of a "+" chain (a + b + c
// parses as (a+b)+c), skipping parentheses; non-literal operands become gaps.
func concatLiterals(e ast.Expr) []string {
	switch x := e.(type) {
	case *ast.ParenExpr:
		return concatLiterals(x.X)
	case *ast.BinaryExpr:
		if x.Op == token.ADD {
			return append(concatLiterals(x.X), concatLiterals(x.Y)...)
		}
	case *ast.BasicLit:
		if x.Kind == token.STRING {
			if s, err := strconv.Unquote(x.Value); err == nil {
				return []string{s}
			}
		}
	}
	return nil
}

// assemblyCallee names the callee of call when it is one of assemblyCalls ("" otherwise).
func assemblyCallee(call *ast.CallExpr) string {
	sel, ok := call.Fun.(*ast.SelectorExpr)
	if !ok {
		return ""
	}
	if pkg, ok := sel.X.(*ast.Ident); ok && assemblyCalls[pkg.Name+"."+sel.Sel.Name] {
		return pkg.Name + "." + sel.Sel.Name
	}
	if assemblyCalls[sel.Sel.Name] {
		return sel.Sel.Name
	}
	return ""
}

// sqlFinding is one suspected SQL text with the source range it was assembled from.
type sqlFinding struct {
	pos, end token.Pos
	how      string
}

// findSQL scans f at four granularities: each string literal alone; every "+"
// chain joined; the literal arguments of each assembly call joined; and, per
// function, all literals in source order joined (catches
// b.WriteString("SELECT id"); b.WriteString(" FROM t")). Findings whose range
// contains a narrower finding are dropped so one query is reported once.
func findSQL(f *ast.File) []sqlFinding {
	var found []sqlFinding
	add := func(n ast.Node, how string, parts []string) {
		if len(parts) > 0 && sqlLiteral.MatchString(strings.Join(parts, " ")) {
			found = append(found, sqlFinding{n.Pos(), n.End(), how})
		}
	}
	inChain := map[ast.Node]bool{}
	ast.Inspect(f, func(n ast.Node) bool {
		switch x := n.(type) {
		case *ast.BasicLit:
			if x.Kind == token.STRING {
				add(x, "an SQL literal", literalsIn(x))
			}
		case *ast.BinaryExpr:
			if x.Op == token.ADD && !inChain[x] {
				ast.Inspect(x, func(m ast.Node) bool {
					if b, ok := m.(*ast.BinaryExpr); ok && b.Op == token.ADD {
						inChain[b] = true
					}
					return true
				})
				add(x, "SQL assembled by string concatenation", concatLiterals(x))
			}
		case *ast.CallExpr:
			if callee := assemblyCallee(x); callee != "" {
				var parts []string
				for _, a := range x.Args {
					parts = append(parts, literalsIn(a)...)
				}
				add(x, "SQL assembled by "+callee, parts)
			}
		case *ast.FuncDecl:
			if x.Body != nil {
				add(x.Body, "SQL assembled across function "+x.Name.Name, literalsIn(x.Body))
			}
		}
		return true
	})
	var out []sqlFinding
	for i, a := range found {
		narrower := false
		for j, b := range found {
			if i != j && a.pos <= b.pos && b.end <= a.end && (a.end-a.pos) > (b.end-b.pos) {
				narrower = true
				break
			}
		}
		if !narrower {
			out = append(out, a)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].pos < out[j].pos })
	return out
}

// checkNoPersistenceInSource reports driver imports and SQL (literal or assembled) of one source file.
func checkNoPersistenceInSource(name string, src interface{}) ([]string, error) {
	fset := token.NewFileSet()
	f, err := parser.ParseFile(fset, name, src, 0)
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
	for _, v := range findSQL(f) {
		out = append(out, fmt.Sprintf("%s:%d: contains %s", name, fset.Position(v.pos).Line, v.how))
	}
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
// Fragment cases are built so that no single literal is SQL on its own; only
// the assembled text is.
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
		// assembled from fragments
		"concat":            "package x\nvar cols = \"id\"\nvar q = \"SELECT id \" + cols + \" FROM t\"\n",
		"concat empty cols": "package x\nimport \"strings\"\nvar cols []string\nvar q = \"SELECT \" + strings.Join(cols, \", \") + \" FROM t\"\n",
		"sprintf":           "package x\nimport \"fmt\"\nvar c = \"id\"\nvar q = fmt.Sprintf(\"SELECT %s FROM interview_qa WHERE id = $1\", c)\n",
		"sprintf verbs":     "package x\nimport \"fmt\"\nvar c = \"id\"\nvar q = fmt.Sprintf(\"SELECT %s FROM %s\", c, c)\n",
		"join":              "package x\nimport \"strings\"\nvar q = strings.Join([]string{\"SELECT id\", \"FROM interview_qa\"}, \" \")\n",
		"writestring select": "package x\nimport \"strings\"\nfunc q() string {\n\tvar b strings.Builder\n\tb.WriteString(\"SELECT id\")\n" +
			"\tb.WriteString(\" FROM interview_qa\")\n\treturn b.String()\n}\n",
		"writestring update": "package x\nimport \"strings\"\nfunc q(b *strings.Builder) {\n\tb.WriteString(\"UPDATE interview_qa\")\n" +
			"\tb.WriteString(\" SET answer_text = $1\")\n}\n",
		"fprintf": "package x\nimport (\n\t\"bytes\"\n\t\"fmt\"\n)\nfunc q(t string) string {\n\tvar b bytes.Buffer\n" +
			"\tfmt.Fprintf(&b, \"INSERT INTO \")\n\tfmt.Fprintf(&b, \"%s (a) VALUES ($1)\", t)\n\treturn b.String()\n}\n",
		// statements the old regex did not know
		"with":            "package x\nvar q = \"WITH recent AS (\\n\"\n",
		"truncate":        "package x\nvar q = \"TRUNCATE interview_qa\"\n",
		"truncate table":  "package x\nvar q = \"TRUNCATE TABLE ONLY interview_qa CASCADE\"\n",
		"on conflict":     "package x\nvar q = \"ON CONFLICT (id) DO NOTHING\"\n",
		"returning":       "package x\nvar q = \"RETURNING id\"\n",
		"for update":      "package x\nvar q = \"FOR UPDATE SKIP LOCKED\"\n",
		"from where":      "package x\nvar q = \"FROM interview_qa WHERE status = $1\"\n",
		"where param":     "package x\nvar q = \"WHERE session_id = $1\"\n",
		"select in func":  "package x\nfunc q() string { return \"SELECT id FROM t\" }\n",
		"delete in func":  "package x\nfunc q(x string) string { return x + \"DELETE FROM t\" }\n",
		"sprint pieces":   "package x\nimport \"fmt\"\nvar q = fmt.Sprint(\"DELETE \", \"FROM t\")\n",
		"replace pieces":  "package x\nimport \"strings\"\nvar q = strings.ReplaceAll(\"INSERT INTO\", \"INTO\", \"INTO\")\n",
		"sprintln pieces": "package x\nimport \"fmt\"\nvar q = fmt.Sprintln(\"SELECT *\", \"FROM t\")\n",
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
	// One query is reported once even though it matches at several granularities.
	got, err := checkNoPersistenceInSource("once.go", cases["writestring select"])
	if err != nil || len(got) != 1 {
		t.Errorf("want exactly 1 finding for an assembled query, got %v %v", got, err)
	}
	t.Run("clean corpus", testRepositoryBoundaryCleanCorpus)
}

// Prose and non-SQL strings that contain SQL keywords must not be flagged:
// each alone, and all of them joined inside one function (the per-function
// scan concatenates every literal of the body).
func testRepositoryBoundaryCleanCorpus(t *testing.T) {
	corpus := []string{
		"please select an answer from the list",
		"truncate the text to 80 chars",
		"with great power",
		"update from the server",
		"https://x/y?from=a&where=b",
		"$1 is required",
		"select the best candidate from the pool and update the status",
		"delete the file from disk when done",
		"insert the token into the header",
		"group by: none",
		"with x as the default, order from the queue",
		"session_id = $1",
		"where it is stored",
		"from where",
		"set the answer_text and update interview_qa later",
		"retrying update interview_qa",
		"select the next question",
	}
	for i, s := range corpus {
		src := "package x\nimport \"fmt\"\nvar msg = " + strconv.Quote(s) + "\nvar _ = fmt.Sprint\n"
		got, err := checkNoPersistenceInSource(fmt.Sprintf("clean%d.go", i), src)
		if err != nil || len(got) != 0 {
			t.Errorf("clean source %q flagged: %v %v", s, got, err)
		}
	}
	var b strings.Builder
	b.WriteString("package x\nimport (\n\t\"fmt\"\n\t\"strings\"\n)\nfunc msgs(n int) string {\n\tvar sb strings.Builder\n")
	for _, s := range corpus {
		b.WriteString("\tsb.WriteString(" + strconv.Quote(s) + ")\n")
	}
	b.WriteString("\tsb.WriteString(fmt.Sprintf(\"%d items\", n))\n\treturn strings.Join([]string{sb.String(), \"done\"}, \" \")\n}\n")
	got, err := checkNoPersistenceInSource("clean_func.go", b.String())
	if err != nil || len(got) != 0 {
		t.Errorf("clean corpus joined in one function flagged: %v %v", got, err)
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
