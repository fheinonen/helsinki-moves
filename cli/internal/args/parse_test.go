package args

import (
	"strings"
	"testing"
)

func TestParseAcceptsAdvertisedFlags(t *testing.T) {
	cfg, err := Parse([]string{"-l", "Kamppi", "--line", "57", "--all", "--results", "2", "--json", "-m", "bus"})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Location != "Kamppi" || cfg.Line != "57" || !cfg.All || cfg.Results != "2" || !cfg.JSON || cfg.Mode != "bus" {
		t.Fatalf("unexpected config: %+v", cfg)
	}
}

func TestParseReportsMissingValueForShortFlag(t *testing.T) {
	_, err := Parse([]string{"-l"})
	if err == nil {
		t.Fatal("expected error")
	}
	if !strings.Contains(err.Error(), "-l") {
		t.Fatalf("err = %q", err.Error())
	}
}

func TestParseReportsMissingValueForLongFlag(t *testing.T) {
	_, err := Parse([]string{"--mode"})
	if err == nil {
		t.Fatal("expected error")
	}
	if !strings.Contains(err.Error(), "--mode") {
		t.Fatalf("err = %q", err.Error())
	}
}

func TestParseReportsUnexpectedArgument(t *testing.T) {
	_, err := Parse([]string{"--bogus"})
	if err == nil {
		t.Fatal("expected error")
	}
	if !strings.Contains(err.Error(), "unexpected argument") {
		t.Fatalf("err = %q", err.Error())
	}
}

func TestResolveRejectsCombinedLocationAndStop(t *testing.T) {
	_, err := Resolve(Config{Location: "Kamppi", Stop: "Talontie"})
	if err == nil {
		t.Fatal("expected error")
	}
	if !strings.Contains(err.Error(), "Cannot combine --location and --stop") {
		t.Fatalf("err = %q", err.Error())
	}
}

func TestResolveRejectsInvalidResultsCount(t *testing.T) {
	for _, raw := range []string{"0", "61", "-1", "abc"} {
		_, err := Resolve(Config{Location: "Kamppi", Results: raw})
		if err == nil {
			t.Fatalf("expected error for results=%q", raw)
		}
		if !strings.Contains(err.Error(), "Invalid results") {
			t.Fatalf("err = %q for results=%q", err.Error(), raw)
		}
	}
}

func TestResolveBuildsTypedLookupPlan(t *testing.T) {
	cmd, err := Resolve(Config{Stop: "Talontie", Mode: "tram", Results: "5", Line: "4", JSON: true})
	if err != nil {
		t.Fatal(err)
	}
	if cmd.Help || cmd.Lookup == nil {
		t.Fatalf("unexpected command: %+v", cmd)
	}
	if cmd.Lookup.Target.Kind != TargetStop || cmd.Lookup.Target.Text != "Talontie" {
		t.Fatalf("unexpected target: %+v", cmd.Lookup.Target)
	}
	if cmd.Lookup.Mode != ModeTram || cmd.Lookup.Results != 5 || cmd.Lookup.Line != "4" || !cmd.Lookup.JSON {
		t.Fatalf("unexpected plan: %+v", cmd.Lookup)
	}
}
