package engine

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// TestEngineStartTime logs the time from Run to engine.ready over 3 runs. The budget is 2 s;
// the only assertion is the host's start wait, 15 s.
func TestEngineStartTime(t *testing.T) {
	var worst time.Duration
	for i := range 3 {
		start := time.Now()
		s := startRun(t, Options{})
		s.ready(t)
		d := time.Since(start)
		t.Logf("run %d: ready after %v", i+1, d)
		worst = max(worst, d)
		s.cancel()
	}
	require.Less(t, worst, 15*time.Second)
}
