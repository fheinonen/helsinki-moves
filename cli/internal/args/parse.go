package args

import (
	"fmt"
	"strconv"
)

const (
	MinResults = 1
	MaxResults = 60
)

type Mode string

const (
	ModeBus   Mode = "bus"
	ModeTram  Mode = "tram"
	ModeRail  Mode = "rail"
	ModeMetro Mode = "metro"
)

type TargetKind string

const (
	TargetLocation TargetKind = "location"
	TargetStop     TargetKind = "stop"
)

type LookupTarget struct {
	Kind TargetKind
	Text string
}

type LookupPlan struct {
	Target  LookupTarget
	All     bool
	Mode    Mode
	Line    string
	Results int
	JSON    bool
}

type Command struct {
	Help   bool
	Lookup *LookupPlan
}

type Config struct {
	Help     bool
	All      bool
	JSON     bool
	Line     string
	Location string
	Mode     string
	Results  string
	Stop     string
}

func Parse(argv []string) (Config, error) {
	cfg := Config{}
	for i := 0; i < len(argv); i++ {
		switch argv[i] {
		case "-h", "--help":
			cfg.Help = true
		case "-a", "--all":
			cfg.All = true
		case "-l", "--location":
			v, ok := nextValue(argv, &i)
			if !ok {
				return Config{}, fmt.Errorf("missing value for %s", argv[i])
			}
			cfg.Location = v
		case "-n", "--line":
			v, ok := nextValue(argv, &i)
			if !ok {
				return Config{}, fmt.Errorf("missing value for %s", argv[i])
			}
			cfg.Line = v
		case "-s", "--stop":
			v, ok := nextValue(argv, &i)
			if !ok {
				return Config{}, fmt.Errorf("missing value for %s", argv[i])
			}
			cfg.Stop = v
		case "-m", "--mode":
			v, ok := nextValue(argv, &i)
			if !ok {
				return Config{}, fmt.Errorf("missing value for %s", argv[i])
			}
			cfg.Mode = v
		case "-r", "--results":
			v, ok := nextValue(argv, &i)
			if !ok {
				return Config{}, fmt.Errorf("missing value for %s", argv[i])
			}
			cfg.Results = v
		case "--json":
			cfg.JSON = true
		default:
			return Config{}, fmt.Errorf("unexpected argument: %q", argv[i])
		}
	}
	return cfg, nil
}

func Resolve(cfg Config) (Command, error) {
	if cfg.Help {
		return Command{Help: true}, nil
	}

	target, err := resolveTarget(cfg)
	if err != nil {
		return Command{}, err
	}

	results, err := parseResults(cfg.Results)
	if err != nil {
		return Command{}, err
	}

	mode := ModeBus
	if !cfg.All {
		mode, err = ParseMode(cfg.Mode)
		if err != nil {
			return Command{}, err
		}
	}

	return Command{
		Lookup: &LookupPlan{
			Target:  target,
			All:     cfg.All,
			Mode:    mode,
			Line:    cfg.Line,
			Results: results,
			JSON:    cfg.JSON,
		},
	}, nil
}

func resolveTarget(cfg Config) (LookupTarget, error) {
	switch {
	case cfg.Location != "" && cfg.Stop != "":
		return LookupTarget{}, fmt.Errorf("Cannot combine --location and --stop. Choose one.")
	case cfg.Location != "":
		return LookupTarget{Kind: TargetLocation, Text: cfg.Location}, nil
	case cfg.Stop != "":
		return LookupTarget{Kind: TargetStop, Text: cfg.Stop}, nil
	default:
		return LookupTarget{}, fmt.Errorf("Missing --location or --stop. Run hm --help for usage.")
	}
}

func parseResults(raw string) (int, error) {
	if raw == "" {
		return 0, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < MinResults || n > MaxResults {
		return 0, fmt.Errorf("Invalid results %q. Expected an integer between %d and %d.", raw, MinResults, MaxResults)
	}
	return n, nil
}

func ParseMode(raw string) (Mode, error) {
	if raw == "" {
		return ModeBus, nil
	}
	if !IsValidMode(raw) {
		return "", fmt.Errorf("Invalid mode %q. Valid: bus, tram, rail, metro", raw)
	}
	return Mode(raw), nil
}

func nextValue(argv []string, i *int) (string, bool) {
	next := *i + 1
	if next >= len(argv) {
		return "", false
	}
	*i = next
	return argv[next], true
}

func IsValidMode(mode string) bool {
	switch Mode(mode) {
	case ModeBus, ModeTram, ModeRail, ModeMetro:
		return true
	default:
		return false
	}
}
