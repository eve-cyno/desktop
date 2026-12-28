package gamelog

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// Every timestamped line of the real-shape fixtures parses; per-file kind
// counts are pinned; only the listed generic notices stay generic; nothing is
// Unknown.
func TestRealShapeFixtures(t *testing.T) {
	cases := []struct {
		file          string
		listener      string
		wantKinds     map[Kind]int
		wantNotice    []string // Text of the generic Notice lines
		wantNoticeTyp map[NoticeKind]int
	}{
		{"20261025_181500_90000003.txt", "Test Pilot Charlie",
			map[Kind]int{KindMiningYield: 14, KindMiningStop: 3, KindMiningCompress: 1, KindNotice: 2},
			nil,
			map[NoticeKind]int{NoticeUndock: 1, NoticeJump: 1}},
		{"20261025_190000_90000004.txt", "Test Pilot Delta",
			map[Kind]int{KindDamageIn: 5, KindMissIn: 2, KindDamageOut: 2, KindEwar: 1, KindNeutIn: 1, KindRemoteRepOut: 2, KindNotice: 2},
			[]string{
				"Ship stopping",
				"Scourge Fury Light Missile deactivates as the item it was targeted at is no longer present.",
			},
			map[NoticeKind]int{}},
	}
	p := NewEnglishParser()
	for _, tc := range cases {
		t.Run(tc.file, func(t *testing.T) {
			data, err := os.ReadFile(filepath.Join("testdata", "Gamelogs", tc.file))
			require.NoError(t, err)
			require.Contains(t, string(data), "Listener: "+tc.listener)
			kinds := map[Kind]int{}
			typed := map[NoticeKind]int{}
			var generic []string
			for _, line := range strings.Split(string(data), "\n") {
				ev, ok := p.ParseAs(line, tc.listener)
				if !ok {
					continue
				}
				require.NotEqual(t, KindUnknown, ev.Kind, "unknown line at %s", ev.Time.Format("15:04:05"))
				kinds[ev.Kind]++
				if ev.Kind == KindNotice {
					if ev.Notice == "" {
						generic = append(generic, ev.Text)
					} else {
						typed[ev.Notice]++
					}
				}
				if ev.Kind == KindEwar {
					require.Equal(t, Incoming, ev.Direction)
				}
			}
			require.Equal(t, tc.wantKinds, kinds)
			require.Equal(t, tc.wantNotice, generic)
			require.Equal(t, tc.wantNoticeTyp, typed)
		})
	}
}
