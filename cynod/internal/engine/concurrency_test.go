package engine

import (
	"bytes"
	"encoding/json"
	"sync"
	"testing"

	"github.com/stretchr/testify/require"
)

// Many goroutines call every read method at once over one engine; each request kind answers the same bytes every
// time and never errs. Run under -race.
func TestConcurrentRequestsAgree(t *testing.T) {
	e := sharedEngine(t)
	type call struct {
		key, method string
		req         any
	}
	var calls []call
	skills := SkillInput{Kind: "allV"}
	for _, name := range goldenNames() {
		ef := toEngineFit(goldenFit(t, e, name))
		calls = append(calls,
			call{name + "/evaluate", "evaluate", EvalReq{Fit: ef, Skills: skills}},
			call{name + "/validate", "validate", ValidateReq{Fit: ef, Skills: skills}},
			call{name + "/parse", "parse", ParseReq{Text: readGolden(t, name)}},
		)
	}
	calls = append(calls,
		call{"itemInfo", "itemInfo", ItemInfoReq{TypeIDs: []int{587, 2929, 999999999}}},
		call{"search/q", "searchItems", SearchReq{Query: "autocannon", Limit: 50}},
		call{"search/slot", "searchItems", SearchReq{Category: "module", Slot: "high", Limit: 200}},
	)
	// Reference bytes: each kind alone, one request in flight.
	s := startRun(t, Options{})
	s.ready(t)
	want := map[string][]byte{}
	for i, c := range calls {
		s.send(t, req(i+1, c.method, c.req))
		res, code, msg := s.reply(t, i+1)
		require.Empty(t, code, "%s: %s", c.key, msg)
		want[c.key] = res
	}

	// Now 16 writers send every request at once; replies come back in any order and are matched by id.
	workers := 16
	if raceDetector {
		workers = 6 // 18 s at 16 under -race; 6 writers still overlap every request kind
	}
	total := workers * len(calls)
	var wg sync.WaitGroup
	for w := range workers {
		wg.Go(func() {
			for i := range calls {
				id := 1000 + w*len(calls) + i
				b, err := json.Marshal(req(id, calls[(i+w)%len(calls)].method, calls[(i+w)%len(calls)].req))
				if err == nil {
					_, err = s.in.Write(append(b, '\n'))
				}
				if err != nil {
					return // the reader below fails on the missing replies
				}
			}
		})
	}
	for range total {
		m := s.next(t)
		var id int
		require.NoError(t, json.Unmarshal(m["id"], &id))
		w, i := (id-1000)/len(calls), (id-1000)%len(calls)
		c := calls[(i+w)%len(calls)]
		require.NotContains(t, m, "error", "%s: %s", c.key, m["error"])
		require.True(t, bytes.Equal(want[c.key], m["result"]), "%s: result differs under load", c.key)
	}
	wg.Wait()
}
