package dbutil_test

import (
	"fmt"
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/galanov-and-co/new-project-template/backend/api/pkg/dbutil"
)

func TestArgBuilder_Add(t *testing.T) {
	ab := &dbutil.ArgBuilder{}

	p1 := ab.Add("value1")
	p2 := ab.Add(42)
	p3 := ab.Add(true)

	assert.Equal(t, "$1", p1)
	assert.Equal(t, "$2", p2)
	assert.Equal(t, "$3", p3)
	assert.Equal(t, []any{"value1", 42, true}, ab.Args)
}

func TestArgBuilder_Empty(t *testing.T) {
	ab := &dbutil.ArgBuilder{}

	assert.Empty(t, ab.Args)
}

func TestArgBuilder_AutoIncrements(t *testing.T) {
	ab := &dbutil.ArgBuilder{}

	for i := 1; i <= 5; i++ {
		p := ab.Add(i)
		assert.Equal(t, fmt.Sprintf("$%d", i), p)
	}

	assert.Len(t, ab.Args, 5)
}

func TestArgBuilder_DynamicQuery(t *testing.T) {
	ab := &dbutil.ArgBuilder{}

	sql := "SELECT * FROM users WHERE 1=1"

	// Simulate conditional query building.
	name := "alice"
	sql += " AND name = " + ab.Add(name)

	status := "active"
	sql += " AND status = " + ab.Add(status)

	assert.Equal(t, "SELECT * FROM users WHERE 1=1 AND name = $1 AND status = $2", sql)
	assert.Equal(t, []any{"alice", "active"}, ab.Args)
}
