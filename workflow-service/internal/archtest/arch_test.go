// Package archtest holds architecture guardrails and the Temporal contract golden for
// job 001-clean-architecture-all. It only reads source files (go/parser) and reflects on the
// registered workflow/activity types; it contains no production code.
package archtest

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"testing"

	wf "github.com/ai-interview/workflow-service/internal/workflow"
)

var update = os.Getenv("UPDATE_ARCH_GOLDEN") == "1"

// serviceRoot returns workflow-service/ (this file lives in internal/archtest).
func serviceRoot(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("cannot locate test file")
	}
	return filepath.Clean(filepath.Join(filepath.Dir(file), "..", ".."))
}

func importsOf(t *testing.T, path string) []string {
	t.Helper()
	f, err := parser.ParseFile(token.NewFileSet(), path, nil, parser.ImportsOnly)
	if err != nil {
		t.Fatalf("parse %s: %v", path, err)
	}
	var out []string
	for _, imp := range f.Imports {
		p, _ := strconv.Unquote(imp.Path.Value)
		out = append(out, p)
	}
	return out
}

// Allowlisted exceptions (ratchet): none today. Add nothing here; fix the import instead.
var domainFiles = []string{
	"state_machine.go", "route_policy.go", "follow_up_gate.go",
	"question_id.go", "sub_phase.go", "voice_intent.go",
}

// The pure domain files of package workflow must not depend on transport/infrastructure.
func TestWorkflowDomainFilesArePure(t *testing.T) {
	dir := filepath.Join(serviceRoot(t), "internal", "workflow")
	for _, name := range domainFiles {
		path := filepath.Join(dir, name)
		if _, err := os.Stat(path); err != nil {
			t.Errorf("domain file %s listed in archtest is missing (renamed? update domainFiles): %v", name, err)
			continue
		}
		for _, imp := range importsOf(t, path) {
			switch {
			case strings.Contains(imp, "kafka"),
				strings.HasPrefix(imp, "google.golang.org/grpc"),
				imp == "database/sql",
				strings.Contains(imp, "github.com/lib/pq"),
				strings.Contains(imp, "jackc/pgx"),
				strings.Contains(imp, "internal/repository"),
				strings.Contains(imp, "/generated/go"),
				strings.HasSuffix(imp, "/pb"),
				strings.Contains(imp, "internal/dbconfig"),
				strings.Contains(imp, "internal/grpc"):
				t.Errorf("%s imports %q: domain files must stay free of kafka/grpc/database/sql/postgres driver/repository/pb", name, imp)
			}
		}
	}
}

// internal/grpc (servicer) must not reach into internal/kafka.
func TestGRPCDoesNotImportKafka(t *testing.T) {
	dir := filepath.Join(serviceRoot(t), "internal", "grpc")
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".go") || strings.HasSuffix(e.Name(), "_test.go") {
			continue
		}
		for _, imp := range importsOf(t, filepath.Join(dir, e.Name())) {
			if strings.Contains(imp, "/internal/kafka") {
				t.Errorf("internal/grpc/%s imports %q", e.Name(), imp)
			}
		}
	}
}

type registeredNames struct {
	Workflows  []string            `json:"workflows"`
	Activities map[string][]string `json:"activities"`
	// Registration call sites in cmd/server/main.go: method name -> argument expressions.
	Registrations map[string][]string `json:"registrations"`
}

func exportedMethods(v interface{}) []string {
	t := reflect.TypeOf(v)
	var out []string
	for i := 0; i < t.NumMethod(); i++ {
		out = append(out, t.Method(i).Name)
	}
	sort.Strings(out)
	return out
}

func funcName(fn interface{}) string {
	full := runtime.FuncForPC(reflect.ValueOf(fn).Pointer()).Name()
	return full[strings.LastIndex(full, ".")+1:]
}

func mainRegistrations(t *testing.T) map[string][]string {
	t.Helper()
	path := filepath.Join(serviceRoot(t), "cmd", "server", "main.go")
	fset := token.NewFileSet()
	f, err := parser.ParseFile(fset, path, nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string][]string{}
	ast.Inspect(f, func(n ast.Node) bool {
		call, ok := n.(*ast.CallExpr)
		if !ok {
			return true
		}
		sel, ok := call.Fun.(*ast.SelectorExpr)
		if !ok || !strings.HasPrefix(sel.Sel.Name, "Register") ||
			!(strings.HasSuffix(sel.Sel.Name, "Workflows") || strings.HasSuffix(sel.Sel.Name, "Activities")) {
			return true
		}
		for _, a := range call.Args {
			switch x := a.(type) {
			case *ast.Ident:
				out[sel.Sel.Name] = append(out[sel.Sel.Name], x.Name)
			case *ast.SelectorExpr:
				out[sel.Sel.Name] = append(out[sel.Sel.Name], x.Sel.Name)
			}
		}
		return true
	})
	return out
}

func currentNames(t *testing.T) registeredNames {
	t.Helper()
	return registeredNames{
		Workflows: []string{
			funcName(wf.InterviewWorkflow), funcName(wf.EmailNotificationWorkflow), funcName(wf.AuditLogWorkflow),
		},
		Activities: map[string][]string{
			"InterviewActivities":  exportedMethods((*wf.InterviewActivities)(nil)),
			"BackgroundActivities": exportedMethods((*wf.BackgroundActivities)(nil)),
		},
		Registrations: mainRegistrations(t),
	}
}

// Golden of workflow + activity names registered with Temporal (contract freeze 4.3b).
// Temporal derives activity names from method names, so any rename/move to another receiver breaks
// in-flight workflows. Regenerate only for an intentional change: UPDATE_ARCH_GOLDEN=1.
func TestRegisteredTemporalNamesGolden(t *testing.T) {
	cur := currentNames(t)
	goldenPath := filepath.Join(serviceRoot(t), "internal", "archtest", "testdata", "registered_names.golden.json")
	if update {
		b, _ := json.MarshalIndent(cur, "", "  ")
		if err := os.WriteFile(goldenPath, append(b, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	raw, err := os.ReadFile(goldenPath)
	if err != nil {
		t.Fatalf("golden missing: %v", err)
	}
	var want registeredNames
	if err := json.Unmarshal(raw, &want); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(cur, want) {
		got, _ := json.MarshalIndent(cur, "", "  ")
		t.Fatalf("registered workflow/activity names changed.\n got: %s\nwant: %s", got, raw)
	}
}
