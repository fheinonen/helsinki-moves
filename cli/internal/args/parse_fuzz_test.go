package args

import (
	"strings"
	"testing"
)

func FuzzParseAndResolve(f *testing.F) {
	f.Add("-l Kamppi -m bus -r 5")
	f.Add("--stop Talontie --line 600 --json")
	f.Add("-l Pasila --all -m ferry")
	f.Add("--help")
	f.Add("-l Kamppi -s Talontie")
	f.Add("-l Kamppi -r 0")
	f.Add("--unknown")

	f.Fuzz(func(t *testing.T, input string) {
		argv := strings.Fields(input)
		cfg, err := Parse(argv)
		if err != nil {
			return
		}
		cmd, err := Resolve(cfg)
		if err != nil {
			return
		}
		if cmd.Help {
			return
		}
		if cmd.Lookup == nil {
			t.Fatal("non-help resolved command must carry a non-nil LookupPlan")
		}
		if cmd.Lookup.Target.Text == "" {
			t.Fatal("resolved lookup plan must have non-empty target text")
		}
		if cmd.Lookup.Results < 0 || cmd.Lookup.Results > MaxResults {
			t.Fatalf("resolved results out of bounds: %d", cmd.Lookup.Results)
		}
		if !cmd.Lookup.All && !IsValidMode(string(cmd.Lookup.Mode)) {
			t.Fatalf("resolved single-mode plan has invalid mode: %q", cmd.Lookup.Mode)
		}
	})
}
