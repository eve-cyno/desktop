//go:build !testhooks

package testhooks

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestFromEnv_ProductIgnoresOverrides(t *testing.T) {
	all := func(string) string { return "set" } // every name answers, whatever it is
	require.False(t, Enabled)
	require.Equal(t, Overrides{}, FromEnv(all))
}
