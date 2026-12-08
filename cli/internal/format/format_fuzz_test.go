package format

import (
	"strings"
	"testing"
	"time"
)

func FuzzDepartureTime(f *testing.F) {
	f.Add("2026-03-07T10:15:00Z")
	f.Add("2026-03-07T10:00:00+02:00")
	f.Add("not-a-timestamp")
	f.Add("")

	now := time.Date(2026, 3, 7, 10, 10, 0, 0, time.UTC)
	f.Fuzz(func(t *testing.T, iso string) {
		out, err := DepartureTime(iso, now, time.UTC)
		if err != nil {
			return
		}
		if strings.TrimSpace(out) == "" {
			t.Fatalf("empty formatted departure time for %q", iso)
		}
	})
}

func FuzzTable(f *testing.F) {
	f.Add("BUS", "57", "Munkkiniemi", "3 min", "Vihdintie (Vi0234)", true)
	f.Add("", "A", "Helsinki", "now", "Pasila", false)
	f.Add("TRAM", "4", "Katajanokka", "15.20", "Lasipalatsi", true)

	f.Fuzz(func(t *testing.T, mode, line, dest, departs, stop string, includeMode bool) {
		out := Table([]Row{{
			Mode:        mode,
			Line:        line,
			Destination: dest,
			Departs:     departs,
			Stop:        stop,
		}}, includeMode)
		if !strings.Contains(out, "LINE") || !strings.Contains(out, "DEST") {
			t.Fatalf("table missing headers: %q", out)
		}
		if includeMode && !strings.Contains(out, "MODE") {
			t.Fatalf("table missing MODE header: %q", out)
		}
	})
}
