package postgrest

import (
	"regexp"
	"strings"
)

var uuidFilterValue = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// FilterValue escapes text values for PostgREST filters while leaving canonical
// UUIDs unquoted so Postgres can parse them as uuid values.
func FilterValue(value string) string {
	if uuidFilterValue.MatchString(value) {
		return value
	}
	escaped := strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(value)
	return `"` + escaped + `"`
}
